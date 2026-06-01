/**
 * The SOCKS-proxied per-app collector daemon: polls macOS `nettop` on a fixed
 * cadence, parses the per-socket cumulative byte counters for the app-side
 * loopback connections to the local SOCKS inbound (127.0.0.1:10808), diffs them
 * into per-poll deltas, folds them into minute buckets (dropping the proxy cores
 * xray / sing-box to avoid the documented double-count), and accumulates them
 * into the separate `socks_traffic.db`.
 *
 * Mirrors the structure of packages/collector/src/daemon.ts (long-running
 * fixed-interval loop, never-throw, in-memory prevMap cumulative diff, gap
 * tracking, periodic rollup + prune, graceful shutdown). The two differences:
 *
 *  1. Input source. Instead of one HTTP poll, each poll spawns TWO one-shot
 *     `nettop` children — one for tcp, one for udp — collects each child's full
 *     stdout to completion (like the ls-collector backfill child), parses both,
 *     and merges the samples. A spawn / read failure opens a gap, backs off, and
 *     the loop keeps running; the first success closes the gap.
 *
 *  2. App attribution. nettop reports the (possibly 15-char-truncated) owner
 *     name, not a full exe path. For non-core owners we resolve pid -> exe path
 *     via `ps -p <pid> -o comm=` (cached per pid) and normalize it with the
 *     shared {@link normalizeAppName}; xray / sing-box are dropped via
 *     {@link isSocksCoreOwner}. The pid resolver is INJECTABLE so tests never
 *     shell out.
 *
 * Cumulative counters: nettop reports cumulative bytes per (pid, ephemeral
 * port). We keep the previous snapshot in-memory (keyed pid:port) and diff each
 * poll. Closed sockets (keys that disappear) are dropped; their final bytes were
 * accounted for on a prior poll. See @bv/core socksNettop.ts for the pure diff.
 *
 * SAFETY: this module touches the real `nettop` binary ONLY through the injected
 * {@link SpawnNettop}, and the real `ps` only through the injected pid resolver.
 * Tests inject fakes, so neither external binary runs under test.
 */

import { spawnSync } from "node:child_process";
import {
  type Config,
  type Logger,
  type SocksDb,
  type NettopConnSample,
  parseNettop,
  toSocksConnMap,
  diffSocksConns,
  foldSocksBuckets,
  isSocksCoreOwner,
  normalizeAppName,
  upsertSocksMinuteBuckets,
  setSocksLastPoll,
  rollupSocksMinuteToHour,
  socksRollupCutoff,
  pruneSocksRetention,
  recordSocksGapStart,
  closeSocksGap,
  getOpenSocksGap,
} from "@bv/core";
import { Backoff, DEFAULT_BASE_RESTART_MS } from "./backoff.js";
import { realSpawn, type NettopChild, type SpawnNettop } from "./spawn.js";

/**
 * Run maintenance (rollup + prune) roughly every few minutes. Expressed as a
 * poll count so the cadence scales with the configured poll interval. Clamped to
 * [1, 600] so very large/small intervals stay sane.
 */
function maintenanceEveryPolls(pollIntervalMs: number): number {
  const targetMs = 3 * 60_000; // ~3 minutes
  const polls = Math.round(targetMs / Math.max(1, pollIntervalMs));
  return Math.min(600, Math.max(1, polls));
}

/** Resolve a pid to its full executable path (or null when it cannot be read). */
export type ResolvePid = (pid: number) => string | null;

/** Internal tracking for the single open gap window (in-memory mirror of DB). */
interface OpenGap {
  reason: string;
}

export interface SocksCollectorDaemonOptions {
  cfg: Config;
  db: SocksDb;
  logger: Logger;
  /** Override the clock (testing). Defaults to Date.now. */
  now?: () => number;
  /**
   * Spawn factory for the `nettop` CLI. Defaults to the real binary; tests MUST
   * inject a fake (so the binary never runs under test).
   */
  spawnNettop?: SpawnNettop;
  /**
   * Resolve a pid to its full executable path. Defaults to a `ps -p <pid> -o
   * comm=` call; tests inject a fake so they never shell out.
   */
  resolvePid?: ResolvePid;
}

/**
 * The production pid resolver: `ps -p <pid> -o comm=` returns the full executable
 * path of the process. Returns null on any failure (process gone, ps missing,
 * empty output) so the caller can fall back to the nettop owner name.
 */
export const realResolvePid: ResolvePid = (pid) => {
  try {
    const res = spawnSync("ps", ["-p", String(pid), "-o", "comm="], {
      encoding: "utf8",
      timeout: 2_000,
    });
    if (res.status !== 0 || res.error) return null;
    const out = (res.stdout ?? "").trim();
    return out.length > 0 ? out : null;
  } catch {
    return null;
  }
};

export class SocksCollectorDaemon {
  private readonly cfg: Config;
  private readonly db: SocksDb;
  private readonly log: Logger;
  private readonly now: () => number;
  private readonly spawnNettop: SpawnNettop;
  private readonly resolvePid: ResolvePid;
  private readonly backoff: Backoff;
  private readonly maintenanceInterval: number;

  /** Previous poll's samples, keyed pid:port, for cumulative diffing. */
  private prevMap: Map<string, NettopConnSample> = new Map();
  /**
   * Whether the baseline has been seeded. The FIRST poll only seeds `prevMap`
   * without emitting deltas: a connection already open at startup carries
   * pre-startup cumulative bytes that flowed before we were watching (and were
   * counted by the prior collector instance). Counting them as a first-sighting
   * delta would re-count that history on every (re)start — a large over-count
   * spike. We only count bytes observed WHILE watching.
   */
  private seeded = false;
  /** Currently-open gap window, if nettop is unavailable. */
  private openGap: OpenGap | null = null;
  /** Poll counter driving periodic maintenance. */
  private pollCount = 0;
  /**
   * pid -> resolved friendly app name cache. nettop owner names are truncated to
   * 15 chars, so we resolve the full exe path via ps once per pid and reuse it.
   */
  private appCache: Map<number, string> = new Map();

  private running = false;
  private stopped = false;
  /** The currently-running poll children, so stop() can kill them. */
  private children: NettopChild[] = [];
  /** Resolves when the loop has fully exited (used by stop()). */
  private exited: Promise<void> = Promise.resolve();
  /** Handle for the inter-poll sleep so stop() can wake it immediately. */
  private sleepTimer: NodeJS.Timeout | null = null;
  private wakeSleep: (() => void) | null = null;

  constructor(opts: SocksCollectorDaemonOptions) {
    this.cfg = opts.cfg;
    this.db = opts.db;
    this.log = opts.logger;
    this.now = opts.now ?? Date.now;
    this.spawnNettop = opts.spawnNettop ?? realSpawn;
    this.resolvePid = opts.resolvePid ?? realResolvePid;
    this.backoff = new Backoff({ baseMs: this.cfg.socksPollIntervalMs || DEFAULT_BASE_RESTART_MS });
    this.maintenanceInterval = maintenanceEveryPolls(this.cfg.socksPollIntervalMs);
  }

  /**
   * Start the poll loop. Returns immediately; the loop runs until stop() is
   * called. Resumes any gap left open by a previous process run.
   */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.stopped = false;

    // Resume a gap a prior collector process left open (e.g. it crashed while
    // nettop was unavailable). Keep it open and close it on the first success.
    const existing = getOpenSocksGap(this.db);
    if (existing) {
      this.openGap = { reason: existing.reason };
      this.log.warn(
        { since: existing.startTs, reason: existing.reason },
        "resuming with a previously-open socks collector gap",
      );
    }

    this.log.info(
      {
        nettopPath: this.cfg.socksNettopPath,
        socksDbPath: this.cfg.socksDbPath,
        pollIntervalMs: this.cfg.socksPollIntervalMs,
        excludeProcesses: this.cfg.excludeProcesses,
        maintenanceEveryPolls: this.maintenanceInterval,
      },
      "socks-collector started",
    );

    this.exited = this.loop();
  }

  /**
   * Stop the loop and wait for it to drain. Idempotent. Kills any in-flight
   * nettop children and wakes a pending sleep. The caller closes the DB after
   * this resolves.
   */
  async stop(): Promise<void> {
    if (this.stopped) {
      await this.exited;
      return;
    }
    this.stopped = true;
    this.running = false;

    for (const child of this.children) child.kill();
    if (this.sleepTimer) {
      clearTimeout(this.sleepTimer);
      this.sleepTimer = null;
    }
    if (this.wakeSleep) {
      this.wakeSleep();
      this.wakeSleep = null;
    }

    await this.exited;
    this.log.info("socks-collector stopped");
  }

  /** The main loop. Catches every error so a single bad poll cannot kill it. */
  private async loop(): Promise<void> {
    while (!this.stopped) {
      try {
        await this.pollOnce();
      } catch (err) {
        // pollOnce handles spawn/read errors itself; anything reaching here is a
        // bug in the processing/persistence path. Log and keep the daemon alive.
        this.log.error({ err: errInfo(err) }, "unexpected error in poll cycle; continuing");
      }

      if (this.stopped) break;
      await this.sleep(this.backoff.nextDelayMs());
    }
  }

  /**
   * Perform a single poll cycle: spawn the tcp + udp nettop snapshots, parse +
   * merge, diff against the previous snapshot, fold to buckets, and persist.
   * Spawn / read errors are handled here (gap + backoff) and do NOT propagate.
   */
  private async pollOnce(): Promise<void> {
    let samples: NettopConnSample[];
    try {
      samples = await this.collectSamples();
    } catch (err) {
      this.handlePollFailure(err);
      return;
    }

    const tsMs = this.now();

    // First successful poll after an outage: close the gap window.
    if (this.openGap) {
      closeSocksGap(this.db, tsMs);
      this.log.info("socks collector gap closed");
      this.openGap = null;
    }
    this.backoff.reset();

    this.process(samples, tsMs);

    this.pollCount += 1;
    if (this.pollCount % this.maintenanceInterval === 0) {
      this.runMaintenance(tsMs);
    }
  }

  /**
   * Spawn the two one-shot nettop snapshots (tcp + udp), collect each child's
   * full stdout, parse both, and return the merged app-side :10808 samples.
   */
  private async collectSamples(): Promise<NettopConnSample[]> {
    const [tcpText, udpText] = await Promise.all([
      this.collectChildOutput(["-m", "tcp", "-L", "1"]),
      this.collectChildOutput(["-m", "udp", "-L", "1"]),
    ]);

    return [...parseNettop(tcpText, "tcp"), ...parseNettop(udpText, "udp")];
  }

  /**
   * Spawn a one-shot nettop child, collect ALL stdout into a string, and resolve
   * once the child exits. Mirrors the ls-collector bounded backfill child.
   *
   * A non-zero exit (e.g. ENOENT, permission denied) THROWS so {@link pollOnce}
   * routes it through the gap + backoff path rather than recording an empty
   * poll. A clean exit (code 0 or null/signal) returns the collected stdout.
   */
  private collectChildOutput(args: readonly string[]): Promise<string> {
    const child = this.spawnNettop(this.cfg.socksNettopPath, args);
    this.children.push(child);
    const chunks: string[] = [];

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => chunks.push(chunk));
    this.drainStderr(child);

    return child.done.then(({ code, signal }) => {
      this.children = this.children.filter((c) => c !== child);
      if (code !== 0 && code !== null) {
        throw new Error(`nettop exited with code ${code}${signal ? ` (signal ${signal})` : ""}`);
      }
      return chunks.join("");
    });
  }

  /**
   * Diff the merged samples against the previous snapshot, fold to buckets, and
   * persist. Updates the in-memory snapshot map (which also drops closed
   * sockets). Core owners (xray / sing-box) are dropped via resolveApp.
   */
  private process(samples: readonly NettopConnSample[], tsMs: number): void {
    if (!this.seeded) {
      // First poll: seed the baseline only — do NOT emit the pre-existing
      // cumulative as deltas (that would re-count pre-startup history).
      this.prevMap = toSocksConnMap(samples);
      this.seeded = true;
      setSocksLastPoll(this.db, tsMs);
      return;
    }
    const deltas = diffSocksConns(this.prevMap, samples, (s) => this.resolveApp(s));
    const buckets = foldSocksBuckets(deltas, tsMs);

    if (buckets.length > 0) {
      upsertSocksMinuteBuckets(this.db, buckets);
    }

    // Advance the baseline. Rebuilding the map from the current snapshot also
    // drops any keys that have closed since the previous poll.
    this.prevMap = toSocksConnMap(samples);

    setSocksLastPoll(this.db, tsMs);

    let bytesDown = 0;
    let bytesUp = 0;
    for (const b of buckets) {
      bytesDown += b.bytesDown;
      bytesUp += b.bytesUp;
    }
    this.log.debug(
      { samples: samples.length, buckets: buckets.length, bytesDown, bytesUp },
      "socks poll ok",
    );
  }

  /**
   * Resolve a sample's owner to a friendly app name for {@link diffSocksConns}.
   * Returns '' to DROP core owners (xray / sing-box). Otherwise resolves the pid
   * to its full exe path via the injected resolver (cached per pid) and
   * normalizes it; on resolver failure it falls back to the nettop owner name.
   */
  private resolveApp(sample: NettopConnSample): string {
    if (isSocksCoreOwner(sample.ownerName, this.cfg.excludeProcesses)) return "";

    const cached = this.appCache.get(sample.pid);
    if (cached !== undefined) return cached;

    const path = this.resolvePid(sample.pid);
    const app =
      path && path.trim().length > 0
        ? normalizeAppName(path)
        : normalizeAppName(sample.ownerName);
    this.appCache.set(sample.pid, app);
    return app;
  }

  /** Open a gap (once) and back off on a spawn/read failure. */
  private handlePollFailure(err: unknown): void {
    const reason = err instanceof Error ? err.message : String(err);

    if (!this.openGap) {
      const tsMs = this.now();
      recordSocksGapStart(this.db, tsMs, reason);
      this.openGap = { reason };
      this.log.warn({ reason }, "nettop unavailable; opened socks collector gap, backing off");
    } else {
      // Already in a gap — keep it; note the continued failure quietly.
      this.log.debug({ reason }, "nettop still unavailable");
    }

    this.backoff.fail();
  }

  /** Roll minute buckets into hours and prune both tables per retention. */
  private runMaintenance(tsMs: number): void {
    try {
      // Keep ~48h of minute buckets (see socksRollupCutoff): short dashboard
      // windows must stay minute-precise so they never depend on a rolled,
      // hour-stamped bucket that a mid-hour-start window would exclude.
      const rolled = rollupSocksMinuteToHour(this.db, { olderThanTs: socksRollupCutoff(tsMs) });
      const pruned = pruneSocksRetention(this.db, this.cfg, tsMs);
      this.log.info(
        {
          rolledMinuteRows: rolled,
          minuteDeleted: pruned.minuteDeleted,
          hourDeleted: pruned.hourDeleted,
        },
        "socks-collector maintenance complete",
      );
    } catch (err) {
      // Maintenance failures must not stop collection.
      this.log.error({ err: errInfo(err) }, "socks-collector maintenance failed; continuing");
    }
  }

  /** Pipe child stderr to debug logs without ever throwing. */
  private drainStderr(child: NettopChild): void {
    try {
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        const text = String(chunk).trim();
        if (text) this.log.debug({ stderr: text }, "nettop stderr");
      });
      child.stderr.on("error", () => {
        /* ignore stderr stream errors */
      });
    } catch {
      // Some fakes may not implement stderr fully — non-fatal.
    }
  }

  /**
   * Sleep for `ms`, but resolve early if stop() is called. Stores the timer + a
   * wake callback so stop() can interrupt the wait (mirrors the Clash collector).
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
