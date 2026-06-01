/**
 * Little Snitch database connection + schema bootstrap (separate `ls_traffic.db`).
 *
 * Mirrors db/client.ts but for the LS store. Two open modes:
 *  - {@link openLsDb}        : read-write (WAL), used by the root collector daemon.
 *  - {@link openLsDbReadonly}: read-only, used by the (user-run) server. Opening
 *    read-only never creates the file and never writes WAL/SHM, so a server
 *    started before the daemon degrades gracefully (returns null).
 */

import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import * as lsSchema from "./lsSchema.js";

export type LsDrizzleDb = BetterSQLite3Database<typeof lsSchema>;

export interface LsDb {
  /** The drizzle ORM instance (typed against the LS schema). */
  orm: LsDrizzleDb;
  /** The underlying better-sqlite3 handle for raw SQL. */
  sqlite: Database.Database;
  /** Whether this handle was opened read-only. */
  readonly: boolean;
  /** Close the connection. */
  close(): void;
}

/** DDL applied by ensureLsSchema(). Idempotent (IF NOT EXISTS). */
const LS_DDL = `
CREATE TABLE IF NOT EXISTS ls_traffic_minute (
  ts_min     INTEGER NOT NULL,
  app        TEXT    NOT NULL,
  dest       TEXT    NOT NULL,
  category   TEXT    NOT NULL,
  dir        TEXT    NOT NULL,
  bytes_down INTEGER NOT NULL DEFAULT 0,
  bytes_up   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ts_min, app, dest, category, dir)
);

CREATE INDEX IF NOT EXISTS idx_ls_traffic_minute_ts ON ls_traffic_minute (ts_min);
CREATE INDEX IF NOT EXISTS idx_ls_traffic_minute_app ON ls_traffic_minute (app, ts_min);
CREATE INDEX IF NOT EXISTS idx_ls_traffic_minute_cat ON ls_traffic_minute (category, ts_min);

CREATE TABLE IF NOT EXISTS ls_traffic_hour (
  ts_hour    INTEGER NOT NULL,
  app        TEXT    NOT NULL,
  dest       TEXT    NOT NULL,
  category   TEXT    NOT NULL,
  dir        TEXT    NOT NULL,
  bytes_down INTEGER NOT NULL DEFAULT 0,
  bytes_up   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ts_hour, app, dest, category, dir)
);

CREATE INDEX IF NOT EXISTS idx_ls_traffic_hour_ts ON ls_traffic_hour (ts_hour);
CREATE INDEX IF NOT EXISTS idx_ls_traffic_hour_app ON ls_traffic_hour (app, ts_hour);
CREATE INDEX IF NOT EXISTS idx_ls_traffic_hour_cat ON ls_traffic_hour (category, ts_hour);

CREATE TABLE IF NOT EXISTS ls_collector_state (
  id            INTEGER PRIMARY KEY,
  last_ts       INTEGER,
  last_poll_ts  INTEGER,
  stream_alive  INTEGER NOT NULL DEFAULT 0,
  backfill_done INTEGER NOT NULL DEFAULT 0
);
`;

/**
 * Open the LS database read-write, enabling WAL and sane pragmas. Creates the
 * parent directory if missing so a fresh path "just works". Used by the root
 * collector daemon (the only writer).
 */
export function openLsDb(dbPath: string): LsDb {
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(dbPath), { recursive: true });
  }

  const sqlite = new Database(dbPath);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("synchronous = NORMAL");
  sqlite.pragma("foreign_keys = ON");

  const orm = drizzle(sqlite, { schema: lsSchema });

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
 * Open the LS database READ-ONLY for the server. Returns null when the file
 * does not exist yet (LS collector not installed / not yet run) so the caller
 * can degrade to Clash-only. Never creates the file. `fileMustExist` plus the
 * `readonly` flag guarantee no write/WAL side effects under a different uid.
 *
 * (`:memory:` is always writable; we special-case it for tests by delegating to
 * a writable in-memory handle flagged readonly=false-but-isolated is avoided —
 * tests should use openLsDb for in-memory.)
 */
export function openLsDbReadonly(dbPath: string): LsDb | null {
  if (dbPath !== ":memory:" && !existsSync(dbPath)) return null;

  let sqlite: Database.Database;
  try {
    sqlite = new Database(dbPath, { readonly: true, fileMustExist: dbPath !== ":memory:" });
  } catch {
    return null;
  }

  const orm = drizzle(sqlite, { schema: lsSchema });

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
 * Create all LS tables/indexes if they do not yet exist. Safe to call on every
 * collector startup. Must NOT be called on a read-only handle.
 */
export function ensureLsSchema(db: LsDb): void {
  if (db.readonly) {
    throw new Error("ensureLsSchema: refusing to run DDL on a read-only LS database handle");
  }
  db.sqlite.exec(LS_DDL);
}

/** Convenience: open read-write + ensure schema in one call (collector). */
export function openAndMigrateLs(dbPath: string): LsDb {
  const db = openLsDb(dbPath);
  ensureLsSchema(db);
  return db;
}
