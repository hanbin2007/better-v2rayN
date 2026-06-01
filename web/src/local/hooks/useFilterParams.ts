/**
 * URL-synced filter state for the table pages.
 *
 * Filters (time range, chain, optional app, sort) live in the query string so
 * that drill-down links (e.g. `/destinations?app=foo`) and browser back/forward
 * behave naturally and pages are shareable.
 */
import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { Chain } from "../api/types.ts";
import { SortDirection, SortState } from "../components/SortableTableCell.tsx";
import { DEFAULT_TIME_RANGE, isTimeRangePresetId, TimeRangePresetId } from "../util/timeRange.ts";

const isChain = (v: string | null): v is Chain => v === "all" || v === "proxy" || v === "direct";

export interface TableFilters<K extends string> {
  range: TimeRangePresetId;
  chain: Chain;
  app?: string;
  sort: SortState<K>;
  setRange: (v: TimeRangePresetId) => void;
  setChain: (v: Chain) => void;
  setApp: (v: string | undefined) => void;
  setSort: (key: K) => void;
}

export interface UseFilterParamsOptions<K extends string> {
  sortKeys: readonly K[];
  defaultSortKey: K;
  defaultDirection?: SortDirection;
}

export function useFilterParams<K extends string>({
  sortKeys,
  defaultSortKey,
  defaultDirection = "desc",
}: UseFilterParamsOptions<K>): TableFilters<K> {
  const [params, setParams] = useSearchParams();

  const range = useMemo<TimeRangePresetId>(() => {
    const v = params.get("range");
    return isTimeRangePresetId(v) ? v : DEFAULT_TIME_RANGE;
  }, [params]);

  const chain = useMemo<Chain>(() => {
    const v = params.get("chain");
    return isChain(v) ? v : "all";
  }, [params]);

  const app = useMemo<string | undefined>(() => params.get("app") || undefined, [params]);

  const sort = useMemo<SortState<K>>(() => {
    const sortKey = params.get("sort");
    const dir = params.get("dir");
    const key = (sortKeys as readonly string[]).includes(sortKey ?? "") ? (sortKey as K) : defaultSortKey;
    const direction: SortDirection = dir === "asc" || dir === "desc" ? dir : defaultDirection;
    return { key, direction };
  }, [params, sortKeys, defaultSortKey, defaultDirection]);

  const update = useCallback(
    (mutate: (next: URLSearchParams) => void) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          mutate(next);
          return next;
        },
        { replace: false },
      );
    },
    [setParams],
  );

  const setRange = useCallback((v: TimeRangePresetId) => update((n) => n.set("range", v)), [update]);
  const setChain = useCallback((v: Chain) => update((n) => n.set("chain", v)), [update]);
  const setApp = useCallback(
    (v: string | undefined) => update((n) => (v ? n.set("app", v) : n.delete("app"))),
    [update],
  );

  const setSort = useCallback(
    (key: K) =>
      update((n) => {
        const currentKey = n.get("sort") ?? defaultSortKey;
        const currentDir = n.get("dir") ?? defaultDirection;
        if (currentKey === key) {
          n.set("dir", currentDir === "asc" ? "desc" : "asc");
        } else {
          n.set("sort", key);
          n.set("dir", defaultDirection);
        }
      }),
    [update, defaultSortKey, defaultDirection],
  );

  return { range, chain, app, sort, setRange, setChain, setApp, setSort };
}
