/**
 * Overview / dashboard home — the cockpit, SINGLE-SOURCE (nettop) 口径.
 *
 * Every headline / KPI / trend / top-apps number on this page is derived from
 * the SAME nettop store the Apps page uses (`/api/total/apps` +
 * `/api/total/timeseries`), so it reconciles exactly with the Apps table:
 *
 *   出公网（直连 + 代理） = Σ(internetSent + internetRecv + proxiedBytes)
 *   经代理               = Σ proxiedBytes
 *   局域网 / 本地         = Σ lanTotal
 *   出公网 + 局域网       = Σ(各 app 合计)
 *
 * There is NO cross-source fusion here (the old Little Snitch + Clash grand
 * total / 代理对账 / category breakdown are gone). nettop counts at the socket
 * layer, so one consistent source sees each app's traffic regardless of path.
 *
 * The ONLY Clash-derived panel left is "代理目标 · 国家" — nettop cannot see a
 * proxied flow's real destination (to it every proxied flow is just
 * 127.0.0.1:10808), so the per-country view is an explicitly-labelled
 * complementary lens (the proxy's view of where traffic went), NOT part of the
 * reconciling totals.
 */
import {
  Alert,
  Box,
  Container,
  Divider,
  Grid2,
  List,
  ListItemButton,
  ListItemText,
  Paper,
  Skeleton,
  Stack,
  styled,
  Tooltip,
  Typography,
  useTheme,
} from "@mui/material";
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import BranchForkLink from "../../component/Icons/BranchForkLink.tsx";
import BoxMultipleFilled from "../../component/Icons/BoxMultipleFilled.tsx";
import DataHistogram from "../../component/Icons/DataHistogram.tsx";
import Download from "../../component/Icons/Download.tsx";
import GlobeFilled from "../../component/Icons/GlobeFilled.tsx";
import Info from "../../component/Icons/Info.tsx";
import localApi from "../api/client.ts";
import { GeoRow, TotalAppRow } from "../api/types.ts";
import CountUp from "../components/CountUp.tsx";
import { useDetailDrawer } from "../components/DetailDrawer.tsx";
import DonutShare from "../components/DonutShare.tsx";
import Flag from "../components/Flag.tsx";
import HealthIndicator from "../components/HealthIndicator.tsx";
import RefreshButton from "../components/RefreshButton.tsx";
import RowSparkline from "../components/RowSparkline.tsx";
import { EmptyState, ErrorState } from "../components/StateViews.tsx";
import TimeRangeControl, { ResolvedRange } from "../components/TimeRangeControl.tsx";
import TrafficSplitBar from "../components/TrafficSplitBar.tsx";
import TrendChart from "../components/TrendChart.tsx";
import { useApiResource } from "../hooks/useApiResource.ts";
import { formatBytes } from "../util/format.ts";
import PageContainer from "../../component/Pages/PageContainer.tsx";
import PageHeader from "../../component/Pages/PageHeader.tsx";
import { DEFAULT_TIME_RANGE, getPreset, resolveWindow, startOfToday } from "../util/timeRange.ts";

const SurfacePaper = styled(Paper)(({ theme }) => ({
  padding: theme.spacing(3),
  boxShadow: "none",
  border: `1px solid ${theme.palette.divider}`,
  height: "100%",
  display: "flex",
  flexDirection: "column",
}));

const KpiPaper = styled(Paper)(({ theme }) => ({
  padding: theme.spacing(2.5),
  boxShadow: "none",
  border: `1px solid ${theme.palette.divider}`,
  height: "100%",
  display: "flex",
  flexDirection: "column",
  gap: theme.spacing(0.5),
}));

const IconBadge = styled(Box)<{ tone: string }>(({ theme, tone }) => ({
  width: 36,
  height: 36,
  borderRadius: 9,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  color: tone,
  backgroundColor: theme.palette.mode === "light" ? `${tone}1f` : `${tone}33`,
  flexShrink: 0,
}));

const TOP_LIMIT = 6;

// ── nettop口径 row helpers (mirror the Apps page exactly, so totals reconcile) ──
/** 出公网合计 = 直连(↑+↓) + 代理. */
const rowInternetTotal = (r: TotalAppRow): number => r.internetSent + r.internetRecv + r.proxiedBytes;
/** 该 app 直连(不经代理)的公网字节,用于 Top apps 的 直连/代理 拆分条. */
const rowDirectPublic = (r: TotalAppRow): number => r.internetSent + r.internetRecv;
const sumBy = (rows: readonly TotalAppRow[], f: (r: TotalAppRow) => number): number =>
  rows.reduce((acc, r) => acc + f(r), 0);

interface KpiCardProps {
  title: string;
  value: number;
  format: (v: number) => string;
  caption?: string;
  icon: React.ReactNode;
  tone: string;
  spark: number[];
  loading?: boolean;
}

const KpiCard = ({ title, value, format, caption, icon, tone, spark, loading }: KpiCardProps) => {
  return (
    <KpiPaper>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
        <IconBadge tone={tone}>{icon}</IconBadge>
        <Typography variant="body2" color="text.secondary" sx={{ flexGrow: 1, minWidth: 0 }}>
          {title}
        </Typography>
      </Box>

      <Box sx={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 1, mt: 0.5 }}>
        {loading ? (
          <Skeleton variant="text" width="55%" height={36} />
        ) : (
          <Typography variant="h5" fontWeight={700} sx={{ fontVariantNumeric: "tabular-nums", minWidth: 0 }}>
            <CountUp value={value} format={format} />
          </Typography>
        )}
        <Box sx={{ flexShrink: 0, opacity: loading ? 0.4 : 1 }}>
          <RowSparkline data={spark} width={84} height={30} color={tone} />
        </Box>
      </Box>

      {caption && !loading && (
        <Typography variant="caption" color="text.secondary">
          {caption}
        </Typography>
      )}
    </KpiPaper>
  );
};

const Overview = () => {
  const { t } = useTranslation("dashboard");
  const navigate = useNavigate();
  const theme = useTheme();
  const { openApp } = useDetailDrawer();

  // Header range drives the headline + trend + top apps/countries.
  const [range, setRange] = useState<ResolvedRange>(() => {
    const win = resolveWindow(DEFAULT_TIME_RANGE);
    return { ...win, selection: DEFAULT_TIME_RANGE, bucket: getPreset(DEFAULT_TIME_RANGE).bucket };
  });

  const { todayWindow, allTimeWindow } = useMemo(() => {
    const start = startOfToday();
    const now = Date.now();
    return {
      todayWindow: { from: start, to: now },
      allTimeWindow: { from: 0, to: now },
    };
  }, []);

  // Fixed 24h hourly shape for the KPI sparklines (independent of the header range).
  const sparkWindow = useMemo(() => resolveWindow("24h"), []);
  const rangeWindow = useMemo(() => ({ from: range.from, to: range.to }), [range.from, range.to]);

  // ── SINGLE SOURCE (nettop) ────────────────────────────────────────────────
  const rangeApps = useApiResource(
    (signal) => localApi.getTotalApps(rangeWindow, signal),
    [rangeWindow.from, rangeWindow.to],
  );
  const todayApps = useApiResource(
    (signal) => localApi.getTotalApps(todayWindow, signal),
    [todayWindow.from, todayWindow.to],
  );
  const allTimeApps = useApiResource(
    (signal) => localApi.getTotalApps(allTimeWindow, signal),
    [allTimeWindow.from, allTimeWindow.to],
  );
  const trend = useApiResource(
    (signal) => localApi.getTotalTimeseries({ ...rangeWindow, bucket: range.bucket }, signal),
    [rangeWindow.from, rangeWindow.to, range.bucket],
  );
  const spark = useApiResource(
    (signal) => localApi.getTotalTimeseries({ ...sparkWindow, bucket: "hour" }, signal),
    [sparkWindow.from, sparkWindow.to],
  );

  // ── Complementary Clash lens (per-country) + collector health ─────────────
  const geo = useApiResource(
    (signal) => localApi.getGeo({ from: range.from, to: range.to, groupBy: "country" }, signal),
    [range.from, range.to],
  );
  const health = useApiResource((signal) => localApi.getHealth(signal), []);

  const refreshing =
    rangeApps.refreshing ||
    todayApps.refreshing ||
    allTimeApps.refreshing ||
    trend.refreshing ||
    spark.refreshing ||
    geo.refreshing ||
    health.refreshing;

  const onRefresh = useCallback(() => {
    rangeApps.refresh();
    todayApps.refresh();
    allTimeApps.refresh();
    trend.refresh();
    spark.refresh();
    geo.refresh();
    health.refresh();
  }, [rangeApps, todayApps, allTimeApps, trend, spark, geo, health]);

  const socksPresent = rangeApps.data?.socksDbPresent ?? false;

  // ── Headline (range) — reconciles with the Apps header ────────────────────
  const rangeRows = useMemo<TotalAppRow[]>(() => rangeApps.data?.rows ?? [], [rangeApps.data]);
  const publicTotal = useMemo(() => sumBy(rangeRows, rowInternetTotal), [rangeRows]);
  const publicSent = useMemo(() => sumBy(rangeRows, (r) => r.internetSent + r.proxiedSent), [rangeRows]);
  const publicRecv = useMemo(() => sumBy(rangeRows, (r) => r.internetRecv + r.proxiedRecv), [rangeRows]);
  const proxiedSent = useMemo(() => sumBy(rangeRows, (r) => r.proxiedSent), [rangeRows]);
  const proxiedRecv = useMemo(() => sumBy(rangeRows, (r) => r.proxiedRecv), [rangeRows]);
  const directSent = useMemo(() => sumBy(rangeRows, (r) => r.internetSent), [rangeRows]);
  const directRecv = useMemo(() => sumBy(rangeRows, (r) => r.internetRecv), [rangeRows]);
  const lanTotal = useMemo(() => sumBy(rangeRows, (r) => r.lanTotal), [rangeRows]);
  const lanSent = useMemo(() => sumBy(rangeRows, (r) => r.lanSent), [rangeRows]);
  const lanRecv = useMemo(() => sumBy(rangeRows, (r) => r.lanRecv), [rangeRows]);

  // ── Today figures (KPI cards + donut) ─────────────────────────────────────
  const todayRows = useMemo<TotalAppRow[]>(() => todayApps.data?.rows ?? [], [todayApps.data]);
  const todayPublic = useMemo(() => sumBy(todayRows, rowInternetTotal), [todayRows]);
  const todayProxied = useMemo(() => sumBy(todayRows, (r) => r.proxiedBytes), [todayRows]);
  const todayDirect = useMemo(() => sumBy(todayRows, rowDirectPublic), [todayRows]);
  const todayLan = useMemo(() => sumBy(todayRows, (r) => r.lanTotal), [todayRows]);

  // ── All-time total (KPI card) ─────────────────────────────────────────────
  const allTimeRows = useMemo<TotalAppRow[]>(() => allTimeApps.data?.rows ?? [], [allTimeApps.data]);
  const allTimeTotal = useMemo(
    () => sumBy(allTimeRows, (r) => r.scopeTotal + r.proxiedBytes),
    [allTimeRows],
  );

  // ── KPI sparklines from the 24h hourly nettop trend ───────────────────────
  const sparkFor = useCallback(
    (kind: "public" | "proxy" | "lan"): number[] => {
      const ts = spark.data;
      if (!ts) return [];
      const totals = (key: string): number[] => {
        const s = ts.series.find((x) => x.key === key);
        if (!s) return ts.buckets.map(() => 0);
        return ts.buckets.map((_, i) => (s.down[i] ?? 0) + (s.up[i] ?? 0));
      };
      if (kind === "proxy") return totals("proxy");
      if (kind === "lan") return totals("lan");
      // public = 代理 + 直连
      const p = totals("proxy");
      const d = totals("direct");
      return p.map((v, i) => v + (d[i] ?? 0));
    },
    [spark.data],
  );
  const publicSpark = useMemo(() => sparkFor("public"), [sparkFor]);
  const proxySpark = useMemo(() => sparkFor("proxy"), [sparkFor]);
  const lanSpark = useMemo(() => sparkFor("lan"), [sparkFor]);

  // ── Top apps (nettop) ─────────────────────────────────────────────────────
  const topAppRows = useMemo<TotalAppRow[]>(
    () => [...rangeRows].sort((a, b) => rowInternetTotal(b) - rowInternetTotal(a)).slice(0, TOP_LIMIT),
    [rangeRows],
  );

  // ── Top countries (Clash 视角) ────────────────────────────────────────────
  const topGeoRows = useMemo<GeoRow[]>(
    () => [...(geo.data?.rows ?? [])].sort((a, b) => b.total - a.total).slice(0, TOP_LIMIT),
    [geo.data],
  );
  const geoTotal = useMemo(() => topGeoRows.reduce((acc, r) => acc + r.total, 0), [topGeoRows]);

  const hasAnyData = publicTotal > 0 || lanTotal > 0 || allTimeTotal > 0;

  const firstError =
    rangeApps.error ?? todayApps.error ?? allTimeApps.error ?? trend.error ?? geo.error ?? health.error;

  const headerLoading = rangeApps.loading;

  return (
    <PageContainer>
      <Container maxWidth="xl">
        <PageHeader
          title={t("local.total.title")}
          loading={refreshing}
          secondaryAction={
            <Stack direction="row" spacing={1.5} alignItems="center">
              <TimeRangeControl
                value={range.selection}
                customWindow={range.selection === "custom" ? { from: range.from, to: range.to } : undefined}
                onChange={setRange}
              />
              <RefreshButton onClick={onRefresh} loading={refreshing} />
            </Stack>
          }
        />

        {firstError && firstError.isNetworkError && (
          <Alert severity="warning" sx={{ mb: 3 }}>
            {t("local.error.backendUnreachable")}
          </Alert>
        )}

        {!socksPresent && !rangeApps.loading && !firstError && (
          <Alert severity="info" sx={{ mb: 3 }}>
            本页全部数字来自 nettop 采集器（socket 层，按 app 统计、不分是否走代理，与「应用」页对账一致）。采集器尚未安装/运行，暂无数据。
          </Alert>
        )}

        {!headerLoading && !firstError && !hasAnyData ? (
          <SurfacePaper>
            <EmptyState title={t("local.total.noData")} description={t("local.total.noDataDes")} />
          </SurfacePaper>
        ) : (
          <Stack spacing={3}>
            {/* ───── Headline: 出公网（直连 + 代理） vs 局域网/本地（nettop 单源） ───── */}
            <Grid2 container spacing={3}>
              <Grid2 size={{ xs: 12, lg: 8 }}>
                <SurfacePaper>
                  <Box sx={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 1, mb: 0.5 }}>
                    <Typography variant="subtitle1" fontWeight={600}>
                      🌐 出公网 · 直连 + 代理
                    </Typography>
                    <Tooltip title="该时段所有 app 发往公网的总量,= 直连 + 经代理。来源 nettop（socket 层,按 app 统计,不分是否走代理）。局域网/本地已单独拆出,不计入。与「应用」页的「出公网」对账一致。">
                      <Box sx={{ display: "inline-flex", color: "text.secondary", cursor: "help" }}>
                        <Info sx={{ fontSize: 18 }} />
                      </Box>
                    </Tooltip>
                  </Box>
                  {headerLoading ? (
                    <Skeleton variant="text" width="50%" height={64} />
                  ) : (
                    <Typography variant="h3" fontWeight={700} sx={{ fontVariantNumeric: "tabular-nums", lineHeight: 1.1 }}>
                      <CountUp value={publicTotal} format={formatBytes} />
                    </Typography>
                  )}
                  <Stack direction="row" spacing={3} sx={{ mt: 1 }}>
                    <Typography variant="body2" color="text.secondary">
                      ↑ 跑出去 <Box component="b" sx={{ color: "text.primary" }}>{formatBytes(publicSent)}</Box>
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      ↓ 收到 <Box component="b" sx={{ color: "text.primary" }}>{formatBytes(publicRecv)}</Box>
                    </Typography>
                  </Stack>
                  <Stack direction={{ xs: "column", sm: "row" }} spacing={2} sx={{ mt: 2 }}>
                    <Box sx={{ flex: 1 }}>
                      <Typography variant="caption" color="text.secondary">
                        经代理 · {formatBytes(proxiedSent + proxiedRecv)}
                      </Typography>
                      <Typography variant="body2">
                        ↑ {formatBytes(proxiedSent)} · ↓ {formatBytes(proxiedRecv)}
                      </Typography>
                    </Box>
                    <Box sx={{ flex: 1 }}>
                      <Typography variant="caption" color="text.secondary">
                        直连 · {formatBytes(directSent + directRecv)}
                      </Typography>
                      <Typography variant="body2">
                        ↑ {formatBytes(directSent)} · ↓ {formatBytes(directRecv)}
                      </Typography>
                    </Box>
                  </Stack>
                </SurfacePaper>
              </Grid2>
              <Grid2 size={{ xs: 12, lg: 4 }}>
                <SurfacePaper>
                  <Typography variant="subtitle1" fontWeight={600} sx={{ mb: 0.5 }}>
                    🏠 局域网 / 本地
                  </Typography>
                  {headerLoading ? (
                    <Skeleton variant="text" width="60%" height={48} />
                  ) : (
                    <Typography variant="h4" fontWeight={700} sx={{ fontVariantNumeric: "tabular-nums" }}>
                      <CountUp value={lanTotal} format={formatBytes} />
                    </Typography>
                  )}
                  <Stack direction="row" spacing={3} sx={{ mt: 1 }}>
                    <Typography variant="body2" color="text.secondary">↑ {formatBytes(lanSent)}</Typography>
                    <Typography variant="body2" color="text.secondary">↓ {formatBytes(lanRecv)}</Typography>
                  </Stack>
                  <Typography variant="caption" color="text.secondary" sx={{ mt: 1.5, display: "block" }}>
                    投屏 / SSH / mDNS / 本机 dev server 等本地流量,单列,不计入出公网。出公网 + 局域网 = 各 app 合计。
                  </Typography>
                </SurfacePaper>
              </Grid2>
            </Grid2>

            {/* ───── KPI row: 今日 (nettop) ───── */}
            <Grid2 container spacing={3}>
              <Grid2 size={{ xs: 12, sm: 6, lg: 3 }}>
                <KpiCard
                  title="今日 · 出公网"
                  value={todayPublic}
                  format={formatBytes}
                  caption="直连 + 代理"
                  icon={<DataHistogram />}
                  tone="#1976d2"
                  spark={publicSpark}
                  loading={todayApps.loading}
                />
              </Grid2>
              <Grid2 size={{ xs: 12, sm: 6, lg: 3 }}>
                <KpiCard
                  title="今日 · 经代理"
                  value={todayProxied}
                  format={formatBytes}
                  caption="连到本地 :10808 代理口"
                  icon={<BranchForkLink />}
                  tone="#7b1fa2"
                  spark={proxySpark}
                  loading={todayApps.loading}
                />
              </Grid2>
              <Grid2 size={{ xs: 12, sm: 6, lg: 3 }}>
                <KpiCard
                  title="今日 · 局域网/本地"
                  value={todayLan}
                  format={formatBytes}
                  caption="投屏 / SSH / 本地服务"
                  icon={<BoxMultipleFilled />}
                  tone="#2e7d32"
                  spark={lanSpark}
                  loading={todayApps.loading}
                />
              </Grid2>
              <Grid2 size={{ xs: 12, sm: 6, lg: 3 }}>
                <KpiCard
                  title="累计 · 全部"
                  value={allTimeTotal}
                  format={formatBytes}
                  caption="自采集器运行以来"
                  icon={<Download />}
                  tone="#ed6c02"
                  spark={publicSpark}
                  loading={allTimeApps.loading}
                />
              </Grid2>
            </Grid2>

            {/* ───── Donut (今日构成) + Trend (出公网趋势) ───── */}
            <Grid2 container spacing={3}>
              <Grid2 size={{ xs: 12, lg: 4 }}>
                <SurfacePaper>
                  <Typography variant="subtitle1" fontWeight={600} sx={{ mb: 2 }}>
                    今日构成
                  </Typography>
                  <Box sx={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
                    <DonutShare
                      size={196}
                      showLegend={false}
                      loading={todayApps.loading}
                      slices={[
                        { id: "proxy", label: "代理", value: todayProxied, color: theme.palette.primary.main },
                        {
                          id: "direct",
                          label: "直连",
                          value: todayDirect,
                          color: theme.palette.mode === "light" ? theme.palette.grey[400] : theme.palette.grey[600],
                        },
                        { id: "lan", label: "局域网", value: todayLan, color: theme.palette.success.main },
                      ]}
                      centerLabel={formatBytes(todayProxied + todayDirect + todayLan)}
                      centerSubLabel="今日"
                    />
                  </Box>
                  <Stack spacing={0.75} sx={{ mt: 2 }}>
                    {[
                      { label: "代理", value: todayProxied, color: theme.palette.primary.main },
                      {
                        label: "直连",
                        value: todayDirect,
                        color: theme.palette.mode === "light" ? theme.palette.grey[400] : theme.palette.grey[600],
                      },
                      { label: "局域网", value: todayLan, color: theme.palette.success.main },
                    ].map((s) => (
                      <Box key={s.label} sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                        <Box sx={{ width: 10, height: 10, borderRadius: "2px", backgroundColor: s.color, flexShrink: 0 }} />
                        <Typography variant="body2" color="text.secondary" sx={{ flexGrow: 1 }}>
                          {s.label}
                        </Typography>
                        <Typography variant="body2" fontWeight={600} sx={{ fontVariantNumeric: "tabular-nums" }}>
                          {formatBytes(s.value)}
                        </Typography>
                      </Box>
                    ))}
                  </Stack>
                </SurfacePaper>
              </Grid2>
              <Grid2 size={{ xs: 12, lg: 8 }}>
                <SurfacePaper>
                  <Box sx={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", mb: 1 }}>
                    <Typography variant="subtitle1" fontWeight={600}>
                      出公网趋势 · 代理 vs 直连
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      {range.selection === "custom" ? t("local.range.custom") : t(getPreset(range.selection).labelKey)}
                    </Typography>
                  </Box>
                  {trend.error ? (
                    <ErrorState message={trend.error.message} onRetry={trend.refresh} />
                  ) : (
                    <TrendChart data={trend.data} bucket={range.bucket} loading={trend.loading} height={260} />
                  )}
                </SurfacePaper>
              </Grid2>
            </Grid2>

            {/* ───── Top apps (nettop) + Top countries (Clash 视角) ───── */}
            <Grid2 container spacing={3}>
              <Grid2 size={{ xs: 12, lg: 6 }}>
                <SurfacePaper>
                  <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", mb: 1 }}>
                    <Typography variant="subtitle1" fontWeight={600}>
                      {t("local.overview.topApps")}
                    </Typography>
                    <Typography
                      variant="body2"
                      color="primary"
                      sx={{ cursor: "pointer" }}
                      onClick={() => navigate("/apps")}
                    >
                      {t("local.overview.viewAllApps")}
                    </Typography>
                  </Box>
                  <Divider />
                  {rangeApps.loading ? (
                    <Box sx={{ py: 1 }}>
                      {Array.from({ length: 5 }).map((_, i) => (
                        <Skeleton key={i} variant="text" height={40} />
                      ))}
                    </Box>
                  ) : rangeApps.error ? (
                    <ErrorState message={rangeApps.error.message} onRetry={rangeApps.refresh} />
                  ) : topAppRows.length === 0 ? (
                    <EmptyState title={t("local.empty.noApps")} description={t("local.empty.noAppsDes")} />
                  ) : (
                    <List disablePadding sx={{ flexGrow: 1 }}>
                      {topAppRows.map((row) => (
                        <ListItemButton
                          key={row.app}
                          onClick={() => openApp(row.app, row.displayName || row.app)}
                          sx={{ px: 1, borderRadius: 1, gap: 1.5 }}
                        >
                          <ListItemText
                            sx={{ minWidth: 0, my: 0.25 }}
                            primary={
                              <Typography variant="body2" fontWeight={500} noWrap>
                                {row.displayName || row.app}
                              </Typography>
                            }
                            secondary={`代理 ${formatBytes(row.proxiedBytes)} · 直连 ${formatBytes(rowDirectPublic(row))}`}
                            slotProps={{ primary: { component: "div" } }}
                          />
                          <Box sx={{ width: 120, flexShrink: 0 }}>
                            <TrafficSplitBar proxyBytes={row.proxiedBytes} directBytes={rowDirectPublic(row)} showLegend={false} />
                          </Box>
                          <Typography
                            variant="body2"
                            fontWeight={600}
                            sx={{ minWidth: 76, textAlign: "right", fontVariantNumeric: "tabular-nums" }}
                          >
                            {formatBytes(rowInternetTotal(row))}
                          </Typography>
                        </ListItemButton>
                      ))}
                    </List>
                  )}
                </SurfacePaper>
              </Grid2>

              <Grid2 size={{ xs: 12, lg: 6 }}>
                <SurfacePaper>
                  <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", mb: 0.5 }}>
                    <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, minWidth: 0 }}>
                      <Typography variant="subtitle1" fontWeight={600} noWrap>
                        代理目标 · 国家
                      </Typography>
                      <Tooltip title="代理(Clash)看到的目标国家——即经代理出去的流量去了哪。这是与 nettop 总量互补的「代理目标视角」,来源不同,数字不等于上面的出公网总量。">
                        <Box sx={{ display: "inline-flex", color: "text.secondary", cursor: "help" }}>
                          <Info sx={{ fontSize: 16 }} />
                        </Box>
                      </Tooltip>
                    </Box>
                    <Typography
                      variant="body2"
                      color="primary"
                      sx={{ cursor: "pointer", flexShrink: 0 }}
                      onClick={() => navigate("/geo")}
                    >
                      {t("local.overview.viewGeo")}
                    </Typography>
                  </Box>
                  <Divider />
                  {geo.loading ? (
                    <Box sx={{ py: 1 }}>
                      {Array.from({ length: 5 }).map((_, i) => (
                        <Skeleton key={i} variant="text" height={40} />
                      ))}
                    </Box>
                  ) : geo.error ? (
                    <ErrorState message={geo.error.message} onRetry={geo.refresh} />
                  ) : topGeoRows.length === 0 ? (
                    <EmptyState title={t("local.empty.title")} description={t("local.empty.description")} />
                  ) : (
                    <List disablePadding sx={{ flexGrow: 1 }}>
                      {topGeoRows.map((row) => {
                        const pct = geoTotal > 0 ? row.total / geoTotal : 0;
                        return (
                          <ListItemButton
                            key={row.country ?? "__unknown"}
                            onClick={() => navigate("/geo")}
                            sx={{ px: 1, borderRadius: 1, gap: 1.5 }}
                          >
                            <ListItemText
                              sx={{ minWidth: 0, my: 0.25 }}
                              primary={<Flag country={row.country} countryName={row.countryName} size={16} />}
                              secondary={t("local.geo.colDests") + ": " + row.destCount.toLocaleString()}
                              slotProps={{ primary: { component: "div" } }}
                            />
                            <Box sx={{ width: 120, flexShrink: 0 }}>
                              <Box
                                sx={{
                                  height: 8,
                                  borderRadius: 1,
                                  overflow: "hidden",
                                  backgroundColor: theme.palette.action.hover,
                                }}
                              >
                                <Box
                                  sx={{
                                    width: `${pct * 100}%`,
                                    height: "100%",
                                    backgroundColor: theme.palette.primary.main,
                                  }}
                                />
                              </Box>
                            </Box>
                            <Typography
                              variant="body2"
                              fontWeight={600}
                              sx={{ minWidth: 76, textAlign: "right", fontVariantNumeric: "tabular-nums" }}
                            >
                              {formatBytes(row.total)}
                            </Typography>
                          </ListItemButton>
                        );
                      })}
                    </List>
                  )}
                </SurfacePaper>
              </Grid2>
            </Grid2>

            {/* ───── Data-source health ───── */}
            <Grid2 container spacing={3}>
              <Grid2 size={{ xs: 12, lg: 8 }}>
                <SurfacePaper>
                  <Typography variant="subtitle1" fontWeight={600} sx={{ mb: 1 }}>
                    数据来源
                  </Typography>
                  <Divider sx={{ mb: 1.5 }} />
                  <Stack spacing={1}>
                    <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                      <Box
                        sx={{
                          width: 8,
                          height: 8,
                          borderRadius: "50%",
                          backgroundColor: socksPresent ? theme.palette.success.main : theme.palette.error.main,
                        }}
                      />
                      <Typography variant="body2">
                        nettop 采集器（本页所有总量 · socket 层 · 单源）:{" "}
                        <Box component="b">{socksPresent ? "已接入" : "未接入"}</Box>
                      </Typography>
                    </Box>
                    <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                      <Box
                        sx={{
                          width: 8,
                          height: 8,
                          borderRadius: "50%",
                          backgroundColor: health.data?.clashReachable ? theme.palette.success.main : theme.palette.warning.main,
                        }}
                      />
                      <Typography variant="body2" color="text.secondary">
                        Clash（仅「代理目标 · 国家」等代理视角用）:{" "}
                        <Box component="b" sx={{ color: "text.primary" }}>
                          {health.data?.clashReachable ? "可达" : "不可达"}
                        </Box>
                      </Typography>
                    </Box>
                  </Stack>
                </SurfacePaper>
              </Grid2>
              <Grid2 size={{ xs: 12, lg: 4 }}>
                <HealthIndicator health={health.data} loading={health.loading} />
              </Grid2>
            </Grid2>
          </Stack>
        )}
      </Container>
    </PageContainer>
  );
};

export default Overview;
