/**
 * Polling hook for the live network snapshot (`GET /api/live`).
 *
 * Unlike `useApiResource` (which fetches on dependency change), this hook polls
 * on a fixed interval and is intended for the always-on top speed bar and the
 * `/live` page. It:
 *   - pauses polling while the document is hidden (tab in background) and
 *     resumes immediately on visibility regain, so a backgrounded dashboard
 *     does not hammer the backend;
 *   - keeps the last successful snapshot visible across transient errors so the
 *     UI does not flicker;
 *   - cancels the in-flight request on unmount / interval change.
 *
 * The backend computes overall `down`/`up` (bytes/sec) from the delta of
 * `downloadTotal`/`uploadTotal` between successive `/api/live` calls, keeping
 * the last snapshot in-memory. Because of that, a steady poll cadence yields
 * stable rates; this hook owns that cadence.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, localApi } from "../api/client.ts";
import { Live } from "../api/types.ts";

export interface UseLiveState {
  data: Live | undefined;
  /** True before the first successful snapshot arrives. */
  loading: boolean;
  error: ApiError | undefined;
  /** True while polling is paused because the document is hidden. */
  paused: boolean;
  /** Force an immediate poll (e.g. a manual refresh button). */
  refresh: () => void;
}

/**
 * @param pollMs Poll cadence in milliseconds (default 1500). Values <= 0 are
 *               clamped to a sane minimum.
 * @param enabled When false, polling is suspended entirely (the hook still
 *                returns the last snapshot). Defaults to true.
 */
export function useLive(pollMs = 1500, enabled = true): UseLiveState {
  const [data, setData] = useState<Live | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiError | undefined>(undefined);
  const [paused, setPaused] = useState<boolean>(() =>
    typeof document !== "undefined" ? document.hidden : false,
  );

  const interval = Math.max(250, pollMs);
  const hasDataRef = useRef(false);
  // Bump to trigger an immediate, out-of-band poll.
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((n) => n + 1), []);

  // Track document visibility; pausing polling when hidden.
  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVisibility = () => setPaused(document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  useEffect(() => {
    if (!enabled || paused) return;

    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;

    const poll = async () => {
      controller = new AbortController();
      try {
        const next = await localApi.getLive(controller.signal);
        if (!active) return;
        setData(next);
        hasDataRef.current = true;
        setError(undefined);
      } catch (e) {
        if (!active) return;
        if (e instanceof ApiError && e.message === "canceled") return;
        if (controller?.signal.aborted) return;
        // Keep last good data; surface the error for the bar/page to decide.
        setError(e instanceof ApiError ? e : new ApiError(e instanceof Error ? e.message : "Unknown error"));
      } finally {
        if (active) {
          setLoading(false);
          // Schedule the next poll relative to completion to avoid pile-up.
          timer = setTimeout(poll, interval);
        }
      }
    };

    // Kick off immediately so visibility regain / refresh feels instant.
    poll();

    return () => {
      active = false;
      if (timer) clearTimeout(timer);
      controller?.abort();
    };
  }, [interval, paused, enabled, tick]);

  return { data, loading: loading && !hasDataRef.current, error, paused, refresh };
}

export default useLive;
