/**
 * @bv/ls-collector entrypoint.
 *
 * Loads configuration, opens the SEPARATE Little Snitch SQLite store read-write
 * (creating + migrating it), and runs the streaming/backfill daemon until a
 * termination signal is received. On SIGINT / SIGTERM it stops the loop (killing
 * the littlesnitch child), closes the DB, and exits 0.
 *
 * This process is intended to run as a root LaunchDaemon (the `littlesnitch
 * log-traffic` CLI requires root); the (user-run) server opens the same DB
 * read-only. See the design spec §4.1–§4.3.
 *
 * Mirrors packages/collector/src/index.ts.
 */

import {
  loadConfig,
  openLsDb,
  ensureLsSchema,
  createLogger,
  type LsDb,
  type Logger,
} from "@bv/core";
import { LsCollectorDaemon } from "./daemon.js";

async function main(): Promise<void> {
  const log: Logger = createLogger("ls-collector");

  const cfg = await loadConfig();

  if (!cfg.lsEnabled) {
    // The feature is off by default. Exit cleanly rather than spinning so the
    // LaunchDaemon does not flap; an operator opts in via LS_ENABLED=true.
    log.warn(
      { lsEnabled: cfg.lsEnabled },
      "LS collector is disabled (set LS_ENABLED=true to enable); exiting",
    );
    return;
  }

  const db: LsDb = openLsDb(cfg.lsDbPath);
  ensureLsSchema(db);

  log.info({ lsDbPath: cfg.lsDbPath }, "ls database ready");

  const daemon = new LsCollectorDaemon({ cfg, db, logger: log });

  installShutdownHandlers(daemon, db, log);

  daemon.start();
}

/**
 * Wire SIGINT/SIGTERM (and uncaught failures) to a single, idempotent graceful
 * shutdown that stops the daemon, closes the DB, and exits 0.
 */
function installShutdownHandlers(daemon: LsCollectorDaemon, db: LsDb, log: Logger): void {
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
  createLogger("ls-collector").fatal(
    { err: err instanceof Error ? { message: err.message, stack: err.stack } : String(err) },
    "fatal: ls-collector failed to start",
  );
  process.exit(1);
});
