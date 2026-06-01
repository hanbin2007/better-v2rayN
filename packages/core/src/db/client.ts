/**
 * Database connection + schema bootstrap.
 *
 * Opens a better-sqlite3 handle (WAL mode), wraps it with drizzle, and creates
 * all tables idempotently. The raw sqlite handle is also exposed because some
 * upsert/rollup operations are expressed most clearly with raw SQL + the
 * SQLite-specific ON CONFLICT ... DO UPDATE accumulate semantics.
 */

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import * as schema from "./schema.js";

export type DrizzleDb = BetterSQLite3Database<typeof schema>;

export interface Db {
  /** The drizzle ORM instance (typed against the schema). */
  orm: DrizzleDb;
  /** The underlying better-sqlite3 handle for raw SQL. */
  sqlite: Database.Database;
  /** Close the connection. */
  close(): void;
}

/** DDL applied by ensureSchema(). Idempotent (IF NOT EXISTS). */
const DDL = `
CREATE TABLE IF NOT EXISTS traffic_minute (
  ts_min     INTEGER NOT NULL,
  app        TEXT    NOT NULL,
  dest       TEXT    NOT NULL,
  chain      TEXT    NOT NULL,
  bytes_down INTEGER NOT NULL DEFAULT 0,
  bytes_up   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ts_min, app, dest, chain)
);

CREATE INDEX IF NOT EXISTS idx_traffic_minute_ts ON traffic_minute (ts_min);
CREATE INDEX IF NOT EXISTS idx_traffic_minute_app ON traffic_minute (app, ts_min);

CREATE TABLE IF NOT EXISTS traffic_hour (
  ts_hour    INTEGER NOT NULL,
  app        TEXT    NOT NULL,
  dest       TEXT    NOT NULL,
  chain      TEXT    NOT NULL,
  bytes_down INTEGER NOT NULL DEFAULT 0,
  bytes_up   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ts_hour, app, dest, chain)
);

CREATE INDEX IF NOT EXISTS idx_traffic_hour_ts ON traffic_hour (ts_hour);
CREATE INDEX IF NOT EXISTS idx_traffic_hour_app ON traffic_hour (app, ts_hour);

CREATE TABLE IF NOT EXISTS collector_gap (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  start_ts INTEGER NOT NULL,
  end_ts   INTEGER,
  reason   TEXT    NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS app_meta (
  app          TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  bundle_path  TEXT
);

CREATE TABLE IF NOT EXISTS settings (
  id   INTEGER PRIMARY KEY,
  json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS collector_state (
  id                INTEGER PRIMARY KEY,
  last_poll_ts      INTEGER,
  sniff_host_count  INTEGER NOT NULL DEFAULT 0,
  sniff_total_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS dest_geo (
  dest         TEXT PRIMARY KEY,
  country      TEXT,
  country_name TEXT,
  first_seen   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_dest_geo_first_seen ON dest_geo (first_seen);
CREATE INDEX IF NOT EXISTS idx_dest_geo_country ON dest_geo (country);
`;

/**
 * Open the database, enabling WAL and sane pragmas. Creates the parent
 * directory if missing so a fresh DB_PATH "just works".
 */
export function openDb(dbPath: string): Db {
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(dbPath), { recursive: true });
  }

  const sqlite = new Database(dbPath);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("synchronous = NORMAL");
  sqlite.pragma("foreign_keys = ON");

  const orm = drizzle(sqlite, { schema });

  return {
    orm,
    sqlite,
    close() {
      sqlite.close();
    },
  };
}

/**
 * Create all tables/indexes if they do not yet exist. Safe to call on every
 * startup. Acts as our lightweight "migrate" step (drizzle-kit is available
 * for generating real migrations later, but the DDL here keeps startup
 * dependency-free).
 */
export function ensureSchema(db: Db): void {
  db.sqlite.exec(DDL);
}

/** Convenience: open + ensure schema in one call. */
export function openAndMigrate(dbPath: string): Db {
  const db = openDb(dbPath);
  ensureSchema(db);
  return db;
}
