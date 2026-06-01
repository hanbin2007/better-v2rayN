/**
 * @bv/server entrypoint.
 *
 * Standalone runner: starts the Fastify HTTP server on 127.0.0.1:8787 and
 * installs graceful-shutdown handlers. Also re-exports the library surface so
 * the server can be embedded/tested programmatically.
 */

import { createLogger } from "@bv/core";
import { start, installSignalHandlers } from "./server.js";

export { start, installSignalHandlers, HOST, PORT } from "./server.js";
export type { RunningServer, StartOptions } from "./server.js";
export { buildApp } from "./app.js";
export type { BuildAppOptions } from "./app.js";

/** Run the server as a standalone process. */
async function main(): Promise<void> {
  const logger = createLogger("server");
  const server = await start({ logger });
  installSignalHandlers(server, logger);
}

// Execute only when run directly (not when imported as a module).
const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === new URL(`file://${process.argv[1]}`).href;
  } catch {
    return false;
  }
})();

if (isMain) {
  main().catch((err) => {
    // The logger may not exist yet if start() failed early; use stderr too.
    console.error("fatal: failed to start server", err);
    process.exit(1);
  });
}
