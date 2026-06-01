/**
 * "全部流量" (all-traffic) merge routes — GET /api/total/*.
 *
 * Implements the server-side two-source merge of the spec
 * (docs/superpowers/specs/2026-05-30-littlesnitch-all-traffic-design.md §3.3,
 * §3.4, §4.4): the existing Clash store (`traffic.db`) is fused with the
 * Little Snitch store (`ls_traffic.db`, opened READ-ONLY) into a single,
 * double-count-free model of every byte crossing the machine.
 *
 * Merge math (§3.3 — mutually exclusive, never double counts):
 *
 *   total =  proxy_egress (LS, xray->VPS)        # real bytes leaving via proxy
 *          + core_direct  (LS, xray->other pub)  # xray direct egress
 *          + local        (LS, per app)          # LAN / loopback / multicast
 *          + inbound      (LS, per app)          # someone connected to us
 *          + Clash chain=direct (per app)        # TUN-routed direct app traffic
 *
 *   - Clash chain=proxy is DELIBERATELY EXCLUDED: it is the plaintext layer of
 *     proxy_egress and counting it would double the proxy bytes.
 *   - LS app_public is NOT summed into total directly; it only feeds `bypass` =
 *     the subset of LS public dests with NO matching Clash record (suspected
 *     proxy bypass, §3.5). bypass IS added to total.
 *
 * Graceful degradation (§4.4): when `ls_traffic.db` is absent the LS handle is
 * null and every endpoint returns Clash-only figures with `lsDbPresent:false`.
 * The LS categories collapse to 0 and `total` reduces to Clash chain=direct —
 * the old behaviour, never a 500.
 *
 * These routes are ADDITIVE: they register alongside the existing /api/*
 * handlers and never modify them.
 */

import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { ZodError } from "zod";
import {
  getApps,
  getDests,
  getSummary,
  getLsCategoryTotals,
  getLsCollectorStatus,
  getSocksPerApp,
  getSocksPerAppByCategory,
  getSocksTimeseries,
  classifyDestType,
  isDomain,
  ping,
  getSettings,
  type Db,
  type Config,
  type LsDb,
  type SocksDb,
  type LsCategory,
  type LsCategoryTotals,
} from "@bv/core";
import { TotalQuerySchema, TotalAppsQuerySchema, TotalTimeseriesQuerySchema } from "../schemas.js";

/** How recent the LS collector's last poll must be to count as "fresh" (2 min). */
const LS_FRESH_MS = 2 * 60_000;

/** Runtime dependencies injected into the total routes. */
export interface TotalDeps {
  /** The Clash store (already opened by the server; never closed here). */
  db: Db;
  /**
   * The Little Snitch store opened READ-ONLY, or null when `ls_traffic.db` is
   * absent (collector not installed / not yet run) — degrade to Clash-only.
   */
  lsDb: LsDb | null;
  /**
   * The SOCKS-proxied per-app store opened READ-ONLY, or null when
   * `socks_traffic.db` is absent (collector not installed / not yet run) —
   * proxied attribution then falls back to the Clash chain=proxy bytes only.
   */
  socksDb: SocksDb | null;
  config: Config;
  /** Override the clock (tests). */
  now?: () => number;
}

/** A category->bytes map for the LS source, defaulting every category to 0. */
type LsCategoryMap = Record<LsCategory, { down: number; up: number; total: number }>;

function emptyLsCategoryMap(): LsCategoryMap {
  const zero = { down: 0, up: 0, total: 0 };
  return {
    proxy_egress: { ...zero },
    core_direct: { ...zero },
    local: { ...zero },
    inbound: { ...zero },
    app_public: { ...zero },
  };
}

function toLsCategoryMap(rows: readonly LsCategoryTotals[]): LsCategoryMap {
  const map = emptyLsCategoryMap();
  for (const r of rows) {
    map[r.category] = { down: r.down, up: r.up, total: r.total };
  }
  return map;
}

/** One LS public dest with its bytes (for the bypass cross-check). */
interface LsPublicDest {
  dest: string;
  bytes: number;
}

/**
 * LS `app_public` traffic grouped by destination, over [from, to). Reads the
 * minute+hour union directly through the read-only sqlite handle (mirrors the
 * core getDests UNION; kept here so @bv/core stays untouched — additive only).
 * Returns [] when no LS handle.
 */
function getLsAppPublicDests(lsDb: LsDb | null, from: number, to: number): LsPublicDest[] {
  if (!lsDb) return [];
  const rows = lsDb.sqlite
    .prepare(
      `SELECT dest, COALESCE(SUM(bytes_down + bytes_up), 0) AS bytes FROM (
         SELECT dest, category, bytes_down, bytes_up
           FROM ls_traffic_minute WHERE ts_min >= ? AND ts_min < ?
         UNION ALL
         SELECT dest, category, bytes_down, bytes_up
           FROM ls_traffic_hour WHERE ts_hour >= ? AND ts_hour < ?
       )
       WHERE category = 'app_public'
       GROUP BY dest
       ORDER BY bytes DESC, dest ASC`,
    )
    .all(from, to, from, to) as { dest: string; bytes: number }[];
  return rows.map((r) => ({ dest: r.dest, bytes: numOf(r.bytes) }));
}

/** Coerce a possibly-null/NaN value into a non-negative integer. */
function numOf(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Egress split by DESTINATION SCOPE — "what actually left this machine to the
 * internet, with LAN separated". Single-source (Little Snitch, sing-box mirror
 * already dropped at collection), classified purely by destination:
 *   - internet = dest is public  (proxied = the xray->VPS tunnel; direct = rest)
 *   - lan      = dest is private / loopback / link-local / multicast
 * `sent` = bytes_up (left the machine), `recv` = bytes_down (came in). This is
 * the user-facing "跑掉的流量(局域网分开)" view; it does not use Clash (LS sees
 * every socket), so there is no cross-source double counting.
 */
interface EgressScope {
  internet: {
    sent: number;
    recv: number;
    total: number;
    proxied: { sent: number; recv: number; total: number };
    direct: { sent: number; recv: number; total: number };
  };
  lan: { sent: number; recv: number; total: number };
}

function emptyEgressScope(): EgressScope {
  return {
    internet: {
      sent: 0,
      recv: 0,
      total: 0,
      proxied: { sent: 0, recv: 0, total: 0 },
      direct: { sent: 0, recv: 0, total: 0 },
    },
    lan: { sent: 0, recv: 0, total: 0 },
  };
}

function getLsEgressScope(lsDb: LsDb | null, from: number, to: number): EgressScope {
  const out = emptyEgressScope();
  if (!lsDb) return out;
  const rows = lsDb.sqlite
    .prepare(
      `SELECT dest, category,
              COALESCE(SUM(bytes_up), 0)   AS up,
              COALESCE(SUM(bytes_down), 0) AS dn
         FROM (
           SELECT dest, category, bytes_down, bytes_up
             FROM ls_traffic_minute WHERE ts_min >= ? AND ts_min < ?
           UNION ALL
           SELECT dest, category, bytes_down, bytes_up
             FROM ls_traffic_hour WHERE ts_hour >= ? AND ts_hour < ?
         )
         GROUP BY dest, category`,
    )
    .all(from, to, from, to) as { dest: string; category: string; up: number; dn: number }[];

  for (const r of rows) {
    const up = numOf(r.up);
    const dn = numOf(r.dn);
    if (classifyDestType(r.dest) === "public") {
      out.internet.sent += up;
      out.internet.recv += dn;
      const bucket = r.category === "proxy_egress" ? out.internet.proxied : out.internet.direct;
      bucket.sent += up;
      bucket.recv += dn;
    } else {
      out.lan.sent += up;
      out.lan.recv += dn;
    }
  }
  out.internet.total = out.internet.sent + out.internet.recv;
  out.internet.proxied.total = out.internet.proxied.sent + out.internet.proxied.recv;
  out.internet.direct.total = out.internet.direct.sent + out.internet.direct.recv;
  out.lan.total = out.lan.sent + out.lan.recv;
  return out;
}

/**
 * The set of Clash destinations seen in the window (any chain). Used to decide
 * whether an LS app_public dest is "covered" by Clash or is a bypass.
 */
function clashDestSet(db: Db, from: number, to: number): Set<string> {
  const { rows } = getDests(db, { from, to, chain: "all" });
  const set = new Set<string>();
  for (const r of rows) set.add(r.dest);
  return set;
}

/**
 * Compute the `bypass` total: LS app_public dests whose dest does NOT appear in
 * the Clash dest set (a suspected proxy-bypass, §3.5). Public dests covered by
 * Clash (direct or proxy) are already accounted for via Clash chain=direct /
 * proxy_egress, so only the un-covered remainder is added.
 */
function computeBypass(
  lsDb: LsDb | null,
  db: Db,
  from: number,
  to: number,
): { bypassBytes: number; bypassDests: LsPublicDest[] } {
  if (!lsDb) return { bypassBytes: 0, bypassDests: [] };
  const lsPublic = getLsAppPublicDests(lsDb, from, to);
  if (lsPublic.length === 0) return { bypassBytes: 0, bypassDests: [] };

  const clash = clashDestSet(db, from, to);
  let bypassBytes = 0;
  const bypassDests: LsPublicDest[] = [];
  for (const d of lsPublic) {
    if (!clash.has(d.dest)) {
      bypassBytes += d.bytes;
      bypassDests.push(d);
    }
  }
  return { bypassBytes, bypassDests };
}

// ---------------------------------------------------------------------------
// Shared note copy
// ---------------------------------------------------------------------------

const OVERHEAD_NOTE =
  "proxy_egress counts encrypted bytes leaving via the SOCKS/xray tunnel " +
  "(includes protocol overhead) and is reported as a single un-attributed " +
  "total, not split per app. Clash chain=proxy (the plaintext layer) is " +
  "excluded from the total to avoid double counting.";

// ---------------------------------------------------------------------------
// Plugin
// ---------------------------------------------------------------------------

export function buildTotalPlugin(deps: TotalDeps): FastifyPluginAsync {
  const { db, lsDb, socksDb, config } = deps;
  const now = deps.now ?? Date.now;
  const lsDbPresent = lsDb !== null;
  const socksDbPresent = socksDb !== null;

  const plugin: FastifyPluginAsync = async (app: FastifyInstance) => {
    // Same zod-aware error handler shape as the main API plugin.
    app.setErrorHandler((err, _req, reply) => {
      if (err instanceof ZodError) {
        reply.status(400).send({
          error: "bad_request",
          message: "Invalid request parameters",
          issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
        });
        return;
      }
      app.log.error({ err }, "unhandled /api/total route error");
      reply.status(500).send({ error: "internal_error", message: "Internal server error" });
    });

    // -- GET /api/total/summary -------------------------------------------
    app.get("/api/total/summary", async (req) => {
      const { from, to } = TotalQuerySchema.parse(req.query);

      const ls = lsDb
        ? toLsCategoryMap(getLsCategoryTotals(lsDb, { from, to }))
        : emptyLsCategoryMap();

      // Clash chain=direct per the summary (TUN direct app traffic). proxy is
      // intentionally NOT summed into total.
      const summary = getSummary(db, { from, to });
      const clashDirect = numOf(summary.directDown) + numOf(summary.directUp);
      const clashProxy = numOf(summary.proxyDown) + numOf(summary.proxyUp);

      const { bypassBytes } = computeBypass(lsDb, db, from, to);

      // Destination-scope egress: "what left the machine to the internet, LAN
      // separated" (sent/recv). Single-source LS, classified by dest.
      const scope = getLsEgressScope(lsDb, from, to);

      const byCategory = {
        proxy_egress: ls.proxy_egress.total,
        core_direct: ls.core_direct.total,
        direct_app: clashDirect,
        local: ls.local.total,
        inbound: ls.inbound.total,
        bypass: bypassBytes,
      };

      const total =
        byCategory.proxy_egress +
        byCategory.core_direct +
        byCategory.direct_app +
        byCategory.local +
        byCategory.inbound +
        byCategory.bypass;

      return {
        from,
        to,
        total,
        byCategory,
        sources: {
          clash: {
            directBytes: clashDirect,
            // proxyBytes is reported for transparency but NOT counted in total.
            proxyBytes: clashProxy,
          },
          ls: {
            present: lsDbPresent,
            proxyEgress: ls.proxy_egress.total,
            coreDirect: ls.core_direct.total,
            local: ls.local.total,
            inbound: ls.inbound.total,
            appPublic: ls.app_public.total,
          },
        },
        // "跑掉的流量(局域网分开)": egress by destination scope, sent vs recv.
        scope,
        overheadNote: OVERHEAD_NOTE,
      };
    });

    // -- GET /api/total/apps ----------------------------------------------
    app.get("/api/total/apps", async (req) => {
      const { from, to, sort } = TotalAppsQuerySchema.parse(req.query);

      // SINGLE SOURCE: nettop per-app, per-category. An app always writes to its
      // own socket first; proxy/TUN routing happens underneath. nettop counts at
      // the socket layer, so one consistent source sees each app's TOTAL traffic
      // regardless of path — 代理 (loopback :10808) / 直连 (public) / 局域网
      // (private). No cross-source fusion => self-consistent, Σ(apps) = total.
      const cats = socksDb ? getSocksPerAppByCategory(socksDb, { from, to }) : [];

      interface AppAgg {
        proxyDown: number; proxyUp: number;
        directDown: number; directUp: number;
        lanDown: number; lanUp: number;
      }
      const byApp = new Map<string, AppAgg>();
      for (const r of cats) {
        let a = byApp.get(r.app);
        if (!a) {
          a = { proxyDown: 0, proxyUp: 0, directDown: 0, directUp: 0, lanDown: 0, lanUp: 0 };
          byApp.set(r.app, a);
        }
        if (r.category === "proxy") { a.proxyDown += r.down; a.proxyUp += r.up; }
        else if (r.category === "direct") { a.directDown += r.down; a.directUp += r.up; }
        else if (r.category === "lan") { a.lanDown += r.down; a.lanUp += r.up; }
      }

      // Friendly display names where Clash/app_meta has them (nettop names are
      // already normalized, so this is only a nicety).
      const displayByApp = new Map<string, string>();
      for (const r of getApps(db, { from, to, chain: "all", sort: "total" }).rows) {
        if (r.displayName) displayByApp.set(r.app, r.displayName);
      }

      const rows = [...byApp.entries()].map(([appName, a]) => {
        const internetSent = a.directUp;
        const internetRecv = a.directDown;
        const lanSent = a.lanUp;
        const lanRecv = a.lanDown;
        const proxiedSent = a.proxyUp;
        const proxiedRecv = a.proxyDown;
        const proxiedBytes = a.proxyDown + a.proxyUp;
        const internetTotal = internetSent + internetRecv;
        const lanTotal = lanSent + lanRecv;
        const scopeTotal = internetTotal + lanTotal;
        return {
          app: appName,
          displayName: displayByApp.get(appName) ?? appName,
          // total / 合计 = everything attributed to this app, one source.
          total: scopeTotal + proxiedBytes,
          internetSent,
          internetRecv,
          internetTotal,
          lanSent,
          lanRecv,
          lanTotal,
          scopeTotal,
          proxiedSent,
          proxiedRecv,
          proxiedBytes,
        };
      });

      rows.sort((a, b) => {
        if (sort === "direct") return b.internetTotal - a.internetTotal;
        if (sort === "local") return b.lanTotal - a.lanTotal;
        if (sort === "inbound") return b.internetRecv - a.internetRecv;
        return b.total - a.total || a.app.localeCompare(b.app);
      });

      return {
        from,
        to,
        rows,
        lsDbPresent,
        socksDbPresent,
        // Single-source nettop attributes every app's traffic, so there is no
        // un-attributable bucket on this page. Kept (0) for response back-compat.
        proxyUnattributed: 0,
        proxyEgressBytes: 0,
        coreDirectBytes: 0,
      };
    });

    // -- GET /api/total/timeseries ----------------------------------------
    // SINGLE SOURCE nettop口径 trend: per-category (代理 / 直连 / 局域网) bytes
    // over time. Same store as /api/total/apps, so the trend reconciles with the
    // per-app table and the headline. Degrades to an empty series (never 500)
    // when the socks store is absent.
    app.get("/api/total/timeseries", async (req) => {
      const { from, to, bucket } = TotalTimeseriesQuerySchema.parse(req.query);
      if (!socksDb) return { from, to, bucket, buckets: [], series: [] };
      const ts = getSocksTimeseries(socksDb, { from, to }, bucket);
      return { from, to, bucket, buckets: ts.buckets, series: ts.series };
    });

    // -- GET /api/total/dests ---------------------------------------------
    app.get("/api/total/dests", async (req) => {
      const { from, to } = TotalQuerySchema.parse(req.query);

      // Public dests from Clash (with geo + chain split).
      const clash = getDests(db, { from, to, chain: "all" });
      const clashDestKeys = new Set(clash.rows.map((r) => r.dest));

      // Private / inbound dests from LS (local + inbound categories), merged in.
      const lsLocalInbound = lsDb ? getLsLocalInboundDests(lsDb, from, to) : [];

      const rows: TotalDestRow[] = clash.rows.map((r) => ({
        dest: r.dest,
        isDomain: r.isDomain,
        bytes: numOf(r.total),
        source: "clash",
        category: "public",
        country: r.country,
        countryName: r.countryName,
        appCount: numOf(r.appCount),
      }));

      for (const d of lsLocalInbound) {
        // LS local/inbound dests are private/loopback/etc — never in Clash —
        // but de-dup defensively against the Clash key set.
        if (clashDestKeys.has(d.dest)) continue;
        rows.push({
          dest: d.dest,
          isDomain: isDomain(d.dest),
          bytes: d.bytes,
          source: "ls",
          category: d.category,
          country: null,
          countryName: null,
          appCount: 0,
        });
      }

      rows.sort((a, b) => b.bytes - a.bytes || a.dest.localeCompare(b.dest));

      return { from, to, rows, lsDbPresent };
    });

    // -- GET /api/total/health --------------------------------------------
    // bypass / proxy-share are computed over the requested window; defaults to
    // the last 24h (to=now, from=now-24h) via the shared range schema.
    app.get("/api/total/health", async (req) => {
      const { from, to } = TotalQuerySchema.parse(req.query);

      const status = lsDb ? getLsCollectorStatus(lsDb) : null;
      const lsLastPollTs = status?.lastPollTs ?? null;
      // Freshness is relative to wall-clock now (not the query window).
      const lsFresh = lsLastPollTs !== null && now() - lsLastPollTs <= LS_FRESH_MS;

      // Live Clash reachability (never throws).
      const clash = await ping(getSettings(db).clashEndpoint, { timeoutMs: 1500 });

      const lsCat = lsDb
        ? toLsCategoryMap(getLsCategoryTotals(lsDb, { from, to }))
        : emptyLsCategoryMap();
      const { bypassBytes } = computeBypass(lsDb, db, from, to);

      const summary = getSummary(db, { from, to });
      const clashDirect = numOf(summary.directDown) + numOf(summary.directUp);
      const proxyUnattributed = lsCat.proxy_egress.total + lsCat.core_direct.total;
      const grandTotal =
        proxyUnattributed +
        lsCat.local.total +
        lsCat.inbound.total +
        clashDirect +
        bypassBytes;
      const proxyUnattributedShare = grandTotal > 0 ? proxyUnattributed / grandTotal : 0;

      return {
        lsDbPresent,
        lsLastPollTs,
        lsFresh,
        lsStreamAlive: status?.streamAlive ?? false,
        lsBackfillDone: status?.backfillDone ?? false,
        clashReachable: clash.reachable,
        bypassBytes,
        proxyUnattributedShare,
      };
    });
  };

  void config; // reserved for future per-route config use (e.g. proxyEndpoints)
  return plugin;
}

// ---------------------------------------------------------------------------
// LS per-app aggregation (local + inbound), via the read-only handle.
// ---------------------------------------------------------------------------

interface LsAppAgg {
  local: number;
  inbound: number;
}

/**
 * Sum LS `local` + `inbound` bytes per app over the window from the minute+hour
 * union. proxy_egress / core_direct (app='xray') are intentionally excluded
 * here — they are surfaced as the un-attributed proxy bucket, not per app.
 */
function aggregateLsPerApp(lsDb: LsDb, from: number, to: number): Map<string, LsAppAgg> {
  const rows = lsDb.sqlite
    .prepare(
      `SELECT app, category, COALESCE(SUM(bytes_down + bytes_up), 0) AS bytes FROM (
         SELECT app, category, bytes_down, bytes_up
           FROM ls_traffic_minute WHERE ts_min >= ? AND ts_min < ?
         UNION ALL
         SELECT app, category, bytes_down, bytes_up
           FROM ls_traffic_hour WHERE ts_hour >= ? AND ts_hour < ?
       )
       WHERE category IN ('local', 'inbound')
       GROUP BY app, category`,
    )
    .all(from, to, from, to) as { app: string; category: string; bytes: number }[];

  const map = new Map<string, LsAppAgg>();
  for (const r of rows) {
    let agg = map.get(r.app);
    if (!agg) {
      agg = { local: 0, inbound: 0 };
      map.set(r.app, agg);
    }
    if (r.category === "local") agg.local += numOf(r.bytes);
    else if (r.category === "inbound") agg.inbound += numOf(r.bytes);
  }
  return map;
}

// ---------------------------------------------------------------------------
// SOCKS-proxied per-app aggregation (nettop on the xray:10808 loopback).
// ---------------------------------------------------------------------------

/** Per-app SOCKS-proxied payload: sent (up) / recv (down). */
interface SocksAppAgg {
  proxiedSent: number;
  proxiedRecv: number;
}

/**
 * Per-app SOCKS-proxied payload over the window via the core `getSocksPerApp`
 * read primitive. `proxiedRecv` = down (proxy->app), `proxiedSent` = up
 * (app->proxy). Returns an empty map when no socks db is present (degrade:
 * proxied attribution falls back to Clash chain=proxy only). Never throws.
 */
function aggregateSocksPerApp(
  socksDb: SocksDb | null,
  from: number,
  to: number,
): Map<string, SocksAppAgg> {
  const map = new Map<string, SocksAppAgg>();
  if (!socksDb) return map;
  const rows = getSocksPerApp(socksDb, { from, to });
  for (const r of rows) {
    map.set(r.app, { proxiedSent: numOf(r.up), proxiedRecv: numOf(r.down) });
  }
  return map;
}

/** Per-app egress split by destination scope (internet vs LAN), sent/recv. */
interface LsAppScope {
  internetSent: number;
  internetRecv: number;
  lanSent: number;
  lanRecv: number;
}

/**
 * Per-app egress by DESTINATION SCOPE, matching the Overview's "跑掉的流量"
 * model. Only real-app categories (local / inbound / app_public) — the
 * un-attributable proxy bulk (proxy_egress / core_direct = xray) stays in the
 * footer, never a per-app row. `sent`=bytes_up (↑left), `recv`=bytes_down (↓).
 * Note: an app's PROXIED internet traffic is invisible here (SOCKS loopback);
 * its `internet*` is its DIRECT-to-public traffic only.
 */
function aggregateLsPerAppScope(lsDb: LsDb, from: number, to: number): Map<string, LsAppScope> {
  const rows = lsDb.sqlite
    .prepare(
      `SELECT app, dest,
              COALESCE(SUM(bytes_up), 0)   AS up,
              COALESCE(SUM(bytes_down), 0) AS dn
         FROM (
           SELECT app, dest, category, bytes_down, bytes_up
             FROM ls_traffic_minute WHERE ts_min >= ? AND ts_min < ?
           UNION ALL
           SELECT app, dest, category, bytes_down, bytes_up
             FROM ls_traffic_hour WHERE ts_hour >= ? AND ts_hour < ?
         )
         WHERE category IN ('local', 'inbound', 'app_public')
         GROUP BY app, dest`,
    )
    .all(from, to, from, to) as { app: string; dest: string; up: number; dn: number }[];

  const map = new Map<string, LsAppScope>();
  for (const r of rows) {
    let agg = map.get(r.app);
    if (!agg) {
      agg = { internetSent: 0, internetRecv: 0, lanSent: 0, lanRecv: 0 };
      map.set(r.app, agg);
    }
    const up = numOf(r.up);
    const dn = numOf(r.dn);
    if (classifyDestType(r.dest) === "public") {
      agg.internetSent += up;
      agg.internetRecv += dn;
    } else {
      agg.lanSent += up;
      agg.lanRecv += dn;
    }
  }
  return map;
}

// ---------------------------------------------------------------------------
// LS local/inbound dests (for /api/total/dests).
// ---------------------------------------------------------------------------

interface TotalDestRow {
  dest: string;
  isDomain: boolean;
  bytes: number;
  source: "clash" | "ls";
  category: "public" | "local" | "inbound";
  country: string | null;
  countryName: string | null;
  appCount: number;
}

interface LsDestRow {
  dest: string;
  category: "local" | "inbound";
  bytes: number;
}

/** LS local + inbound traffic grouped by dest (the private / inbound view). */
function getLsLocalInboundDests(lsDb: LsDb, from: number, to: number): LsDestRow[] {
  const rows = lsDb.sqlite
    .prepare(
      `SELECT dest, category, COALESCE(SUM(bytes_down + bytes_up), 0) AS bytes FROM (
         SELECT dest, category, bytes_down, bytes_up
           FROM ls_traffic_minute WHERE ts_min >= ? AND ts_min < ?
         UNION ALL
         SELECT dest, category, bytes_down, bytes_up
           FROM ls_traffic_hour WHERE ts_hour >= ? AND ts_hour < ?
       )
       WHERE category IN ('local', 'inbound')
       GROUP BY dest, category
       ORDER BY bytes DESC, dest ASC`,
    )
    .all(from, to, from, to) as { dest: string; category: string; bytes: number }[];

  return rows.map((r) => ({
    dest: r.dest,
    category: r.category === "inbound" ? "inbound" : "local",
    bytes: numOf(r.bytes),
  }));
}
