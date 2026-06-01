/**
 * Clash (sing-box) API client.
 *
 * Uses Node's global `fetch`. Node's fetch deliberately does NOT honour the
 * http_proxy / all_proxy environment variables, so requests reach the local
 * Clash control endpoint (e.g. http://127.0.0.1:10814) directly even when a
 * system proxy is configured.
 */

import { z } from "zod";
import type { ClashConnectionsResponse, ClashHealth } from "../types.js";

/** Zod schema mirroring ClashConnectionsResponse, tolerant of extra fields. */
const ConnectionMetadataSchema = z
  .object({
    processPath: z.string().default(""),
    host: z.string().default(""),
    destinationIP: z.string().default(""),
    destinationPort: z.string().default(""),
    network: z.string().default(""),
    sourceIP: z.string().default(""),
    sourcePort: z.string().default(""),
    type: z.string().default(""),
  })
  .passthrough();

const ConnectionSchema = z.object({
  id: z.string(),
  download: z.number().nonnegative(),
  upload: z.number().nonnegative(),
  chains: z.array(z.string()),
  start: z.string().default(""),
  rule: z.string().default(""),
  metadata: ConnectionMetadataSchema,
});

const ConnectionsResponseSchema = z.object({
  connections: z.array(ConnectionSchema).default([]),
  downloadTotal: z.number().nonnegative().default(0),
  uploadTotal: z.number().nonnegative().default(0),
  memory: z.number().nonnegative().default(0),
});

/** Default request timeout for control-plane calls. */
const DEFAULT_TIMEOUT_MS = 5000;

export interface ClashClientOptions {
  /** Per-request timeout in milliseconds. */
  timeoutMs?: number;
  /** Optional bearer secret (sing-box local API typically has none). */
  secret?: string;
}

/** Build the `/connections` URL from a base endpoint, tolerating trailing slashes. */
function connectionsUrl(endpoint: string): string {
  return new URL("connections", ensureTrailingSlash(endpoint)).toString();
}

function ensureTrailingSlash(endpoint: string): string {
  return endpoint.endsWith("/") ? endpoint : `${endpoint}/`;
}

function authHeaders(secret?: string): Record<string, string> {
  return secret ? { Authorization: `Bearer ${secret}` } : {};
}

/**
 * Fetch and parse the live connections snapshot. Throws on network failure,
 * non-2xx status, or a malformed payload.
 */
export async function getConnections(
  endpoint: string,
  options: ClashClientOptions = {},
): Promise<ClashConnectionsResponse> {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, secret } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(connectionsUrl(endpoint), {
      method: "GET",
      headers: { Accept: "application/json", ...authHeaders(secret) },
      signal: controller.signal,
    });

    if (!res.ok) {
      throw new Error(`Clash API returned HTTP ${res.status} ${res.statusText}`);
    }

    const json: unknown = await res.json();
    return ConnectionsResponseSchema.parse(json);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Lightweight reachability probe. Never throws: returns a structured health
 * object with `reachable: false` and an `error` message on any failure.
 */
export async function ping(
  endpoint: string,
  options: ClashClientOptions = {},
): Promise<ClashHealth> {
  try {
    const res = await getConnections(endpoint, options);
    return {
      reachable: true,
      downloadTotal: res.downloadTotal,
      uploadTotal: res.uploadTotal,
      activeConnections: res.connections.length,
    };
  } catch (err) {
    return {
      reachable: false,
      downloadTotal: 0,
      uploadTotal: 0,
      activeConnections: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
