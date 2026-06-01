/**
 * Fastify application factory.
 *
 * Composes the HTTP app: pino logging (via the shared core logger), the API
 * routes plugin, and (in production, when present) static frontend serving.
 * The factory is side-effect free apart from constructing the Fastify instance
 * — listening is the caller's job (see server.ts).
 */

import Fastify, { type FastifyInstance, type FastifyBaseLogger } from "fastify";
import { createLogger, type Db, type Config, type Logger, type LsDb, type SocksDb } from "@bv/core";
import { buildApiPlugin } from "./routes/api.js";
import { buildTotalPlugin } from "./routes/total.js";
import { registerStatic } from "./routes/static.js";

export interface BuildAppOptions {
  db: Db;
  config: Config;
  /**
   * The Little Snitch store opened READ-ONLY, or null when `ls_traffic.db` is
   * absent. Passed through to the /api/total/* merge routes; null => Clash-only
   * degradation.
   */
  lsDb?: LsDb | null;
  /**
   * The SOCKS-proxied per-app store opened READ-ONLY, or null when
   * `socks_traffic.db` is absent. Passed through to the /api/total/* merge
   * routes; null => proxied attribution falls back to Clash chain=proxy only.
   */
  socksDb?: SocksDb | null;
  /** Directory of the built frontend (served in production if it exists). */
  distDir?: string;
  /** Inject a logger for tests; defaults to a child of the core root logger. */
  logger?: Logger;
  /** Freshness window for the `collecting` health signal. */
  collectingStaleMs?: number;
}

/**
 * Build a fully-wired Fastify app. Caller is responsible for `listen()` and
 * `close()`.
 */
export async function buildApp(opts: BuildAppOptions): Promise<FastifyInstance> {
  const logger = opts.logger ?? createLogger("server");

  // Reuse the shared pino logger. It is widened to FastifyBaseLogger so the
  // instance keeps the default FastifyInstance generic shape (otherwise the
  // concrete pino Logger type leaks into every route/plugin signature).
  const app = Fastify({
    loggerInstance: logger as unknown as FastifyBaseLogger,
    disableRequestLogging: false,
    bodyLimit: 1_048_576, // 1 MiB — settings payloads are tiny.
  });

  // Never let the browser cache dynamic API responses. Without this, browsers
  // (notably Safari) heuristically cache GET /api/* and serve a STALE snapshot,
  // so /api/live appears frozen and polling has no effect. Registered on the
  // root before the route plugins so it is inherited by every /api context.
  // Static assets are untouched (only /api/* is marked no-store).
  app.addHook("onSend", async (req, reply, payload) => {
    if (req.url.startsWith("/api/")) {
      reply.header("Cache-Control", "no-store");
    }
    return payload;
  });

  // API routes (registered under their own encapsulation context so the API
  // error handler does not leak to static routes).
  await app.register(buildApiPlugin({
    db: opts.db,
    config: opts.config,
    collectingStaleMs: opts.collectingStaleMs,
  }));

  // "全部流量" merge routes (/api/total/*) — additive; own encapsulation so its
  // error handler is isolated. Degrades to Clash-only when lsDb is null.
  await app.register(buildTotalPlugin({
    db: opts.db,
    lsDb: opts.lsDb ?? null,
    socksDb: opts.socksDb ?? null,
    config: opts.config,
  }));

  // Static frontend (guarded) + SPA fallback. When skipped, install a JSON
  // 404 handler so unknown routes stay machine-readable.
  let staticEnabled = false;
  if (opts.distDir) {
    staticEnabled = await registerStatic(app, opts.distDir, logger);
  }
  if (!staticEnabled) {
    app.setNotFoundHandler((req, reply) => {
      reply
        .status(404)
        .send({ error: "not_found", message: `Cannot ${req.method} ${req.url}` });
    });
  }

  return app;
}
