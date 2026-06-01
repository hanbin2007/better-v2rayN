/**
 * Write + read query layer for the SEPARATE Little Snitch store (`ls_traffic.db`).
 *
 * Mirrors db/queries.ts conventions: raw SQL through the better-sqlite3 handle
 * for ON CONFLICT accumulate semantics, single-transaction batch writes, and a
 * minute+hour UNION ALL range source so reads span rolled-up history without
 * double counting.
 *
 * The collector is the only writer (root daemon); the server reads only.
 */

import type { Config } from "../config.js";
import type { LsDb } from "./lsClient.js";
import type { LsCategory, LsMinuteBucket } from "../lsAggregate.js";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const STATE_ROW_ID = 1;

/** A windowed time range (epoch ms). */
export interface LsTimeRange {
  from: number;
  to: number;
}

/** Per-category byte totals over a window. */
export interface LsCategoryTotals {
  category: LsCategory;
  down: number;
  up: number;
  total: number;
}

/** Collector liveness + backfill watermark. */
export interface LsCollectorStatus {
  lastTs: number | null;
  lastPollTs: number | null;
  streamAlive: boolean;
  backfillDone: boolean;
}

/** Coerce a possibly-null SQLite SUM result into a non-negative integer. */
function num(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Minute + hour UNION ALL range source. `rollupLsMinuteToHour` moves completed
 * hours from the minute table into the hour table and DELETES the minute rows,
 * so the two tables are disjoint in time — UNION ALL never double-counts.
 *
 * Bind-parameter order for the embedded `?`s: from, to, from, to.
 */
const LS_RANGE_UNION = `(
      SELECT app, dest, category, dir, bytes_down, bytes_up
        FROM ls_traffic_minute WHERE ts_min >= ? AND ts_min < ?
      UNION ALL
      SELECT app, dest, category, dir, bytes_down, bytes_up
        FROM ls_traffic_hour WHERE ts_hour >= ? AND ts_hour < ?
    )`;

function rangeParams(range: LsTimeRange): number[] {
  return [range.from, range.to, range.from, range.to];
}

// ---------------------------------------------------------------------------
// Writes: minute buckets
// ---------------------------------------------------------------------------

/**
 * Upsert LS minute buckets, ACCUMULATING bytes on conflict (same
 * tsMin/app/dest/category/dir). Runs in a single transaction.
 */
export function upsertLsMinuteBuckets(db: LsDb, rows: readonly LsMinuteBucket[]): void {
  if (rows.length === 0) return;

  const stmt = db.sqlite.prepare(
    `INSERT INTO ls_traffic_minute (ts_min, app, dest, category, dir, bytes_down, bytes_up)
     VALUES (@tsMin, @app, @dest, @category, @dir, @bytesDown, @bytesUp)
     ON CONFLICT(ts_min, app, dest, category, dir) DO UPDATE SET
       bytes_down = bytes_down + excluded.bytes_down,
       bytes_up   = bytes_up   + excluded.bytes_up`,
  );

  const tx = db.sqlite.transaction((batch: readonly LsMinuteBucket[]) => {
    for (const r of batch) {
      stmt.run({
        tsMin: r.tsMin,
        app: r.app,
        dest: r.dest,
        category: r.category,
        dir: r.dir,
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
export function rollupLsMinuteToHour(
  db: LsDb,
  opts: { olderThanTs?: number; nowMs?: number } = {},
): number {
  const nowMs = opts.nowMs ?? Date.now();
  const cutoff = opts.olderThanTs ?? Math.floor(nowMs / HOUR_MS) * HOUR_MS;

  const tx = db.sqlite.transaction(() => {
    db.sqlite
      .prepare(
        `INSERT INTO ls_traffic_hour (ts_hour, app, dest, category, dir, bytes_down, bytes_up)
         SELECT (ts_min / ${HOUR_MS}) * ${HOUR_MS} AS ts_hour,
                app, dest, category, dir,
                SUM(bytes_down), SUM(bytes_up)
         FROM ls_traffic_minute
         WHERE ts_min < ?
         GROUP BY ts_hour, app, dest, category, dir
         ON CONFLICT(ts_hour, app, dest, category, dir) DO UPDATE SET
           bytes_down = bytes_down + excluded.bytes_down,
           bytes_up   = bytes_up   + excluded.bytes_up`,
      )
      .run(cutoff);

    const info = db.sqlite
      .prepare(`DELETE FROM ls_traffic_minute WHERE ts_min < ?`)
      .run(cutoff);
    return info.changes;
  });

  return tx() as number;
}

// ---------------------------------------------------------------------------
// Retention pruning
// ---------------------------------------------------------------------------

/**
 * Delete minute rows older than lsRetentionMinuteDays and hour rows older than
 * lsRetentionHourDays.
 */
export function pruneLsRetention(
  db: LsDb,
  cfg: Pick<Config, "lsRetentionMinuteDays" | "lsRetentionHourDays">,
  nowMs: number = Date.now(),
): { minuteDeleted: number; hourDeleted: number } {
  const minuteCutoff = nowMs - cfg.lsRetentionMinuteDays * DAY_MS;
  const hourCutoff = nowMs - cfg.lsRetentionHourDays * DAY_MS;

  const tx = db.sqlite.transaction(() => {
    const m = db.sqlite
      .prepare(`DELETE FROM ls_traffic_minute WHERE ts_min < ?`)
      .run(minuteCutoff);
    const h = db.sqlite
      .prepare(`DELETE FROM ls_traffic_hour WHERE ts_hour < ?`)
      .run(hourCutoff);
    return { minuteDeleted: m.changes, hourDeleted: h.changes };
  });

  return tx() as { minuteDeleted: number; hourDeleted: number };
}

// ---------------------------------------------------------------------------
// Reads: per-category totals over a window (server merge input)
// ---------------------------------------------------------------------------

/**
 * Sum bytes per category over a window from both the minute and hour tables.
 * Categories with no traffic are omitted. Used by the server to build the
 * unified "全部流量" summary (§3.3).
 */
export function getLsCategoryTotals(db: LsDb, range: LsTimeRange): LsCategoryTotals[] {
  const rows = db.sqlite
    .prepare(
      `SELECT category,
              COALESCE(SUM(bytes_down), 0) AS down,
              COALESCE(SUM(bytes_up), 0)   AS up
       FROM ${LS_RANGE_UNION}
       GROUP BY category
       ORDER BY (down + up) DESC`,
    )
    .all(...rangeParams(range)) as { category: string; down: number; up: number }[];

  return rows.map((r) => {
    const down = num(r.down);
    const up = num(r.up);
    return { category: r.category as LsCategory, down, up, total: down + up };
  });
}

/** A per-app, per-category byte total over a window. */
export interface LsAppCategoryRow {
  app: string;
  category: LsCategory;
  dir: "in" | "out";
  down: number;
  up: number;
  total: number;
}

/**
 * Per-app, per-category, per-dir totals over a window (server app-view input).
 * Includes proxy_egress / core_direct (app = 'xray') so the server can surface
 * the un-attributed proxy egress row.
 */
export function getLsAppCategoryTotals(db: LsDb, range: LsTimeRange): LsAppCategoryRow[] {
  const rows = db.sqlite
    .prepare(
      `SELECT app, category, dir,
              COALESCE(SUM(bytes_down), 0) AS down,
              COALESCE(SUM(bytes_up), 0)   AS up
       FROM ${LS_RANGE_UNION}
       GROUP BY app, category, dir
       ORDER BY (down + up) DESC, app ASC`,
    )
    .all(...rangeParams(range)) as {
    app: string;
    category: string;
    dir: string;
    down: number;
    up: number;
  }[];

  return rows.map((r) => {
    const down = num(r.down);
    const up = num(r.up);
    return {
      app: r.app,
      category: r.category as LsCategory,
      dir: r.dir === "in" ? "in" : "out",
      down,
      up,
      total: down + up,
    };
  });
}

// ---------------------------------------------------------------------------
// Collector state (watermark / liveness)
// ---------------------------------------------------------------------------

/** Read the collector state row (defaults when unset). */
export function getLsCollectorStatus(db: LsDb): LsCollectorStatus {
  const row = db.sqlite
    .prepare(
      `SELECT last_ts AS lastTs, last_poll_ts AS lastPollTs,
              stream_alive AS streamAlive, backfill_done AS backfillDone
       FROM ls_collector_state WHERE id = ?`,
    )
    .get(STATE_ROW_ID) as
    | { lastTs: number | null; lastPollTs: number | null; streamAlive: number; backfillDone: number }
    | undefined;

  return {
    lastTs: row?.lastTs ?? null,
    lastPollTs: row?.lastPollTs ?? null,
    streamAlive: Boolean(row?.streamAlive),
    backfillDone: Boolean(row?.backfillDone),
  };
}

/**
 * Advance the backfill watermark to the MAX of the current and the supplied
 * timestamp (epoch ms), and stamp last_poll_ts. Upserts the single state row.
 */
export function setLsWatermark(db: LsDb, lastTs: number, pollTs: number = Date.now()): void {
  db.sqlite
    .prepare(
      `INSERT INTO ls_collector_state (id, last_ts, last_poll_ts) VALUES (?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         last_ts      = MAX(COALESCE(last_ts, 0), excluded.last_ts),
         last_poll_ts = excluded.last_poll_ts`,
    )
    .run(STATE_ROW_ID, lastTs, pollTs);
}

/** Record whether the live `log-traffic -s` stream child is currently alive. */
export function setLsStreamAlive(db: LsDb, alive: boolean): void {
  db.sqlite
    .prepare(
      `INSERT INTO ls_collector_state (id, stream_alive) VALUES (?, ?)
       ON CONFLICT(id) DO UPDATE SET stream_alive = excluded.stream_alive`,
    )
    .run(STATE_ROW_ID, alive ? 1 : 0);
}

/** Mark the initial backfill as complete. */
export function setLsBackfillDone(db: LsDb, done: boolean): void {
  db.sqlite
    .prepare(
      `INSERT INTO ls_collector_state (id, backfill_done) VALUES (?, ?)
       ON CONFLICT(id) DO UPDATE SET backfill_done = excluded.backfill_done`,
    )
    .run(STATE_ROW_ID, done ? 1 : 0);
}
