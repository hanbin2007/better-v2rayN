/**
 * The collector daemon: polls the Clash (sing-box) /connections endpoint on a
 * fixed cadence, diffs cumulative per-connection counters into byte deltas,
 * folds them into minute buckets (excluding the proxy cores to avoid the
 * documented double-count), and accumulates them into the database.
 *
 * Design notes:
 *  - Cumulative counters: the API reports cumulative download/upload per
 *    connection id. We keep the previous snapshot in-memory and diff against it
 *    each poll. Closed connections (ids that disappear) are dropped from the
 *    map; their final bytes were already accounted for on a prior poll.
 *  - Resilience: a fetch failure opens a single gap window (recordGapStart),
 *    logs a warning, and triggers exponential backoff. The first successful
 *    poll afterwards closes the gap (closeGap). The loop never throws out.
 *  - Maintenance: every N polls we roll minute buckets older than the current
 *    hour into the hour table and prune both tables per the retention config.
 */

import {
  type Config,
  type Db,
  type Logger,
  type ClashConnection,
  type ClashConnectionsResponse,
  getConnections,
  diffConnections,
  toConnectionMap,
  foldToBuckets,
  destKey,
  isCoreProcess,
  upsertMinuteBuckets,
  upsertDestGeo,
  getKnownGeoDests,
  lookupCountry,
  setLastPoll,
  recordSniffing,
  rollupMinuteToHour,
  pruneRetention,
  recordGapStart,
  closeGap,
  getOpenGap,
} from "@bv/core";
import { Backoff } from "./backoff.js";

/** Per-request timeout for a poll; kept under the poll interval headroom. */
const POLL_TIMEOUT_MS = 5_000;

/**
 * Run maintenance (rollup + prune) roughly every few minutes. Expressed as a
 * poll count so the cadence scales with the configured poll interval.
 * Clamped to [1, 600] so very large/small intervals stay sane.
 */
function maintenanceEveryPolls(pollIntervalMs: number): number {
  const targetMs = 3 * 60_000; // ~3 minutes
  const polls = Math.round(targetMs / Math.max(1, pollIntervalMs));
  return Math.min(600, Math.max(1, polls));
}

/** Internal tracking for the single open gap window (in-memory mirror of DB). */
interface OpenGap {
  id: number;
  reason: string;
}

export interface CollectorDaemonOptions {
  cfg: Config;
  db: Db;
  logger: Logger;
  /** Override the clock (testing). Defaults to Date.now. */
  now?: () => number;
}

export class CollectorDaemon {
  private readonly cfg: Config;
  private readonly db: Db;
  private readonly log: Logger;
  private readonly now: () => number;
  private readonly backoff: Backoff;
  private readonly maintenanceInterval: number;

  /** Previous poll's connections, keyed by id, for cumulative diffing. */
  private prevMap: Map<string, ClashConnection> = new Map();
  /** Currently-open gap window, if the control plane is unreachable. */
  private openGap: OpenGap | null = null;
  /** Poll counter driving periodic maintenance. */
  private pollCount = 0;
  /**
   * Dests already resolved into dest_geo, cached in-memory so geo lookup +
   * upsert happen only on a dest's FIRST sighting. Seeded from the DB at start.
   */
  private seenDests: Set<string> = new Set();

  private running = false;
  private stopped = false;
  /** Resolves when the loop has fully exited (used by stop()). */
  private exited: Promise<void> = Promise.resolve();
  /** Handle for the inter-poll sleep so stop() can wake it immediately. */
  private sleepTimer: NodeJS.Timeout | null = null;
  private wakeSleep: (() => void) | null = null;

  constructor(opts: CollectorDaemonOptions) {
    this.cfg = opts.cfg;
    this.db = opts.db;
    this.log = opts.logger;
    this.now = opts.now ?? Date.now;
    this.backoff = new Backoff({ baseMs: this.cfg.pollIntervalMs });
    this.maintenanceInterval = maintenanceEveryPolls(this.cfg.pollIntervalMs);
  }

  /**
   * Start the poll loop. Returns immediately; the loop runs until stop() is
   * called. Resumes any gap left open by a previous process run.
   */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.stopped = false;

    // Seed the geo cache from already-resolved dests so we never re-resolve a
    // dest the DB already knows about (cheap: one query at startup).
    this.seenDests = getKnownGeoDests(this.db);

    // Resume a gap that a prior collector process left open (e.g. it crashed
    // while Clash was down). We keep it open and close it on first success.
    const existing = getOpenGap(this.db);
    if (existing) {
      this.openGap = { id: existing.id, reason: existing.reason };
      this.log.warn(
        { gapId: existing.id, since: existing.startTs, reason: existing.reason },
        "resuming with a previously-open collector gap",
      );
    }

    this.log.info(
      {
        endpoint: this.cfg.clashEndpoint,
        pollIntervalMs: this.cfg.pollIntervalMs,
        excludeProcesses: this.cfg.excludeProcesses,
        maintenanceEveryPolls: this.maintenanceInterval,
      },
      "collector started",
    );

    this.exited = this.loop();
  }

  /**
   * Stop the loop and wait for it to drain. Idempotent. The caller is
   * responsible for closing the DB after this resolves.
   */
  async stop(): Promise<void> {
    if (this.stopped) {
      await this.exited;
      return;
    }
    this.stopped = true;
    this.running = false;
    // Wake an in-progress sleep so the loop exits promptly.
    if (this.sleepTimer) {
      clearTimeout(this.sleepTimer);
      this.sleepTimer = null;
    }
    if (this.wakeSleep) {
      this.wakeSleep();
      this.wakeSleep = null;
    }
    await this.exited;
    this.log.info("collector stopped");
  }

  /** The main loop. Catches every error so a single bad poll cannot kill it. */
  private async loop(): Promise<void> {
    while (!this.stopped) {
      try {
        await this.pollOnce();
      } catch (err) {
        // pollOnce already handles fetch errors; anything reaching here is a
        // bug in the processing/persistence path. Log and keep going so the
        // daemon stays alive.
        this.log.error(
          { err: errInfo(err) },
          "unexpected error in poll cycle; continuing",
        );
      }

      if (this.stopped) break;
      await this.sleep(this.backoff.nextDelayMs());
    }
  }

  /**
   * Perform a single poll cycle: fetch, diff, fold, persist, and run periodic
   * maintenance. Fetch/transport errors are handled here (gap + backoff) and do
   * NOT propagate.
   */
  private async pollOnce(): Promise<void> {
    let snapshot: ClashConnectionsResponse;
    try {
      snapshot = await getConnections(this.cfg.clashEndpoint, {
        timeoutMs: POLL_TIMEOUT_MS,
      });
    } catch (err) {
      this.handlePollFailure(err);
      return;
    }

    const tsMs = this.now();

    // First successful poll after an outage: close the gap window.
    if (this.openGap) {
      closeGap(this.db, this.openGap.id, tsMs);
      this.log.info({ gapId: this.openGap.id }, "collector gap closed");
      this.openGap = null;
    }
    this.backoff.reset();

    this.process(snapshot, tsMs);

    this.pollCount += 1;
    if (this.pollCount % this.maintenanceInterval === 0) {
      this.runMaintenance(tsMs);
    }
  }

  /**
   * Diff the snapshot against the previous one, fold to buckets, and persist.
   * Updates the in-memory snapshot map (which also drops closed connections).
   */
  private process(snapshot: ClashConnectionsResponse, tsMs: number): void {
    const connections = snapshot.connections;

    // Sniffing hit-rate metric: how many connections carried a sniffed host.
    let withHost = 0;
    for (const c of connections) {
      if ((c.metadata.host ?? "").trim().length > 0) withHost += 1;
    }
    recordSniffing(this.db, withHost, connections.length);

    const deltas = diffConnections(this.prevMap, connections);
    const buckets = foldToBuckets(deltas, tsMs, this.cfg.excludeProcesses);

    if (buckets.length > 0) {
      upsertMinuteBuckets(this.db, buckets);
    }

    // Resolve geo for any NEW dest in this snapshot (first sighting only).
    this.resolveNewGeo(connections, tsMs);

    // Advance the baseline. Rebuilding the map from the current snapshot also
    // drops any ids that have closed since the previous poll.
    this.prevMap = toConnectionMap(connections);

    setLastPoll(this.db, tsMs);

    let bytesDown = 0;
    let bytesUp = 0;
    for (const b of buckets) {
      bytesDown += b.bytesDown;
      bytesUp += b.bytesUp;
    }
    this.log.debug(
      {
        active: connections.length,
        buckets: buckets.length,
        bytesDown,
        bytesUp,
        withHost,
      },
      "poll ok",
    );
  }

  /**
   * For every dest in the current snapshot we have not yet recorded, resolve its
   * country (from the destination IP) and upsert a dest_geo row with
   * first_seen = now. Core/proxy-core connections are skipped (their dest is the
   * proxy itself, not the user's traffic). Cheap by construction: each dest is
   * looked up at most once for the lifetime of the process / DB.
   */
  private resolveNewGeo(connections: readonly ClashConnection[], tsMs: number): void {
    for (const conn of connections) {
      const processPath = conn.metadata.processPath ?? "";
      if (isCoreProcess(processPath, this.cfg.excludeProcesses)) continue;

      const dest = destKey(conn);
      if (!dest || dest === "unknown" || this.seenDests.has(dest)) continue;

      // Mark as seen up-front so a failed lookup is not retried every poll.
      this.seenDests.add(dest);

      // Geo is keyed by IP; lookupCountry guards domains / non-IP itself, so a
      // domain dest resolves to nulls (still recorded, with first_seen).
      const { country, countryName } = lookupCountry(conn.metadata.destinationIP ?? "");
      upsertDestGeo(this.db, dest, country, countryName, tsMs);
    }
  }

  /** Open a gap (once) and back off on a fetch/transport failure. */
  private handlePollFailure(err: unknown): void {
    const reason = err instanceof Error ? err.message : String(err);

    if (!this.openGap) {
      const tsMs = this.now();
      const id = recordGapStart(this.db, tsMs, reason);
      this.openGap = { id, reason };
      this.log.warn(
        { gapId: id, reason },
        "clash API unreachable; opened collector gap, backing off",
      );
    } else {
      // Already in a gap — keep it; just note the continued failure quietly.
      this.log.debug({ reason }, "clash API still unreachable");
    }

    this.backoff.fail();
  }

  /** Roll minute buckets into hours and prune both tables per retention. */
  private runMaintenance(tsMs: number): void {
    try {
      const rolled = rollupMinuteToHour(this.db, { nowMs: tsMs });
      const pruned = pruneRetention(this.db, this.cfg, tsMs);
      this.log.info(
        {
          rolledMinuteRows: rolled,
          minuteDeleted: pruned.minuteDeleted,
          hourDeleted: pruned.hourDeleted,
          gapsDeleted: pruned.gapsDeleted,
        },
        "maintenance complete",
      );
    } catch (err) {
      // Maintenance failures must not stop collection.
      this.log.error({ err: errInfo(err) }, "maintenance failed; continuing");
    }
  }

  /**
   * Sleep for `ms`, but resolve early if stop() is called. Stores the timer +
   * a wake callback so stop() can interrupt the wait.
   */
  private sleep(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      let done = false;
      const finish = (): void => {
        if (done) return;
        done = true;
        this.sleepTimer = null;
        this.wakeSleep = null;
        resolve();
      };
      this.wakeSleep = finish;
      this.sleepTimer = setTimeout(finish, ms);
    });
  }
}

/** Normalize an unknown error into a structured, log-friendly shape. */
function errInfo(err: unknown): { message: string; stack?: string } {
  if (err instanceof Error) {
    return { message: err.message, stack: err.stack };
  }
  return { message: String(err) };
}
