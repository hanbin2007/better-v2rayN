/**
 * @bv/socks-collector entrypoint.
 *
 * Loads configuration, opens the SEPARATE SOCKS-proxied per-app SQLite store
 * read-write (creating + migrating it), and runs the fixed-interval `nettop`
 * poll daemon until a termination signal is received. On SIGINT / SIGTERM it
 * stops the loop (killing any in-flight nettop child), closes the DB, and exits.
 *
 * This process attributes the bytes apps push through the local SOCKS inbound
 * (127.0.0.1:10808) back to the owning application, so the server can show
 * proxied-by-app totals alongside the Clash and Little Snitch views. The
 * (user-run) server opens the same DB read-only.
 *
 * Mirrors packages/ls-collector/src/index.ts.
 */

import {
  loadConfig,
  openAndMigrateSocks,
  createLogger,
  type SocksDb,
  type Logger,
} from "@bv/core";
import { SocksCollectorDaemon } from "./daemon.js";

async function main(): Promise<void> {
  const log: Logger = createLogger("socks-collector");

  const cfg = await loadConfig();

  if (!cfg.socksEnabled) {
    // The feature is off by default. Exit cleanly rather than spinning so the
    // supervising launcher does not flap; an operator opts in via SOCKS_ENABLED=true.
    log.warn(
      { socksEnabled: cfg.socksEnabled },
      "SOCKS collector is disabled (set SOCKS_ENABLED=true to enable); exiting",
    );
    return;
  }

  const db: SocksDb = openAndMigrateSocks(cfg.socksDbPath);

  log.info({ socksDbPath: cfg.socksDbPath }, "socks database ready");

  const daemon = new SocksCollectorDaemon({ cfg, db, logger: log });

  installShutdownHandlers(daemon, db, log);

  daemon.start();
}

/**
 * Wire SIGINT/SIGTERM (and uncaught failures) to a single, idempotent graceful
 * shutdown that stops the daemon, closes the DB, and exits 0.
 */
function installShutdownHandlers(daemon: SocksCollectorDaemon, db: SocksDb, log: Logger): void {
  let shuttingDown = false;

  const shutdown = (signal: string, code = 0): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info({ signal }, "shutting down");

    daemon
      .stop()
      .catch((err) => {
        log.error({ err: String(err) }, "error while stopping daemon");
      })
      .finally(() => {
        try {
          db.close();
        } catch (err) {
          log.error({ err: String(err) }, "error while closing database");
        }
        log.info("shutdown complete");
        process.exit(code);
      });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  // Last-resort safety net: log and shut down cleanly rather than leaving the
  // DB handle dangling. The daemon loop itself never rejects, so these are for
  // truly unexpected, process-level faults.
  process.on("uncaughtException", (err) => {
    log.fatal({ err: String(err) }, "uncaught exception");
    shutdown("uncaughtException", 1);
  });
  process.on("unhandledRejection", (reason) => {
    log.fatal({ reason: String(reason) }, "unhandled rejection");
    shutdown("unhandledRejection", 1);
  });
}

main().catch((err) => {
  createLogger("socks-collector").fatal(
    { err: err instanceof Error ? { message: err.message, stack: err.stack } : String(err) },
    "fatal: socks-collector failed to start",
  );
  process.exit(1);
});
