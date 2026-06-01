/**
 * Integration test for the SOCKS-proxied per-app collector daemon.
 *
 * Runs the full daemon poll pipeline end-to-end — spawn (faked) -> parse ->
 * resolveApp (injected pid resolver) -> diff -> fold -> upsert into an in-memory
 * socks_traffic.db — across TWO polls, with a FAKE `nettop` spawn replaying
 * canned CSV snapshots. It NEVER spawns the real `nettop` binary nor shells out
 * to `ps` (the pid resolver is injected).
 *
 * The canned fixtures use real lines lifted from
 * test-fixtures/nettop_tcp_sample.txt and nettop_udp_sample.txt.
 *
 * Asserts the spec invariants:
 *  - app-side :10808 sockets are attributed to the owning app;
 *  - cumulative counters are DIFFED across polls (first sighting = full value,
 *    later polls = delta);
 *  - xray / sing-box owners contribute 0 (core-owner skip + mirror-row drop);
 *  - getSocksPerApp matches the expected per-app totals;
 *  - rollup + prune do not double-count the window total.
 */

import { describe, it, expect } from "vitest";
import {
  openAndMigrateSocks,
  getSocksPerApp,
  getSocksTotals,
  getSocksCollectorStatus,
  rollupSocksMinuteToHour,
  pruneSocksRetention,
  type Config,
  type SocksDb,
} from "@bv/core";
import { SocksCollectorDaemon, type ResolvePid } from "../src/daemon.js";
import { makeFakeSpawn, makeFailingSpawn } from "./fakeChild.js";

const NOW = Date.parse("2026-05-30T10:00:30Z"); // mid-minute, fixed clock
const EXCLUDE = ["xray", "sing-box"];

/** A Config sufficient for the collector code paths (no real I/O happens). */
function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    clashEndpoint: "http://127.0.0.1:10814",
    pollIntervalMs: 1000,
    dbPath: ":memory:",
    retentionMinuteDays: 14,
    retentionHourDays: 365,
    excludeProcesses: EXCLUDE,
    serverHost: "127.0.0.1",
    lsEnabled: false,
    lsCliPath: "/fake/littlesnitch",
    lsDbPath: ":memory:",
    proxyEndpoints: [],
    lsBackfillDays: 7,
    lsRetentionMinuteDays: 14,
    lsRetentionHourDays: 365,
    socksEnabled: true,
    socksDbPath: ":memory:",
    socksPollIntervalMs: 1000,
    socksNettopPath: "/fake/nettop",
    socksRetentionMinuteDays: 14,
    socksRetentionHourDays: 365,
    ...overrides,
  };
}

/** A no-op logger that satisfies the pino Logger shape the daemon uses. */
function silentLogger(): import("@bv/core").Logger {
  const noop = (): void => {};
  const self = {
    info: noop,
    warn: noop,
    error: noop,
    debug: noop,
    fatal: noop,
    trace: noop,
    child: () => self,
  };
  return self as unknown as import("@bv/core").Logger;
}

/**
 * Injected pid -> exe path resolver. Maps the fixture pids to realistic exe
 * paths so normalizeAppName produces the expected friendly names. An unknown
 * pid returns null (daemon then falls back to the nettop owner name).
 */
const RESOLVE_PID: ResolvePid = (pid) => {
  switch (pid) {
    case 970:
      return "/usr/libexec/exchangesyncd";
    case 61073:
      // A *.app bundle path -> normalizeAppName yields "Google Chrome".
      return "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome Helper";
    default:
      return null;
  }
};

// nettop process-header rows + their connection rows. Real lines (trimmed to the
// columns parseNettop reads: fields[0]=time, [1]=col1, [4]=bytes_in, [5]=bytes_out).
const HEADER = "time,,interface,state,bytes_in,bytes_out,rx_dupe,rx_ooo,re-tx,rtt_avg,rcvsize,tx_win,tc_class,tc_mgt,cc_algo,P,C,R,W,arch,";

/** Build a process-header row. */
function hdr(name: string, pid: number, bin: number, bout: number): string {
  return `03:39:45.203685,${name}.${pid},,,${bin},${bout},0,0,0,,,,,,,,,,,,`;
}

/** Build an app-side connection row to 127.0.0.1:10808. */
function conn(localPort: number, bin: number, bout: number): string {
  return `03:39:45.173387,tcp4 127.0.0.1:${localPort}<->127.0.0.1:10808,lo0,Established,${bin},${bout},0,0,0,1.22 ms,483654,382400,BE,BG,cubic,-,-,-,-,so,`;
}

/** Build an xray mirror row (remote port != 10808 -> dropped by the regex). */
function mirror(remotePort: number, bin: number, bout: number): string {
  return `03:39:45.173605,tcp4 127.0.0.1:10808<->127.0.0.1:${remotePort},lo0,Established,${bin},${bout},0,0,0,1.22 ms,382400,483712,BE,-,cubic,-,-,-,-,so,`;
}

// ---- Poll 1 (baseline cumulative counters) ----
const TCP_POLL1 = [
  HEADER,
  hdr("exchangesyncd", 970, 465640, 26924),
  conn(50148, 465640, 26924),
  hdr("Google Chrome H", 61073, 56427, 53478),
  conn(50194, 42552, 49235),
  hdr("xray", 94907, 44111430, 44051973),
  // xray's own listen + mirror rows — both dropped (regex / remote port).
  "03:39:45.171759,tcp4 127.0.0.1:10808<->*:*,lo0,Listen,,,,,,,,,,-,cubic,-,-,-,-,so,",
  mirror(50148, 26924, 465640),
].join("\n");

const UDP_POLL1 = [
  "time,,interface,type,bytes_in,bytes_out,rcvsize,tc_class,arch,",
  // xray udp listen-like row -> dropped by regex.
  "03:39:45.224726,xray.94907,,,22446,19314,,,,",
  "03:39:45.224204,udp4 127.0.0.1:10808<->*:*,lo0,Loop,22446,19314,786896,BE,so,",
  // sing-box udp app-side rows to localhost:10808 -> parse OK but dropped as core owner.
  "03:39:45.224730,sing-box.94937,,,174,174,,,,",
  "03:39:45.224369,udp4 127.0.0.1:59250<->localhost:10808,lo0,Loop,58,58,786896,BE,so,",
].join("\n");

// ---- Poll 2 (LARGER cumulative counters; same sockets) ----
// exchangesyncd: in 465640->965640 (+500000), out 26924->126924 (+100000)
// Google Chrome:  in  42552->142552 (+100000), out 49235->149235 (+100000)
const TCP_POLL2 = [
  HEADER,
  hdr("exchangesyncd", 970, 965640, 126924),
  conn(50148, 965640, 126924),
  hdr("Google Chrome H", 61073, 156427, 153478),
  conn(50194, 142552, 149235),
  hdr("xray", 94907, 88111430, 88051973),
  mirror(50148, 126924, 965640),
].join("\n");

const UDP_POLL2 = [
  "time,,interface,type,bytes_in,bytes_out,rcvsize,tc_class,arch,",
  "03:39:45.224730,sing-box.94937,,,400,400,,,,",
  "03:39:45.224369,udp4 127.0.0.1:59250<->localhost:10808,lo0,Loop,200,200,786896,BE,so,",
].join("\n");

// The FIRST poll only SEEDS the baseline (no emit — pre-startup cumulative is
// never re-counted, avoiding the restart over-count spike). The SECOND poll
// emits the delta. So expected per-app = poll2 - poll1.
const EXP_EXCHANGE = { down: 965640 - 465640, up: 126924 - 26924 }; // {500000, 100000}
const EXP_CHROME = { down: 142552 - 42552, up: 149235 - 49235 }; // {100000, 100000}

const RANGE = { from: 0, to: NOW + 86_400_000 };

/** Poll `pred` until truthy or `timeoutMs` elapses; throws on timeout. */
async function waitFor(pred: () => boolean, timeoutMs: number): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (pred()) return;
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe("SocksCollectorDaemon end-to-end with a fake nettop (no real binary)", () => {
  it("attributes app-side :10808 bytes per app across two cumulative polls", async () => {
    const db: SocksDb = openAndMigrateSocks(":memory:");
    // poll1: tcp, udp ; poll2: tcp, udp ; then empty so further polls are no-ops.
    const fake = makeFakeSpawn([TCP_POLL1, UDP_POLL1, TCP_POLL2, UDP_POLL2, "", ""]);

    const daemon = new SocksCollectorDaemon({
      cfg: testConfig({ socksPollIntervalMs: 5 }),
      db,
      logger: silentLogger(),
      spawnNettop: fake.spawn,
      resolvePid: RESOLVE_PID,
      now: () => NOW,
    });

    daemon.start();

    // Wait until both apps' poll-2 deltas have been folded + persisted.
    await waitFor(() => {
      const perApp = new Map(getSocksPerApp(db, RANGE).map((a) => [a.app, a]));
      const ex = perApp.get("exchangesyncd");
      const ch = perApp.get("Google Chrome");
      return (
        !!ex &&
        ex.down >= EXP_EXCHANGE.down &&
        !!ch &&
        ch.down >= EXP_CHROME.down
      );
    }, 3000);
    await daemon.stop();

    // The first two spawns are the tcp + udp one-shot snapshots with the exact args.
    expect(fake.calls.length).toBeGreaterThanOrEqual(2);
    expect(fake.calls[0]?.args).toEqual(["-m", "tcp", "-L", "1"]);
    expect(fake.calls[1]?.args).toEqual(["-m", "udp", "-L", "1"]);
    expect(fake.calls[0]?.nettopPath).toBe("/fake/nettop");

    const perApp = new Map(getSocksPerApp(db, RANGE).map((a) => [a.app, a]));

    // exchangesyncd: poll1 seeded (no emit), poll2 emits the delta only.
    expect(perApp.get("exchangesyncd")).toMatchObject({
      down: EXP_EXCHANGE.down,
      up: EXP_EXCHANGE.up,
      total: EXP_EXCHANGE.down + EXP_EXCHANGE.up,
    });

    // Google Chrome (resolved from the *.app bundle path via the injected resolver).
    expect(perApp.get("Google Chrome")).toMatchObject({
      down: EXP_CHROME.down,
      up: EXP_CHROME.up,
      total: EXP_CHROME.down + EXP_CHROME.up,
    });

    // Core owners contribute nothing: no xray / sing-box rows, and the
    // header-truncated "Google Chrome H" name never appears (we resolved the pid).
    expect(perApp.has("xray")).toBe(false);
    expect(perApp.has("sing-box")).toBe(false);
    expect(perApp.has("Google Chrome H")).toBe(false);

    // Window total equals exactly the two apps' down+up (no double counting).
    const totals = getSocksTotals(db, RANGE);
    const expectedTotal =
      EXP_EXCHANGE.down + EXP_EXCHANGE.up + EXP_CHROME.down + EXP_CHROME.up;
    expect(totals.total).toBe(expectedTotal);

    // Liveness stamped.
    expect(getSocksCollectorStatus(db).lastPollTs).toBe(NOW);

    db.close();
  });

  it("rollup + prune do not double-count the window total", async () => {
    const db: SocksDb = openAndMigrateSocks(":memory:");
    const fake = makeFakeSpawn([TCP_POLL1, UDP_POLL1, TCP_POLL2, UDP_POLL2, "", ""]);

    const daemon = new SocksCollectorDaemon({
      cfg: testConfig({ socksPollIntervalMs: 5 }),
      db,
      logger: silentLogger(),
      spawnNettop: fake.spawn,
      resolvePid: RESOLVE_PID,
      now: () => NOW,
    });

    daemon.start();
    await waitFor(() => {
      const perApp = new Map(getSocksPerApp(db, RANGE).map((a) => [a.app, a]));
      const ch = perApp.get("Google Chrome");
      return !!ch && ch.down >= EXP_CHROME.down;
    }, 3000);
    await daemon.stop();

    const beforeRollup = getSocksTotals(db, RANGE).total;

    // Roll everything (cutoff in the future) into the hour table, then prune
    // with retention windows that keep the data. The UNION ALL read must be
    // identical before and after — the minute rows moved to the hour table.
    rollupSocksMinuteToHour(db, { olderThanTs: NOW + 86_400_000 });
    pruneSocksRetention(db, testConfig(), NOW);

    const afterRollup = getSocksTotals(db, RANGE).total;
    expect(afterRollup).toBe(beforeRollup);
    expect(afterRollup).toBe(
      EXP_EXCHANGE.down + EXP_EXCHANGE.up + EXP_CHROME.down + EXP_CHROME.up,
    );

    db.close();
  });

  it("opens a gap and backs off when nettop is unavailable, persisting nothing", async () => {
    const db: SocksDb = openAndMigrateSocks(":memory:");
    const fake = makeFailingSpawn();

    const daemon = new SocksCollectorDaemon({
      cfg: testConfig({ socksPollIntervalMs: 5 }),
      db,
      logger: silentLogger(),
      spawnNettop: fake.spawn,
      resolvePid: RESOLVE_PID,
      now: () => NOW,
    });

    daemon.start();
    await waitFor(() => fake.calls.length >= 2, 2000);
    await daemon.stop();

    // A failed nettop yields empty stdout -> no samples -> nothing persisted, and
    // the collector-state poll timestamp was never stamped.
    expect(getSocksTotals(db, RANGE).total).toBe(0);
    expect(getSocksCollectorStatus(db).lastPollTs).toBeNull();

    db.close();
  });
});
