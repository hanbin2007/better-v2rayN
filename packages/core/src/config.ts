/**
 * Environment-driven configuration loading and validation.
 *
 * dotenv is optional: if a `.env` file is present and `dotenv` is installed it
 * is loaded, but the package does not depend on it. Validation is performed
 * with zod so callers receive a fully-typed, sane Config or a descriptive
 * error.
 */

import { z } from "zod";

/** A single proxy VPS endpoint (the xray->VPS tunnel target). */
export interface ProxyEndpointConfig {
  ip: string;
  port: number;
}

/** Fully-resolved, validated runtime configuration. */
export interface Config {
  clashEndpoint: string;
  pollIntervalMs: number;
  dbPath: string;
  retentionMinuteDays: number;
  retentionHourDays: number;
  excludeProcesses: string[];

  // --- Server bind --------------------------------------------------------
  /**
   * Host interface the HTTP server binds. Defaults to `127.0.0.1` (loopback
   * only). Set to `0.0.0.0` to expose the dashboard to the LAN — note there is
   * NO authentication, so anyone who can reach the host:port sees everything.
   */
  serverHost: string;

  // --- Little Snitch "全部流量" additions ---------------------------------
  /** Master switch for the Little Snitch collector/merge feature. */
  lsEnabled: boolean;
  /** Absolute path to the Little Snitch CLI binary. */
  lsCliPath: string;
  /** Path to the SEPARATE Little Snitch sqlite store. */
  lsDbPath: string;
  /**
   * Proxy VPS endpoints. Empty => auto-detect at runtime via
   * `pickProxyEndpoints` (the no-hostname (ip,port) both cores hit heavily).
   */
  proxyEndpoints: ProxyEndpointConfig[];
  /** Days of history to backfill on first install via `log-traffic -b`. */
  lsBackfillDays: number;
  /** Retention for ls_traffic_minute rows, in days. */
  lsRetentionMinuteDays: number;
  /** Retention for ls_traffic_hour rows, in days. */
  lsRetentionHourDays: number;

  // --- SOCKS-proxied per-app attribution additions -----------------------
  /** Master switch for the nettop SOCKS collector/merge feature. */
  socksEnabled: boolean;
  /** Path to the SEPARATE SOCKS-proxied per-app sqlite store. */
  socksDbPath: string;
  /** Poll interval for the nettop SOCKS collector, in milliseconds. */
  socksPollIntervalMs: number;
  /** Path to the `nettop` binary. */
  socksNettopPath: string;
  /** Retention for socks_app_minute rows, in days. */
  socksRetentionMinuteDays: number;
  /** Retention for socks_app_hour rows, in days. */
  socksRetentionHourDays: number;
}

/** Parse a comma-separated env list into a trimmed, non-empty string array. */
function parseCsv(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Parse the PROXY_ENDPOINTS env var into typed (ip, port) pairs. Accepts a
 * comma-separated list of `ip:port` items; IPv6 literals may be bracketed
 * (`[2001:db8::1]:443`). Items missing a valid numeric port are dropped. An
 * empty/undefined value yields an empty array (=> auto-detect at runtime).
 */
export function parseProxyEndpoints(value: string | undefined): ProxyEndpointConfig[] {
  if (!value) return [];
  const out: ProxyEndpointConfig[] = [];
  for (const raw of value.split(",")) {
    const item = raw.trim();
    if (!item) continue;

    let ip: string;
    let portStr: string;
    if (item.startsWith("[")) {
      // Bracketed IPv6: [addr]:port
      const close = item.indexOf("]");
      if (close < 0) continue;
      ip = item.slice(1, close);
      const rest = item.slice(close + 1);
      if (!rest.startsWith(":")) continue;
      portStr = rest.slice(1);
    } else {
      // ip:port — split on the LAST colon so bare IPv6 (no port) is rejected
      // and IPv4 / hostname work normally.
      const idx = item.lastIndexOf(":");
      if (idx < 0) continue;
      ip = item.slice(0, idx);
      portStr = item.slice(idx + 1);
    }

    const port = Number(portStr);
    if (!ip || !Number.isInteger(port) || port <= 0 || port > 65535) continue;
    out.push({ ip, port });
  }
  return out;
}

/**
 * Coerce a string into a positive integer; rejects NaN, negatives and zero
 * where a meaningful count/interval is required.
 */
const positiveIntFromEnv = z
  .string()
  .transform((s) => Number(s))
  .pipe(z.number().int().positive());

const nonNegativeIntFromEnv = z
  .string()
  .transform((s) => Number(s))
  .pipe(z.number().int().nonnegative());

/** Coerce a string env var ("1"/"true"/"yes"/"on") into a boolean. */
const boolFromEnv = z
  .string()
  .transform((s) => {
    const v = s.trim().toLowerCase();
    return v === "1" || v === "true" || v === "yes" || v === "on";
  })
  .pipe(z.boolean());

/** Default Little Snitch CLI path (verified on this machine). */
export const DEFAULT_LS_CLI_PATH =
  "/Applications/Little Snitch.app/Contents/Components/littlesnitch";

const ConfigEnvSchema = z.object({
  CLASH_ENDPOINT: z.string().url(),
  POLL_INTERVAL_MS: positiveIntFromEnv,
  DB_PATH: z.string().min(1),
  RETENTION_MINUTE_DAYS: positiveIntFromEnv,
  RETENTION_HOUR_DAYS: positiveIntFromEnv,
  // EXCLUDE_PROCESSES may legitimately be empty.
  EXCLUDE_PROCESSES: z.string().optional(),

  // Server bind interface (127.0.0.1 loopback by default; 0.0.0.0 for LAN).
  SERVER_HOST: z.string().min(1),

  // Little Snitch feature.
  LS_ENABLED: boolFromEnv,
  LS_CLI_PATH: z.string().min(1),
  LS_DB_PATH: z.string().min(1),
  // PROXY_ENDPOINTS may legitimately be empty (=> auto-detect).
  PROXY_ENDPOINTS: z.string().optional(),
  LS_BACKFILL_DAYS: nonNegativeIntFromEnv,
  LS_RETENTION_MINUTE_DAYS: positiveIntFromEnv,
  LS_RETENTION_HOUR_DAYS: positiveIntFromEnv,

  // SOCKS-proxied per-app feature.
  SOCKS_ENABLED: boolFromEnv,
  SOCKS_DB_PATH: z.string().min(1),
  SOCKS_POLL_INTERVAL_MS: positiveIntFromEnv,
  SOCKS_NETTOP_PATH: z.string().min(1),
  SOCKS_RETENTION_MINUTE_DAYS: positiveIntFromEnv,
  SOCKS_RETENTION_HOUR_DAYS: positiveIntFromEnv,
});

/** The defaults applied before validation when an env var is unset. */
const ENV_DEFAULTS: Record<string, string> = {
  CLASH_ENDPOINT: "http://127.0.0.1:10814",
  POLL_INTERVAL_MS: "1000",
  RETENTION_MINUTE_DAYS: "14",
  RETENTION_HOUR_DAYS: "365",
  EXCLUDE_PROCESSES: "xray,sing-box",

  SERVER_HOST: "127.0.0.1",

  LS_ENABLED: "false",
  LS_CLI_PATH: DEFAULT_LS_CLI_PATH,
  LS_DB_PATH: "data/ls_traffic.db",
  PROXY_ENDPOINTS: "",
  LS_BACKFILL_DAYS: "7",
  LS_RETENTION_MINUTE_DAYS: "14",
  LS_RETENTION_HOUR_DAYS: "365",

  SOCKS_ENABLED: "false",
  SOCKS_DB_PATH: "data/socks_traffic.db",
  SOCKS_POLL_INTERVAL_MS: "2000",
  SOCKS_NETTOP_PATH: "nettop",
  SOCKS_RETENTION_MINUTE_DAYS: "14",
  SOCKS_RETENTION_HOUR_DAYS: "365",
};

/**
 * Best-effort dotenv loading. Never throws; if dotenv is not installed or no
 * `.env` exists, environment variables are used as-is.
 */
async function tryLoadDotenv(): Promise<void> {
  try {
    // Dynamic import via a non-literal specifier so TypeScript does not try to
    // resolve the (optional, possibly-absent) "dotenv" module at build time.
    const specifier = "dotenv";
    const mod = (await import(specifier)) as {
      config?: () => void;
      default?: { config?: () => void };
    };
    const cfg = mod.config ?? mod.default?.config;
    if (typeof cfg === "function") cfg();
  } catch {
    // dotenv not installed — fine.
  }
}

/**
 * Validate a raw env-like record into a typed Config. Pure & synchronous so it
 * is trivially testable. Throws a zod error (with a readable message) on
 * invalid input.
 */
export function loadConfigFromEnv(env: NodeJS.ProcessEnv): Config {
  const merged: Record<string, string | undefined> = { ...ENV_DEFAULTS, ...filterUndefined(env) };

  // DB_PATH has no universal default (it is host-specific) — require it.
  if (!merged.DB_PATH) {
    throw new Error(
      "DB_PATH is required (set it in the environment or a .env file). " +
        "Example: DB_PATH=/path/to/data/traffic.db",
    );
  }

  const parsed = ConfigEnvSchema.parse(merged);

  return {
    clashEndpoint: parsed.CLASH_ENDPOINT,
    pollIntervalMs: parsed.POLL_INTERVAL_MS,
    dbPath: parsed.DB_PATH,
    retentionMinuteDays: parsed.RETENTION_MINUTE_DAYS,
    retentionHourDays: parsed.RETENTION_HOUR_DAYS,
    excludeProcesses: parseCsv(parsed.EXCLUDE_PROCESSES),

    serverHost: parsed.SERVER_HOST,

    lsEnabled: parsed.LS_ENABLED,
    lsCliPath: parsed.LS_CLI_PATH,
    lsDbPath: parsed.LS_DB_PATH,
    proxyEndpoints: parseProxyEndpoints(parsed.PROXY_ENDPOINTS),
    lsBackfillDays: parsed.LS_BACKFILL_DAYS,
    lsRetentionMinuteDays: parsed.LS_RETENTION_MINUTE_DAYS,
    lsRetentionHourDays: parsed.LS_RETENTION_HOUR_DAYS,

    socksEnabled: parsed.SOCKS_ENABLED,
    socksDbPath: parsed.SOCKS_DB_PATH,
    socksPollIntervalMs: parsed.SOCKS_POLL_INTERVAL_MS,
    socksNettopPath: parsed.SOCKS_NETTOP_PATH,
    socksRetentionMinuteDays: parsed.SOCKS_RETENTION_MINUTE_DAYS,
    socksRetentionHourDays: parsed.SOCKS_RETENTION_HOUR_DAYS,
  };
}

/** Drop keys whose value is undefined so spreading does not overwrite defaults. */
function filterUndefined(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

/**
 * Asynchronously load config: attempt dotenv, then validate `process.env`.
 * This is the convenient entrypoint for application code.
 */
export async function loadConfig(): Promise<Config> {
  await tryLoadDotenv();
  return loadConfigFromEnv(process.env);
}
