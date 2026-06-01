/**
 * API routes plugin.
 *
 * Implements the shared HTTP contract. Every handler validates its inputs with
 * zod (see ../schemas.ts), delegates aggregation to the `@bv/core` read
 * queries, and shapes responses EXACTLY as specified in the contract. No CORS
 * is configured (same origin / dev proxy).
 */

import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { ZodError } from "zod";
import {
  getSummary,
  getApps,
  getDests,
  getTimeseries,
  getGeo,
  getInsights,
  getHealthBits,
  getSettings,
  putSettings,
  ping,
  isDomain,
  type Db,
  type Config,
  type HealthResponse,
  type SummaryResponse,
  type GeoResponse,
  type InsightsResponse,
  type LiveResponse,
} from "@bv/core";
import {
  SummaryQuerySchema,
  AppsQuerySchema,
  DestsQuerySchema,
  TimeseriesQuerySchema,
  GeoQuerySchema,
  InsightsQuerySchema,
  SettingsSchema,
  LiveResponseSchema,
  GeoResponseSchema,
  InsightsResponseSchema,
} from "../schemas.js";
import { LiveTracker } from "../live.js";

/** Runtime dependencies injected into the API routes. */
export interface ApiDeps {
  db: Db;
  config: Config;
  /**
   * Whether the collector is considered actively collecting. The server has no
   * direct handle on the collector process, so freshness of the last poll is
   * used as the signal: a poll within `collectingStaleMs` => collecting.
   */
  collectingStaleMs?: number;
}

/** Default freshness window for the `collecting` health signal (15s). */
const DEFAULT_COLLECTING_STALE_MS = 15_000;

/** Window used to compute the live sniffing hit-rate from recent dests (5 min). */
const SNIFFING_WINDOW_MS = 5 * 60_000;

/**
 * Compute the sniffing hit-rate from recent destinations: the share of distinct
 * destinations (within the window) whose key is a domain rather than a bare IP.
 * Falls back to the DB-derived counter value when there are no recent dests.
 */
function computeSniffingHitRate(db: Db, nowMs: number, dbFallback: number): number {
  const from = nowMs - SNIFFING_WINDOW_MS;
  const { rows } = getDests(db, { from, to: nowMs, chain: "all" });
  if (rows.length === 0) return clampRate(dbFallback);
  const withDomain = rows.reduce((acc, r) => acc + (isDomain(r.dest) ? 1 : 0), 0);
  return clampRate(withDomain / rows.length);
}

function clampRate(n: number): number {
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n >= 1 ? 1 : n;
}

export function buildApiPlugin(deps: ApiDeps): FastifyPluginAsync {
  const { db, config } = deps;
  const collectingStaleMs = deps.collectingStaleMs ?? DEFAULT_COLLECTING_STALE_MS;

  // Single in-memory live tracker per server: holds the last Clash snapshot so
  // successive /api/live requests can compute bytes/sec deltas.
  const liveTracker = new LiveTracker({ getSettings: () => getSettings(db) });

  const plugin: FastifyPluginAsync = async (app: FastifyInstance) => {
    // Translate zod validation failures into 400s with a stable error shape.
    app.setErrorHandler((err, _req, reply) => {
      if (err instanceof ZodError) {
        reply.status(400).send({
          error: "bad_request",
          message: "Invalid request parameters",
          issues: err.issues.map((i) => ({
            path: i.path.join("."),
            message: i.message,
          })),
        });
        return;
      }
      app.log.error({ err }, "unhandled route error");
      reply.status(500).send({ error: "internal_error", message: "Internal server error" });
    });

    // GET /api/summary?from&to
    app.get("/api/summary", async (req): Promise<SummaryResponse> => {
      const range = SummaryQuerySchema.parse(req.query);
      const summary = getSummary(db, range);

      // activeConnections is a point-in-time figure best sourced from a live
      // probe; the DB read layer returns 0 for it by design. Overlay the live
      // value when Clash is reachable.
      const health = await ping(getSettings(db).clashEndpoint, { timeoutMs: 1500 });
      return {
        ...summary,
        activeConnections: health.reachable
          ? health.activeConnections
          : summary.activeConnections,
      };
    });

    // GET /api/apps?from&to&chain&sort
    app.get("/api/apps", async (req) => {
      const q = AppsQuerySchema.parse(req.query);
      return getApps(db, q);
    });

    // GET /api/dests?from&to&app?&chain
    app.get("/api/dests", async (req) => {
      const q = DestsQuerySchema.parse(req.query);
      return getDests(db, q);
    });

    // GET /api/timeseries?from&to&groupBy&bucket&app?&dest?
    app.get("/api/timeseries", async (req) => {
      const q = TimeseriesQuerySchema.parse(req.query);
      return getTimeseries(db, q);
    });

    // GET /api/live -> overall + per-connection bytes/sec, enriched with geo.
    app.get("/api/live", async (): Promise<LiveResponse> => {
      try {
        const live = await liveTracker.compute();
        return LiveResponseSchema.parse(live);
      } catch (err) {
        // Clash unreachable / malformed: degrade to an empty live frame rather
        // than 500ing the polling client. Keeps the cockpit resilient.
        app.log.warn({ err }, "live snapshot unavailable; returning empty frame");
        return { down: 0, up: 0, activeConnections: 0, connections: [] };
      }
    });

    // GET /api/geo?from&to&chain&groupBy=country
    app.get("/api/geo", async (req): Promise<GeoResponse> => {
      const q = GeoQuerySchema.parse(req.query);
      return GeoResponseSchema.parse(getGeo(db, q));
    });

    // GET /api/insights?from&to
    app.get("/api/insights", async (req): Promise<InsightsResponse> => {
      const q = InsightsQuerySchema.parse(req.query);
      return InsightsResponseSchema.parse(getInsights(db, q));
    });

    // GET /api/health
    app.get("/api/health", async (): Promise<HealthResponse> => {
      const now = Date.now();
      const settings = getSettings(db);
      const bits = getHealthBits(db);

      // Live Clash reachability probe (never throws).
      const clash = await ping(settings.clashEndpoint, { timeoutMs: 1500 });

      // collecting: derived from poll freshness (the server cannot see the
      // collector process directly).
      const collecting =
        bits.lastPollTs !== null && now - bits.lastPollTs <= collectingStaleMs;

      // sniffingHitRate: computed from recent dests (share with a domain key),
      // falling back to the DB-derived counter when there are no recent dests.
      const sniffingHitRate = computeSniffingHitRate(db, now, bits.sniffingHitRate);

      return {
        clashReachable: clash.reachable,
        collecting,
        lastPollTs: bits.lastPollTs,
        sniffingHitRate,
        excludedProcesses: bits.excludedProcesses,
      };
    });

    // GET /api/settings
    app.get("/api/settings", async () => getSettings(db));

    // PUT /api/settings
    app.put("/api/settings", async (req) => {
      const body = SettingsSchema.parse(req.body);
      putSettings(db, body);
      return { ok: true as const };
    });
  };

  void config; // reserved for future per-route config use
  return plugin;
}
