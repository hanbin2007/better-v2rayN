/**
 * Write + read query layer for the SEPARATE SOCKS-proxied per-app store
 * (`socks_traffic.db`).
 *
 * Mirrors db/lsQueries.ts conventions: raw SQL through the better-sqlite3 handle
 * for ON CONFLICT accumulate semantics, single-transaction batch writes, and a
 * minute+hour UNION ALL range source so reads span rolled-up history without
 * double counting.
 *
 * The nettop collector is the only writer; the server reads only.
 */

import type { Config } from "../config.js";
import type { SocksDb } from "./socksClient.js";
import type { SocksMinuteBucket } from "../socksNettop.js";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/**
 * Hours of minute-resolution history to retain before folding into hour buckets.
 * Must exceed the largest minute-granularity dashboard window (24h) so short
 * windows are always served from precise minute buckets — never from a rolled,
 * hour-stamped bucket that a mid-hour-start window would exclude (which produced
 * a phantom "unmatched" gap when the socks and LS collectors rolled up out of
 * phase). See {@link socksRollupCutoff}.
 */
export const SOCKS_MINUTE_KEEP_HOURS = 48;

/**
 * Hour-aligned rollup cutoff: minute rows strictly older than this are folded
 * into hour buckets and deleted. Aligned to the hour so whole hours roll
 * cleanly (a partial hour never straddles the minute and hour tables).
 */
export function socksRollupCutoff(nowMs: number): number {
  return Math.floor((nowMs - SOCKS_MINUTE_KEEP_HOURS * HOUR_MS) / HOUR_MS) * HOUR_MS;
}
const STATE_ROW_ID = 1;

/** A windowed time range (epoch ms). */
export interface SocksTimeRange {
  from: number;
  to: number;
}

/** Per-app byte totals over a window. */
export interface SocksAppTotals {
  app: string;
  down: number;
  up: number;
  total: number;
}

/** Aggregate byte totals over a window. */
export interface SocksWindowTotals {
  down: number;
  up: number;
  total: number;
}

/** Collector liveness. */
export interface SocksCollectorStatus {
  lastPollTs: number | null;
}

/** Coerce a possibly-null SQLite SUM result into a finite number. */
function num(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Minute + hour UNION ALL range source. `rollupSocksMinuteToHour` moves
 * completed hours from the minute table into the hour table and DELETES the
 * minute rows, so the two tables are disjoint in time — UNION ALL never
 * double-counts.
 *
 * Bind-parameter order for the embedded `?`s: from, to, from, to.
 */
const SOCKS_RANGE_UNION = `(
      SELECT app, category, bytes_down, bytes_up
        FROM socks_app_minute WHERE ts_min >= ? AND ts_min < ?
      UNION ALL
      SELECT app, category, bytes_down, bytes_up
        FROM socks_app_hour WHERE ts_hour >= ? AND ts_hour < ?
    )`;

function rangeParams(range: SocksTimeRange): number[] {
  return [range.from, range.to, range.from, range.to];
}

// ---------------------------------------------------------------------------
// Writes: minute buckets
// ---------------------------------------------------------------------------

/**
 * Upsert SOCKS minute buckets, ACCUMULATING bytes on conflict (same
 * tsMin/app). Runs in a single transaction.
 */
export function upsertSocksMinuteBuckets(
  db: SocksDb,
  rows: readonly SocksMinuteBucket[],
): void {
  if (rows.length === 0) return;

  const stmt = db.sqlite.prepare(
    `INSERT INTO socks_app_minute (ts_min, app, category, bytes_down, bytes_up)
     VALUES (@tsMin, @app, @category, @bytesDown, @bytesUp)
     ON CONFLICT(ts_min, app, category) DO UPDATE SET
       bytes_down = bytes_down + excluded.bytes_down,
       bytes_up   = bytes_up   + excluded.bytes_up`,
  );

  const tx = db.sqlite.transaction((batch: readonly SocksMinuteBucket[]) => {
    for (const r of batch) {
      stmt.run({
        tsMin: r.tsMin,
        app: r.app,
        category: r.category,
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
export function rollupSocksMinuteToHour(
  db: SocksDb,
  opts: { olderThanTs?: number; nowMs?: number } = {},
): number {
  const nowMs = opts.nowMs ?? Date.now();
  const cutoff = opts.olderThanTs ?? Math.floor(nowMs / HOUR_MS) * HOUR_MS;

  const tx = db.sqlite.transaction(() => {
    db.sqlite
      .prepare(
        `INSERT INTO socks_app_hour (ts_hour, app, category, bytes_down, bytes_up)
         SELECT (ts_min / ${HOUR_MS}) * ${HOUR_MS} AS ts_hour,
                app, category,
                SUM(bytes_down), SUM(bytes_up)
         FROM socks_app_minute
         WHERE ts_min < ?
         GROUP BY ts_hour, app, category
         ON CONFLICT(ts_hour, app, category) DO UPDATE SET
           bytes_down = bytes_down + excluded.bytes_down,
           bytes_up   = bytes_up   + excluded.bytes_up`,
      )
      .run(cutoff);

    const info = db.sqlite
      .prepare(`DELETE FROM socks_app_minute WHERE ts_min < ?`)
      .run(cutoff);
    return info.changes;
  });

  return tx() as number;
}

// ---------------------------------------------------------------------------
// Retention pruning
// ---------------------------------------------------------------------------

/**
 * Delete minute rows older than socksRetentionMinuteDays and hour rows older
 * than socksRetentionHourDays.
 */
export function pruneSocksRetention(
  db: SocksDb,
  cfg: Pick<Config, "socksRetentionMinuteDays" | "socksRetentionHourDays">,
  nowMs: number = Date.now(),
): { minuteDeleted: number; hourDeleted: number } {
  const minuteCutoff = nowMs - cfg.socksRetentionMinuteDays * DAY_MS;
  const hourCutoff = nowMs - cfg.socksRetentionHourDays * DAY_MS;

  const tx = db.sqlite.transaction(() => {
    const m = db.sqlite
      .prepare(`DELETE FROM socks_app_minute WHERE ts_min < ?`)
      .run(minuteCutoff);
    const h = db.sqlite
      .prepare(`DELETE FROM socks_app_hour WHERE ts_hour < ?`)
      .run(hourCutoff);
    return { minuteDeleted: m.changes, hourDeleted: h.changes };
  });

  return tx() as { minuteDeleted: number; hourDeleted: number };
}

// ---------------------------------------------------------------------------
// Reads: per-app + aggregate totals over a window (server merge input)
// ---------------------------------------------------------------------------

/**
 * Sum bytes per app over a window from both the minute and hour tables. Apps
 * with no traffic are omitted. Used by the server to attribute proxied bytes to
 * the owning app.
 */
export function getSocksPerApp(db: SocksDb, range: SocksTimeRange): SocksAppTotals[] {
  const rows = db.sqlite
    .prepare(
      `SELECT app,
              COALESCE(SUM(bytes_down), 0) AS down,
              COALESCE(SUM(bytes_up), 0)   AS up
       FROM ${SOCKS_RANGE_UNION}
       GROUP BY app
       ORDER BY (down + up) DESC, app ASC`,
    )
    .all(...rangeParams(range)) as { app: string; down: number; up: number }[];

  return rows.map((r) => {
    const down = num(r.down);
    const up = num(r.up);
    return { app: r.app, down, up, total: down + up };
  });
}

/** Per-app, per-category byte totals over a window. */
export interface SocksAppCategoryTotals {
  app: string;
  /** 'proxy' | 'direct' | 'lan' */
  category: string;
  down: number;
  up: number;
}

/**
 * Sum bytes per (app, category) over a window. This is the single-source per-app
 * accounting the Apps view consumes: 代理 = proxy, 直连 = direct, 局域网 = lan.
 */
export function getSocksPerAppByCategory(
  db: SocksDb,
  range: SocksTimeRange,
): SocksAppCategoryTotals[] {
  const rows = db.sqlite
    .prepare(
      `SELECT app, category,
              COALESCE(SUM(bytes_down), 0) AS down,
              COALESCE(SUM(bytes_up), 0)   AS up
       FROM ${SOCKS_RANGE_UNION}
       GROUP BY app, category`,
    )
    .all(...rangeParams(range)) as { app: string; category: string; down: number; up: number }[];

  return rows.map((r) => ({
    app: r.app,
    category: r.category,
    down: num(r.down),
    up: num(r.up),
  }));
}

/** Aggregate down/up/total over a window (minute + hour). */
export function getSocksTotals(db: SocksDb, range: SocksTimeRange): SocksWindowTotals {
  const row = db.sqlite
    .prepare(
      `SELECT COALESCE(SUM(bytes_down), 0) AS down,
              COALESCE(SUM(bytes_up), 0)   AS up
       FROM ${SOCKS_RANGE_UNION}`,
    )
    .get(...rangeParams(range)) as { down: number; up: number } | undefined;

  const down = num(row?.down);
  const up = num(row?.up);
  return { down, up, total: down + up };
}

// ---------------------------------------------------------------------------
// Reads: timeseries by category (the nettop口径 trend for the Overview)
// ---------------------------------------------------------------------------

const MINUTE_MS = 60_000;

/** Bucket granularity for {@link getSocksTimeseries}. */
export type SocksTimeseriesBucket = "minute" | "hour";

/** One per-category series, down/up aligned 1:1 with the bucket axis. */
export interface SocksTimeseriesSeries {
  /** 'proxy' | 'direct' | 'lan' */
  key: string;
  down: number[];
  up: number[];
}

/** A category-keyed timeseries over a window. */
export interface SocksTimeseries {
  /** Bucket boundary timestamps (epoch ms), aligned to the bucket size. */
  buckets: number[];
  series: SocksTimeseriesSeries[];
}

/** The three nettop categories, in a stable order. */
const SOCKS_TS_CATEGORIES = ["proxy", "direct", "lan"] as const;
type SocksTsCategory = (typeof SOCKS_TS_CATEGORIES)[number];

/**
 * Build a category-keyed timeseries over [from, to) at minute or hour grain.
 *
 * Re-buckets BOTH the minute and hour tables to the requested bucket size via
 * `(ts / bucketMs) * bucketMs`, so a single query spans rolled-up history
 * without double counting (the two tables are disjoint in time). The bucket
 * axis is materialized from the (aligned) window start to `to`, and every
 * category series is filled to the same length — missing buckets are 0.
 *
 * Returns series keyed 'proxy' / 'direct' / 'lan' (always all three, even when
 * empty) so the front end can chart 代理 / 直连 / 局域网 consistently.
 */
export function getSocksTimeseries(
  db: SocksDb,
  range: SocksTimeRange,
  bucket: SocksTimeseriesBucket,
): SocksTimeseries {
  const bucketMs = bucket === "hour" ? HOUR_MS : MINUTE_MS;

  const start = Math.floor(range.from / bucketMs) * bucketMs;
  const buckets: number[] = [];
  for (let t = start; t < range.to; t += bucketMs) buckets.push(t);

  const index = new Map<number, number>();
  buckets.forEach((b, i) => index.set(b, i));

  const zeros = (): number[] => buckets.map(() => 0);
  const down: Record<SocksTsCategory, number[]> = { proxy: zeros(), direct: zeros(), lan: zeros() };
  const up: Record<SocksTsCategory, number[]> = { proxy: zeros(), direct: zeros(), lan: zeros() };

  const isCategory = (c: string): c is SocksTsCategory =>
    c === "proxy" || c === "direct" || c === "lan";

  const rows = db.sqlite
    .prepare(
      `SELECT (ts / ${bucketMs}) * ${bucketMs} AS b, category,
              COALESCE(SUM(bytes_down), 0) AS down,
              COALESCE(SUM(bytes_up), 0)   AS up
       FROM (
         SELECT ts_min AS ts, category, bytes_down, bytes_up
           FROM socks_app_minute WHERE ts_min >= ? AND ts_min < ?
         UNION ALL
         SELECT ts_hour AS ts, category, bytes_down, bytes_up
           FROM socks_app_hour WHERE ts_hour >= ? AND ts_hour < ?
       )
       GROUP BY b, category`,
    )
    .all(...rangeParams(range)) as { b: number; category: string; down: number; up: number }[];

  for (const r of rows) {
    const i = index.get(num(r.b));
    if (i === undefined) continue;
    if (!isCategory(r.category)) continue; // ignore any unexpected category label
    down[r.category][i] = num(r.down);
    up[r.category][i] = num(r.up);
  }

  return {
    buckets,
    series: SOCKS_TS_CATEGORIES.map((c) => ({ key: c, down: down[c], up: up[c] })),
  };
}

// ---------------------------------------------------------------------------
// Collector state (liveness)
// ---------------------------------------------------------------------------

/** Read the collector state row (null when unset). */
export function getSocksCollectorStatus(db: SocksDb): SocksCollectorStatus {
  const row = db.sqlite
    .prepare(`SELECT last_poll_ts AS lastPollTs FROM socks_collector_state WHERE id = ?`)
    .get(STATE_ROW_ID) as { lastPollTs: number | null } | undefined;

  return { lastPollTs: row?.lastPollTs ?? null };
}

/** Stamp the last successful poll timestamp (epoch ms). Upserts the state row. */
export function setSocksLastPoll(db: SocksDb, tsMs: number): void {
  db.sqlite
    .prepare(
      `INSERT INTO socks_collector_state (id, last_poll_ts) VALUES (?, ?)
       ON CONFLICT(id) DO UPDATE SET last_poll_ts = excluded.last_poll_ts`,
    )
    .run(STATE_ROW_ID, tsMs);
}

// ---------------------------------------------------------------------------
// Collector gap tracking
// ---------------------------------------------------------------------------

/** Open a new gap window; returns its row id. */
export function recordSocksGapStart(db: SocksDb, tsMs: number, reason: string): number {
  const info = db.sqlite
    .prepare(`INSERT INTO socks_collector_gap (start_ts, end_ts, reason) VALUES (?, NULL, ?)`)
    .run(tsMs, reason);
  return Number(info.lastInsertRowid);
}

/** Close the currently-open gap window (if any) by stamping its end_ts. */
export function closeSocksGap(db: SocksDb, tsMs: number): void {
  db.sqlite
    .prepare(
      `UPDATE socks_collector_gap SET end_ts = ?
       WHERE id = (SELECT id FROM socks_collector_gap WHERE end_ts IS NULL
                   ORDER BY start_ts DESC LIMIT 1)`,
    )
    .run(tsMs);
}

/** Find the currently-open gap (if any), used to resume after a restart. */
export function getOpenSocksGap(
  db: SocksDb,
): { id: number; startTs: number; reason: string } | null {
  const row = db.sqlite
    .prepare(
      `SELECT id, start_ts AS startTs, reason FROM socks_collector_gap
       WHERE end_ts IS NULL ORDER BY start_ts DESC LIMIT 1`,
    )
    .get() as { id: number; startTs: number; reason: string } | undefined;
  return row ?? null;
}
