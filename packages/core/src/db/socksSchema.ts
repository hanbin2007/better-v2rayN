/**
 * Drizzle (sqlite-core) table definitions for the SEPARATE SOCKS-proxied
 * per-app store (`socks_traffic.db`). Kept in its own database (mirroring the
 * Little Snitch store) so the nettop collector writes independently of the
 * Clash collector + server, avoiding WAL write contention.
 *
 * Tables:
 *  - socks_app_minute    : minute-granularity per-app byte buckets (composite PK)
 *  - socks_app_hour      : hour-granularity rollups (composite PK)
 *  - socks_collector_state: single-row collector liveness (last poll)
 *  - socks_collector_gap : windows where collection was interrupted
 */

import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const socksAppMinute = sqliteTable(
  "socks_app_minute",
  {
    tsMin: integer("ts_min").notNull(),
    /** Friendly app name (the owning process). */
    app: text("app").notNull(),
    /** Traffic category by destination: 'proxy' | 'direct' | 'lan'. */
    category: text("category").notNull(),
    /** Bytes downloaded (app <- peer) over the minute. */
    bytesDown: integer("bytes_down").notNull().default(0),
    /** Bytes uploaded (app -> peer) over the minute. */
    bytesUp: integer("bytes_up").notNull().default(0),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.tsMin, t.app, t.category] }),
  }),
);

export const socksAppHour = sqliteTable(
  "socks_app_hour",
  {
    tsHour: integer("ts_hour").notNull(),
    app: text("app").notNull(),
    category: text("category").notNull(),
    bytesDown: integer("bytes_down").notNull().default(0),
    bytesUp: integer("bytes_up").notNull().default(0),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.tsHour, t.app, t.category] }),
  }),
);

/**
 * Single-row collector liveness.
 *  - lastPollTs: epoch ms of the last successful collector tick (freshness).
 */
export const socksCollectorState = sqliteTable("socks_collector_state", {
  id: integer("id").primaryKey(),
  lastPollTs: integer("last_poll_ts"),
});

/** A window where the SOCKS collector was interrupted (open while end_ts NULL). */
export const socksCollectorGap = sqliteTable("socks_collector_gap", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  startTs: integer("start_ts").notNull(),
  endTs: integer("end_ts"),
  reason: text("reason").notNull().default(""),
});

export type SocksAppMinuteInsert = typeof socksAppMinute.$inferInsert;
export type SocksAppHourInsert = typeof socksAppHour.$inferInsert;
export type SocksCollectorStateRow = typeof socksCollectorState.$inferSelect;
export type SocksCollectorGapInsert = typeof socksCollectorGap.$inferInsert;
