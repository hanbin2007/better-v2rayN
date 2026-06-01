/**
 * Drizzle (sqlite-core) table definitions for the SEPARATE Little Snitch store
 * (`ls_traffic.db`). Kept in its own database because the writer is a root
 * LaunchDaemon while the Clash collector + server run as the user; an
 * independent DB avoids cross-uid WAL write contention (spec §4.3).
 *
 * Tables:
 *  - ls_traffic_minute : minute-granularity byte buckets (composite PK)
 *  - ls_traffic_hour   : hour-granularity rollups (composite PK)
 *  - ls_collector_state: single-row collector liveness + backfill watermark
 */

import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const lsTrafficMinute = sqliteTable(
  "ls_traffic_minute",
  {
    tsMin: integer("ts_min").notNull(),
    /** 'xray' / real app / placeholder. */
    app: text("app").notNull(),
    /** Real dest / VPS / private IP; may be a placeholder for summary rows. */
    dest: text("dest").notNull(),
    /** proxy_egress | core_direct | local | inbound | app_public. */
    category: text("category").notNull(),
    /** out | in. */
    dir: text("dir").notNull(),
    bytesDown: integer("bytes_down").notNull().default(0),
    bytesUp: integer("bytes_up").notNull().default(0),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.tsMin, t.app, t.dest, t.category, t.dir] }),
  }),
);

export const lsTrafficHour = sqliteTable(
  "ls_traffic_hour",
  {
    tsHour: integer("ts_hour").notNull(),
    app: text("app").notNull(),
    dest: text("dest").notNull(),
    category: text("category").notNull(),
    dir: text("dir").notNull(),
    bytesDown: integer("bytes_down").notNull().default(0),
    bytesUp: integer("bytes_up").notNull().default(0),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.tsHour, t.app, t.dest, t.category, t.dir] }),
  }),
);

/**
 * Single-row collector liveness/state + backfill watermark.
 *  - lastTs:       epoch ms of the newest row consumed (the backfill watermark;
 *                  used as the `-b` start for the next historic backfill).
 *  - lastPollTs:   epoch ms of the last successful collector tick (freshness).
 *  - streamAlive:  1 when the live `log-traffic -s` child is running, else 0.
 *  - backfillDone: 1 once the initial N-day backfill has completed.
 */
export const lsCollectorState = sqliteTable("ls_collector_state", {
  id: integer("id").primaryKey(),
  lastTs: integer("last_ts"),
  lastPollTs: integer("last_poll_ts"),
  streamAlive: integer("stream_alive").notNull().default(0),
  backfillDone: integer("backfill_done").notNull().default(0),
});

export type LsTrafficMinuteInsert = typeof lsTrafficMinute.$inferInsert;
export type LsTrafficHourInsert = typeof lsTrafficHour.$inferInsert;
export type LsCollectorStateRow = typeof lsCollectorState.$inferSelect;
