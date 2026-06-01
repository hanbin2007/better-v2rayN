/**
 * The Little Snitch collector daemon: turns the macOS `littlesnitch log-traffic`
 * output into minute buckets in the separate `ls_traffic.db`.
 *
 * Mirrors the structure of packages/collector/src/daemon.ts (long-running loop,
 * never-throw, minute->hour rollup, retention prune, health/state tracking,
 * graceful shutdown) but the input source is a CHILD PROCESS rather than an HTTP
 * poll, so the shape differs in two ways:
 *
 *  1. Backfill (one-shot): on startup we run
 *        `littlesnitch log-traffic -b <since> -e <now>`
 *     once to catch up history. `<since>` is the persisted watermark
 *     (ls_collector_state.last_ts) when present, else `now - lsBackfillDays`.
 *     The whole CSV is collected, ingested, the watermark advanced, and
 *     backfill_done flagged. Also used to AUTO-DETECT the proxy VPS endpoint(s)
 *     when none are configured (the no-hostname (ip,port) both cores hit).
 *
 *  2. Stream (long-lived): we then keep a single
 *        `littlesnitch log-traffic -s`
 *     child alive, reading CSV lines from its stdout, buffering rows, and
 *     flushing them to the DB on a short cadence (or when the buffer is large).
 *     If the child exits we restart it with exponential backoff (Backoff). A
 *     garbled line never crashes the loop; a child crash never throws out.
 *
 * Periodically (every maintenance tick) we roll completed minutes into hours and
 * prune both tables per the retention config, exactly like the Clash collector.
 *
 * Spec: docs/superpowers/specs/2026-05-30-littlesnitch-all-traffic-design.md §4.1.
 *
 * SAFETY: this module touches the real `littlesnitch` binary ONLY through the
 * injected {@link SpawnLittlesnitch}. Tests inject a fake that replays a fixture,
 * so the binary (root-only) is never executed under test.
 */

import { createInterface } from "node:readline";
import {
  type Config,
  type Logger,
  type LsDb,
  type LsLogRow,
  type ProxyEndpoint,
  pickProxyEndpoints,
  rollupLsMinuteToHour,
  pruneLsRetention,
  setLsStreamAlive,
  setLsBackfillDone,
  getLsCollectorStatus,
} from "@bv/core";
import { Backoff, DEFAULT_BASE_RESTART_MS } from "./backoff.js";
import {
  type IngestOptions,
  ingestRows,
  parseLines,
  advanceWatermark,
} from "./ingest.js";
import { realSpawn, type LsChild, type SpawnLittlesnitch } from "./spawn.js";

const MS_PER_DAY = 86_400_000;

/** Flush the streaming row buffer at least this often (ms). */
const DEFAULT_FLUSH_INTERVAL_MS = 5_000;
/** Force a flush once the buffer reaches this many rows. */
const DEFAULT_FLUSH_MAX_ROWS = 2_000;
/** Run rollup + prune roughly this often (ms). */
const DEFAULT_MAINTENANCE_INTERVAL_MS = 3 * 60_000;

export interface LsCollectorDaemonOptions {
  cfg: Config;
  db: LsDb;
  logger: Logger;
  /** Override the clock (testing). Defaults to Date.now. */
  now?: () => number;
  /**
   * Spawn factory for the littlesnitch CLI. Defaults to the real binary; tests
   * MUST inject a fake (the binary requires root and must never run under test).
   */
  spawnLs?: SpawnLittlesnitch;
  /** Flush cadence for the streaming buffer (ms). */
  flushIntervalMs?: number;
  /** Buffer size that forces an early flush. */
  flushMaxRows?: number;
  /** Maintenance (rollup + prune) cadence (ms). */
  maintenanceIntervalMs?: number;
}

export class LsCollectorDaemon {
  private readonly cfg: Config;
  private readonly db: LsDb;
  private readonly log: Logger;
  private readonly now: () => number;
  private readonly spawnLs: SpawnLittlesnitch;
  private readonly backoff: Backoff;
  private readonly flushIntervalMs: number;
  private readonly flushMaxRows: number;
  private readonly maintenanceIntervalMs: number;

  /** Effective proxy endpoints (config, or auto-detected from backfill). */
  private proxyEndpoints: readonly ProxyEndpoint[];

  /** Pending streamed rows awaiting the next flush. */
  private buffer: LsLogRow[] = [];
  /** The currently-running stream child, if any (so stop() can kill it). */
  private child: LsChild | null = null;
  /** Wall-clock ms of the last maintenance run. */
  private lastMaintenanceMs = 0;

  private running = false;
  private stopped = false;
  /** Resolves when the run loop has fully exited (used by stop()). */
  private exited: Promise<void> = Promise.resolve();
  /** Inter-restart sleep handle so stop() can wake it immediately. */
  private sleepTimer: NodeJS.Timeout | null = null;
  private wakeSleep: (() => void) | null = null;

  constructor(opts: LsCollectorDaemonOptions) {
    this.cfg = opts.cfg;
    this.db = opts.db;
    this.log = opts.logger;
    this.now = opts.now ?? Date.now;
    this.spawnLs = opts.spawnLs ?? realSpawn;
    this.backoff = new Backoff({ baseMs: DEFAULT_BASE_RESTART_MS });
    this.flushIntervalMs = opts.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS;
    this.flushMaxRows = opts.flushMaxRows ?? DEFAULT_FLUSH_MAX_ROWS;
    this.maintenanceIntervalMs = opts.maintenanceIntervalMs ?? DEFAULT_MAINTENANCE_INTERVAL_MS;
    this.proxyEndpoints = this.cfg.proxyEndpoints;
  }

  /**
   * Start the daemon. Returns immediately; runs until stop() is called. The
   * sequence is: backfill once -> stream forever (restarting on child death).
   */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.stopped = false;
    this.lastMaintenanceMs = this.now();

    this.log.info(
      {
        lsCliPath: this.cfg.lsCliPath,
        lsDbPath: this.cfg.lsDbPath,
        backfillDays: this.cfg.lsBackfillDays,
        configuredProxyEndpoints: this.cfg.proxyEndpoints,
      },
      "ls-collector started",
    );

    this.exited = this.run();
  }

  /**
   * Stop the daemon and wait for it to drain. Idempotent. Kills the stream
   * child, wakes any restart sleep, flushes the buffer, and clears stream-alive.
   * The caller closes the DB after this resolves.
   */
  async stop(): Promise<void> {
    if (this.stopped) {
      await this.exited;
      return;
    }
    this.stopped = true;
    this.running = false;

    if (this.child) this.child.kill();
    if (this.sleepTimer) {
      clearTimeout(this.sleepTimer);
      this.sleepTimer = null;
    }
    if (this.wakeSleep) {
      this.wakeSleep();
      this.wakeSleep = null;
    }

    await this.exited;
    this.log.info("ls-collector stopped");
  }

  // -------------------------------------------------------------------------
  // Top-level run sequence
  // -------------------------------------------------------------------------

  /** Backfill once, then stream forever. Catches everything so it never rejects. */
  private async run(): Promise<void> {
    try {
      await this.backfill();
    } catch (err) {
      // Backfill is best-effort: a failure here must not prevent streaming.
      this.log.error({ err: errInfo(err) }, "backfill failed; continuing to stream");
    }

    while (!this.stopped) {
      try {
        await this.streamOnce();
      } catch (err) {
        // streamOnce handles child errors internally; anything here is a bug in
        // our processing path. Log and keep the daemon alive.
        this.log.error({ err: errInfo(err) }, "unexpected error in stream cycle; continuing");
        this.backoff.fail();
      }

      if (this.stopped) break;
      await this.sleep(this.backoff.nextDelayMs());
    }
  }

  // -------------------------------------------------------------------------
  // Backfill (one-shot historic window)
  // -------------------------------------------------------------------------

  /**
   * Run `log-traffic -b <since> -e <now>` once and ingest the whole window.
   * `<since>` is the persisted watermark when present, else now-lsBackfillDays.
   * Also auto-detects the proxy VPS from the window if none are configured.
   */
  private async backfill(): Promise<void> {
    const nowMs = this.now();
    const status = getLsCollectorStatus(this.db);
    const sinceMs =
      status.lastTs != null && status.lastTs > 0
        ? status.lastTs
        : nowMs - this.cfg.lsBackfillDays * MS_PER_DAY;

    const args = [
      "log-traffic",
      "-b",
      formatLsTime(sinceMs),
      "-e",
      formatLsTime(nowMs),
    ];

    this.log.info(
      { since: formatLsTime(sinceMs), end: formatLsTime(nowMs), args },
      "ls-collector backfill starting",
    );

    const csv = await this.collectChildOutput(args);
    const rows = parseLines(splitLines(csv));

    // Auto-detect the proxy VPS endpoint(s) from this window if not configured.
    this.maybeAutodetectProxy(rows);

    const result = ingestRows(this.db, rows, this.ingestOpts(nowMs));
    advanceWatermark(this.db, result, nowMs);
    setLsBackfillDone(this.db, true);

    this.log.info(
      {
        parsedRows: result.parsedRows,
        bucketsWritten: result.bucketsWritten,
        bytesTotal: result.bytesTotal,
        maxRowTs: result.maxRowTs,
        proxyEndpoints: this.proxyEndpoints,
      },
      "ls-collector backfill complete",
    );

    // A backfill window is a good time to compact.
    this.runMaintenance(nowMs);
  }

  /**
   * Spawn a one-shot child, collect ALL stdout into a string, and resolve once
   * the child exits. Used only for the bounded backfill window.
   */
  private collectChildOutput(args: readonly string[]): Promise<string> {
    const child = this.spawnLs(this.cfg.lsCliPath, args);
    const chunks: string[] = [];

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => chunks.push(chunk));
    this.drainStderr(child);

    return child.done.then(({ code, signal }) => {
      if (code !== 0 && code !== null) {
        this.log.warn({ code, signal, args }, "backfill child exited non-zero");
      }
      return chunks.join("");
    });
  }

  // -------------------------------------------------------------------------
  // Stream (long-lived `log-traffic -s`)
  // -------------------------------------------------------------------------

  /**
   * Run one lifetime of the streaming child: spawn it, read lines, buffer +
   * flush on cadence, and resolve when the child exits. Errors are contained:
   * the child dying simply ends this call so run() can restart with backoff.
   */
  private async streamOnce(): Promise<void> {
    const args = ["log-traffic", "-s"];
    this.log.info({ args }, "ls-collector stream starting");

    const child = this.spawnLs(this.cfg.lsCliPath, args);
    this.child = child;
    setLsStreamAlive(this.db, true);
    this.markHealthy();

    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });

    let lastFlush = this.now();
    const flushIfDue = (force: boolean): void => {
      const due =
        force ||
        this.buffer.length >= this.flushMaxRows ||
        this.now() - lastFlush >= this.flushIntervalMs;
      if (due && this.buffer.length > 0) {
        this.flushBuffer();
        lastFlush = this.now();
      }
      this.maybeMaintenance();
    };

    this.drainStderr(child);

    try {
      for await (const rawLine of rl) {
        if (this.stopped) break;
        this.consumeLine(rawLine);
        flushIfDue(false);
      }
    } catch (err) {
      // A read error on the stream just ends this lifetime; log + restart.
      this.log.warn({ err: errInfo(err) }, "ls-collector stream read error");
    } finally {
      rl.close();
    }

    // Drain whatever is left, then wait for the child to fully exit.
    flushIfDue(true);
    const { code, signal } = await child.done;
    this.child = null;
    setLsStreamAlive(this.db, false);

    if (this.stopped) return;

    // Treat any stream exit as a failure for backoff purposes (a healthy `-s`
    // never exits on its own). markHealthy() above reset the counter on spawn,
    // so a child that survived a while restarts quickly; a flapping one backs off.
    this.backoff.fail();
    this.log.warn(
      { code, signal, nextRestartMs: this.backoff.nextDelayMs() },
      "ls-collector stream child exited; will restart",
    );
  }

  /** Parse a single raw stream line into the buffer (tolerant of garbage). */
  private consumeLine(rawLine: string): void {
    const [row] = parseLines([rawLine]);
    if (row) this.buffer.push(row);
  }

  /** Fold + persist the buffered rows, advancing the watermark. Never throws out. */
  private flushBuffer(): void {
    if (this.buffer.length === 0) return;
    const batch = this.buffer;
    this.buffer = [];

    try {
      const nowMs = this.now();
      const result = ingestRows(this.db, batch, this.ingestOpts(nowMs));
      advanceWatermark(this.db, result, nowMs);
      this.log.debug(
        {
          parsedRows: result.parsedRows,
          bucketsWritten: result.bucketsWritten,
          bytesTotal: result.bytesTotal,
        },
        "ls-collector flush ok",
      );
    } catch (err) {
      // Persistence failure must not kill the stream; drop this batch and go on.
      this.log.error(
        { err: errInfo(err), rows: batch.length },
        "ls-collector flush failed; dropping batch",
      );
    }
  }

  // -------------------------------------------------------------------------
  // Maintenance + helpers
  // -------------------------------------------------------------------------

  /** Roll minute buckets into hours and prune both tables per retention. */
  private runMaintenance(nowMs: number): void {
    try {
      const rolled = rollupLsMinuteToHour(this.db, { nowMs });
      const pruned = pruneLsRetention(this.db, this.cfg, nowMs);
      this.lastMaintenanceMs = nowMs;
      this.log.info(
        {
          rolledMinuteRows: rolled,
          minuteDeleted: pruned.minuteDeleted,
          hourDeleted: pruned.hourDeleted,
        },
        "ls-collector maintenance complete",
      );
    } catch (err) {
      // Maintenance failures must not stop collection.
      this.log.error({ err: errInfo(err) }, "ls-collector maintenance failed; continuing");
    }
  }

  /** Run maintenance if the interval has elapsed since the last run. */
  private maybeMaintenance(): void {
    const nowMs = this.now();
    if (nowMs - this.lastMaintenanceMs >= this.maintenanceIntervalMs) {
      this.runMaintenance(nowMs);
    }
  }

  /**
   * Auto-detect the proxy VPS endpoint(s) from a backfill window when none are
   * configured. Once detected they are kept for the process lifetime (a config
   * override always wins and skips this).
   */
  private maybeAutodetectProxy(rows: readonly LsLogRow[]): void {
    if (this.cfg.proxyEndpoints.length > 0) return; // explicit config wins
    const detected = pickProxyEndpoints(rows);
    if (detected.length > 0) {
      this.proxyEndpoints = detected;
      this.log.info({ proxyEndpoints: detected }, "auto-detected proxy VPS endpoint(s)");
    } else {
      this.log.warn("no proxy VPS auto-detected; xray traffic will fall to core_direct");
    }
  }

  /** Build the ingest options for the current effective proxy endpoints. */
  private ingestOpts(nowMs: number): IngestOptions {
    return {
      proxyEndpoints: this.proxyEndpoints,
      excludeProcesses: this.cfg.excludeProcesses,
      nowMs,
      keepAppPublic: true,
    };
  }

  /** Pipe child stderr to debug logs without ever throwing. */
  private drainStderr(child: LsChild): void {
    try {
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        const text = String(chunk).trim();
        if (text) this.log.debug({ stderr: text }, "littlesnitch stderr");
      });
      child.stderr.on("error", () => {
        /* ignore stderr stream errors */
      });
    } catch {
      // Some fakes may not implement stderr fully — non-fatal.
    }
  }

  /** Reset the restart backoff (the child spawned cleanly). */
  private markHealthy(): void {
    this.backoff.reset();
  }

  /**
   * Sleep for `ms`, resolving early if stop() is called. Stores the timer + a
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

// ---------------------------------------------------------------------------
// Free helpers
// ---------------------------------------------------------------------------

/** Two-digit zero-pad. */
function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/**
 * Format epoch ms as the `log-traffic -b/-e` argument form "YYYY-MM-DD HH:MM:SS"
 * in LOCAL time (the CLI interprets the historic bounds in local time, while its
 * output `date` column is ISO-8601 UTC — see lsLog.ts).
 */
export function formatLsTime(ms: number): string {
  const d = new Date(ms);
  return (
    `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ` +
    `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
  );
}

/** Split a CSV blob into physical lines (CRLF tolerant), dropping the trailing empty. */
function splitLines(csv: string): string[] {
  const lines = csv.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** Normalize an unknown error into a structured, log-friendly shape. */
function errInfo(err: unknown): { message: string; stack?: string } {
  if (err instanceof Error) {
    return { message: err.message, stack: err.stack };
  }
  return { message: String(err) };
}
