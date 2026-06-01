/**
 * Pure parsing / dedup / folding of macOS `nettop` output for SINGLE-SOURCE
 * per-app traffic accounting — no DB, no I/O, no clock access (timestamps are
 * passed in). Deterministic and unit-tested against real captured samples.
 *
 * Why nettop as the single source: every app writes to its OWN socket first;
 * the proxy/TUN routing happens underneath, at a lower layer. nettop counts at
 * the socket layer, so it sees an app's bytes regardless of where they finally
 * go — direct, SOCKS-loopback (:10808), TUN, or LAN. It is a superset of what
 * Little Snitch can see (LS is blind to loopback). So one consistent source
 * covers all paths and the per-app numbers reconcile (no cross-source fusion).
 *
 * Each app-side connection is classified by its REMOTE endpoint:
 *   - loopback :10808            -> "proxy"  (out to the internet via the proxy)
 *   - public IP                  -> "direct" (out to the internet directly / TUN)
 *   - private/linklocal/multicast-> "lan"
 *   - other loopback (IPC)       -> dropped  (local services, not network egress)
 *
 * Pipeline (mirrors aggregate.ts):
 *   nettop text ─ parseNettop ─▶ NettopConnSample[]
 *   prev snapshot ─┐
 *                  ├─ diffSocksConns ─▶ SocksConnDelta[] ─ foldSocksBuckets ─▶ SocksMinuteBucket[]
 *   current        ─┘  (resolveApp drops core owners + maps owner->app)
 *
 * parseNettop itself does NOT drop core owners (it records ownerName so the
 * caller can skip them via resolveApp).
 */

import { classifyDestType } from "./aggregate.js";

/** The local xray SOCKS inbound port apps connect to (loopback => proxy). */
export const SOCKS_PORT = 10808;

/** Bucket size for minute aggregation. */
const MINUTE_MS = 60_000;

/** Loopback host spellings accepted for the remote side of a socket. */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "localhost", "::1"]);

/** Per-connection traffic category, by destination. */
export type SocksCategory = "proxy" | "direct" | "lan";

/**
 * Classify a connection by its REMOTE endpoint. Returns null for connections
 * that are NOT network egress (loopback IPC to a non-proxy local service), which
 * the parser drops.
 */
export function classifyConn(remoteHost: string, remotePort: number): SocksCategory | null {
  const host = (remoteHost ?? "").trim();
  const isLoopback = LOOPBACK_HOSTS.has(host) || classifyDestType(host) === "loopback";
  if (isLoopback) return remotePort === SOCKS_PORT ? "proxy" : null;
  const t = classifyDestType(host);
  if (t === "public") return "direct";
  return "lan"; // private | linklocal | multicast
}

/**
 * One parsed app-side socket sample. `ownerName` is the (possibly
 * 15-char-truncated) process name from the nettop process header — used by
 * {@link isSocksCoreOwner} to drop xray / sing-box. Bytes are CUMULATIVE
 * counters (diffed downstream).
 */
export interface NettopConnSample {
  /** Owning process pid (from the process header row). */
  pid: number;
  /** Process name from the header (may be truncated to 15 chars by nettop). */
  ownerName: string;
  /** App-side local port (the connection identity within a pid + proto). */
  ephemeralPort: number;
  /** "tcp" | "udp" — part of the connection identity (avoids tcp/udp key clash). */
  proto: "tcp" | "udp";
  /** Traffic category by destination. */
  category: SocksCategory;
  /** Cumulative bytes received by the app (download). */
  bytesIn: number;
  /** Cumulative bytes sent by the app (upload). */
  bytesOut: number;
}

/** A per-connection byte delta after diffing two snapshots. */
export interface SocksConnDelta {
  pid: number;
  /** Resolved friendly app name (from resolveApp). */
  app: string;
  category: SocksCategory;
  /** Download delta over the interval (>= 0). */
  down: number;
  /** Upload delta over the interval (>= 0). */
  up: number;
}

/** A folded minute bucket, ready to be upserted into the per-app store. */
export interface SocksMinuteBucket {
  /** Minute-aligned epoch milliseconds. */
  tsMin: number;
  /** Friendly app name. */
  app: string;
  category: SocksCategory;
  bytesDown: number;
  bytesUp: number;
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

/** Matches a process-header row's col1: "name.pid" (e.g. "xray.94907"). */
const PROCESS_HEADER_RE = /^(.+)\.(\d+)$/;

/**
 * Matches a connection-row's col1, capturing proto, local port, remote host,
 * remote port. The remote host group is greedy up to the LAST ':' so IPv6
 * literals (e.g. "::1:10808") parse correctly.
 *
 * Examples:
 *   "tcp4 127.0.0.1:50148<->127.0.0.1:10808" -> ["tcp","50148","127.0.0.1","10808"]
 *   "tcp4 10.0.0.2:51000<->142.250.1.1:443"  -> ["tcp","51000","142.250.1.1","443"]
 *   "tcp4 127.0.0.1:10808<->*:*"             -> null (Listen-like, dropped)
 */
const CONN_RE = /^(tcp|udp)[46] \S+?:(\d+)<->(.+):(\d+)$/;

/** Coerce a string field to a finite non-negative integer, or null if invalid. */
function intOrNull(value: string | undefined): number | null {
  const trimmed = (value ?? "").trim();
  if (trimmed === "") return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

/** Is this the CSV header line ("time,...")? */
function isHeaderLine(line: string): boolean {
  return line.trimStart().toLowerCase().startsWith("time,");
}

/**
 * Parse raw `nettop` text into app-side connection samples, classified by
 * destination. A state machine: each PROCESS-HEADER row sets the current
 * (pid, ownerName); subsequent CONNECTION rows are attributed to it.
 *
 * Kept: connections whose remote classifies as proxy/direct/lan. Dropped: Listen
 * rows ('...<->*:*', fail CONN_RE), loopback IPC to non-proxy ports, and rows
 * with non-numeric byte fields. xray's :10808 mirror rows (local=:10808 =>
 * remote is the ephemeral, classifies as loopback IPC) are dropped here, and the
 * core owners are also dropped later via resolveApp in {@link diffSocksConns}.
 *
 * @param proto accepted for API symmetry; the row's own tcp4/udp4 prefix is the
 *              source of truth (so a single text blob parses correctly even if
 *              the hint is wrong).
 */
export function parseNettop(text: string, proto?: "tcp" | "udp"): NettopConnSample[] {
  void proto;
  const out: NettopConnSample[] = [];

  let currentPid: number | null = null;
  let currentOwner = "";

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (isHeaderLine(line)) continue;

    const fields = line.split(",");
    const col1 = (fields[1] ?? "").trim();
    if (!col1) continue;

    // 1. Process-header row? (Tested BEFORE the tcp/udp connection test.)
    if (!/^(?:tcp|udp)[46] /.test(col1)) {
      const hdr = col1.match(PROCESS_HEADER_RE);
      if (hdr) {
        currentOwner = hdr[1] ?? "";
        currentPid = Number(hdr[2]);
      }
      continue;
    }

    // 2. Connection row. Attribute to the current process header.
    const conn = col1.match(CONN_RE);
    if (!conn) continue; // Listen / wildcard rows fail the regex.

    const connProto = conn[1] === "udp" ? "udp" : "tcp";
    const ephemeralPort = intOrNull(conn[2]);
    const remoteHost = (conn[3] ?? "").trim();
    const remotePort = intOrNull(conn[4]);
    if (ephemeralPort === null || remotePort === null) continue;
    if (currentPid === null) continue;

    const category = classifyConn(remoteHost, remotePort);
    if (category === null) continue; // IPC / non-network loopback -> drop.

    const bytesIn = intOrNull(fields[4]);
    const bytesOut = intOrNull(fields[5]);
    if (bytesIn === null || bytesOut === null) continue;

    out.push({
      pid: currentPid,
      ownerName: currentOwner,
      ephemeralPort,
      proto: connProto,
      category,
      bytesIn,
      bytesOut,
    });
  }

  return out;
}

// ---------------------------------------------------------------------------
// Core-owner detection (the proxy relays are not "apps")
// ---------------------------------------------------------------------------

/** Strip an optional ".exe" suffix and lowercase a process-owner name. */
function normalizeOwner(name: string): string {
  return (name ?? "").trim().replace(/\.exe$/i, "").toLowerCase();
}

/**
 * True when the owner is a proxy core to exclude (xray / sing-box). The relays
 * carry the aggregate proxied traffic; counting them would double-count the
 * apps' own payload that already flows through them.
 */
export function isSocksCoreOwner(
  ownerName: string,
  excludeProcesses: readonly string[],
): boolean {
  const owner = normalizeOwner(ownerName);
  if (!owner) return false;
  for (const name of excludeProcesses) {
    if (normalizeOwner(name) === owner) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Snapshot map + diffing cumulative counters into per-poll deltas
// ---------------------------------------------------------------------------

/** Snapshot-map key: a connection's identity is (pid, proto, local port). */
function connKey(pid: number, proto: "tcp" | "udp", ephemeralPort: number): string {
  return `${pid}:${proto}:${ephemeralPort}`;
}

/**
 * Build the snapshot map that {@link diffSocksConns} consumes on the next poll.
 * When a key appears more than once in a snapshot the last sample wins.
 */
export function toSocksConnMap(
  samples: readonly NettopConnSample[],
): Map<string, NettopConnSample> {
  const map = new Map<string, NettopConnSample>();
  for (const s of samples) map.set(connKey(s.pid, s.proto, s.ephemeralPort), s);
  return map;
}

/**
 * Compute per-connection byte deltas between the previous snapshot and the
 * current samples.
 *
 * Rules (mirroring aggregate.ts diffConnections):
 *  - First sighting of a key: the full current cumulative value is the delta.
 *  - Normal case: delta = current - previous (>= 0).
 *  - Counter reset / port reuse (current < previous): clamp to current.
 *  - `resolveApp(sample)` maps owner -> friendly app name; returning '' DROPS the
 *    row (used to skip core owners). Each delta carries the sample's category.
 */
export function diffSocksConns(
  prev: ReadonlyMap<string, NettopConnSample>,
  current: readonly NettopConnSample[],
  resolveApp: (sample: NettopConnSample) => string,
): SocksConnDelta[] {
  const deltas: SocksConnDelta[] = [];

  for (const sample of current) {
    const app = resolveApp(sample);
    if (!app) continue; // '' -> drop (core owner).

    const previous = prev.get(connKey(sample.pid, sample.proto, sample.ephemeralPort));

    let down: number;
    let up: number;
    if (!previous) {
      down = sample.bytesIn;
      up = sample.bytesOut;
    } else {
      down = sample.bytesIn - previous.bytesIn;
      up = sample.bytesOut - previous.bytesOut;
      if (down < 0) down = sample.bytesIn;
      if (up < 0) up = sample.bytesOut;
    }

    deltas.push({ pid: sample.pid, app, category: sample.category, down, up });
  }

  return deltas;
}

// ---------------------------------------------------------------------------
// Folding deltas into minute buckets
// ---------------------------------------------------------------------------

/** Align an epoch-ms timestamp down to its minute boundary. */
export function floorToMinute(tsMs: number): number {
  return Math.floor(tsMs / MINUTE_MS) * MINUTE_MS;
}

/**
 * Fold per-connection deltas into minute buckets keyed by (tsMin, app, category),
 * summing down/up bytes. Zero-byte deltas are dropped to keep the table sparse.
 */
export function foldSocksBuckets(
  deltas: readonly SocksConnDelta[],
  tsMs: number,
): SocksMinuteBucket[] {
  const tsMin = floorToMinute(tsMs);
  const acc = new Map<string, SocksMinuteBucket>();

  for (const d of deltas) {
    if (d.down <= 0 && d.up <= 0) continue;

    const key = `${tsMin} ${d.app} ${d.category}`;
    const existing = acc.get(key);
    if (existing) {
      existing.bytesDown += d.down;
      existing.bytesUp += d.up;
    } else {
      acc.set(key, {
        tsMin,
        app: d.app,
        category: d.category,
        bytesDown: d.down,
        bytesUp: d.up,
      });
    }
  }

  return [...acc.values()];
}
