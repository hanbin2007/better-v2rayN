/**
 * @bv/collector entrypoint.
 *
 * Loads configuration, opens the SQLite database, seeds default settings, and
 * runs the polling daemon until a termination signal is received. On SIGINT /
 * SIGTERM it stops the loop, closes the DB, and exits 0.
 */

import {
  loadConfig,
  openDb,
  ensureSchema,
  seedSettingsIfEmpty,
  settingsFromConfig,
  createLogger,
  type Db,
  type Logger,
} from "@bv/core";
import { CollectorDaemon } from "./daemon.js";

async function main(): Promise<void> {
  const log: Logger = createLogger("collector");

  const cfg = await loadConfig();

  const db: Db = openDb(cfg.dbPath);
  ensureSchema(db);
  // Bootstrap user-editable settings from config on first run only.
  seedSettingsIfEmpty(db, settingsFromConfig(cfg));

  log.info({ dbPath: cfg.dbPath }, "database ready");

  const daemon = new CollectorDaemon({ cfg, db, logger: log });

  installShutdownHandlers(daemon, db, log);

  daemon.start();
}

/**
 * Wire SIGINT/SIGTERM (and uncaught failures) to a single, idempotent graceful
 * shutdown that stops the daemon, closes the DB, and exits 0.
 */
function installShutdownHandlers(
  daemon: CollectorDaemon,
  db: Db,
  log: Logger,
): void {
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
  // Failure before the daemon starts (e.g. bad config) — fail fast and loud.
  // Use the root logger via a fresh child since `log` may not exist yet.
  createLogger("collector").fatal(
    { err: err instanceof Error ? { message: err.message, stack: err.stack } : String(err) },
    "fatal: collector failed to start",
  );
  process.exit(1);
});
