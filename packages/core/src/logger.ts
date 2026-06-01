/**
 * Pino logger factory.
 *
 * Provides a single shared root logger and a helper to derive named child
 * loggers. Log level honours the LOG_LEVEL env var (default "info").
 */

import pino, { type Logger, type LoggerOptions } from "pino";

const DEFAULT_LEVEL = "info";

function baseOptions(): LoggerOptions {
  const level = process.env.LOG_LEVEL ?? DEFAULT_LEVEL;
  return {
    level,
    base: undefined, // omit pid/hostname for compact local logs
    timestamp: pino.stdTimeFunctions.isoTime,
  };
}

/** The application-wide root logger. */
export const rootLogger: Logger = pino(baseOptions());

/**
 * Create a named child logger. Use a stable name per subsystem
 * (e.g. "collector", "server", "db") so logs are filterable.
 */
export function createLogger(name: string): Logger {
  return rootLogger.child({ name });
}

export type { Logger };
