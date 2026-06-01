/**
 * Live cockpit computation for GET /api/live.
 *
 * The Clash API reports CUMULATIVE byte counters (per-connection download/upload
 * and the global downloadTotal/uploadTotal). To present bytes/sec we keep the
 * last snapshot in-memory and diff against it on each request:
 *
 *   overall down/up = delta(downloadTotal/uploadTotal) / elapsedSeconds
 *   per-conn down/up = delta(conn.download/upload)      / elapsedSeconds
 *
 * Core/proxy-core processes (xray, sing-box, anything under v2rayN/bin) are
 * excluded from connections[] — they mirror the user's own traffic and would
 * double-count. Per-connection country is resolved from the destination IP via
 * the core GeoIP reader (best-effort; null for domains / private IPs / no DB).
 *
 * The snapshot is module-level state owned by a single LiveTracker instance per
 * server; concurrent requests share it safely (Node is single-threaded for this
 * synchronous diff work, and the awaited fetch happens before the diff).
 */

import {
  getConnections,
  isCoreProcess,
  normalizeAppName,
  effectiveChain,
  destKey,
  isDomain,
  lookupCountry,
  type ClashConnection,
  type LiveConnection,
  type LiveResponse,
  type Settings,
} from "@bv/core";

/** Per-connection cumulative counters from the previous snapshot. */
interface ConnSample {
  download: number;
  upload: number;
}

/** A captured snapshot used to compute the next request's deltas. */
interface Snapshot {
  ts: number;
  downloadTotal: number;
  uploadTotal: number;
  perConn: Map<string, ConnSample>;
}

/** Min/max elapsed used when normalizing deltas to a per-second rate. */
const MIN_ELAPSED_MS = 250;
const MAX_ELAPSED_MS = 30_000;

export interface LiveTrackerOptions {
  /** Resolve current settings (clashEndpoint + excludeProcesses) per request. */
  getSettings: () => Settings;
  /** Override the clock (testing). */
  now?: () => number;
  /** Per-request Clash timeout. */
  timeoutMs?: number;
}

export class LiveTracker {
  private readonly getSettings: () => Settings;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private prev: Snapshot | null = null;

  constructor(opts: LiveTrackerOptions) {
    this.getSettings = opts.getSettings;
    this.now = opts.now ?? Date.now;
    this.timeoutMs = opts.timeoutMs ?? 4000;
  }

  /**
   * Fetch the current Clash snapshot, compute per-second rates against the
   * previously-stored snapshot, then store the new snapshot for next time.
   * On the very first call (no prior snapshot) rates are 0 — we have no baseline
   * to diff against, so reporting the cumulative totals as a "rate" would be
   * grossly wrong.
   */
  async compute(): Promise<LiveResponse> {
    const settings = this.getSettings();
    const snapshot = await getConnections(settings.clashEndpoint, {
      timeoutMs: this.timeoutMs,
    });
    const ts = this.now();

    const prev = this.prev;
    const elapsedMs = prev ? ts - prev.ts : 0;
    const elapsedSec = clampElapsedSec(elapsedMs);

    // Overall rate from the global cumulative totals.
    let down = 0;
    let up = 0;
    if (prev && elapsedSec > 0) {
      down = perSecond(snapshot.downloadTotal - prev.downloadTotal, elapsedSec);
      up = perSecond(snapshot.uploadTotal - prev.uploadTotal, elapsedSec);
    }

    const excludeProcesses = settings.excludeProcesses;
    const connections: LiveConnection[] = [];

    for (const conn of snapshot.connections) {
      const processPath = conn.metadata.processPath ?? "";
      // Drop the proxy core's own connections to avoid double counting.
      if (isCoreProcess(processPath, excludeProcesses)) continue;

      const id = conn.id;
      const sample = prev?.perConn.get(id);

      let cDown = 0;
      let cUp = 0;
      if (sample && elapsedSec > 0) {
        cDown = perSecond(conn.download - sample.download, elapsedSec);
        cUp = perSecond(conn.upload - sample.upload, elapsedSec);
      }

      const dest = destKey(conn);
      const { country, countryName } = lookupCountry(conn.metadata.destinationIP ?? "");

      connections.push({
        id,
        app: normalizeAppName(processPath),
        displayName: normalizeAppName(processPath),
        dest,
        isDomain: isDomain(dest),
        country,
        countryName,
        chain: effectiveChain(conn.chains),
        down: cDown,
        up: cUp,
        ageMs: connectionAgeMs(conn, ts),
      });
    }

    // Sort by instantaneous total rate desc so the hottest connections lead.
    connections.sort((a, b) => b.down + b.up - (a.down + a.up));

    this.prev = {
      ts,
      downloadTotal: snapshot.downloadTotal,
      uploadTotal: snapshot.uploadTotal,
      perConn: buildPerConnMap(snapshot.connections),
    };

    return {
      down,
      up,
      activeConnections: connections.length,
      connections,
    };
  }

  /** Drop the stored snapshot (test helper / reset). */
  reset(): void {
    this.prev = null;
  }
}

function buildPerConnMap(connections: readonly ClashConnection[]): Map<string, ConnSample> {
  const map = new Map<string, ConnSample>();
  for (const c of connections) {
    map.set(c.id, { download: c.download, upload: c.upload });
  }
  return map;
}

/** Clamp elapsed to a sane window and convert to seconds; 0 disables rate calc. */
function clampElapsedSec(elapsedMs: number): number {
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return 0;
  const clamped = Math.min(MAX_ELAPSED_MS, Math.max(MIN_ELAPSED_MS, elapsedMs));
  return clamped / 1000;
}

/**
 * Per-second rate from a cumulative delta. Negative deltas (counter reset /
 * connection id reuse) clamp to 0. Result is a non-negative integer (bytes/sec).
 */
function perSecond(deltaBytes: number, elapsedSec: number): number {
  if (deltaBytes <= 0 || elapsedSec <= 0) return 0;
  return Math.round(deltaBytes / elapsedSec);
}

/** Connection age from its RFC3339 start timestamp; 0 when unparseable. */
function connectionAgeMs(conn: ClashConnection, nowMs: number): number {
  const startMs = Date.parse(conn.start);
  if (!Number.isFinite(startMs)) return 0;
  const age = nowMs - startMs;
  return age > 0 ? age : 0;
}
