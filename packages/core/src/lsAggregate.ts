/**
 * Pure classification + folding of Little Snitch `log-traffic` rows into minute
 * buckets — no DB, no I/O, no clock access (timestamps are passed in or derived
 * from the row's own date). Deterministic and unit-tested against a real
 * captured sample (test-fixtures/ls_sample.csv).
 *
 * See docs/superpowers/specs/2026-05-30-littlesnitch-all-traffic-design.md §3.1.
 *
 * Pipeline:
 *   LsLogRow[]  ─ classifyLsRow ─▶ {category|drop}  ─ foldLsBuckets ─▶ LsMinuteBucket[]
 *
 * The single most important rule (§2): drop every sing-box row (the TUN mirror,
 * `connectingExecutable` under .../v2rayN/bin/sing_box/, usually uid 0) BEFORE
 * accounting — verified to lose 0 bytes because every sing-box (ip,port) has a
 * non-mirror counterpart.
 */

import { classifyDestType, isCoreProcess, normalizeAppName } from "./aggregate.js";
import { lsDateToMs, type LsLogRow } from "./lsLog.js";

const MINUTE_MS = 60_000;

/** Path marker identifying the sing-box TUN mirror (case-insensitive). */
const SING_BOX_MARKER = "/v2rayn/bin/sing_box/";

/** Path marker identifying the xray core (case-insensitive). */
const XRAY_MARKER = "/v2rayn/bin/xray/";

// ---------------------------------------------------------------------------
// Categories (spec §3.1)
// ---------------------------------------------------------------------------

/**
 * Row category after dedup. Mirrors the spec table:
 *  - proxy_egress : xray -> VPS (the real bytes leaving via the proxy; summed)
 *  - core_direct  : xray -> any other public dest (xray direct egress; summed)
 *  - local        : non-core app -> private/loopback/multicast/linklocal, out
 *  - inbound      : non-core, direction in
 *  - app_public   : non-core -> public, out (NOT summed; bypass cross-check only)
 */
export type LsCategory =
  | "proxy_egress"
  | "core_direct"
  | "local"
  | "inbound"
  | "app_public";

/** A single (ip,port) endpoint identifying the proxy VPS. */
export interface ProxyEndpoint {
  ip: string;
  port: number;
}

/** Options controlling classification. */
export interface ClassifyLsOptions {
  /**
   * Known proxy VPS endpoints. A row whose (ipAddress, port) matches one of
   * these AND whose process is xray is `proxy_egress`; an xray row to any other
   * dest is `core_direct`. Empty => no endpoint known (everything xray becomes
   * core_direct), so callers usually auto-detect via {@link pickProxyEndpoints}.
   */
  proxyEndpoints: readonly ProxyEndpoint[];
  /**
   * Process basenames treated as proxy cores for the generic core test (e.g.
   * ["xray", "sing-box"]). Reuses the existing {@link isCoreProcess} concept.
   */
  excludeProcesses: readonly string[];
}

/** The result of classifying one row: either a real category or a drop marker. */
export type LsRowClass =
  | { drop: true; reason: "sing-box-mirror" | "zero-bytes" }
  | {
      drop: false;
      category: LsCategory;
      /** Normalized app name (the friendly owner; "xray" for core rows). */
      app: string;
      /** Destination key: hostname when present, else the IP literal. */
      dest: string;
      /** Direction carried through to the bucket. */
      dir: "in" | "out";
      bytesDown: number;
      bytesUp: number;
    };

// ---------------------------------------------------------------------------
// Process detection
// ---------------------------------------------------------------------------

/** True when the row's connecting executable is the sing-box TUN mirror. */
export function isSingBoxRow(row: Pick<LsLogRow, "connectingExecutable">): boolean {
  return row.connectingExecutable.replace(/\\/g, "/").toLowerCase().includes(SING_BOX_MARKER);
}

/** True when the row's connecting executable is the xray core. */
export function isXrayRow(row: Pick<LsLogRow, "connectingExecutable">): boolean {
  return row.connectingExecutable.replace(/\\/g, "/").toLowerCase().includes(XRAY_MARKER);
}

/** Does (ip, port) match any configured proxy endpoint? */
export function isProxyEndpoint(
  ip: string,
  port: number,
  endpoints: readonly ProxyEndpoint[],
): boolean {
  for (const e of endpoints) {
    if (e.ip === ip && e.port === port) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// classifyLsRow
// ---------------------------------------------------------------------------

/**
 * Classify a single Little Snitch row per spec §3.1.
 *
 * Order of decisions:
 *  1. sing-box mirror  -> drop (dedup; 0 byte loss, verified).
 *  2. xray core        -> proxy_egress (dest is a configured VPS endpoint) else core_direct.
 *  3. non-core, dir in -> inbound.
 *  4. non-core, dir out, local dest (private/loopback/multicast/linklocal) -> local.
 *  5. non-core, dir out, public dest -> app_public (bypass cross-check only).
 *
 * `dest` prefers the sniffed hostname, falling back to the IP literal. The
 * `excludeProcesses` core test catches any other v2rayN/bin core too, which is
 * folded into `core_direct` (it behaves like xray direct egress).
 */
export function classifyLsRow(row: LsLogRow, opts: ClassifyLsOptions): LsRowClass {
  // 1. Drop the sing-box TUN mirror first (dedup).
  if (isSingBoxRow(row)) {
    return { drop: true, reason: "sing-box-mirror" };
  }

  const bytesDown = row.byteCountIn;
  const bytesUp = row.byteCountOut;

  // Keep zero-byte rows out of the buckets (sparse table), but only AFTER the
  // sing-box drop so the drop reason is unambiguous for callers.
  if (bytesDown <= 0 && bytesUp <= 0) {
    return { drop: true, reason: "zero-bytes" };
  }

  const dest = row.remoteHostname.length > 0 ? row.remoteHostname : row.ipAddress || "unknown";
  const dir = row.direction;

  // 2. Core processes (xray + anything under v2rayN/bin via excludeProcesses).
  const isXray = isXrayRow(row);
  const isCore = isXray || isCoreProcess(row.connectingExecutable, [...opts.excludeProcesses]);
  if (isCore) {
    const category: LsCategory = isProxyEndpoint(row.ipAddress, row.port, opts.proxyEndpoints)
      ? "proxy_egress"
      : "core_direct";
    return {
      drop: false,
      category,
      app: "xray",
      dest,
      dir,
      bytesDown,
      bytesUp,
    };
  }

  const app = normalizeAppName(row.connectingExecutable);

  // 3. Inbound: someone connected to us.
  if (dir === "in") {
    return { drop: false, category: "inbound", app, dest, dir, bytesDown, bytesUp };
  }

  // 4 / 5. Outbound non-core: local network vs public.
  const destType = classifyDestType(row.ipAddress);
  const isLocal =
    destType === "private" ||
    destType === "loopback" ||
    destType === "multicast" ||
    destType === "linklocal";

  const category: LsCategory = isLocal ? "local" : "app_public";
  return { drop: false, category, app, dest, dir, bytesDown, bytesUp };
}

// ---------------------------------------------------------------------------
// foldLsBuckets
// ---------------------------------------------------------------------------

/** A folded minute bucket row, ready to be upserted into ls_traffic_minute. */
export interface LsMinuteBucket {
  /** Minute-aligned epoch milliseconds. */
  tsMin: number;
  /** Friendly app name ("xray" for core rows). */
  app: string;
  /** Destination key (hostname or IP). */
  dest: string;
  /** Row category. */
  category: LsCategory;
  /** Direction ("out" | "in"). */
  dir: "in" | "out";
  bytesDown: number;
  bytesUp: number;
}

/** Align an epoch-ms timestamp down to its minute boundary. */
export function floorToMinute(tsMs: number): number {
  return Math.floor(tsMs / MINUTE_MS) * MINUTE_MS;
}

/** Options for {@link foldLsBuckets}. */
export interface FoldLsOptions extends ClassifyLsOptions {
  /**
   * When true, `app_public` rows are kept in the output (the collector stores
   * them for bypass cross-check). When false they are dropped here. Default
   * true — storing them is cheap and the server decides whether to sum them.
   */
  keepAppPublic?: boolean;
}

/**
 * Fold rows into minute buckets keyed by (tsMin, app, dest, category, dir),
 * summing down/up bytes. Each row's minute bucket comes from its OWN `date`
 * column (Little Snitch byteCount* values are per-interval increments, §6), so
 * `nowMs` is only a fallback for rows whose date is unparseable.
 *
 * Dropped rows (sing-box mirror, zero-byte) are skipped. `app_public` rows are
 * retained unless `keepAppPublic === false`.
 */
export function foldLsBuckets(
  rows: readonly LsLogRow[],
  nowMs: number,
  opts: FoldLsOptions,
): LsMinuteBucket[] {
  const keepAppPublic = opts.keepAppPublic ?? true;
  const fallbackMin = floorToMinute(nowMs);
  const acc = new Map<string, LsMinuteBucket>();

  for (const row of rows) {
    const cls = classifyLsRow(row, opts);
    if (cls.drop) continue;
    if (cls.category === "app_public" && !keepAppPublic) continue;

    const ms = lsDateToMs(row.date);
    const tsMin = Number.isFinite(ms) ? floorToMinute(ms) : fallbackMin;

    const key = `${tsMin} ${cls.app} ${cls.dest} ${cls.category} ${cls.dir}`;
    const existing = acc.get(key);
    if (existing) {
      existing.bytesDown += cls.bytesDown;
      existing.bytesUp += cls.bytesUp;
    } else {
      acc.set(key, {
        tsMin,
        app: cls.app,
        dest: cls.dest,
        category: cls.category,
        dir: cls.dir,
        bytesDown: cls.bytesDown,
        bytesUp: cls.bytesUp,
      });
    }
  }

  return [...acc.values()];
}

// ---------------------------------------------------------------------------
// pickProxyEndpoints (VPS auto-detection)
// ---------------------------------------------------------------------------

/** Tuning knobs for {@link pickProxyEndpoints}. */
export interface PickProxyOptions {
  /**
   * Minimum total bytes (xray + sing-box combined) an endpoint must carry to be
   * considered the proxy VPS. Guards against incidental shared connections.
   * Default 0 (rank-only).
   */
  minBytes?: number;
  /** Cap on the number of endpoints returned, by descending bytes. Default 4. */
  maxEndpoints?: number;
}

interface EndpointStat {
  ip: string;
  port: number;
  xrayBytes: number;
  singBoxBytes: number;
}

/**
 * Auto-detect the proxy VPS endpoint(s): the (ip, port) with NO hostname that
 * BOTH the xray core and the sing-box TUN mirror connect to heavily (§3.1).
 *
 * Rationale: the real proxy egress is the encrypted tunnel xray opens to the
 * VPS; sing-box mirrors that exact connection via TUN, so the VPS is uniquely
 * the empty-hostname public endpoint seen by both cores. App-to-public dests
 * carry a sniffed hostname (or are only seen by one process), so they are
 * excluded.
 *
 * Returns endpoints sorted by descending combined bytes. Public IPs only
 * (private/loopback never proxy egress).
 */
export function pickProxyEndpoints(
  rows: readonly LsLogRow[],
  opts: PickProxyOptions = {},
): ProxyEndpoint[] {
  const minBytes = opts.minBytes ?? 0;
  const maxEndpoints = opts.maxEndpoints ?? 4;

  const stats = new Map<string, EndpointStat>();

  for (const row of rows) {
    // Only empty-hostname public endpoints are candidates.
    if (row.remoteHostname.length > 0) continue;
    if (!row.ipAddress) continue;
    if (classifyDestType(row.ipAddress) !== "public") continue;

    const isXray = isXrayRow(row);
    const isSingBox = isSingBoxRow(row);
    if (!isXray && !isSingBox) continue;

    const bytes = row.byteCountIn + row.byteCountOut;
    const key = `${row.ipAddress} ${row.port}`;
    let stat = stats.get(key);
    if (!stat) {
      stat = { ip: row.ipAddress, port: row.port, xrayBytes: 0, singBoxBytes: 0 };
      stats.set(key, stat);
    }
    if (isXray) stat.xrayBytes += bytes;
    if (isSingBox) stat.singBoxBytes += bytes;
  }

  const candidates = [...stats.values()]
    // Must be connected by BOTH cores (the defining property of the VPS).
    .filter((s) => s.xrayBytes > 0 && s.singBoxBytes > 0)
    .filter((s) => s.xrayBytes + s.singBoxBytes >= minBytes)
    .sort((a, b) => b.xrayBytes + b.singBoxBytes - (a.xrayBytes + a.singBoxBytes));

  return candidates
    .slice(0, maxEndpoints)
    .map((s) => ({ ip: s.ip, port: s.port }));
}
