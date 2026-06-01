/**
 * Tests for the /api/total/* two-source merge (spec §3.3, §3.4, §4.4).
 *
 * Seeds a small Clash `traffic.db` and a small Little Snitch `ls_traffic.db`
 * (both in-memory via the core schemas), builds the Fastify app, and asserts:
 *  - the merged total uses the zero-double-count formula (proxy_egress +
 *    core_direct + local + inbound + Clash chain=direct + bypass), and
 *    DELIBERATELY EXCLUDES Clash chain=proxy;
 *  - app / dest views fuse Clash + LS as specified;
 *  - the degradation path (no ls_traffic.db) returns Clash-only with
 *    lsDbPresent:false and never 500s.
 */

import { describe, it, expect, afterEach } from "vitest";
import {
  openAndMigrate,
  openAndMigrateLs,
  openAndMigrateSocks,
  upsertMinuteBuckets,
  upsertLsMinuteBuckets,
  upsertSocksMinuteBuckets,
  setLsWatermark,
  setLsStreamAlive,
  setLsBackfillDone,
  loadConfigFromEnv,
  type Db,
  type LsDb,
  type SocksDb,
  type Config,
} from "@bv/core";
import { buildApp } from "../src/app.js";
import type { FastifyInstance } from "fastify";

const HOUR = 3_600_000;
const MIN = 60_000;

/** A config whose Clash endpoint is unreachable (ping degrades, never throws). */
function testConfig(): Config {
  return loadConfigFromEnv({
    DB_PATH: ":memory:",
    CLASH_ENDPOINT: "http://127.0.0.1:1", // closed port -> ping().reachable === false
    LS_DB_PATH: ":memory:",
    SOCKS_DB_PATH: ":memory:",
  });
}

/**
 * Seed a Clash store with TUN-routed app traffic, split proxy/direct:
 *  - QQ   -> 1.1.1.1   direct  167 bytes   (counted in total)
 *  - Chrome -> news.example.com proxy 220 bytes (NOT counted; plaintext layer)
 *  - Safari -> cdn.example.net direct 90 bytes (counted; also an LS app_public
 *    dest so it is "covered" and NOT a bypass)
 */
function seedClash(): Db {
  const db = openAndMigrate(":memory:");
  const h = 2 * HOUR;
  upsertMinuteBuckets(db, [
    { tsMin: h, app: "QQ", dest: "1.1.1.1", chain: "direct", bytesDown: 100, bytesUp: 50 },
    { tsMin: h + MIN, app: "QQ", dest: "1.1.1.1", chain: "direct", bytesDown: 10, bytesUp: 7 },
    { tsMin: h, app: "Chrome", dest: "news.example.com", chain: "proxy", bytesDown: 200, bytesUp: 20 },
    { tsMin: h, app: "Safari", dest: "cdn.example.net", chain: "direct", bytesDown: 80, bytesUp: 10 },
  ]);
  return db;
}

/**
 * Seed an LS store with the categories the merge consumes:
 *  - proxy_egress (xray->VPS)      124 (down 120 + up 4)
 *  - core_direct  (xray->other)     30
 *  - local        (Finder->LAN)    110  (VNC-like)
 *  - inbound      (launchd<-LAN)     50
 *  - app_public covered by Clash   (cdn.example.net) 90  -> NOT bypass
 *  - app_public NOT in Clash       (tracker.bypass.example) 17 -> bypass
 */
function seedLs(): LsDb {
  const db = openAndMigrateLs(":memory:");
  const h = 2 * HOUR;
  upsertLsMinuteBuckets(db, [
    { tsMin: h, app: "xray", dest: "203.0.113.10", category: "proxy_egress", dir: "out", bytesDown: 120, bytesUp: 4 },
    { tsMin: h, app: "xray", dest: "9.9.9.9", category: "core_direct", dir: "out", bytesDown: 25, bytesUp: 5 },
    { tsMin: h, app: "Finder", dest: "192.168.0.113", category: "local", dir: "out", bytesDown: 100, bytesUp: 10 },
    { tsMin: h, app: "launchd", dest: "192.168.0.5", category: "inbound", dir: "in", bytesDown: 45, bytesUp: 5 },
    { tsMin: h, app: "Safari", dest: "cdn.example.net", category: "app_public", dir: "out", bytesDown: 80, bytesUp: 10 },
    { tsMin: h, app: "Sketchy", dest: "tracker.bypass.example", category: "app_public", dir: "out", bytesDown: 15, bytesUp: 2 },
  ]);
  // Fresh collector state so /api/total/health reports lsFresh:true.
  setLsWatermark(db, h + MIN, Date.now());
  setLsStreamAlive(db, true);
  setLsBackfillDone(db, true);
  return db;
}

/**
 * Seed the nettop per-app store (the SINGLE source for the Apps view), with
 * each app's bytes classified by destination category (down = peer->app,
 * up = app->peer):
 *  - Chrome: proxy 60+5 / 30+3 ; direct 100+10
 *  - QQ:     direct 167+33 ; lan 6+1
 *  - Finder: lan 100+10
 */
function seedSocks(): SocksDb {
  const db = openAndMigrateSocks(":memory:");
  const h = 2 * HOUR;
  upsertSocksMinuteBuckets(db, [
    { tsMin: h, app: "Chrome", category: "proxy", bytesDown: 60, bytesUp: 5 },
    { tsMin: h + MIN, app: "Chrome", category: "proxy", bytesDown: 30, bytesUp: 3 },
    { tsMin: h, app: "Chrome", category: "direct", bytesDown: 100, bytesUp: 10 },
    { tsMin: h, app: "QQ", category: "direct", bytesDown: 167, bytesUp: 33 },
    { tsMin: h, app: "QQ", category: "lan", bytesDown: 6, bytesUp: 1 },
    { tsMin: h, app: "Finder", category: "lan", bytesDown: 100, bytesUp: 10 },
  ]);
  return db;
}

const RANGE = { from: 0, to: 3 * HOUR };

const open: { close(): void }[] = [];
function track<T extends { close(): void }>(x: T): T {
  open.push(x);
  return x;
}
afterEach(() => {
  for (const x of open.splice(0)) {
    try {
      x.close();
    } catch {
      /* already closed */
    }
  }
});

describe("/api/total/* two-source merge", () => {
  it("summary fuses LS + Clash without double counting (excludes Clash proxy)", async () => {
    const db = track(seedClash());
    const lsDb = track(seedLs());
    const app = await buildApp({ db, lsDb, config: testConfig() });
    track({ close: () => void app.close() });

    const res = await app.inject({
      method: "GET",
      url: `/api/total/summary?from=${RANGE.from}&to=${RANGE.to}`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();

    // Per-category (spec §3.3):
    //   proxy_egress 124, core_direct 30, direct_app (Clash direct) 167+90=257,
    //   local 110, inbound 50, bypass 17 (the un-covered LS app_public dest).
    expect(body.byCategory).toEqual({
      proxy_egress: 124,
      core_direct: 30,
      direct_app: 257,
      local: 110,
      inbound: 50,
      bypass: 17,
    });

    // total = sum of all six categories = 588. Clash proxy (220) is EXCLUDED.
    expect(body.total).toBe(124 + 30 + 257 + 110 + 50 + 17);
    expect(body.total).toBe(588);

    // Clash proxy bytes are surfaced for transparency but not in total.
    expect(body.sources.clash.proxyBytes).toBe(220);
    expect(body.sources.clash.directBytes).toBe(257);
    expect(body.sources.ls.present).toBe(true);
    expect(body.sources.ls.proxyEgress).toBe(124);
    expect(typeof body.overheadNote).toBe("string");
    expect(body.from).toBe(RANGE.from);
    expect(body.to).toBe(RANGE.to);
  });

  it("apps view is single-source (nettop), per-category, and reconciles", async () => {
    const db = track(openAndMigrate(":memory:")); // clash only used for display names
    const socksDb = track(seedSocks());
    const app = await buildApp({ db, socksDb, config: testConfig() });
    track({ close: () => void app.close() });

    const res = await app.inject({
      method: "GET",
      url: `/api/total/apps?from=${RANGE.from}&to=${RANGE.to}&sort=total`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    const byApp = Object.fromEntries(
      body.rows.map((r: { app: string }) => [r.app, r]),
    ) as Record<string, {
      internetSent: number; internetRecv: number; internetTotal: number;
      lanSent: number; lanRecv: number; lanTotal: number;
      scopeTotal: number; proxiedSent: number; proxiedRecv: number; proxiedBytes: number; total: number;
    }>;

    // Chrome: 代理 (90+8=98) + 直连 (recv 100, sent 10 => 110). total 208.
    expect(byApp.Chrome).toMatchObject({
      proxiedRecv: 90, proxiedSent: 8, proxiedBytes: 98,
      internetRecv: 100, internetSent: 10, internetTotal: 110,
      lanTotal: 0, scopeTotal: 110, total: 208,
    });
    // QQ: 直连 (recv 167, sent 33 => 200) + 局域网 (recv 6, sent 1 => 7). total 207.
    expect(byApp.QQ).toMatchObject({
      proxiedBytes: 0, internetTotal: 200, lanRecv: 6, lanSent: 1, lanTotal: 7,
      scopeTotal: 207, total: 207,
    });
    // Finder: 局域网 only (110). total 110.
    expect(byApp.Finder).toMatchObject({ lanTotal: 110, proxiedBytes: 0, total: 110 });

    // Single source => everything attributed, no un-attributable bucket.
    expect(body.proxyUnattributed).toBe(0);
    expect(body.socksDbPresent).toBe(true);

    // Σ(app total) reconciles with the rows themselves (one source, no fusion).
    const sum = body.rows.reduce((acc: number, r: { total: number }) => acc + r.total, 0);
    expect(sum).toBe(208 + 207 + 110);
  });

  it("apps degrades to empty when socks_traffic.db is absent (nettop is the only source)", async () => {
    const db = track(seedClash());
    const lsDb = track(seedLs());
    const app = await buildApp({ db, lsDb, config: testConfig() }); // no socksDb
    track({ close: () => void app.close() });

    const res = await app.inject({
      method: "GET",
      url: `/api/total/apps?from=${RANGE.from}&to=${RANGE.to}&sort=total`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.socksDbPresent).toBe(false);
    expect(body.rows).toEqual([]);
    expect(body.proxyUnattributed).toBe(0);
  });

  it("timeseries is single-source (nettop), per-category, and reconciles with apps", async () => {
    const db = track(openAndMigrate(":memory:"));
    const socksDb = track(seedSocks());
    const app = await buildApp({ db, socksDb, config: testConfig() });
    track({ close: () => void app.close() });

    const res = await app.inject({
      method: "GET",
      url: `/api/total/timeseries?from=0&to=${3 * HOUR}&bucket=hour`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();

    // Aligned hour buckets covering [0, 3h): 0h, 1h, 2h. All seed data is at 2h.
    expect(body.buckets).toEqual([0, HOUR, 2 * HOUR]);

    const find = (key: string) => body.series.find((s: { key: string }) => s.key === key);
    // proxy: Chrome 60+30=90 down / 5+3=8 up
    expect(find("proxy").down).toEqual([0, 0, 90]);
    expect(find("proxy").up).toEqual([0, 0, 8]);
    // direct: Chrome 100 + QQ 167 = 267 down / 10 + 33 = 43 up
    expect(find("direct").down).toEqual([0, 0, 267]);
    expect(find("direct").up).toEqual([0, 0, 43]);
    // lan: QQ 6 + Finder 100 = 106 down / 1 + 10 = 11 up
    expect(find("lan").down).toEqual([0, 0, 106]);
    expect(find("lan").up).toEqual([0, 0, 11]);

    // Σ over all series = Σ(app total) from the apps view (one source, no fusion).
    const seriesSum = body.series.reduce(
      (acc: number, s: { down: number[]; up: number[] }) =>
        acc + s.down.reduce((a, n) => a + n, 0) + s.up.reduce((a, n) => a + n, 0),
      0,
    );
    expect(seriesSum).toBe(208 + 207 + 110);
  });

  it("timeseries degrades to empty when socks_traffic.db is absent", async () => {
    const db = track(seedClash());
    const app = await buildApp({ db, lsDb: null, config: testConfig() }); // no socksDb
    track({ close: () => void app.close() });

    const res = await app.inject({
      method: "GET",
      url: `/api/total/timeseries?from=0&to=${3 * HOUR}&bucket=hour`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.buckets).toEqual([]);
    expect(body.series).toEqual([]);
  });

  it("dests view merges Clash public dests with LS private/inbound dests", async () => {
    const db = track(seedClash());
    const lsDb = track(seedLs());
    const app = await buildApp({ db, lsDb, config: testConfig() });
    track({ close: () => void app.close() });

    const res = await app.inject({
      method: "GET",
      url: `/api/total/dests?from=${RANGE.from}&to=${RANGE.to}`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    const byDest = Object.fromEntries(
      body.rows.map((r: { dest: string }) => [r.dest, r]),
    ) as Record<string, { bytes: number; source: string; category: string }>;

    // Clash public dests present.
    expect(byDest["1.1.1.1"]).toMatchObject({ source: "clash", category: "public", bytes: 167 });
    expect(byDest["news.example.com"]).toMatchObject({ source: "clash", category: "public" });
    // LS private + inbound dests merged in.
    expect(byDest["192.168.0.113"]).toMatchObject({ source: "ls", category: "local", bytes: 110 });
    expect(byDest["192.168.0.5"]).toMatchObject({ source: "ls", category: "inbound", bytes: 50 });
    expect(body.lsDbPresent).toBe(true);
  });

  it("health reports LS presence, freshness, bypass and proxy share", async () => {
    const db = track(seedClash());
    const lsDb = track(seedLs());
    const app = await buildApp({ db, lsDb, config: testConfig() });
    track({ close: () => void app.close() });

    const res = await app.inject({
      method: "GET",
      url: `/api/total/health?from=${RANGE.from}&to=${RANGE.to}`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();

    expect(body.lsDbPresent).toBe(true);
    expect(body.lsFresh).toBe(true);
    expect(body.lsStreamAlive).toBe(true);
    expect(body.lsBackfillDone).toBe(true);
    // clashReachable is a live probe (env-dependent) — only assert its shape.
    expect(typeof body.clashReachable).toBe("boolean");
    expect(body.bypassBytes).toBe(17);
    // proxyUnattributed (154) / grandTotal (154 + 110 + 50 + 257 + 17 = 588).
    expect(body.proxyUnattributedShare).toBeCloseTo(154 / 588, 6);
  });

  it("degrades to Clash-only when ls_traffic.db is absent (lsDb=null)", async () => {
    const db = track(seedClash());
    const app = await buildApp({ db, lsDb: null, config: testConfig() });
    track({ close: () => void app.close() });

    const summary = await app.inject({
      method: "GET",
      url: `/api/total/summary?from=${RANGE.from}&to=${RANGE.to}`,
    });
    expect(summary.statusCode).toBe(200);
    const sbody = summary.json();
    // No LS source -> categories collapse to 0; total reduces to Clash direct.
    expect(sbody.byCategory).toEqual({
      proxy_egress: 0,
      core_direct: 0,
      direct_app: 257,
      local: 0,
      inbound: 0,
      bypass: 0,
    });
    expect(sbody.total).toBe(257);
    expect(sbody.sources.ls.present).toBe(false);

    const apps = await app.inject({
      method: "GET",
      url: `/api/total/apps?from=${RANGE.from}&to=${RANGE.to}`,
    });
    expect(apps.statusCode).toBe(200);
    const abody = apps.json();
    expect(abody.lsDbPresent).toBe(false);
    expect(abody.proxyUnattributed).toBe(0);

    const dests = await app.inject({
      method: "GET",
      url: `/api/total/dests?from=${RANGE.from}&to=${RANGE.to}`,
    });
    expect(dests.statusCode).toBe(200);
    expect(dests.json().lsDbPresent).toBe(false);

    const health = await app.inject({ method: "GET", url: "/api/total/health" });
    expect(health.statusCode).toBe(200);
    const hbody = health.json();
    expect(hbody.lsDbPresent).toBe(false);
    expect(hbody.lsFresh).toBe(false);
    expect(hbody.lsLastPollTs).toBeNull();
    expect(hbody.bypassBytes).toBe(0);
  });

  it("validates query params (bad `from` -> 400)", async () => {
    const db = track(seedClash());
    const app = await buildApp({ db, lsDb: null, config: testConfig() });
    track({ close: () => void app.close() });

    const res = await app.inject({ method: "GET", url: "/api/total/summary?from=notanumber" });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("bad_request");
  });

  it("does not break existing /api/* endpoints (additive)", async () => {
    const db = track(seedClash());
    const lsDb = track(seedLs());
    const app = await buildApp({ db, lsDb, config: testConfig() });
    track({ close: () => void app.close() });

    const summary = await app.inject({ method: "GET", url: "/api/summary" });
    expect(summary.statusCode).toBe(200);
    const apps = await app.inject({ method: "GET", url: "/api/apps" });
    expect(apps.statusCode).toBe(200);
  });
});
