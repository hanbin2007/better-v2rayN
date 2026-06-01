/**
 * Typed API client for the local collector backend.
 *
 * This is intentionally independent of Cloudreve's upstream `src/api/request.ts`
 * (which is a Redux-thunk client speaking Cloudreve's `{ code, msg, data }`
 * envelope). Our backend serves the raw shapes described in `./types.ts`, so we
 * use a small dedicated axios instance here.
 *
 * Base URL: `VITE_API_BASE` (defaults to "/api"). In dev, Vite proxies "/api"
 * to the local backend (see vite.config.ts).
 */
import axios, { AxiosError, AxiosInstance, AxiosRequestConfig } from "axios";
import {
  AppsQuery,
  AppsResponse,
  DestsQuery,
  DestsResponse,
  GeoQuery,
  GeoResponse,
  Health,
  Insights,
  InsightsQuery,
  Live,
  Settings,
  SettingsUpdateResponse,
  Summary,
  SummaryQuery,
  Timeseries,
  TimeseriesQuery,
  TotalAppsQuery,
  TotalAppsResponse,
  TotalDestsResponse,
  TotalHealth,
  TotalSummary,
  TotalTimeseries,
  TotalTimeseriesQuery,
  TotalWindowQuery,
} from "./types.ts";

/**
 * Resolved API base. Trailing slashes are stripped so callers can always join
 * with a leading-slash path. Mirrors the env contract documented in `.env`.
 */
export const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined)?.replace(/\/+$/, "") || "/api";

/** Normalized error surfaced by every client method. */
export class ApiError extends Error {
  /** HTTP status code when the request reached the server, else undefined. */
  public readonly status?: number;
  /** True for network / timeout / aborted requests (no HTTP response). */
  public readonly isNetworkError: boolean;

  constructor(message: string, status?: number, isNetworkError = false) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.isNetworkError = isNetworkError;
  }
}

const toApiError = (e: unknown): ApiError => {
  if (axios.isAxiosError(e)) {
    const ae = e as AxiosError<{ message?: string; error?: string }>;
    const status = ae.response?.status;
    const serverMsg = ae.response?.data?.message || ae.response?.data?.error;
    const isNetworkError = ae.response === undefined;
    const message = serverMsg || ae.message || "Request failed";
    return new ApiError(message, status, isNetworkError);
  }
  if (e instanceof Error) {
    return new ApiError(e.message);
  }
  return new ApiError("Unknown error");
};

const instance: AxiosInstance = axios.create({
  baseURL: API_BASE,
  timeout: 30_000,
  headers: { Accept: "application/json" },
});

async function get<T>(url: string, params?: Record<string, unknown>, config?: AxiosRequestConfig): Promise<T> {
  try {
    const resp = await instance.get<T>(url, { ...config, params });
    return resp.data;
  } catch (e) {
    throw toApiError(e);
  }
}

async function put<T>(url: string, body: unknown, config?: AxiosRequestConfig): Promise<T> {
  try {
    const resp = await instance.put<T>(url, body, config);
    return resp.data;
  } catch (e) {
    throw toApiError(e);
  }
}

/**
 * Strip undefined values so axios does not serialize them as empty params.
 * Booleans/numbers are passed through; arrays are left for axios to encode.
 */
const cleanParams = (params: Record<string, unknown>): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") {
      out[k] = v;
    }
  }
  return out;
};

export const localApi = {
  getSummary(query: SummaryQuery, signal?: AbortSignal): Promise<Summary> {
    return get<Summary>("/summary", cleanParams({ ...query }), { signal });
  },
  getApps(query: AppsQuery, signal?: AbortSignal): Promise<AppsResponse> {
    return get<AppsResponse>("/apps", cleanParams({ ...query }), { signal });
  },
  getDests(query: DestsQuery, signal?: AbortSignal): Promise<DestsResponse> {
    return get<DestsResponse>("/dests", cleanParams({ ...query }), { signal });
  },
  getTimeseries(query: TimeseriesQuery, signal?: AbortSignal): Promise<Timeseries> {
    return get<Timeseries>("/timeseries", cleanParams({ ...query }), { signal });
  },
  getLive(signal?: AbortSignal): Promise<Live> {
    // Cache-buster: `/live` has no query params, so Safari aggressively caches
    // the GET and serves a STALE snapshot — the active-connections list appears
    // frozen and never re-fetches (so it never even sees the server's no-store).
    // A unique `_t` makes every poll a cache MISS, bulletproof across all caches.
    return get<Live>("/live", { _t: Date.now() }, { signal });
  },
  getGeo(query: GeoQuery, signal?: AbortSignal): Promise<GeoResponse> {
    return get<GeoResponse>("/geo", cleanParams({ groupBy: "country", ...query }), { signal });
  },
  getInsights(query: InsightsQuery, signal?: AbortSignal): Promise<Insights> {
    return get<Insights>("/insights", cleanParams({ ...query }), { signal });
  },
  getHealth(signal?: AbortSignal): Promise<Health> {
    return get<Health>("/health", undefined, { signal });
  },
  getSettings(signal?: AbortSignal): Promise<Settings> {
    return get<Settings>("/settings", undefined, { signal });
  },
  putSettings(body: Settings, signal?: AbortSignal): Promise<SettingsUpdateResponse> {
    return put<SettingsUpdateResponse>("/settings", body, { signal });
  },

  /* ---- "全部流量" (Little Snitch + Clash merged) ---- */
  getTotalSummary(query: TotalWindowQuery, signal?: AbortSignal): Promise<TotalSummary> {
    return get<TotalSummary>("/total/summary", cleanParams({ ...query }), { signal });
  },
  getTotalApps(query: TotalAppsQuery, signal?: AbortSignal): Promise<TotalAppsResponse> {
    return get<TotalAppsResponse>("/total/apps", cleanParams({ ...query }), { signal });
  },
  getTotalTimeseries(query: TotalTimeseriesQuery, signal?: AbortSignal): Promise<TotalTimeseries> {
    return get<TotalTimeseries>("/total/timeseries", cleanParams({ ...query }), { signal });
  },
  getTotalDests(query: TotalWindowQuery, signal?: AbortSignal): Promise<TotalDestsResponse> {
    return get<TotalDestsResponse>("/total/dests", cleanParams({ ...query }), { signal });
  },
  getTotalHealth(query: TotalWindowQuery, signal?: AbortSignal): Promise<TotalHealth> {
    return get<TotalHealth>("/total/health", cleanParams({ ...query }), { signal });
  },
};

export default localApi;
