/**
 * Drizzle (sqlite-core) table definitions.
 *
 * Tables:
 *  - traffic_minute : minute-granularity byte buckets (composite PK)
 *  - traffic_hour   : hour-granularity rollups (composite PK)
 *  - collector_gap  : windows where collection was interrupted
 *  - app_meta       : friendly display names + bundle paths per app
 *  - settings       : single-row JSON blob of user-editable settings
 *  - collector_state: single-row collector liveness (last poll, sniffing stats)
 *  - dest_geo       : per-destination country resolution + first-seen time
 */

import {
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";

export const trafficMinute = sqliteTable(
  "traffic_minute",
  {
    tsMin: integer("ts_min").notNull(),
    app: text("app").notNull(),
    dest: text("dest").notNull(),
    chain: text("chain").notNull(),
    bytesDown: integer("bytes_down").notNull().default(0),
    bytesUp: integer("bytes_up").notNull().default(0),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.tsMin, t.app, t.dest, t.chain] }),
  }),
);

export const trafficHour = sqliteTable(
  "traffic_hour",
  {
    tsHour: integer("ts_hour").notNull(),
    app: text("app").notNull(),
    dest: text("dest").notNull(),
    chain: text("chain").notNull(),
    bytesDown: integer("bytes_down").notNull().default(0),
    bytesUp: integer("bytes_up").notNull().default(0),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.tsHour, t.app, t.dest, t.chain] }),
  }),
);

export const collectorGap = sqliteTable("collector_gap", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  startTs: integer("start_ts").notNull(),
  endTs: integer("end_ts"),
  reason: text("reason").notNull().default(""),
});

export const appMeta = sqliteTable("app_meta", {
  app: text("app").primaryKey(),
  displayName: text("display_name").notNull(),
  bundlePath: text("bundle_path"),
});

/** Single-row settings table; JSON blob under a fixed id. */
export const settings = sqliteTable("settings", {
  id: integer("id").primaryKey(),
  json: text("json").notNull(),
});

/** Single-row collector liveness/state table. */
export const collectorState = sqliteTable("collector_state", {
  id: integer("id").primaryKey(),
  lastPollTs: integer("last_poll_ts"),
  /** Connections seen with a non-empty host (sniffing succeeded). */
  sniffHostCount: integer("sniff_host_count").notNull().default(0),
  /** Total connections seen (denominator for the hit rate). */
  sniffTotalCount: integer("sniff_total_count").notNull().default(0),
});

/**
 * Per-destination geo resolution. Populated by the collector on a dest's first
 * sighting; `first_seen` is kept at the earliest observation (never updated).
 * `country` is an ISO 3166-1 alpha-2 code (null for domains / unresolved IPs).
 */
export const destGeo = sqliteTable("dest_geo", {
  dest: text("dest").primaryKey(),
  country: text("country"),
  countryName: text("country_name"),
  firstSeen: integer("first_seen").notNull(),
});

export type TrafficMinuteInsert = typeof trafficMinute.$inferInsert;
export type TrafficHourInsert = typeof trafficHour.$inferInsert;
export type CollectorGapInsert = typeof collectorGap.$inferInsert;
export type AppMetaInsert = typeof appMeta.$inferInsert;
export type DestGeoInsert = typeof destGeo.$inferInsert;
