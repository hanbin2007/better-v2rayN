/**
 * Static frontend serving (production only, guarded).
 *
 * Registers @fastify/static to serve the built SPA from `web/dist` when that
 * directory exists. A catch-all falls back to index.html for client-side
 * routing, but only for non-/api paths so API 404s remain JSON.
 */

import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import fastifyStatic from "@fastify/static";
import type { FastifyInstance } from "fastify";
import type { Logger } from "@bv/core";

/**
 * Register static serving if `distDir` is a real directory. Returns true when
 * static serving was enabled, false when skipped (dir missing).
 */
export async function registerStatic(
  app: FastifyInstance,
  distDir: string,
  log: Logger,
): Promise<boolean> {
  if (!dirExists(distDir)) {
    log.info({ distDir }, "frontend dist not found; skipping static serving (API-only)");
    return false;
  }

  await app.register(fastifyStatic, {
    root: distDir,
    prefix: "/",
    index: ["index.html"],
    // wildcard:true serves files dynamically from disk per request, so a
    // frontend rebuild (new hashed asset names) is picked up without a server
    // restart. wildcard:false globs the dir once at registration and would
    // return the SPA fallback (text/html) for any asset added afterwards,
    // breaking module loading after a rebuild.
    wildcard: true,
  });

  const indexPath = join(distDir, "index.html");
  const hasIndex = existsSync(indexPath);

  // SPA fallback: serve index.html for unmatched non-API GET routes.
  app.setNotFoundHandler((req, reply) => {
    if (req.method === "GET" && !req.url.startsWith("/api/") && hasIndex) {
      reply.type("text/html");
      return reply.sendFile("index.html");
    }
    reply.status(404).send({ error: "not_found", message: `Cannot ${req.method} ${req.url}` });
  });

  log.info({ distDir }, "serving static frontend");
  return true;
}

function dirExists(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isDirectory();
  } catch {
    return false;
  }
}
