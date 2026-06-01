/**
 * Shared API contract types.
 *
 * These mirror the exact JSON shapes the local backend serves. The frontend
 * consumes the SAME shapes (no envelope, no key renaming). All byte fields are
 * integers, and every time field (`from`, `to`, `ts`, bucket timestamps) is an
 * epoch value expressed in **milliseconds**.
 *
 * Keep these in sync with the backend contract; they are the single source of
 * truth for the typed client in `./client.ts` and every page that renders the
 * data.
 */

/** Traffic "chain": whether bytes flowed through the proxy or went direct. */
export type Chain = "all" | "proxy" | "direct";

/** Grouping dimension for the time-series endpoint. */
export type TimeseriesGroupBy = "app" | "chain";

/** Bucket granularity for the time-series endpoint. */
export type TimeseriesBucket = "minute" | "hour";

/** A window during which collection was interrupted (e.g. Clash unreachable). */
export interface SummaryGap {
  /** Gap start, epoch milliseconds. */
  start: number;
  /** Gap end, epoch milliseconds. */
  end: number;
  /** Human-readable reason for the collection gap. */
  reason: string;
}

/** `GET /api/summary` response. */
export interface Summary {
  /** Window start, epoch milliseconds (echoed from the request). */
  from: number;
  /** Window end, epoch milliseconds (echoed from the request). */
  to: number;
  totalDown: number;
  totalUp: number;
  proxyDown: number;
  proxyUp: number;
  directDown: number;
  directUp: number;
  activeConnections: number;
  gaps: SummaryGap[];
}

/** A single row of the apps table. */
export interface AppRow {
  /** Stable application identifier (e.g. process name / path). */
  app: string;
  /** Friendly name for display. */
  displayName: string;
  down: number;
  up: number;
  total: number;
  proxyBytes: number;
  directBytes: number;
  /** Number of distinct destinations this app talked to. */
  destCount: number;
  /** ISO-3166 alpha-2 code of the app's dominant destination country (best-effort). */
  topCountry: string | null;
  /** Human-readable name of `topCountry`, or null when unknown. */
  topCountryName: string | null;
}

/** `GET /api/apps` response. */
export interface AppsResponse {
  rows: AppRow[];
}

/** A single row of the destinations table. */
export interface DestRow {
  /** Destination host: a domain name or an IP literal. */
  dest: string;
  /** True when `dest` is a domain, false when it is an IP. */
  isDomain: boolean;
  down: number;
  up: number;
  total: number;
  proxyBytes: number;
  directBytes: number;
  /** Number of distinct apps that talked to this destination. */
  appCount: number;
  /** ISO-3166 alpha-2 code resolved from the destination IP, or null. */
  country: string | null;
  /** Human-readable name of `country`, or null when unknown. */
  countryName: string | null;
}

/** `GET /api/dests` response. */
export interface DestsResponse {
  rows: DestRow[];
}

/** One named series of the time-series response (down/up aligned to buckets). */
export interface TimeseriesSeries {
  /** Series key: an app id or a chain name depending on `groupBy`. */
  key: string;
  /** Downstream bytes per bucket; aligned 1:1 with `buckets`. */
  down: number[];
  /** Upstream bytes per bucket; aligned 1:1 with `buckets`. */
  up: number[];
}

/** `GET /api/timeseries` response. */
export interface Timeseries {
  /** Bucket boundary timestamps, epoch milliseconds. */
  buckets: number[];
  series: TimeseriesSeries[];
}

/** Chain of a single live connection (never "all"). */
export type LiveChain = "proxy" | "direct";

/** A single active connection in the live snapshot. */
export interface LiveConnection {
  /** Stable connection id (from Clash). */
  id: string;
  /** Owning application identifier (process name / path). */
  app: string;
  /** Friendly name for display. */
  displayName: string;
  /** Destination host: a domain name or an IP literal. */
  dest: string;
  /** True when `dest` is a domain, false when it is an IP. */
  isDomain: boolean;
  /** ISO-3166 alpha-2 country code of the destination, or null. */
  country: string | null;
  /** Human-readable name of `country`, or null. */
  countryName: string | null;
  chain: LiveChain;
  /** Instantaneous download rate, bytes/sec. */
  down: number;
  /** Instantaneous upload rate, bytes/sec. */
  up: number;
  /** Connection age in milliseconds. */
  ageMs: number;
}

/** `GET /api/live` response. Overall `down`/`up` are bytes/sec. */
export interface Live {
  /** Overall download rate across all connections, bytes/sec. */
  down: number;
  /** Overall upload rate across all connections, bytes/sec. */
  up: number;
  /** Number of currently active (non-core) connections. */
  activeConnections: number;
  /** Active connections, excluding core processes. */
  connections: LiveConnection[];
}

/** A single row of the geo (per-country) aggregation. */
export interface GeoRow {
  /** ISO-3166 alpha-2 country code, or null for unresolved destinations. */
  country: string | null;
  /** Human-readable country name (e.g. "Unknown" when `country` is null). */
  countryName: string;
  down: number;
  up: number;
  total: number;
  /** Number of distinct destinations resolved to this country. */
  destCount: number;
}

/** `GET /api/geo` response. */
export interface GeoResponse {
  rows: GeoRow[];
}

/** The single most-consuming app within an insights window. */
export interface InsightsTopApp {
  app: string;
  displayName: string;
  total: number;
}

/** A destination first observed within the insights window. */
export interface InsightsNewDest {
  dest: string;
  /** ISO-3166 alpha-2 country code, or null. */
  country: string | null;
  /** First-seen timestamp, epoch milliseconds. */
  firstSeen: number;
}

/** `GET /api/insights` response. */
export interface Insights {
  /** Hour-of-day (0-23) with the most traffic, or null when no data. */
  busiestHour: number | null;
  /** Total bytes transferred during `busiestHour`. */
  busiestHourBytes: number;
  /** The most-consuming app in the window, or null. */
  topApp: InsightsTopApp | null;
  /** Destinations whose `first_seen` falls within [from, to). */
  newDests: InsightsNewDest[];
}

/** `GET /api/health` response. */
export interface Health {
  clashReachable: boolean;
  collecting: boolean;
  /** Timestamp of the last successful poll, epoch milliseconds, or null. */
  lastPollTs: number | null;
  /** Fraction in [0, 1] of connections resolved via sniffing. */
  sniffingHitRate: number;
  excludedProcesses: string[];
}

/** Persisted collector configuration (`GET`/`PUT /api/settings`). */
export interface Settings {
  clashEndpoint: string;
  pollIntervalMs: number;
  retentionMinuteDays: number;
  retentionHourDays: number;
  excludeProcesses: string[];
}

/** `PUT /api/settings` response. */
export interface SettingsUpdateResponse {
  ok: true;
}

/** Query parameters for `GET /api/summary`. */
export interface SummaryQuery {
  from: number;
  to: number;
}

/** Query parameters for `GET /api/apps`. */
export interface AppsQuery {
  from: number;
  to: number;
  chain?: Chain;
  /** Backend sort key (e.g. "total", "down", "up"). */
  sort?: string;
}

/** Query parameters for `GET /api/dests`. */
export interface DestsQuery {
  from: number;
  to: number;
  /** Optional app filter (drill-down from the apps table). */
  app?: string;
  chain?: Chain;
}

/** Query parameters for `GET /api/timeseries`. */
export interface TimeseriesQuery {
  from: number;
  to: number;
  groupBy: TimeseriesGroupBy;
  bucket: TimeseriesBucket;
  /** Optional app filter (drill-down drawer). */
  app?: string;
  /** Optional destination filter (drill-down drawer). */
  dest?: string;
}

/** Query parameters for `GET /api/geo`. */
export interface GeoQuery {
  from: number;
  to: number;
  chain?: Chain;
  /** Currently only "country" is supported. */
  groupBy?: "country";
}

/** Query parameters for `GET /api/insights`. */
export interface InsightsQuery {
  from: number;
  to: number;
}

/* -------------------------------------------------------------------------- */
/* "全部流量" (all-traffic) — Little Snitch + Clash merged model.              */
/*                                                                            */
/* These mirror the `/api/total/*` endpoints, which combine the Clash         */
/* collector's per-app TUN traffic with Little Snitch's `log-traffic`         */
/* (proxy egress / core-direct / LAN / inbound). All byte fields are          */
/* non-negative integers; every time field is epoch milliseconds. When the    */
/* LS collector database is absent the server degrades to Clash-only data:    */
/* every LS-derived category is 0 and `lsDbPresent` / `sources.ls.present`    */
/* is false.                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Mutually-exclusive traffic categories that sum to {@link TotalSummary.total}.
 *
 * - `proxy_egress`  LS xray→VPS encrypted egress (summed, not per-app).
 * - `core_direct`   LS xray→other public destinations (summed).
 * - `direct_app`    Clash chain=direct, per-app TUN direct traffic.
 * - `local`         LS LAN / loopback / multicast / link-local, direction out.
 * - `inbound`       LS direction=in (services this host exposes).
 * - `bypass`        LS app_public destinations NOT present in the Clash dest set.
 */
export interface TotalByCategory {
  proxy_egress: number;
  core_direct: number;
  direct_app: number;
  local: number;
  inbound: number;
  bypass: number;
}

/** Clash-side contribution to the all-traffic summary. */
export interface TotalClashSource {
  /** Clash chain=direct bytes (counted in `total` via `direct_app`). */
  directBytes: number;
  /**
   * Clash chain=proxy bytes. EXCLUDED from `total`: this is the plaintext layer
   * of `proxy_egress` and is reported for transparency only.
   */
  proxyBytes: number;
}

/** Little Snitch-side contribution to the all-traffic summary. */
export interface TotalLsSource {
  /** True when the LS collector database is mounted. */
  present: boolean;
  proxyEgress: number;
  coreDirect: number;
  local: number;
  inbound: number;
  /** LS app_public (used only for bypass cross-check; NOT summed into total). */
  appPublic: number;
}

/** Sent (left the machine, ↑) / received (↓) bytes for one scope bucket. */
export interface TotalScopeFlow {
  sent: number;
  recv: number;
  total: number;
}

/**
 * Egress split by DESTINATION SCOPE — "what left this machine to the internet,
 * with LAN separated". Single-source (Little Snitch), classified by dest.
 */
export interface TotalScope {
  /** Public destinations: traffic that actually went out to the internet. */
  internet: TotalScopeFlow & {
    /** The xray→VPS proxy tunnel. */
    proxied: TotalScopeFlow;
    /** Everything else to public destinations (direct). */
    direct: TotalScopeFlow;
  };
  /** Private / loopback / link-local / multicast destinations. */
  lan: TotalScopeFlow;
}

/** `GET /api/total/summary` response. */
export interface TotalSummary {
  /** Window start, epoch milliseconds. */
  from: number;
  /** Window end, epoch milliseconds. */
  to: number;
  /** Grand total = sum of every field in `byCategory`. */
  total: number;
  byCategory: TotalByCategory;
  sources: {
    clash: TotalClashSource;
    ls: TotalLsSource;
  };
  /** Egress by destination scope (internet vs LAN), sent/recv. */
  scope: TotalScope;
  /**
   * Human-readable note explaining that `proxy_egress` is encrypted /
   * un-attributed and that the Clash proxy layer is excluded from `total`.
   */
  overheadNote: string;
}

/** Backend sort keys for `GET /api/total/apps`. */
export type TotalAppsSort = "total" | "direct" | "local" | "inbound";

/** A single row of the all-traffic apps table. */
export interface TotalAppRow {
  app: string;
  displayName: string;
  /** Clash chain=direct for this app (counted in `total`). */
  directBytes: number;
  /**
   * Clash chain=proxy for this app. HINT only: NOT in `total`; these bytes are
   * already inside the un-attributed `proxyUnattributed` bucket.
   */
  proxiedIdentifiedBytes: number;
  /** LS local (LAN / loopback) traffic for this app. */
  localBytes: number;
  /** LS inbound traffic for this app. */
  inboundBytes: number;
  /** = directBytes + localBytes + inboundBytes. */
  total: number;

  // ── Scope口径 (matches the Overview): per-app egress by destination scope. ──
  /** Bytes this app sent ↑ to public/internet dests (DIRECT only; proxied is un-attributable). */
  internetSent: number;
  /** Bytes this app received ↓ from public/internet dests. */
  internetRecv: number;
  /** internetSent + internetRecv. */
  internetTotal: number;
  /** Bytes this app sent ↑ to LAN/local dests. */
  lanSent: number;
  /** Bytes this app received ↓ from LAN/local dests. */
  lanRecv: number;
  /** lanSent + lanRecv. */
  lanTotal: number;
  /** internetTotal + lanTotal — the app's attributable egress in the scope口径. */
  scopeTotal: number;

  // ── 代理归属 (per-app SOCKS proxy attribution): plaintext payload only. ──
  /** Bytes this app sent ↑ over the SOCKS proxy (:10808) — SOCKS up. */
  proxiedSent: number;
  /** Bytes this app received ↓ over the SOCKS proxy (:10808) — SOCKS down. */
  proxiedRecv: number;
  /**
   * Total proxied bytes attributed to this app:
   * proxiedSent + proxiedRecv + the Clash chain=proxy per-app bytes. Plaintext
   * payload (no encryption overhead).
   */
  proxiedBytes: number;
}

/**
 * Reconciliation of the encrypted proxy egress wire total against the sum of
 * per-app measured plaintext payloads. The difference (`remainder`) is protocol
 * overhead plus short-connection sampling gaps that cannot be attributed.
 */
export interface ProxiedReconciliation {
  /** Sum over rows of (proxiedSent + proxiedRecv) plus the Clash proxied bytes. */
  measuredPayloadSum: number;
  /** LS proxy_egress total — the encrypted wire headline (UNCHANGED). */
  proxyEgressWire: number;
  /** max(0, proxyEgressWire - measuredPayloadSum). */
  remainder: number;
  /** True when the SOCKS collector database is mounted. */
  socksDbPresent: boolean;
}

/** `GET /api/total/apps` response. */
export interface TotalAppsResponse {
  from: number;
  to: number;
  /** One row per app in union(Clash, LS local/inbound); xray is NOT a row. */
  rows: TotalAppRow[];
  /** LS proxy_egress + core_direct — the un-attributed SOCKS egress bucket. */
  proxyUnattributed: number;
  /** LS proxy_egress alone. */
  proxyEgressBytes: number;
  /** LS core_direct alone. */
  coreDirectBytes: number;
  lsDbPresent: boolean;
  /** True when the SOCKS (nettop) collector database is mounted. */
  socksDbPresent: boolean;
  /** Encrypted-wire vs measured-plaintext reconciliation figures. */
  proxiedReconciliation: ProxiedReconciliation;
}

/** Category of an all-traffic destination row. */
export type TotalDestCategory = "public" | "local" | "inbound";

/** A single row of the all-traffic destinations table. */
export interface TotalDestRow {
  dest: string;
  /** True when `dest` is a domain, false when it is an IP. */
  isDomain: boolean;
  bytes: number;
  /** Which collector contributed this row. */
  source: "clash" | "ls";
  category: TotalDestCategory;
  /** ISO-3166 alpha-2 code; populated for Clash public rows only, else null. */
  country: string | null;
  /** Human-readable country name; null for LS rows. */
  countryName: string | null;
  /** Clash appCount; 0 for LS rows. */
  appCount: number;
}

/** `GET /api/total/dests` response. */
export interface TotalDestsResponse {
  from: number;
  to: number;
  /** Clash public dests + LS local/inbound dests, de-duped, sorted by bytes desc. */
  rows: TotalDestRow[];
  lsDbPresent: boolean;
}

/** `GET /api/total/health` response. */
export interface TotalHealth {
  lsDbPresent: boolean;
  /** Epoch ms of the last collector poll, or null. */
  lsLastPollTs: number | null;
  /** True when `now - lsLastPollTs <= 120000 ms`. */
  lsFresh: boolean;
  lsStreamAlive: boolean;
  lsBackfillDone: boolean;
  /** Live probe of `settings.clashEndpoint` (never throws). */
  clashReachable: boolean;
  /** Suspected proxy-bypass bytes over the window. */
  bypassBytes: number;
  /** `proxyUnattributed / grandTotal`, in [0, 1]. */
  proxyUnattributedShare: number;
}

/** Query parameters shared by the `/api/total/*` window endpoints. */
export interface TotalWindowQuery {
  /** Window start, epoch milliseconds (optional; default `now - 24h`). */
  from?: number;
  /** Window end, epoch milliseconds (optional; default `now`). */
  to?: number;
}

/** Query parameters for `GET /api/total/apps`. */
export interface TotalAppsQuery extends TotalWindowQuery {
  /** Backend sort key (default "total"). */
  sort?: TotalAppsSort;
}

/** Query parameters for `GET /api/total/timeseries`. */
export interface TotalTimeseriesQuery extends TotalWindowQuery {
  /** Bucket granularity (default "hour"). */
  bucket: TimeseriesBucket;
}

/**
 * `GET /api/total/timeseries` response — the nettop口径 trend. Series are keyed
 * by category ("proxy" / "direct" / "lan"); `down`/`up` align 1:1 with
 * `buckets`. Reuses the {@link Timeseries} shape so the existing `TrendChart`
 * (which charts the "proxy" + "direct" series) renders it directly.
 */
export interface TotalTimeseries extends Timeseries {
  from: number;
  to: number;
  bucket: TimeseriesBucket;
}
