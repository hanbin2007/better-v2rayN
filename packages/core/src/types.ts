/**
 * Shared type definitions for the better-v2rayN backend.
 *
 * These cover three concerns:
 *  1. The Clash (sing-box) /connections wire format.
 *  2. The persisted database row shapes.
 *  3. The public HTTP API contract (request params + response bodies),
 *     consumed identically by the backend (server) and frontend.
 *
 * All byte counters are non-negative integers. All timestamps are epoch
 * milliseconds unless the field name says otherwise (e.g. tsMin / tsHour,
 * which are bucket-aligned epoch milliseconds).
 */

// ---------------------------------------------------------------------------
// Clash / sing-box wire format
// ---------------------------------------------------------------------------

/** The `metadata` object attached to each Clash connection. */
export interface ClashConnectionMetadata {
  processPath: string;
  host: string;
  destinationIP: string;
  destinationPort: string;
  network: string;
  sourceIP: string;
  sourcePort: string;
  type: string;
  /** Additional fields (dnsMode, etc.) are tolerated but not modelled. */
  [key: string]: unknown;
}

/** A single live connection as reported by the Clash API. */
export interface ClashConnection {
  id: string;
  /** Cumulative downloaded bytes for this connection id. */
  download: number;
  /** Cumulative uploaded bytes for this connection id. */
  upload: number;
  /** Outbound chain, e.g. ["proxy"] or ["direct"]. chains[0] is the effective chain. */
  chains: string[];
  /** RFC3339 timestamp string of when the connection started. */
  start: string;
  rule: string;
  metadata: ClashConnectionMetadata;
}

/** The top-level shape returned by `GET /connections`. */
export interface ClashConnectionsResponse {
  connections: ClashConnection[];
  downloadTotal: number;
  uploadTotal: number;
  memory: number;
}

/** Result of a lightweight reachability probe against the Clash API. */
export interface ClashHealth {
  reachable: boolean;
  downloadTotal: number;
  uploadTotal: number;
  activeConnections: number;
  /** Populated when reachable === false. */
  error?: string;
}

// ---------------------------------------------------------------------------
// Aggregation intermediate types (pure, DB-free)
// ---------------------------------------------------------------------------

/** The high-level chain classification used throughout the API. */
export type ChainKind = "proxy" | "direct";

/** The chain filter accepted by API endpoints. */
export type ChainFilter = "all" | ChainKind;

/** A per-connection byte delta produced by diffing two polls. */
export interface ConnectionDelta {
  id: string;
  /** Bytes downloaded since the previous poll (>= 0). */
  down: number;
  /** Bytes uploaded since the previous poll (>= 0). */
  up: number;
  /** The connection metadata + chain, carried through for folding. */
  connection: ClashConnection;
}

/** A folded minute bucket row, ready to be upserted into traffic_minute. */
export interface MinuteBucket {
  /** Minute-aligned epoch milliseconds. */
  tsMin: number;
  /** Friendly, normalized application name. */
  app: string;
  /** Destination key: host (domain) when present, else destination IP. */
  dest: string;
  /** Effective chain ("proxy" | "direct"). */
  chain: ChainKind;
  bytesDown: number;
  bytesUp: number;
}

// ---------------------------------------------------------------------------
// Database row types
// ---------------------------------------------------------------------------

export interface TrafficMinuteRow {
  tsMin: number;
  app: string;
  dest: string;
  chain: string;
  bytesDown: number;
  bytesUp: number;
}

export interface TrafficHourRow {
  tsHour: number;
  app: string;
  dest: string;
  chain: string;
  bytesDown: number;
  bytesUp: number;
}

export interface CollectorGapRow {
  id: number;
  startTs: number;
  endTs: number | null;
  reason: string;
}

export interface AppMetaRow {
  app: string;
  displayName: string;
  bundlePath: string | null;
}

// ---------------------------------------------------------------------------
// API contract
// ---------------------------------------------------------------------------

export interface GapWindow {
  start: number;
  end: number;
  reason: string;
}

/** GET /api/summary */
export interface SummaryResponse {
  from: number;
  to: number;
  totalDown: number;
  totalUp: number;
  proxyDown: number;
  proxyUp: number;
  directDown: number;
  directUp: number;
  activeConnections: number;
  gaps: GapWindow[];
}

/** A single row in GET /api/apps */
export interface AppRow {
  app: string;
  displayName: string;
  down: number;
  up: number;
  total: number;
  proxyBytes: number;
  directBytes: number;
  destCount: number;
  /** ISO2 of the country this app sent the most bytes to (best-effort, null if unknown). */
  topCountry: string | null;
  /** English name of `topCountry` (null when unknown). */
  topCountryName: string | null;
}

/** GET /api/apps */
export interface AppsResponse {
  rows: AppRow[];
}

/** A single row in GET /api/dests */
export interface DestRow {
  dest: string;
  isDomain: boolean;
  down: number;
  up: number;
  total: number;
  proxyBytes: number;
  directBytes: number;
  appCount: number;
  /** ISO2 country code resolved for this dest (null for domains / unresolved). */
  country: string | null;
  /** English country name (null when unknown). */
  countryName: string | null;
}

/** GET /api/dests */
export interface DestsResponse {
  rows: DestRow[];
}

/** A single time series for GET /api/timeseries */
export interface TimeseriesSeries {
  key: string;
  down: number[];
  up: number[];
}

/** GET /api/timeseries */
export interface TimeseriesResponse {
  buckets: number[];
  series: TimeseriesSeries[];
}

/** GET /api/health */
export interface HealthResponse {
  clashReachable: boolean;
  collecting: boolean;
  lastPollTs: number | null;
  sniffingHitRate: number;
  excludedProcesses: string[];
}

/** Persisted, user-editable settings (GET/PUT /api/settings). */
export interface Settings {
  clashEndpoint: string;
  pollIntervalMs: number;
  retentionMinuteDays: number;
  retentionHourDays: number;
  excludeProcesses: string[];
}

/** Body of PUT /api/settings response. */
export interface PutSettingsResponse {
  ok: true;
}

// ---------------------------------------------------------------------------
// Query parameter shapes (typed inputs for read queries)
// ---------------------------------------------------------------------------

export interface TimeRange {
  from: number;
  to: number;
}

export type AppsSort = "total" | "down" | "up" | "destCount";

export interface AppsQuery extends TimeRange {
  chain: ChainFilter;
  sort: AppsSort;
}

export interface DestsQuery extends TimeRange {
  app?: string;
  chain: ChainFilter;
}

export type TimeseriesGroupBy = "app" | "chain";
export type TimeseriesBucket = "minute" | "hour";

export interface TimeseriesQuery extends TimeRange {
  groupBy: TimeseriesGroupBy;
  bucket: TimeseriesBucket;
  /** Optional: restrict to a single app (matches traffic_*.app). */
  app?: string;
  /** Optional: restrict to a single dest (matches traffic_*.dest). */
  dest?: string;
}

// ---------------------------------------------------------------------------
// GET /api/geo
// ---------------------------------------------------------------------------

export interface GeoQuery extends TimeRange {
  chain: ChainFilter;
  /** Currently only "country" is supported. */
  groupBy: "country";
}

/** A single grouped row in GET /api/geo. */
export interface GeoRow {
  /** ISO2 country code, or null for traffic that could not be geo-resolved. */
  country: string | null;
  /** English country name; "Unknown" for the null bucket. */
  countryName: string;
  down: number;
  up: number;
  total: number;
  /** Number of distinct destinations attributed to this country. */
  destCount: number;
}

/** GET /api/geo */
export interface GeoResponse {
  rows: GeoRow[];
}

// ---------------------------------------------------------------------------
// GET /api/insights
// ---------------------------------------------------------------------------

/** A newly-observed destination within the requested window. */
export interface NewDest {
  dest: string;
  country: string | null;
  firstSeen: number;
}

/** The single largest-consuming app within the window. */
export interface InsightApp {
  app: string;
  displayName: string;
  total: number;
}

/** GET /api/insights */
export interface InsightsResponse {
  /** Hour-of-day (0-23, local) with the most bytes; null when there is no data. */
  busiestHour: number | null;
  /** Total bytes (down+up) transferred in `busiestHour`. */
  busiestHourBytes: number;
  /** Largest-consuming app in the window (null when there is no data). */
  topApp: InsightApp | null;
  /** Destinations first seen within [from, to). */
  newDests: NewDest[];
}

export interface InsightsQuery extends TimeRange {}

// ---------------------------------------------------------------------------
// GET /api/live (computed at the server; per-connection bytes/sec)
// ---------------------------------------------------------------------------

/** A single active connection enriched for the live cockpit. */
export interface LiveConnection {
  id: string;
  /** Friendly application name (from processPath). */
  app: string;
  /** Display name (same as app at this layer; server may map via app_meta). */
  displayName: string;
  /** Destination host (domain) when sniffed, else destination IP. */
  dest: string;
  isDomain: boolean;
  country: string | null;
  countryName: string | null;
  chain: ChainKind;
  /** Bytes/sec downloaded for this connection (delta since last snapshot). */
  down: number;
  /** Bytes/sec uploaded for this connection. */
  up: number;
  /** Connection age in milliseconds (now - start). */
  ageMs: number;
}

/** GET /api/live */
export interface LiveResponse {
  /** Overall download rate in bytes/sec (delta of downloadTotal). */
  down: number;
  /** Overall upload rate in bytes/sec (delta of uploadTotal). */
  up: number;
  activeConnections: number;
  connections: LiveConnection[];
}
