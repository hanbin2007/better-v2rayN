/**
 * Drill-down detail drawer + context.
 *
 * A right-hand slide-over (MUI `Drawer`) showing a focused view of a single app
 * or destination: a 24h traffic trend, the proxy/direct split, first/last seen,
 * the resolved country (for destinations) and the related entities (the app's
 * top destinations, or the destination's top apps). It is rendered once at the
 * shell level via `DetailDrawerProvider`; any page opens it through the
 * `useDetailDrawer()` helper:
 *
 *   const { openApp, openDest } = useDetailDrawer();
 *   <TableRow onClick={() => openApp(row.app, row.displayName)} />
 *
 * Data fetching is scoped to the drawer's lifetime and tied to the active time
 * window (the provider holds a window so pages can keep it in sync with their
 * own TimeRangeControl; it defaults to the last 24h).
 */
import { Close as CloseIcon } from "@mui/icons-material";
import {
  Box,
  Chip,
  Divider,
  Drawer,
  IconButton,
  List,
  ListItemButton,
  ListItemText,
  Skeleton,
  Stack,
  Toolbar,
  Typography,
  useTheme,
} from "@mui/material";
import { createContext, ReactNode, useCallback, useContext, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import GlobeFilled from "../../component/Icons/GlobeFilled.tsx";
import ServerFilled from "../../component/Icons/ServerFilled.tsx";
import localApi from "../api/client.ts";
import { AppRow, DestRow, Timeseries, TotalAppRow } from "../api/types.ts";
import { useApiResource } from "../hooks/useApiResource.ts";
import { formatAbsoluteTime, formatBytes } from "../util/format.ts";
import { resolveWindow, TimeRangeWindow } from "../util/timeRange.ts";
import DonutShare from "./DonutShare.tsx";
import Flag from "./Flag.tsx";
import { EmptyState, ErrorState } from "./StateViews.tsx";
import TrendChart from "./TrendChart.tsx";

export type DetailKind = "app" | "dest";

export interface DetailTarget {
  kind: DetailKind;
  /** The app id or destination host. */
  id: string;
  /** Optional display label (app friendly name). */
  label?: string;
}

interface DetailDrawerContextValue {
  open: (target: DetailTarget) => void;
  openApp: (app: string, label?: string) => void;
  openDest: (dest: string) => void;
  close: () => void;
  /** Override the time window the drawer queries (defaults to last 24h). */
  setWindow: (window: TimeRangeWindow) => void;
}

const DetailDrawerContext = createContext<DetailDrawerContextValue | undefined>(undefined);

/** Open/close the shared detail drawer from any descendant of the provider. */
export const useDetailDrawer = (): DetailDrawerContextValue => {
  const ctx = useContext(DetailDrawerContext);
  if (!ctx) throw new Error("useDetailDrawer must be used within a DetailDrawerProvider");
  return ctx;
};

const DRAWER_WIDTH = 420;

export interface DetailDrawerProviderProps {
  children: ReactNode;
}

export const DetailDrawerProvider = ({ children }: DetailDrawerProviderProps) => {
  const [target, setTarget] = useState<DetailTarget | null>(null);
  const [window, setWindowState] = useState<TimeRangeWindow>(() => resolveWindow("24h"));

  const open = useCallback((next: DetailTarget) => setTarget(next), []);
  const openApp = useCallback((app: string, label?: string) => setTarget({ kind: "app", id: app, label }), []);
  const openDest = useCallback((dest: string) => setTarget({ kind: "dest", id: dest }), []);
  const close = useCallback(() => setTarget(null), []);
  const setWindow = useCallback((w: TimeRangeWindow) => setWindowState(w), []);

  const value = useMemo<DetailDrawerContextValue>(
    () => ({ open, openApp, openDest, close, setWindow }),
    [open, openApp, openDest, close, setWindow],
  );

  return (
    <DetailDrawerContext.Provider value={value}>
      {children}
      <DetailDrawer target={target} window={window} onClose={close} />
    </DetailDrawerContext.Provider>
  );
};

interface DetailDrawerProps {
  target: DetailTarget | null;
  window: TimeRangeWindow;
  onClose: () => void;
}

/** The drawer UI. Rendered by the provider; standalone-importable for tests. */
export const DetailDrawer = ({ target, window, onClose }: DetailDrawerProps) => {
  const { t } = useTranslation("dashboard");
  const theme = useTheme();

  // Trend: timeseries grouped by chain, filtered to this app/dest.
  const trend = useApiResource<Timeseries | undefined>(
    (signal) => {
      if (!target) return Promise.resolve(undefined);
      return localApi.getTimeseries(
        {
          from: window.from,
          to: window.to,
          groupBy: "chain",
          bucket: "hour",
          app: target.kind === "app" ? target.id : undefined,
          dest: target.kind === "dest" ? target.id : undefined,
        },
        signal,
      );
    },
    [target?.kind, target?.id, window.from, window.to],
  );

  // Per-app nettop口径 breakdown (matches the Apps table row) — surfaced here so
  // the columns hidden on narrow screens are reachable by tapping the row.
  const nettop = useApiResource<TotalAppRow | undefined>(
    async (signal) => {
      if (!target || target.kind !== "app") return undefined;
      const res = await localApi.getTotalApps({ from: window.from, to: window.to }, signal);
      return res.rows.find((r) => r.app === target.id);
    },
    [target?.kind, target?.id, window.from, window.to],
  );

  // Related list: an app's destinations, or a destination's apps.
  const related = useApiResource<{ dests?: DestRow[]; apps?: AppRow[] } | undefined>(
    async (signal) => {
      if (!target) return undefined;
      if (target.kind === "app") {
        const res = await localApi.getDests({ from: window.from, to: window.to, app: target.id }, signal);
        return { dests: res.rows };
      }
      // For a destination, fetch all apps then keep those that touched it.
      const res = await localApi.getApps({ from: window.from, to: window.to }, signal);
      return { apps: res.rows };
    },
    [target?.kind, target?.id, window.from, window.to],
  );

  const open = target !== null;

  // Aggregate the proxy/direct split + first/last + country from the related &
  // trend payloads so the drawer is self-contained.
  const summary = useMemo(() => {
    if (!target) return undefined;
    const series = trend.data?.series ?? [];
    const sumSeries = (key: string) => {
      const s = series.find((x) => x.key === key);
      if (!s) return 0;
      return s.down.reduce((a, b) => a + (b ?? 0), 0) + s.up.reduce((a, b) => a + (b ?? 0), 0);
    };
    const proxyBytes = sumSeries("proxy");
    const directBytes = sumSeries("direct");

    let country: string | null = null;
    let countryName: string | null = null;
    let isDomain = false;
    if (target.kind === "dest") {
      const row = related.data?.dests?.find((d) => d.dest === target.id);
      country = row?.country ?? null;
      countryName = row?.countryName ?? null;
      isDomain = row?.isDomain ?? false;
    }
    return { proxyBytes, directBytes, total: proxyBytes + directBytes, country, countryName, isDomain };
  }, [target, trend.data, related.data]);

  const relatedRows = useMemo(() => {
    if (!target || !related.data) return [];
    if (target.kind === "app") {
      return (related.data.dests ?? [])
        .slice()
        .sort((a, b) => b.total - a.total)
        .slice(0, 10)
        .map((d) => ({ id: d.dest, primary: d.dest, total: d.total, isDomain: d.isDomain, country: d.country, countryName: d.countryName }));
    }
    return (related.data.apps ?? [])
      .slice()
      .sort((a, b) => b.total - a.total)
      .slice(0, 10)
      .map((a) => ({ id: a.app, primary: a.displayName || a.app, total: a.total, isDomain: false, country: null as string | null, countryName: null as string | null }));
  }, [target, related.data]);

  const loading = trend.loading || related.loading;
  const errorMsg = trend.error?.message || related.error?.message;

  const title = target?.label || target?.id || "";

  return (
    <Drawer
      anchor="right"
      open={open}
      onClose={onClose}
      slotProps={{ paper: { sx: { width: { xs: "100%", sm: DRAWER_WIDTH }, maxWidth: "100%" } } }}
    >
      {/* Spacer so the drawer header clears the fixed AppBar (which sits above
          this drawer's z-index) — otherwise the close button is unreachable. */}
      <Toolbar />
      {/* Header */}
      <Box
        sx={{
          px: 2.5,
          py: 2,
          display: "flex",
          alignItems: "center",
          gap: 1,
          borderBottom: `1px solid ${theme.palette.divider}`,
        }}
      >
        {target?.kind === "dest" && (summary?.isDomain ? (
          <GlobeFilled sx={{ fontSize: 18, color: "text.secondary" }} />
        ) : (
          <ServerFilled sx={{ fontSize: 18, color: "text.secondary" }} />
        ))}
        <Box sx={{ minWidth: 0, flexGrow: 1 }}>
          <Typography variant="caption" color="text.secondary">
            {target?.kind === "app" ? t("local.drawer.app") : t("local.drawer.dest")}
          </Typography>
          <Typography variant="subtitle1" fontWeight={700} noWrap title={title}>
            {title}
          </Typography>
        </Box>
        <IconButton onClick={onClose} size="small" aria-label="close">
          <CloseIcon fontSize="small" />
        </IconButton>
      </Box>

      <Box sx={{ p: 2.5, overflowY: "auto" }}>
        {errorMsg ? (
          <ErrorState message={errorMsg} onRetry={() => { trend.refresh(); related.refresh(); }} />
        ) : (
          <Stack spacing={3}>
            {/* Country (destinations only) */}
            {target?.kind === "dest" && (
              <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                {loading ? (
                  <Skeleton variant="text" width={140} />
                ) : (
                  <Flag country={summary?.country ?? null} countryName={summary?.countryName ?? null} />
                )}
              </Box>
            )}

            {/* Per-app nettop口径 breakdown (app only) */}
            {target?.kind === "app" && (
              <Box>
                <Typography variant="subtitle2" fontWeight={600} sx={{ mb: 1 }}>
                  本时段 · nettop
                </Typography>
                {nettop.loading ? (
                  <Skeleton variant="rounded" height={120} />
                ) : !nettop.data ? (
                  <Typography variant="body2" color="text.secondary">
                    本时段无数据
                  </Typography>
                ) : (
                  <Stack spacing={0.75}>
                    {(
                      [
                        [
                          "公网合计",
                          `${formatBytes(nettop.data.internetSent + nettop.data.internetRecv + nettop.data.proxiedBytes)}  (↑ ${formatBytes(nettop.data.internetSent + nettop.data.proxiedSent)} · ↓ ${formatBytes(nettop.data.internetRecv + nettop.data.proxiedRecv)})`,
                        ],
                        ["直连", `↑ ${formatBytes(nettop.data.internetSent)} · ↓ ${formatBytes(nettop.data.internetRecv)}`],
                        ["代理", formatBytes(nettop.data.proxiedBytes)],
                        ["局域网/本地", formatBytes(nettop.data.lanTotal)],
                        ["合计", formatBytes(nettop.data.scopeTotal + nettop.data.proxiedBytes)],
                      ] as [string, string][]
                    ).map(([k, v]) => (
                      <Box key={k} sx={{ display: "flex", justifyContent: "space-between", gap: 2 }}>
                        <Typography variant="body2" color="text.secondary">
                          {k}
                        </Typography>
                        <Typography variant="body2" sx={{ fontVariantNumeric: "tabular-nums", textAlign: "right" }}>
                          {v}
                        </Typography>
                      </Box>
                    ))}
                  </Stack>
                )}
              </Box>
            )}

            {/* Proxy / Direct split donut (Clash 目标视角) */}
            <Box>
              <Typography variant="subtitle2" fontWeight={600} sx={{ mb: 1 }}>
                {t("local.drawer.split")}
              </Typography>
              <DonutShare
                size={160}
                loading={loading}
                slices={[
                  { id: "proxy", label: t("local.chain.proxy"), value: summary?.proxyBytes ?? 0, color: theme.palette.primary.main },
                  {
                    id: "direct",
                    label: t("local.chain.direct"),
                    value: summary?.directBytes ?? 0,
                    color: theme.palette.mode === "light" ? theme.palette.grey[400] : theme.palette.grey[600],
                  },
                ]}
                centerLabel={summary ? formatBytes(summary.total) : undefined}
                centerSubLabel={t("local.drawer.total")}
              />
            </Box>

            <Divider />

            {/* Trend */}
            <Box>
              <Typography variant="subtitle2" fontWeight={600} sx={{ mb: 1 }}>
                {t("local.drawer.trend")}
              </Typography>
              <TrendChart data={trend.data ?? undefined} bucket="hour" loading={loading} height={200} />
            </Box>

            {/* First / last seen */}
            {summary && (
              <Stack direction="row" spacing={2}>
                <Box sx={{ flex: 1 }}>
                  <Typography variant="caption" color="text.secondary">
                    {t("local.drawer.windowFrom")}
                  </Typography>
                  <Typography variant="body2">{formatAbsoluteTime(window.from)}</Typography>
                </Box>
                <Box sx={{ flex: 1 }}>
                  <Typography variant="caption" color="text.secondary">
                    {t("local.drawer.windowTo")}
                  </Typography>
                  <Typography variant="body2">{formatAbsoluteTime(window.to)}</Typography>
                </Box>
              </Stack>
            )}

            <Divider />

            {/* Related list */}
            <Box>
              <Typography variant="subtitle2" fontWeight={600} sx={{ mb: 1 }}>
                {target?.kind === "app" ? t("local.drawer.relatedDests") : t("local.drawer.relatedApps")}
              </Typography>
              {loading ? (
                <Stack spacing={1}>
                  {Array.from({ length: 4 }).map((_, i) => (
                    <Skeleton key={i} variant="rounded" height={36} />
                  ))}
                </Stack>
              ) : relatedRows.length === 0 ? (
                <EmptyState title={t("local.empty.title")} description={t("local.empty.description")} />
              ) : (
                <List disablePadding>
                  {relatedRows.map((r) => (
                    <ListItemButton key={r.id} sx={{ borderRadius: 1, py: 0.5 }} disableRipple>
                      <ListItemText
                        primary={
                          <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, minWidth: 0 }}>
                            {target?.kind === "app" &&
                              (r.isDomain ? (
                                <GlobeFilled sx={{ fontSize: 14, color: "text.secondary", flexShrink: 0 }} />
                              ) : (
                                <ServerFilled sx={{ fontSize: 14, color: "text.secondary", flexShrink: 0 }} />
                              ))}
                            <Typography variant="body2" noWrap title={r.primary}>
                              {r.primary}
                            </Typography>
                            {r.country && <Flag country={r.country} countryName={r.countryName} showName={false} size={14} />}
                          </Box>
                        }
                        slotProps={{ primary: { component: "div" } }}
                      />
                      <Chip size="small" variant="outlined" label={formatBytes(r.total)} sx={{ ml: 1 }} />
                    </ListItemButton>
                  ))}
                </List>
              )}
            </Box>
          </Stack>
        )}
      </Box>
    </Drawer>
  );
};

export default DetailDrawer;
