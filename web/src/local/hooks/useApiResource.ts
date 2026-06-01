/**
 * Small data-fetching hook for the local backend.
 *
 * Handles the loading / error / data lifecycle, request cancellation on unmount
 * or dependency change (via AbortController), and exposes an imperative
 * `refresh()` for the page-level refresh buttons. Aborted requests never flip
 * the component into an error state.
 */
import { DependencyList, useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "../api/client.ts";

export interface ApiResourceState<T> {
  data: T | undefined;
  /** True during the very first load (no data yet). Use for skeletons. */
  loading: boolean;
  /** True while a refresh runs but stale data is still shown. */
  refreshing: boolean;
  error: ApiError | undefined;
  /** Re-run the fetcher imperatively (e.g. refresh button). */
  refresh: () => void;
}

/**
 * @param fetcher Receives an AbortSignal; should reject with `ApiError`.
 * @param deps    When any dependency changes, the resource re-fetches.
 */
export function useApiResource<T>(
  fetcher: (signal: AbortSignal) => Promise<T>,
  deps: DependencyList,
): ApiResourceState<T> {
  const [data, setData] = useState<T | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<ApiError | undefined>(undefined);
  const [nonce, setNonce] = useState(0);

  // Keep a stable ref to the latest fetcher so it can change identity between
  // renders without forcing a re-fetch (deps drive re-fetching explicitly).
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  const hasDataRef = useRef(false);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    if (hasDataRef.current) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }

    fetcherRef
      .current(controller.signal)
      .then((result) => {
        if (!active) return;
        setData(result);
        hasDataRef.current = true;
        setError(undefined);
      })
      .catch((e: unknown) => {
        if (!active) return;
        // Ignore cancellation (StrictMode double-invoke, unmount, dep change).
        if (e instanceof ApiError && e.message === "canceled") return;
        if (controller.signal.aborted) return;
        const err = e instanceof ApiError ? e : new ApiError(e instanceof Error ? e.message : "Unknown error");
        setError(err);
      })
      .finally(() => {
        if (!active) return;
        setLoading(false);
        setRefreshing(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, nonce]);

  return { data, loading, refreshing, error, refresh };
}
