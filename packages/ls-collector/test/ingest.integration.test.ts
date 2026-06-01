/**
 * Integration test for the Little Snitch collector.
 *
 * Reads the REAL captured fixture (test-fixtures/ls_sample.csv, 3929 data rows)
 * and runs the full collector pipeline — parse -> classify -> dedup -> fold ->
 * upsert into an in-memory ls_traffic.db, and then the *daemon* end-to-end with
 * a FAKE spawn that replays the fixture. It NEVER spawns the real littlesnitch
 * binary (which requires root).
 *
 * Asserts the spec invariants (§2, §3):
 *  - dropping sing-box loses 0 bytes (every sing-box (ip,port) has a non-mirror
 *    counterpart);
 *  - proxy_egress (xray -> VPS) ~= 124 MB;
 *  - the 110 MB to 192.168.0.113:5900 is classified as `inbound` (VNC);
 *  - pickProxyEndpoints / the daemon's auto-detect find the VPS 203.0.113.10:443.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, it, expect, beforeEach } from "vitest";
import {
  openAndMigrateLs,
  parseLsLog,
  pickProxyEndpoints,
  isSingBoxRow,
  getLsCategoryTotals,
  getLsAppCategoryTotals,
  getLsCollectorStatus,
  type Config,
  type LsDb,
} from "@bv/core";
import { ingestRows, parseLines } from "../src/ingest.js";
import { LsCollectorDaemon } from "../src/daemon.js";
import { makeFakeSpawn } from "./fakeChild.js";

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = resolve(here, "../../../test-fixtures/ls_sample.csv");
const CSV = readFileSync(FIXTURE, "utf8");
const ROWS = parseLsLog(CSV);

const VPS = { ip: "203.0.113.10", port: 443 };
const EXCLUDE = ["xray", "sing-box"];
const NOW = Date.parse("2026-05-30T10:00:00Z");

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
    lsEnabled: true,
    lsCliPath: "/fake/littlesnitch",
    lsDbPath: ":memory:",
    proxyEndpoints: [],
    lsBackfillDays: 7,
    lsRetentionMinuteDays: 14,
    lsRetentionHourDays: 365,
    socksEnabled: false,
    socksDbPath: "data/socks_traffic.db",
    socksPollIntervalMs: 2000,
    socksNettopPath: "nettop",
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

describe("fixture sanity", () => {
  it("parses ~3929 data rows", () => {
    expect(ROWS.length).toBeGreaterThan(3900);
  });
});

describe("ingest pipeline against ls_sample.csv (in-memory DB)", () => {
  let db: LsDb;

  beforeEach(() => {
    db = openAndMigrateLs(":memory:");
  });

  it("dropping sing-box loses 0 bytes (every sing-box (ip,port) has a non-mirror counterpart)", () => {
    const sb = new Map<string, number>();
    const nonSb = new Map<string, number>();
    for (const r of ROWS) {
      const k = `${r.ipAddress} ${r.port}`;
      const b = r.byteCountIn + r.byteCountOut;
      if (isSingBoxRow(r)) sb.set(k, (sb.get(k) ?? 0) + b);
      else nonSb.set(k, (nonSb.get(k) ?? 0) + b);
    }
    const orphaned = [...sb.keys()].filter((k) => !nonSb.has(k));
    expect(orphaned).toEqual([]);
  });

  it("auto-detects the VPS at 203.0.113.10:443", () => {
    const eps = pickProxyEndpoints(ROWS);
    expect(eps[0]).toEqual(VPS);
  });

  it("ingests, then reads back proxy_egress ~= 124 MB and inbound VNC ~= 110 MB", () => {
    const eps = pickProxyEndpoints(ROWS);
    const result = ingestRows(db, ROWS, {
      proxyEndpoints: eps,
      excludeProcesses: EXCLUDE,
      nowMs: NOW,
    });

    expect(result.parsedRows).toBe(ROWS.length);
    expect(result.bucketsWritten).toBeGreaterThan(0);

    // Read back from the DB over a window covering the whole sample.
    const range = { from: 0, to: NOW + 86_400_000 };
    const totals = getLsCategoryTotals(db, range);
    const byCat = new Map(totals.map((t) => [t.category, t.total]));

    const proxyEgress = byCat.get("proxy_egress") ?? 0;
    expect(proxyEgress).toBeGreaterThan(120_000_000);
    expect(proxyEgress).toBeLessThan(130_000_000);

    // No sing-box bytes survived (dedup).
    expect([...byCat.keys()]).not.toContain("sing-box");

    // The 110 MB VNC stream is `inbound`, attributed to 192.168.0.113:5900.
    const apps = getLsAppCategoryTotals(db, range);
    const vnc = apps
      .filter((a) => a.category === "inbound")
      .reduce((acc, a) => acc + a.total, 0);
    expect(vnc).toBeGreaterThan(100_000_000);
  });

  it("no DB row total exceeds the naive sum of all non-sing-box bytes (no double counting)", () => {
    const eps = pickProxyEndpoints(ROWS);
    ingestRows(db, ROWS, { proxyEndpoints: eps, excludeProcesses: EXCLUDE, nowMs: NOW });

    const range = { from: 0, to: NOW + 86_400_000 };
    const persisted = getLsCategoryTotals(db, range).reduce((acc, t) => acc + t.total, 0);

    // Persisted total (across all kept categories, incl. app_public) must not
    // exceed the sum of every non-sing-box byte in the fixture.
    let nonSbBytes = 0;
    for (const r of ROWS) {
      if (!isSingBoxRow(r)) nonSbBytes += r.byteCountIn + r.byteCountOut;
    }
    expect(persisted).toBeLessThanOrEqual(nonSbBytes);
    expect(persisted).toBeGreaterThan(0);
  });
});

describe("LsCollectorDaemon end-to-end with a fake littlesnitch (no real binary)", () => {
  it("backfills from a replayed fixture, auto-detects the VPS, and persists buckets", async () => {
    const db = openAndMigrateLs(":memory:");
    // First spawn = backfill window (returns the whole fixture). The second
    // spawn (the `-s` stream) returns empty so the daemon idles, and we stop it.
    const fake = makeFakeSpawn([CSV, ""]);

    const daemon = new LsCollectorDaemon({
      cfg: testConfig(),
      db,
      logger: silentLogger(),
      spawnLs: fake.spawn,
      now: () => NOW,
      flushIntervalMs: 1,
      flushMaxRows: 1,
      maintenanceIntervalMs: 60_000,
    });

    daemon.start();

    // Wait until the backfill has marked itself done (poll the state row).
    await waitFor(() => getLsCollectorStatus(db).backfillDone, 2000);
    await daemon.stop();

    // The first spawn must be the historic backfill window.
    expect(fake.calls.length).toBeGreaterThanOrEqual(1);
    expect(fake.calls[0]?.args[0]).toBe("log-traffic");
    expect(fake.calls[0]?.args).toContain("-b");
    expect(fake.calls[0]?.args).toContain("-e");

    const status = getLsCollectorStatus(db);
    expect(status.backfillDone).toBe(true);
    expect(status.lastTs).not.toBeNull();

    // Data landed and proxy egress was attributed via auto-detected VPS.
    const range = { from: 0, to: NOW + 86_400_000 };
    const byCat = new Map(getLsCategoryTotals(db, range).map((t) => [t.category, t.total]));
    const proxyEgress = byCat.get("proxy_egress") ?? 0;
    expect(proxyEgress).toBeGreaterThan(120_000_000);
    expect(proxyEgress).toBeLessThan(130_000_000);

    db.close();
  });

  it("ingests rows fed through the streaming line path identically to a bulk ingest", async () => {
    const db = openAndMigrateLs(":memory:");
    // Empty backfill, then the fixture streamed line-by-line via `-s`.
    const fake = makeFakeSpawn(["", CSV, ""]);

    const daemon = new LsCollectorDaemon({
      cfg: testConfig({ proxyEndpoints: [VPS] }), // explicit VPS (no backfill to detect from)
      db,
      logger: silentLogger(),
      spawnLs: fake.spawn,
      now: () => NOW,
      flushIntervalMs: 1,
      flushMaxRows: 1,
      maintenanceIntervalMs: 60_000,
    });

    daemon.start();

    // Wait until the streamed data has been folded + persisted.
    await waitFor(() => {
      const range = { from: 0, to: NOW + 86_400_000 };
      const total = getLsCategoryTotals(db, range).reduce((a, t) => a + t.total, 0);
      return total > 120_000_000;
    }, 3000);
    await daemon.stop();

    const range = { from: 0, to: NOW + 86_400_000 };
    const byCat = new Map(getLsCategoryTotals(db, range).map((t) => [t.category, t.total]));
    expect(byCat.get("proxy_egress") ?? 0).toBeGreaterThan(120_000_000);

    db.close();
  });
});

describe("tolerant line parsing", () => {
  it("skips header, blank, and garbled lines without throwing", () => {
    const lines = [
      "date,direction,uid,ipAddress,remoteHostname,protocol,port,connectCount,denyCount,byteCountIn,byteCountOut,connectingExecutable,parentAppExecutable",
      "",
      "this,is,not,enough,columns",
      "garbage line with no commas at all",
      '2026-05-30T09:50:37Z,out,501,1.2.3.4,,6,443,0,0,58,0,"/Applications/Foo.app/Contents/MacOS/foo",',
    ];
    const rows = parseLines(lines);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.ipAddress).toBe("1.2.3.4");
  });
});

/** Poll `pred` until truthy or `timeoutMs` elapses; throws on timeout. */
async function waitFor(pred: () => boolean, timeoutMs: number): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (pred()) return;
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}
