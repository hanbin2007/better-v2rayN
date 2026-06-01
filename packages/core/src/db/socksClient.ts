/**
 * SOCKS-proxied per-app database connection + schema bootstrap (separate
 * `socks_traffic.db`).
 *
 * Mirrors db/lsClient.ts but for the SOCKS store. Two open modes:
 *  - {@link openSocksDb}        : read-write (WAL), used by the nettop collector.
 *  - {@link openSocksDbReadonly}: read-only, used by the server. Opening
 *    read-only never creates the file and never writes WAL/SHM, so a server
 *    started before the collector degrades gracefully (returns null).
 */

import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import * as socksSchema from "./socksSchema.js";

export type SocksDrizzleDb = BetterSQLite3Database<typeof socksSchema>;

export interface SocksDb {
  /** The drizzle ORM instance (typed against the SOCKS schema). */
  orm: SocksDrizzleDb;
  /** The underlying better-sqlite3 handle for raw SQL. */
  sqlite: Database.Database;
  /** Whether this handle was opened read-only. */
  readonly: boolean;
  /** Close the connection. */
  close(): void;
}

/** DDL applied by ensureSocksSchema(). Idempotent (IF NOT EXISTS). */
const SOCKS_DDL = `
CREATE TABLE IF NOT EXISTS socks_app_minute (
  ts_min     INTEGER NOT NULL,
  app        TEXT    NOT NULL,
  category   TEXT    NOT NULL DEFAULT 'proxy',
  bytes_down INTEGER NOT NULL DEFAULT 0,
  bytes_up   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ts_min, app, category)
);

CREATE INDEX IF NOT EXISTS idx_socks_app_minute_ts  ON socks_app_minute (ts_min);
CREATE INDEX IF NOT EXISTS idx_socks_app_minute_app ON socks_app_minute (app, ts_min);

CREATE TABLE IF NOT EXISTS socks_app_hour (
  ts_hour    INTEGER NOT NULL,
  app        TEXT    NOT NULL,
  category   TEXT    NOT NULL DEFAULT 'proxy',
  bytes_down INTEGER NOT NULL DEFAULT 0,
  bytes_up   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ts_hour, app, category)
);

CREATE INDEX IF NOT EXISTS idx_socks_app_hour_ts  ON socks_app_hour (ts_hour);
CREATE INDEX IF NOT EXISTS idx_socks_app_hour_app ON socks_app_hour (app, ts_hour);

CREATE TABLE IF NOT EXISTS socks_collector_state (
  id           INTEGER PRIMARY KEY,
  last_poll_ts INTEGER
);

CREATE TABLE IF NOT EXISTS socks_collector_gap (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  start_ts INTEGER NOT NULL,
  end_ts   INTEGER,
  reason   TEXT NOT NULL DEFAULT ''
);
`;

/**
 * Open the SOCKS database read-write, enabling WAL and sane pragmas. Creates the
 * parent directory if missing so a fresh path "just works". Used by the nettop
 * collector (the only writer).
 */
export function openSocksDb(dbPath: string): SocksDb {
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(dbPath), { recursive: true });
  }

  const sqlite = new Database(dbPath);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("synchronous = NORMAL");
  sqlite.pragma("foreign_keys = ON");

  const orm = drizzle(sqlite, { schema: socksSchema });

  return {
    orm,
    sqlite,
    readonly: false,
    close() {
      sqlite.close();
    },
  };
}

/**
 * Open the SOCKS database READ-ONLY for the server. Returns null when the file
 * does not exist yet (collector not installed / not yet run) so the caller can
 * degrade to Clash-only. Never creates the file. `fileMustExist` plus the
 * `readonly` flag guarantee no write/WAL side effects.
 */
export function openSocksDbReadonly(dbPath: string): SocksDb | null {
  if (dbPath !== ":memory:" && !existsSync(dbPath)) return null;

  let sqlite: Database.Database;
  try {
    sqlite = new Database(dbPath, { readonly: true, fileMustExist: dbPath !== ":memory:" });
  } catch {
    return null;
  }

  const orm = drizzle(sqlite, { schema: socksSchema });

  return {
    orm,
    sqlite,
    readonly: true,
    close() {
      sqlite.close();
    },
  };
}

/**
 * Create all SOCKS tables/indexes if they do not yet exist. Safe to call on
 * every collector startup. Must NOT be called on a read-only handle.
 */
export function ensureSocksSchema(db: SocksDb): void {
  if (db.readonly) {
    throw new Error("ensureSocksSchema: refusing to run DDL on a read-only SOCKS database handle");
  }
  // Migration: the per-app tables gained a `category` column (proxy/direct/lan).
  // The nettop store is ephemeral (no backfill), so an old category-less table is
  // simply dropped and recreated rather than ALTER-migrated.
  for (const tbl of ["socks_app_minute", "socks_app_hour"]) {
    const cols = db.sqlite.prepare(`PRAGMA table_info(${tbl})`).all() as { name: string }[];
    if (cols.length > 0 && !cols.some((c) => c.name === "category")) {
      db.sqlite.exec(`DROP TABLE ${tbl}`);
    }
  }
  db.sqlite.exec(SOCKS_DDL);
}

/** Convenience: open read-write + ensure schema in one call (collector). */
export function openAndMigrateSocks(dbPath: string): SocksDb {
  const db = openSocksDb(dbPath);
  ensureSocksSchema(db);
  return db;
}
