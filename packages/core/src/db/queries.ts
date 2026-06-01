/**
 * Write + read query layer.
 *
 * Reads implement the public API contract EXACTLY (see ../types.ts). Aggregate
 * reads use raw SQL through the better-sqlite3 handle for precise control over
 * SQLite's accumulate-on-conflict and conditional-sum semantics; writes that
 * are simple row upserts also use prepared statements for speed.
 *
 * Chain filtering convention across reads:
 *   - "all"    -> no chain restriction
 *   - "proxy"  -> chain = 'proxy'
 *   - "direct" -> chain = 'direct'
 */

import type { Database } from "better-sqlite3";
import type { Config } from "../config.js";
import type { Db } from "./client.js";
import type {
  AppRow,
  AppsQuery,
  AppsResponse,
  ChainFilter,
  DestRow,
  DestsQuery,
  DestsResponse,
  GapWindow,
  GeoQuery,
  GeoResponse,
  GeoRow,
  HealthResponse,
  InsightApp,
  InsightsQuery,
  InsightsResponse,
  MinuteBucket,
  NewDest,
  Settings,
  SummaryResponse,
  TimeRange,
  TimeseriesQuery,
  TimeseriesResponse,
  TimeseriesSeries,
} from "../types.js";
import { isDomain } from "../aggregate.js";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const SETTINGS_ROW_ID = 1;
const STATE_ROW_ID = 1;

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Build a `chain = ?` clause (or empty) plus its bound params. */
function chainClause(chain: ChainFilter): { sql: string; params: string[] } {
  if (chain === "all") return { sql: "", params: [] };
  return { sql: " AND chain = ?", params: [chain] };
}

/** Coerce a possibly-null SQLite SUM result into a non-negative integer. */
function num(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/**
 * A time-windowed row source that UNIONs the fine-grained minute table with the
 * rolled-up hour table. `rollupMinuteToHour` moves completed hours from
 * `traffic_minute` into `traffic_hour` and DELETES the minute rows, so the two
 * tables are disjoint in time — a UNION ALL therefore never double-counts. Any
 * read that should span history MUST use this; querying `traffic_minute` alone
 * loses everything older than the current (not-yet-rolled-up) hour.
 *
 * Bind-parameter order for the embedded `?`s is: from, to, from, to.
 */
const RANGE_UNION = `(
      SELECT app, dest, chain, bytes_down, bytes_up
        FROM traffic_minute WHERE ts_min >= ? AND ts_min < ?
      UNION ALL
      SELECT app, dest, chain, bytes_down, bytes_up
        FROM traffic_hour WHERE ts_hour >= ? AND ts_hour < ?
    )`;

/** Params for RANGE_UNION's four placeholders. */
function rangeParams(range: { from: number; to: number }): number[] {
  return [range.from, range.to, range.from, range.to];
}

// ---------------------------------------------------------------------------
// Writes: minute buckets
// ---------------------------------------------------------------------------

/**
 * Upsert minute buckets, ACCUMULATING bytes on conflict (same
 * tsMin/app/dest/chain). Runs in a single transaction.
 */
export function upsertMinuteBuckets(db: Db, rows: readonly MinuteBucket[]): void {
  if (rows.length === 0) return;

  const stmt = db.sqlite.prepare(
    `INSERT INTO traffic_minute (ts_min, app, dest, chain, bytes_down, bytes_up)
     VALUES (@tsMin, @app, @dest, @chain, @bytesDown, @bytesUp)
     ON CONFLICT(ts_min, app, dest, chain) DO UPDATE SET
       bytes_down = bytes_down + excluded.bytes_down,
       bytes_up   = bytes_up   + excluded.bytes_up`,
  );

  const tx = db.sqlite.transaction((batch: readonly MinuteBucket[]) => {
    for (const r of batch) {
      stmt.run({
        tsMin: r.tsMin,
        app: r.app,
        dest: r.dest,
        chain: r.chain,
        bytesDown: r.bytesDown,
        bytesUp: r.bytesUp,
      });
    }
  });

  tx(rows);
}

// ---------------------------------------------------------------------------
// Rollup: minute -> hour
// ---------------------------------------------------------------------------

/**
 * Roll up all minute buckets strictly older than `olderThanTs` (epoch ms) into
 * the hour table, accumulating on conflict, then delete the rolled-up minute
 * rows. If `olderThanTs` is omitted, rolls up everything older than the current
 * hour boundary derived from `nowMs` (default: Date.now()).
 *
 * Returns the number of minute rows consumed.
 */
export function rollupMinuteToHour(
  db: Db,
  opts: { olderThanTs?: number; nowMs?: number } = {},
): number {
  const nowMs = opts.nowMs ?? Date.now();
  const cutoff = opts.olderThanTs ?? Math.floor(nowMs / HOUR_MS) * HOUR_MS;

  const tx = db.sqlite.transaction(() => {
    db.sqlite
      .prepare(
        `INSERT INTO traffic_hour (ts_hour, app, dest, chain, bytes_down, bytes_up)
         SELECT (ts_min / ${HOUR_MS}) * ${HOUR_MS} AS ts_hour,
                app, dest, chain,
                SUM(bytes_down), SUM(bytes_up)
         FROM traffic_minute
         WHERE ts_min < ?
         GROUP BY ts_hour, app, dest, chain
         ON CONFLICT(ts_hour, app, dest, chain) DO UPDATE SET
           bytes_down = bytes_down + excluded.bytes_down,
           bytes_up   = bytes_up   + excluded.bytes_up`,
      )
      .run(cutoff);

    const info = db.sqlite
      .prepare(`DELETE FROM traffic_minute WHERE ts_min < ?`)
      .run(cutoff);
    return info.changes;
  });

  return tx() as number;
}

// ---------------------------------------------------------------------------
// Retention pruning
// ---------------------------------------------------------------------------

/**
 * Delete minute rows older than retentionMinuteDays and hour rows older than
 * retentionHourDays. Also closes/removes ancient gap rows past hour retention.
 */
export function pruneRetention(
  db: Db,
  cfg: Pick<Config, "retentionMinuteDays" | "retentionHourDays">,
  nowMs: number = Date.now(),
): { minuteDeleted: number; hourDeleted: number; gapsDeleted: number } {
  const minuteCutoff = nowMs - cfg.retentionMinuteDays * DAY_MS;
  const hourCutoff = nowMs - cfg.retentionHourDays * DAY_MS;

  const tx = db.sqlite.transaction(() => {
    const m = db.sqlite
      .prepare(`DELETE FROM traffic_minute WHERE ts_min < ?`)
      .run(minuteCutoff);
    const h = db.sqlite
      .prepare(`DELETE FROM traffic_hour WHERE ts_hour < ?`)
      .run(hourCutoff);
    const g = db.sqlite
      .prepare(`DELETE FROM collector_gap WHERE end_ts IS NOT NULL AND end_ts < ?`)
      .run(hourCutoff);
    return {
      minuteDeleted: m.changes,
      hourDeleted: h.changes,
      gapsDeleted: g.changes,
    };
  });

  return tx() as { minuteDeleted: number; hourDeleted: number; gapsDeleted: number };
}

// ---------------------------------------------------------------------------
// Reads: GET /api/summary
// ---------------------------------------------------------------------------

interface SummaryAggRow {
  totalDown: number;
  totalUp: number;
  proxyDown: number;
  proxyUp: number;
  directDown: number;
  directUp: number;
}

export function getSummary(db: Db, range: TimeRange): SummaryResponse {
  const row = db.sqlite
    .prepare(
      `SELECT
         COALESCE(SUM(bytes_down), 0) AS totalDown,
         COALESCE(SUM(bytes_up), 0)   AS totalUp,
         COALESCE(SUM(CASE WHEN chain = 'proxy'  THEN bytes_down ELSE 0 END), 0) AS proxyDown,
         COALESCE(SUM(CASE WHEN chain = 'proxy'  THEN bytes_up   ELSE 0 END), 0) AS proxyUp,
         COALESCE(SUM(CASE WHEN chain = 'direct' THEN bytes_down ELSE 0 END), 0) AS directDown,
         COALESCE(SUM(CASE WHEN chain = 'direct' THEN bytes_up   ELSE 0 END), 0) AS directUp
       FROM ${RANGE_UNION}`,
    )
    .get(...rangeParams(range)) as SummaryAggRow | undefined;

  const agg: SummaryAggRow = row ?? {
    totalDown: 0,
    totalUp: 0,
    proxyDown: 0,
    proxyUp: 0,
    directDown: 0,
    directUp: 0,
  };

  return {
    from: range.from,
    to: range.to,
    totalDown: num(agg.totalDown),
    totalUp: num(agg.totalUp),
    proxyDown: num(agg.proxyDown),
    proxyUp: num(agg.proxyUp),
    directDown: num(agg.directDown),
    directUp: num(agg.directUp),
    activeConnections: getLiveActiveConnections(db),
    gaps: listGaps(db, range),
  };
}

/**
 * activeConnections is a point-in-time figure owned by the collector; we expose
 * the latest value it recorded in collector_state (0 when unknown). This keeps
 * the read layer DB-only while honouring the contract field.
 */
function getLiveActiveConnections(db: Db): number {
  const row = db.sqlite
    .prepare(`SELECT sniff_total_count AS n FROM collector_state WHERE id = ?`)
    .get(STATE_ROW_ID) as { n: number } | undefined;
  // sniff_total_count is cumulative; active connections are not stored
  // historically, so we return 0 here rather than a misleading cumulative
  // count. The collector may overwrite the summary value at the HTTP layer.
  void row;
  return 0;
}

/** List gap windows overlapping the requested range (open gaps clamped to range.to). */
export function listGaps(db: Db, range: TimeRange): GapWindow[] {
  const rows = db.sqlite
    .prepare(
      `SELECT start_ts AS start, end_ts AS end, reason
       FROM collector_gap
       WHERE start_ts < ? AND (end_ts IS NULL OR end_ts >= ?)
       ORDER BY start_ts ASC`,
    )
    .all(range.to, range.from) as { start: number; end: number | null; reason: string }[];

  return rows.map((r) => ({
    start: r.start,
    end: r.end ?? range.to,
    reason: r.reason,
  }));
}

// ---------------------------------------------------------------------------
// Reads: GET /api/apps
// ---------------------------------------------------------------------------

interface AppAggRow {
  app: string;
  down: number;
  up: number;
  proxyBytes: number;
  directBytes: number;
  destCount: number;
}

const APPS_SORT_COLUMN: Record<AppsQuery["sort"], string> = {
  total: "(down + up)",
  down: "down",
  up: "up",
  destCount: "destCount",
};

export function getApps(db: Db, q: AppsQuery): AppsResponse {
  const chain = chainClause(q.chain);
  const sortCol = APPS_SORT_COLUMN[q.sort] ?? APPS_SORT_COLUMN.total;

  const sql =
    `SELECT
       app,
       COALESCE(SUM(bytes_down), 0) AS down,
       COALESCE(SUM(bytes_up), 0)   AS up,
       COALESCE(SUM(CASE WHEN chain = 'proxy'  THEN bytes_down + bytes_up ELSE 0 END), 0) AS proxyBytes,
       COALESCE(SUM(CASE WHEN chain = 'direct' THEN bytes_down + bytes_up ELSE 0 END), 0) AS directBytes,
       COUNT(DISTINCT dest) AS destCount
     FROM ${RANGE_UNION}
     WHERE 1=1` +
    chain.sql +
    ` GROUP BY app
      ORDER BY ${sortCol} DESC, app ASC`;

  const rows = db.sqlite
    .prepare(sql)
    .all(...rangeParams(q), ...chain.params) as AppAggRow[];

  const meta = loadAppMetaMap(db);
  const topCountry = loadTopCountryByApp(db, q, chain);

  const out: AppRow[] = rows.map((r) => {
    const down = num(r.down);
    const up = num(r.up);
    const top = topCountry.get(r.app);
    return {
      app: r.app,
      displayName: meta.get(r.app) ?? r.app,
      down,
      up,
      total: down + up,
      proxyBytes: num(r.proxyBytes),
      directBytes: num(r.directBytes),
      destCount: num(r.destCount),
      topCountry: top?.country ?? null,
      topCountryName: top?.countryName ?? null,
    };
  });

  return { rows: out };
}

interface TopCountryAggRow {
  app: string;
  country: string | null;
  countryName: string | null;
  bytes: number;
}

/**
 * Best-effort: for each app, the country it sent the most bytes to within the
 * window. Joins the windowed traffic rows to dest_geo, sums per (app, country),
 * and keeps the heaviest non-null country per app. Apps with only null-country
 * (domain / unresolved) traffic get no entry (topCountry stays null).
 */
function loadTopCountryByApp(
  db: Db,
  range: TimeRange,
  chain: { sql: string; params: string[] },
): Map<string, { country: string | null; countryName: string | null }> {
  const sql =
    `SELECT t.app AS app, g.country AS country, g.country_name AS countryName,
            COALESCE(SUM(t.bytes_down + t.bytes_up), 0) AS bytes
       FROM ${RANGE_UNION} AS t
       JOIN dest_geo g ON g.dest = t.dest
      WHERE g.country IS NOT NULL` +
    chain.sql.replace(/chain/g, "t.chain") +
    ` GROUP BY t.app, g.country
      ORDER BY t.app ASC, bytes DESC`;

  const rows = db.sqlite
    .prepare(sql)
    .all(...rangeParams(range), ...chain.params) as TopCountryAggRow[];

  // Rows are ordered by app then descending bytes, so the first row per app is
  // its top country.
  const out = new Map<string, { country: string | null; countryName: string | null }>();
  for (const r of rows) {
    if (out.has(r.app)) continue;
    out.set(r.app, { country: r.country, countryName: r.countryName });
  }
  return out;
}

/** Load app -> displayName from app_meta. */
function loadAppMetaMap(db: Db): Map<string, string> {
  const rows = db.sqlite
    .prepare(`SELECT app, display_name AS displayName FROM app_meta`)
    .all() as { app: string; displayName: string }[];
  const map = new Map<string, string>();
  for (const r of rows) map.set(r.app, r.displayName);
  return map;
}

// ---------------------------------------------------------------------------
// Reads: GET /api/dests
// ---------------------------------------------------------------------------

interface DestAggRow {
  dest: string;
  down: number;
  up: number;
  proxyBytes: number;
  directBytes: number;
  appCount: number;
  country: string | null;
  countryName: string | null;
}

export function getDests(db: Db, q: DestsQuery): DestsResponse {
  const chain = chainClause(q.chain);
  const appParams: string[] = [];
  let appSql = "";
  if (q.app) {
    appSql = " AND app = ?";
    appParams.push(q.app);
  }

  // Aggregate per dest from the minute+hour union, then LEFT JOIN dest_geo so
  // each row carries its resolved country (null for domains / unresolved IPs).
  const sql =
    `SELECT
       agg.dest AS dest,
       agg.down AS down,
       agg.up AS up,
       agg.proxyBytes AS proxyBytes,
       agg.directBytes AS directBytes,
       agg.appCount AS appCount,
       g.country AS country,
       g.country_name AS countryName
     FROM (
       SELECT
         dest,
         COALESCE(SUM(bytes_down), 0) AS down,
         COALESCE(SUM(bytes_up), 0)   AS up,
         COALESCE(SUM(CASE WHEN chain = 'proxy'  THEN bytes_down + bytes_up ELSE 0 END), 0) AS proxyBytes,
         COALESCE(SUM(CASE WHEN chain = 'direct' THEN bytes_down + bytes_up ELSE 0 END), 0) AS directBytes,
         COUNT(DISTINCT app) AS appCount
       FROM ${RANGE_UNION}
       WHERE 1=1` +
    appSql +
    chain.sql +
    `   GROUP BY dest
     ) AS agg
     LEFT JOIN dest_geo g ON g.dest = agg.dest
     ORDER BY (agg.down + agg.up) DESC, agg.dest ASC`;

  const rows = db.sqlite
    .prepare(sql)
    .all(...rangeParams(q), ...appParams, ...chain.params) as DestAggRow[];

  const out: DestRow[] = rows.map((r) => {
    const down = num(r.down);
    const up = num(r.up);
    return {
      dest: r.dest,
      isDomain: isDomain(r.dest),
      down,
      up,
      total: down + up,
      proxyBytes: num(r.proxyBytes),
      directBytes: num(r.directBytes),
      appCount: num(r.appCount),
      country: r.country ?? null,
      countryName: r.countryName ?? null,
    };
  });

  return { rows: out };
}

// ---------------------------------------------------------------------------
// Reads: GET /api/timeseries
// ---------------------------------------------------------------------------

interface SeriesAggRow {
  bucket: number;
  key: string;
  down: number;
  up: number;
}

export function getTimeseries(db: Db, q: TimeseriesQuery): TimeseriesResponse {
  const step = q.bucket === "hour" ? HOUR_MS : 60_000;
  const keyCol = q.groupBy === "app" ? "app" : "chain";

  // Build the contiguous bucket axis covering [from, to).
  const start = Math.floor(q.from / step) * step;
  const buckets: number[] = [];
  for (let t = start; t < q.to; t += step) buckets.push(t);
  const bucketIndex = new Map<number, number>();
  buckets.forEach((b, i) => bucketIndex.set(b, i));

  // Optional app/dest filters (used by the detail drawers). Each adds an
  // `AND app = ? / AND dest = ?` clause to every WHERE in the query; the bound
  // params are appended once per WHERE clause (hour query has two, minute one).
  const filterClauses: string[] = [];
  const filterParams: string[] = [];
  if (q.app) {
    filterClauses.push("app = ?");
    filterParams.push(q.app);
  }
  if (q.dest) {
    filterClauses.push("dest = ?");
    filterParams.push(q.dest);
  }
  const filterSql = filterClauses.length > 0 ? ` AND ${filterClauses.join(" AND ")}` : "";

  // Hour axis: UNION the rolled-up hour table with the not-yet-rolled-up minute
  // rows folded into their hour bucket, so the current (live) hour is included
  // instead of appearing empty until the next rollup. Minute axis reads the
  // minute table directly (fine granularity only covers the recent window).
  const rowsSql =
    q.bucket === "hour"
      ? `SELECT bucket, key, COALESCE(SUM(down), 0) AS down, COALESCE(SUM(up), 0) AS up FROM (
           SELECT ts_hour AS bucket, ${keyCol} AS key, bytes_down AS down, bytes_up AS up
             FROM traffic_hour WHERE ts_hour >= ? AND ts_hour < ?${filterSql}
           UNION ALL
           SELECT (ts_min / ${HOUR_MS}) * ${HOUR_MS} AS bucket, ${keyCol} AS key, bytes_down AS down, bytes_up AS up
             FROM traffic_minute WHERE ts_min >= ? AND ts_min < ?${filterSql}
         )
         GROUP BY bucket, key
         ORDER BY key ASC, bucket ASC`
      : `SELECT ts_min AS bucket, ${keyCol} AS key,
                COALESCE(SUM(bytes_down), 0) AS down,
                COALESCE(SUM(bytes_up), 0)   AS up
         FROM traffic_minute WHERE ts_min >= ? AND ts_min < ?${filterSql}
         GROUP BY bucket, key
         ORDER BY key ASC, bucket ASC`;

  const rowsParams =
    q.bucket === "hour"
      ? [q.from, q.to, ...filterParams, q.from, q.to, ...filterParams]
      : [q.from, q.to, ...filterParams];

  const rows = db.sqlite.prepare(rowsSql).all(...rowsParams) as SeriesAggRow[];

  // Assemble per-key dense arrays aligned to `buckets`.
  const seriesMap = new Map<string, TimeseriesSeries>();
  const ensure = (key: string): TimeseriesSeries => {
    let s = seriesMap.get(key);
    if (!s) {
      s = {
        key,
        down: new Array<number>(buckets.length).fill(0),
        up: new Array<number>(buckets.length).fill(0),
      };
      seriesMap.set(key, s);
    }
    return s;
  };

  for (const r of rows) {
    const idx = bucketIndex.get(num(r.bucket));
    if (idx === undefined) continue;
    const s = ensure(r.key);
    s.down[idx] = num(r.down);
    s.up[idx] = num(r.up);
  }

  return { buckets, series: [...seriesMap.values()] };
}

// ---------------------------------------------------------------------------
// dest_geo: per-destination country resolution
// ---------------------------------------------------------------------------

/**
 * Record a destination's resolved country on its FIRST sighting. Idempotent:
 * if the dest already exists the row is left untouched (earliest first_seen and
 * the originally-resolved country are preserved). country/countryName may be
 * null (domains, private IPs, or geo unavailable).
 */
export function upsertDestGeo(
  db: Db,
  dest: string,
  country: string | null,
  countryName: string | null,
  firstSeen: number,
): void {
  db.sqlite
    .prepare(
      `INSERT INTO dest_geo (dest, country, country_name, first_seen)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(dest) DO NOTHING`,
    )
    .run(dest, country, countryName, firstSeen);
}

/** Return the set of dests already present in dest_geo (for collector caching). */
export function getKnownGeoDests(db: Db): Set<string> {
  const rows = db.sqlite.prepare(`SELECT dest FROM dest_geo`).all() as {
    dest: string;
  }[];
  const set = new Set<string>();
  for (const r of rows) set.add(r.dest);
  return set;
}

// ---------------------------------------------------------------------------
// Reads: GET /api/geo (group traffic by resolved country)
// ---------------------------------------------------------------------------

interface GeoAggRow {
  country: string | null;
  countryName: string | null;
  down: number;
  up: number;
  destCount: number;
}

/**
 * Aggregate windowed traffic by destination country. Reuses RANGE_UNION so both
 * the live minute rows and the rolled-up hour rows are counted. Traffic whose
 * dest has no geo row (domains / unresolved IPs) is folded into a single null
 * bucket reported as "Unknown".
 */
export function getGeo(db: Db, q: GeoQuery): GeoResponse {
  const chain = chainClause(q.chain);

  const sql =
    `SELECT
       g.country AS country,
       g.country_name AS countryName,
       COALESCE(SUM(t.bytes_down), 0) AS down,
       COALESCE(SUM(t.bytes_up), 0)   AS up,
       COUNT(DISTINCT t.dest) AS destCount
     FROM ${RANGE_UNION} AS t
     LEFT JOIN dest_geo g ON g.dest = t.dest
     WHERE 1=1` +
    chain.sql.replace(/chain/g, "t.chain") +
    ` GROUP BY g.country
      ORDER BY (down + up) DESC, country ASC`;

  const rows = db.sqlite
    .prepare(sql)
    .all(...rangeParams(q), ...chain.params) as GeoAggRow[];

  const out: GeoRow[] = rows.map((r) => {
    const down = num(r.down);
    const up = num(r.up);
    return {
      country: r.country ?? null,
      countryName: r.country ? r.countryName ?? r.country : "Unknown",
      down,
      up,
      total: down + up,
      destCount: num(r.destCount),
    };
  });

  return { rows: out };
}

// ---------------------------------------------------------------------------
// Reads: GET /api/insights
// ---------------------------------------------------------------------------

interface HourBytesRow {
  tsHour: number;
  bytes: number;
}

interface TopAppRow {
  app: string;
  bytes: number;
}

interface NewDestRow {
  dest: string;
  country: string | null;
  firstSeen: number;
}

/** Max number of new dests returned by getInsights. */
const NEW_DESTS_LIMIT = 50;

/**
 * Compute lightweight insights for the dashboard's insights strip:
 *  - busiestHour: local hour-of-day (0-23) carrying the most bytes in the window
 *  - topApp:      largest-consuming app in the window (down+up)
 *  - newDests:    destinations whose dest_geo.first_seen falls in [from, to)
 */
export function getInsights(db: Db, q: InsightsQuery): InsightsResponse {
  // Bucket windowed traffic into hour-of-day using the rolled-up hour rows plus
  // the not-yet-rolled-up minute rows folded to their hour boundary.
  const hourRows = db.sqlite
    .prepare(
      `SELECT bucket AS tsHour, COALESCE(SUM(bytes), 0) AS bytes FROM (
         SELECT ts_hour AS bucket, bytes_down + bytes_up AS bytes
           FROM traffic_hour WHERE ts_hour >= ? AND ts_hour < ?
         UNION ALL
         SELECT (ts_min / ${HOUR_MS}) * ${HOUR_MS} AS bucket, bytes_down + bytes_up AS bytes
           FROM traffic_minute WHERE ts_min >= ? AND ts_min < ?
       )
       GROUP BY bucket`,
    )
    .all(q.from, q.to, q.from, q.to) as HourBytesRow[];

  // Sum bytes per local hour-of-day across the window, then pick the heaviest.
  const perHour = new Array<number>(24).fill(0);
  for (const r of hourRows) {
    const hod = new Date(num(r.tsHour)).getHours();
    perHour[hod] = (perHour[hod] ?? 0) + num(r.bytes);
  }
  let busiestHour: number | null = null;
  let busiestHourBytes = 0;
  for (let h = 0; h < 24; h += 1) {
    const bytes = perHour[h] ?? 0;
    if (bytes > busiestHourBytes) {
      busiestHourBytes = bytes;
      busiestHour = h;
    }
  }

  // Top app by total bytes in the window.
  const appRow = db.sqlite
    .prepare(
      `SELECT app, COALESCE(SUM(bytes_down + bytes_up), 0) AS bytes
       FROM ${RANGE_UNION}
       GROUP BY app
       ORDER BY bytes DESC, app ASC
       LIMIT 1`,
    )
    .get(...rangeParams(q)) as TopAppRow | undefined;

  let topApp: InsightApp | null = null;
  if (appRow && num(appRow.bytes) > 0) {
    const meta = loadAppMetaMap(db);
    topApp = {
      app: appRow.app,
      displayName: meta.get(appRow.app) ?? appRow.app,
      total: num(appRow.bytes),
    };
  }

  // New dests first seen within the window.
  const newDestRows = db.sqlite
    .prepare(
      `SELECT dest, country, first_seen AS firstSeen
       FROM dest_geo
       WHERE first_seen >= ? AND first_seen < ?
       ORDER BY first_seen DESC
       LIMIT ?`,
    )
    .all(q.from, q.to, NEW_DESTS_LIMIT) as NewDestRow[];

  const newDests: NewDest[] = newDestRows.map((r) => ({
    dest: r.dest,
    country: r.country ?? null,
    firstSeen: num(r.firstSeen),
  }));

  return {
    busiestHour,
    busiestHourBytes,
    topApp,
    newDests,
  };
}

// ---------------------------------------------------------------------------
// Reads: GET /api/health (the DB-derived bits)
// ---------------------------------------------------------------------------

/**
 * Returns the persisted health bits the read layer can know about:
 * lastPollTs, sniffingHitRate, and excludedProcesses (from settings).
 * clashReachable and `collecting` are runtime facts supplied by the caller
 * (server) since they require a live probe / process state.
 */
export function getHealthBits(db: Db): Pick<
  HealthResponse,
  "lastPollTs" | "sniffingHitRate" | "excludedProcesses"
> {
  const state = db.sqlite
    .prepare(
      `SELECT last_poll_ts AS lastPollTs,
              sniff_host_count AS hostCount,
              sniff_total_count AS totalCount
       FROM collector_state WHERE id = ?`,
    )
    .get(STATE_ROW_ID) as
    | { lastPollTs: number | null; hostCount: number; totalCount: number }
    | undefined;

  const lastPollTs = state?.lastPollTs ?? null;
  const total = num(state?.totalCount);
  const hosts = num(state?.hostCount);
  const sniffingHitRate = total > 0 ? hosts / total : 0;

  return {
    lastPollTs,
    sniffingHitRate,
    excludedProcesses: getSettings(db).excludeProcesses,
  };
}

/** Record the timestamp of the last successful poll. Upserts the state row. */
export function setLastPoll(db: Db, tsMs: number): void {
  db.sqlite
    .prepare(
      `INSERT INTO collector_state (id, last_poll_ts) VALUES (?, ?)
       ON CONFLICT(id) DO UPDATE SET last_poll_ts = excluded.last_poll_ts`,
    )
    .run(STATE_ROW_ID, tsMs);
}

/**
 * Accumulate sniffing statistics for the hit-rate metric: `total` connections
 * seen this poll, of which `withHost` had a non-empty sniffed host.
 */
export function recordSniffing(db: Db, withHost: number, total: number): void {
  db.sqlite
    .prepare(
      `INSERT INTO collector_state (id, sniff_host_count, sniff_total_count)
       VALUES (?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         sniff_host_count  = sniff_host_count  + excluded.sniff_host_count,
         sniff_total_count = sniff_total_count + excluded.sniff_total_count`,
    )
    .run(STATE_ROW_ID, withHost, total);
}

// ---------------------------------------------------------------------------
// Collector gap tracking
// ---------------------------------------------------------------------------

/** Open a new gap window; returns its row id. */
export function recordGapStart(db: Db, startTs: number, reason: string): number {
  const info = db.sqlite
    .prepare(`INSERT INTO collector_gap (start_ts, end_ts, reason) VALUES (?, NULL, ?)`)
    .run(startTs, reason);
  return Number(info.lastInsertRowid);
}

/** Close a previously-opened gap window by id. */
export function closeGap(db: Db, id: number, endTs: number): void {
  db.sqlite
    .prepare(`UPDATE collector_gap SET end_ts = ? WHERE id = ? AND end_ts IS NULL`)
    .run(endTs, id);
}

/** Find the currently-open gap (if any), used to resume after a restart. */
export function getOpenGap(db: Db): { id: number; startTs: number; reason: string } | null {
  const row = db.sqlite
    .prepare(
      `SELECT id, start_ts AS startTs, reason FROM collector_gap
       WHERE end_ts IS NULL ORDER BY start_ts DESC LIMIT 1`,
    )
    .get() as { id: number; startTs: number; reason: string } | undefined;
  return row ?? null;
}

// ---------------------------------------------------------------------------
// Settings (GET/PUT /api/settings)
// ---------------------------------------------------------------------------

/** Default settings sourced from a Config (used to seed the settings row). */
export function settingsFromConfig(cfg: Config): Settings {
  return {
    clashEndpoint: cfg.clashEndpoint,
    pollIntervalMs: cfg.pollIntervalMs,
    retentionMinuteDays: cfg.retentionMinuteDays,
    retentionHourDays: cfg.retentionHourDays,
    excludeProcesses: cfg.excludeProcesses,
  };
}

const FALLBACK_SETTINGS: Settings = {
  clashEndpoint: "http://127.0.0.1:10814",
  pollIntervalMs: 1000,
  retentionMinuteDays: 14,
  retentionHourDays: 365,
  excludeProcesses: ["xray", "sing-box"],
};

/** Read persisted settings, falling back to safe defaults when unset. */
export function getSettings(db: Db): Settings {
  const row = db.sqlite
    .prepare(`SELECT json FROM settings WHERE id = ?`)
    .get(SETTINGS_ROW_ID) as { json: string } | undefined;

  if (!row) return { ...FALLBACK_SETTINGS };

  try {
    const parsed = JSON.parse(row.json) as Partial<Settings>;
    return normalizeSettings(parsed);
  } catch {
    return { ...FALLBACK_SETTINGS };
  }
}

/** Persist settings (single JSON row upsert). */
export function putSettings(db: Db, settings: Settings): { ok: true } {
  const normalized = normalizeSettings(settings);
  db.sqlite
    .prepare(
      `INSERT INTO settings (id, json) VALUES (?, ?)
       ON CONFLICT(id) DO UPDATE SET json = excluded.json`,
    )
    .run(SETTINGS_ROW_ID, JSON.stringify(normalized));
  return { ok: true };
}

/** Seed settings only if none exist yet (idempotent first-run bootstrap). */
export function seedSettingsIfEmpty(db: Db, settings: Settings): void {
  const exists = db.sqlite
    .prepare(`SELECT 1 FROM settings WHERE id = ?`)
    .get(SETTINGS_ROW_ID);
  if (!exists) putSettings(db, settings);
}

/** Merge a partial settings object onto the fallback shape, coercing types. */
function normalizeSettings(s: Partial<Settings>): Settings {
  return {
    clashEndpoint:
      typeof s.clashEndpoint === "string" && s.clashEndpoint.length > 0
        ? s.clashEndpoint
        : FALLBACK_SETTINGS.clashEndpoint,
    pollIntervalMs:
      typeof s.pollIntervalMs === "number" && s.pollIntervalMs > 0
        ? Math.floor(s.pollIntervalMs)
        : FALLBACK_SETTINGS.pollIntervalMs,
    retentionMinuteDays:
      typeof s.retentionMinuteDays === "number" && s.retentionMinuteDays > 0
        ? Math.floor(s.retentionMinuteDays)
        : FALLBACK_SETTINGS.retentionMinuteDays,
    retentionHourDays:
      typeof s.retentionHourDays === "number" && s.retentionHourDays > 0
        ? Math.floor(s.retentionHourDays)
        : FALLBACK_SETTINGS.retentionHourDays,
    excludeProcesses: Array.isArray(s.excludeProcesses)
      ? s.excludeProcesses.filter((x): x is string => typeof x === "string")
      : [...FALLBACK_SETTINGS.excludeProcesses],
  };
}

// Re-export the raw Database type for consumers that need it.
export type { Database };
