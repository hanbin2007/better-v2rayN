/**
 * Server lifecycle: open the DB, build the Fastify app, bind the configured
 * host, and wire graceful shutdown. Defaults to 127.0.0.1 (loopback only); set
 * SERVER_HOST=0.0.0.0 to expose the dashboard on the LAN. There is NO auth, so
 * only bind a non-loopback interface on a network you trust.
 */

import {
  loadConfig,
  openAndMigrate,
  openLsDbReadonly,
  openSocksDbReadonly,
  seedSettingsIfEmpty,
  settingsFromConfig,
  createLogger,
  type Db,
  type Config,
  type Logger,
  type LsDb,
  type SocksDb,
} from "@bv/core";
import { buildApp } from "./app.js";
import type { FastifyInstance } from "fastify";

/** Default bind host/port. SERVER_HOST (config.serverHost) overrides the host. */
export const HOST = "127.0.0.1";
export const PORT = 8787;

/** Resolve the built frontend directory (web/build at the repo root). */
function defaultDistDir(): string {
  // server.ts lives at packages/server/src/. The forked Cloudreve frontend's
  // Vite config emits to <repo>/web/build (outDir: "build"). Resolve relative
  // to this module so it is location-stable.
  const here = new URL("../../../web/build", import.meta.url);
  return here.pathname;
}

export interface StartOptions {
  /** Override the resolved config (mainly for tests). */
  config?: Config;
  /** Override the DB handle (mainly for tests; if given it is not closed). */
  db?: Db;
  /**
   * Override the read-only Little Snitch DB handle (mainly for tests; if given
   * it is not closed). When omitted, the server opens it read-only from
   * `config.lsDbPath` (null when the file is absent => Clash-only degradation).
   */
  lsDb?: LsDb | null;
  /**
   * Override the read-only SOCKS-proxied per-app DB handle (mainly for tests; if
   * given it is not closed). When omitted, the server opens it read-only from
   * `config.socksDbPath` (null when the file is absent => proxied attribution
   * falls back to Clash chain=proxy only).
   */
  socksDb?: SocksDb | null;
  /** Override the static dist directory; defaults to <repo>/web/dist. */
  distDir?: string;
  /** Override the bind port (defaults to 8787). */
  port?: number;
  /** Override the bind host (defaults to config.serverHost, i.e. 127.0.0.1). */
  host?: string;
  /** Inject a logger. */
  logger?: Logger;
}

/** A running server instance plus a stop() that releases all resources. */
export interface RunningServer {
  app: FastifyInstance;
  host: string;
  port: number;
  stop(): Promise<void>;
}

/**
 * Start the HTTP server. Opens the database (unless one is injected), seeds
 * default settings, builds the app, and listens on 127.0.0.1.
 */
export async function start(opts: StartOptions = {}): Promise<RunningServer> {
  const logger = opts.logger ?? createLogger("server");
  const config = opts.config ?? (await loadConfig());

  // Open (or reuse) the database. Only close a DB we opened ourselves.
  const ownsDb = !opts.db;
  const db = opts.db ?? openAndMigrate(config.dbPath);
  if (ownsDb) {
    seedSettingsIfEmpty(db, settingsFromConfig(config));
  }

  // Open the Little Snitch store READ-ONLY for the merge routes. Returns null
  // when the file is absent (collector not installed / not yet run) — the
  // /api/total/* routes then degrade to Clash-only. Only close what we opened.
  const ownsLsDb = opts.lsDb === undefined;
  const lsDb = ownsLsDb ? openLsDbReadonly(config.lsDbPath) : opts.lsDb ?? null;
  if (ownsLsDb) {
    logger.info(
      { lsDbPath: config.lsDbPath, lsDbPresent: lsDb !== null },
      lsDb !== null
        ? "opened Little Snitch store read-only"
        : "Little Snitch store absent; /api/total/* degrades to Clash-only",
    );
  }

  // Open the SOCKS-proxied per-app store READ-ONLY for the merge routes. Returns
  // null when the file is absent (collector not installed / not yet run) — the
  // /api/total/apps proxied attribution then falls back to Clash chain=proxy
  // only. Only close what we opened.
  const ownsSocksDb = opts.socksDb === undefined;
  const socksDb = ownsSocksDb ? openSocksDbReadonly(config.socksDbPath) : opts.socksDb ?? null;
  if (ownsSocksDb) {
    logger.info(
      { socksDbPath: config.socksDbPath, socksDbPresent: socksDb !== null },
      socksDb !== null
        ? "opened SOCKS-proxied store read-only"
        : "SOCKS-proxied store absent; /api/total/apps proxied attribution uses Clash chain=proxy only",
    );
  }

  const distDir = opts.distDir ?? defaultDistDir();
  const port = opts.port ?? PORT;
  const host = opts.host ?? config.serverHost ?? HOST;

  const app = await buildApp({ db, lsDb, socksDb, config, distDir, logger });

  try {
    await app.listen({ host, port });
  } catch (err) {
    logger.error({ err, host, port }, "failed to bind server");
    if (ownsDb) db.close();
    if (ownsLsDb && lsDb) lsDb.close();
    if (ownsSocksDb && socksDb) socksDb.close();
    throw err;
  }

  logger.info(
    { host, port, dbPath: config.dbPath },
    host === "127.0.0.1" || host === "localhost"
      ? "server listening (loopback only)"
      : "server listening (exposed on " + host + " — no auth)",
  );

  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    try {
      await app.close();
    } finally {
      if (ownsDb) db.close();
      if (ownsLsDb && lsDb) lsDb.close();
      if (ownsSocksDb && socksDb) socksDb.close();
    }
    logger.info("server stopped");
  };

  return { app, host, port, stop };
}

/**
 * Install SIGINT/SIGTERM handlers that gracefully stop the given server, then
 * exit. Intended for the standalone entrypoint (index.ts).
 */
export function installSignalHandlers(server: RunningServer, logger: Logger): void {
  let shuttingDown = false;
  const handle = (signal: NodeJS.Signals): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "received shutdown signal");
    server
      .stop()
      .then(() => process.exit(0))
      .catch((err) => {
        logger.error({ err }, "error during shutdown");
        process.exit(1);
      });
  };
  process.on("SIGINT", handle);
  process.on("SIGTERM", handle);
}
