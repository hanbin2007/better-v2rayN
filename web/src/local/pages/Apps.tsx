/**
 * Apps page — merged "全部流量" per-app view.
 *
 * Each row unifies, per app, the Clash chain=direct bytes with Little Snitch's
 * LAN (local) and inbound bytes (`total = direct + local + inbound`). An app's
 * identified-proxied bytes (Clash chain=proxy) are shown as a HINT column only:
 * they are NOT in the row total because those bytes live inside the
 * un-attributed SOCKS egress bucket, which is rendered as a pinned footer row
 * (`代理出口(未归属)`).
 *
 * When the Little Snitch collector is absent (`lsDbPresent === false`) the page
 * degrades gracefully: LAN / inbound columns are zero and an inline hint nudges
 * the user to install the collector; everything else keeps working from the
 * Clash data alone.
 */
import {
  Alert,
  Box,
  Container,
  Grid2,
  InputAdornment,
  Paper,
  Skeleton,
  Stack,
  styled,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Tooltip,
  Typography,
  useTheme,
} from "@mui/material";
import type { SxProps, Theme } from "@mui/material";
import { BarChart } from "@mui/x-charts/BarChart";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import TablePagination from "../../component/Admin/Common/TablePagination.tsx";
import { NoWrapTableCell, StyledTableContainerPaper } from "../../component/Common/StyledComponents.tsx";
import BoxMultipleFilled from "../../component/Icons/BoxMultipleFilled.tsx";
import DataHistogram from "../../component/Icons/DataHistogram.tsx";
import BranchForkLink from "../../component/Icons/BranchForkLink.tsx";
import Info from "../../component/Icons/Info.tsx";
import Search from "../../component/Icons/Search.tsx";
import PageContainer from "../../component/Pages/PageContainer.tsx";
import PageHeader from "../../component/Pages/PageHeader.tsx";
import localApi from "../api/client.ts";
import { TotalAppRow, TotalAppsSort } from "../api/types.ts";
import { useDetailDrawer } from "../components/DetailDrawer.tsx";
import RefreshButton from "../components/RefreshButton.tsx";
import SortableTableCell from "../components/SortableTableCell.tsx";
import { EmptyState, ErrorState } from "../components/StateViews.tsx";
import TimeRangeControl, { ResolvedRange } from "../components/TimeRangeControl.tsx";
import { useApiResource } from "../hooks/useApiResource.ts";
import { useFilterParams } from "../hooks/useFilterParams.ts";
import { formatBytes } from "../util/format.ts";
import { getPreset, resolveWindow, TimeRangePresetId } from "../util/timeRange.ts";

/** Sortable columns (scope口径: internet vs LAN egress). Sorting is client-side. */
type AppSortKey =
  | "displayName"
  | "internetSent"
  | "internetRecv"
  | "lanTotal"
  | "proxiedBytes"
  | "internetTotal"
  | "scopeTotal";

const SORT_KEYS: readonly AppSortKey[] = [
  "displayName",
  "internetSent",
  "internetRecv",
  "lanTotal",
  "proxiedBytes",
  "internetTotal",
  "scopeTotal",
];

/** Map a UI sort key to the backend `sort` param (only a hint — client re-sorts). */
const toBackendSort = (key: AppSortKey): TotalAppsSort => {
  switch (key) {
    case "internetSent":
    case "internetRecv":
      return "direct";
    case "lanTotal":
      return "local";
    default:
      return "total";
  }
};

/** Number of top apps charted in the summary header. */
const TOP_CHART_LIMIT = 6;

const SurfacePaper = styled(Paper)(({ theme }) => ({
  padding: theme.spacing(2.5),
  boxShadow: "none",
  border: `1px solid ${theme.palette.divider}`,
  height: "100%",
}));

/** Displayed 合计 = backend scope total + per-app proxied bytes (client-side). */
const displayedTotal = (row: TotalAppRow): number => row.scopeTotal + row.proxiedBytes;

/** 公网合计 = 直连(internetSent+Recv) + 代理, i.e. the displayed total minus LAN/本地. */
const internetTotal = (row: TotalAppRow): number => row.internetSent + row.internetRecv + row.proxiedBytes;

/** 公网·出↑ = 直连出 + 代理出. */
const publicSent = (row: TotalAppRow): number => row.internetSent + row.proxiedSent;
/** 公网·入↓ = 直连入 + 代理入. */
const publicRecv = (row: TotalAppRow): number => row.internetRecv + row.proxiedRecv;

/**
 * Per-column responsive visibility (header + body cells share these so they stay
 * aligned). 应用 / 公网合计 / 合计 are always shown; secondary columns reveal as
 * the viewport widens so phones/iPads never clip the high-value columns.
 */
const COL: Record<"proxy" | "lan" | "directUp" | "directDown", SxProps<Theme>> = {
  proxy: { display: { xs: "none", sm: "table-cell" } },
  lan: { display: { xs: "none", md: "table-cell" } },
  directUp: { display: { xs: "none", lg: "table-cell" } },
  directDown: { display: { xs: "none", lg: "table-cell" } },
};

const compareRows = (a: TotalAppRow, b: TotalAppRow, key: AppSortKey, dir: "asc" | "desc"): number => {
  let cmp: number;
  if (key === "displayName") {
    cmp = (a.displayName || a.app).localeCompare(b.displayName || b.app);
  } else if (key === "scopeTotal") {
    // The 合计 column shows scopeTotal + proxiedBytes, so sort on that sum.
    cmp = displayedTotal(a) - displayedTotal(b);
  } else if (key === "internetTotal") {
    cmp = internetTotal(a) - internetTotal(b);
  } else {
    cmp = a[key] - b[key];
  }
  return dir === "asc" ? cmp : -cmp;
};

const Apps = () => {
  const { t } = useTranslation("dashboard");
  const theme = useTheme();
  const { openApp } = useDetailDrawer();
  const { range, sort, setRange, setSort } = useFilterParams<AppSortKey>({
    sortKeys: SORT_KEYS,
    defaultSortKey: "scopeTotal",
  });

  const [page, setPage] = useState(1);
  const [rowsPerPage, setRowsPerPage] = useState(10);
  const [query, setQuery] = useState("");

  // The time-range control owns window resolution; seed it from the URL preset.
  const [resolved, setResolved] = useState<ResolvedRange>(() => {
    const preset = getPreset(range);
    return { ...resolveWindow(range), selection: range, bucket: preset.bucket };
  });

  const onRangeChange = useCallback(
    (next: ResolvedRange) => {
      setResolved(next);
      if (next.selection !== "custom") setRange(next.selection as TimeRangePresetId);
    },
    [setRange],
  );

  const window = useMemo(() => ({ from: resolved.from, to: resolved.to }), [resolved.from, resolved.to]);

  // Keep the drawer's query window in sync with the page window.
  const { setWindow } = useDetailDrawer();
  useEffect(() => {
    setWindow(window);
  }, [window, setWindow]);

  const backendSort = toBackendSort(sort.key);
  const resource = useApiResource(
    (signal) => localApi.getTotalApps({ ...window, sort: backendSort }, signal),
    [window.from, window.to, backendSort],
  );

  // Reset to first page when the data shape, sort or search changes.
  useEffect(() => {
    setPage(1);
  }, [range, sort.key, sort.direction, query, window.from, window.to]);

  const allRows = useMemo<TotalAppRow[]>(() => resource.data?.rows ?? [], [resource.data]);
  const socksPresent = resource.data?.socksDbPresent ?? false;

  const filteredRows = useMemo<TotalAppRow[]>(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allRows;
    return allRows.filter(
      (r) => r.app.toLowerCase().includes(q) || (r.displayName ?? "").toLowerCase().includes(q),
    );
  }, [allRows, query]);

  const sortedRows = useMemo<TotalAppRow[]>(
    () => [...filteredRows].sort((a, b) => compareRows(a, b, sort.key, sort.direction)),
    [filteredRows, sort],
  );

  const pagedRows = useMemo(
    () => sortedRows.slice((page - 1) * rowsPerPage, page * rowsPerPage),
    [sortedRows, page, rowsPerPage],
  );

  // SINGLE SOURCE (nettop), but split the headline like the Overview: 出公网
  // (直连 + 代理 = internet egress) separate from 局域网 — so LAN-heavy local
  // servers (e.g. a dev server serving the LAN) don't swell the internet number.
  // Each headline figure reconciles with its column; 出公网 + 局域网 = Σ(合计).
  const publicTotal = useMemo(
    () => allRows.reduce((acc, r) => acc + r.internetSent + r.internetRecv + r.proxiedBytes, 0),
    [allRows],
  );
  const proxiedTotal = useMemo(
    () => allRows.reduce((acc, r) => acc + r.proxiedBytes, 0),
    [allRows],
  );
  // 出公网 split by direction (↑ left the machine / ↓ came in), across 直连 + 代理.
  const publicSentTotal = useMemo(() => allRows.reduce((acc, r) => acc + publicSent(r), 0), [allRows]);
  const publicRecvTotal = useMemo(() => allRows.reduce((acc, r) => acc + publicRecv(r), 0), [allRows]);
  const lanSum = useMemo(
    () => allRows.reduce((acc, r) => acc + r.lanTotal, 0),
    [allRows],
  );

  // Chart "流量最高的应用" ranks by 出公网 (直连 + 代理) so LAN-heavy local servers
  // don't dominate the internet view; LAN is visible in its column + headline.
  const chartData = useMemo(() => {
    const top = [...allRows].sort((a, b) => internetTotal(b) - internetTotal(a)).slice(0, TOP_CHART_LIMIT);
    // Reverse so the largest bar sits at the top of the horizontal chart.
    return top.reverse();
  }, [allRows]);

  const onRefresh = useCallback(() => {
    resource.refresh();
  }, [resource]);

  const isEmpty = !resource.loading && !resource.error && allRows.length === 0;
  const noMatch = !resource.loading && !resource.error && allRows.length > 0 && sortedRows.length === 0;

  return (
    <PageContainer>
      <Container maxWidth="xl">
        <PageHeader
          title={t("local.nav.apps")}
          loading={resource.refreshing}
          secondaryAction={
            <Stack direction="row" spacing={1.5} alignItems="center">
              <TimeRangeControl
                value={resolved.selection}
                customWindow={resolved.selection === "custom" ? window : undefined}
                onChange={onRangeChange}
              />
              <RefreshButton onClick={onRefresh} loading={resource.refreshing} />
            </Stack>
          }
        />

        {resource.error ? (
          <ErrorState message={resource.error.message} onRetry={onRefresh} />
        ) : isEmpty ? (
          <SurfacePaper>
            <EmptyState title={t("local.empty.noApps")} description={t("local.empty.noAppsDes")} />
          </SurfacePaper>
        ) : (
          <>
            {!resource.loading && !socksPresent && (
              <Alert severity="info" sx={{ mb: 3 }}>
                本页数据来自 nettop 采集器（在 socket 层按 app 统计全部流量，不分是否走代理）。采集器尚未安装/运行，暂无数据；安装后即可看到每个 app 的明细。
              </Alert>
            )}

            {/* Summary header: totals + top-apps bar chart */}
            <Grid2 container spacing={3} sx={{ mb: 3 }}>
              <Grid2 size={{ xs: 12, md: 4 }}>
                <SurfacePaper sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  <SummaryStat
                    icon={<DataHistogram />}
                    tone={theme.palette.primary.main}
                    label="出公网（直连 + 代理）"
                    value={formatBytes(publicTotal)}
                    sub={`↑ ${formatBytes(publicSentTotal)} · ↓ ${formatBytes(publicRecvTotal)}`}
                    loading={resource.loading}
                  />
                  <SummaryStat
                    icon={<BranchForkLink />}
                    tone={theme.palette.info.main}
                    label="其中 · 经代理"
                    value={formatBytes(proxiedTotal)}
                    loading={resource.loading}
                  />
                  <SummaryStat
                    icon={<BoxMultipleFilled />}
                    tone={theme.palette.success.main}
                    label="局域网 / 本地"
                    value={formatBytes(lanSum)}
                    loading={resource.loading}
                  />
                  <Typography variant="caption" color="text.secondary">
                    单一来源（nettop，socket 层）。{allRows.length} 个应用。出公网 = 直连 + 代理（含「经代理」）；局域网/本地（如本机 dev server 服务局域网）单列，不计入出公网。出公网 + 局域网 = 各 app 合计。
                  </Typography>
                </SurfacePaper>
              </Grid2>
              <Grid2 size={{ xs: 12, md: 8 }}>
                <SurfacePaper>
                  <Typography variant="subtitle1" fontWeight={600} sx={{ mb: 1 }}>
                    {t("local.apps.topAppsChart")}
                  </Typography>
                  {resource.loading ? (
                    <Skeleton variant="rounded" height={220} />
                  ) : chartData.length === 0 ? (
                    <Box sx={{ height: 220, display: "flex", alignItems: "center", justifyContent: "center" }}>
                      <EmptyState title={t("local.empty.title")} description={t("local.empty.description")} />
                    </Box>
                  ) : (
                    <BarChart
                      height={220}
                      layout="horizontal"
                      margin={{ left: 148, right: 24, top: 8, bottom: 24 }}
                      yAxis={[
                        {
                          scaleType: "band",
                          data: chartData.map((r) => r.displayName || r.app),
                          tickLabelStyle: { fontSize: 11 },
                          valueFormatter: (v: string, ctx) =>
                            ctx.location === "tick" && v.length > 18 ? `${v.slice(0, 17)}…` : v,
                        },
                      ]}
                      xAxis={[{ valueFormatter: (v: number) => formatBytes(v) }]}
                      series={[
                        {
                          data: chartData.map((r) => internetTotal(r)),
                          color: theme.palette.primary.main,
                          valueFormatter: (v: number | null) => (v == null ? "—" : formatBytes(v)),
                        },
                      ]}
                      borderRadius={4}
                      slotProps={{ legend: { hidden: true } }}
                    />
                  )}
                </SurfacePaper>
              </Grid2>
            </Grid2>

            {/* Search */}
            <Box sx={{ mb: 2, maxWidth: 360 }}>
              <TextField
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("local.apps.searchPlaceholder")}
                size="small"
                fullWidth
                slotProps={{
                  input: {
                    startAdornment: (
                      <InputAdornment position="start">
                        <Search sx={{ fontSize: 18, color: "text.secondary" }} />
                      </InputAdornment>
                    ),
                  },
                }}
              />
            </Box>

            {noMatch ? (
              <SurfacePaper>
                <EmptyState
                  title={t("local.apps.noMatch", { query: query.trim() })}
                  description={t("local.empty.description")}
                  icon={<Search sx={{ fontSize: 48 }} />}
                />
              </SurfacePaper>
            ) : (
              <>
                <TableContainer component={StyledTableContainerPaper}>
                  <Table size="small" sx={{ minWidth: { xs: 0, lg: 980 }, "& td, & th": { px: { xs: 1, sm: 2 } } }}>
                    <TableHead>
                      <TableRow>
                        <SortableTableCell columnKey="displayName" sort={sort} onSort={setSort}>
                          {t("local.apps.colApp")}
                        </SortableTableCell>
                        <SortableTableCell columnKey="internetTotal" sort={sort} onSort={setSort} align="right">
                          <Box sx={{ display: "inline-flex", alignItems: "center", gap: 0.5, justifyContent: "flex-end" }}>
                            公网合计
                            <Tooltip title="该 app 发往公网的总量 = 直连 + 代理（已去掉局域网/本地）。下方 ↑出/↓入 分开计：↑=直连出+代理出，↓=直连入+代理入。">
                              <Box sx={{ display: "inline-flex", color: "text.disabled", cursor: "help" }}>
                                <Info sx={{ fontSize: 15 }} />
                              </Box>
                            </Tooltip>
                          </Box>
                        </SortableTableCell>
                        <SortableTableCell columnKey="scopeTotal" sort={sort} onSort={setSort} align="right">
                          {t("local.totalApps.colTotal")}
                        </SortableTableCell>
                        <SortableTableCell columnKey="proxiedBytes" sort={sort} onSort={setSort} align="right" sx={COL.proxy}>
                          <Box sx={{ display: "inline-flex", alignItems: "center", gap: 0.5, justifyContent: "flex-end" }}>
                            代理
                            <Tooltip title="该 app 经代理出公网的字节（连到本地 :10808 代理口）。来源 nettop（socket 层，明文负载）。">
                              <Box sx={{ display: "inline-flex", color: "text.disabled", cursor: "help" }}>
                                <Info sx={{ fontSize: 15 }} />
                              </Box>
                            </Tooltip>
                          </Box>
                        </SortableTableCell>
                        <SortableTableCell columnKey="lanTotal" sort={sort} onSort={setSort} align="right" sx={COL.lan}>
                          局域网/本地
                        </SortableTableCell>
                        <SortableTableCell columnKey="internetSent" sort={sort} onSort={setSort} align="right" sx={COL.directUp}>
                          <Box sx={{ display: "inline-flex", alignItems: "center", gap: 0.5, justifyContent: "flex-end" }}>
                            直连 · 出 ↑
                            <Tooltip title="该 app 直连公网（不经代理口）发出的字节。来源 nettop（socket 层，按目标=公网 IP 归类）。走代理的见「代理」列。">
                              <Box sx={{ display: "inline-flex", color: "text.disabled", cursor: "help" }}>
                                <Info sx={{ fontSize: 15 }} />
                              </Box>
                            </Tooltip>
                          </Box>
                        </SortableTableCell>
                        <SortableTableCell columnKey="internetRecv" sort={sort} onSort={setSort} align="right" sx={COL.directDown}>
                          直连 · 入 ↓
                        </SortableTableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {resource.loading
                        ? Array.from({ length: rowsPerPage }).map((_, i) => (
                            <TableRow key={i} sx={{ height: 53 }}>
                              {Array.from({ length: 7 }).map((__, j) => (
                                <TableCell key={j}>
                                  <Skeleton variant="text" />
                                </TableCell>
                              ))}
                            </TableRow>
                          ))
                        : pagedRows.map((row) => (
                            <TableRow
                              key={row.app}
                              hover
                              onClick={() => openApp(row.app, row.displayName || row.app)}
                              sx={{ cursor: "pointer" }}
                            >
                              <NoWrapTableCell>
                                <Box sx={{ display: "flex", alignItems: "center", gap: 1, minWidth: 0 }}>
                                  <BoxMultipleFilled sx={{ fontSize: 18, color: "text.secondary", flexShrink: 0 }} />
                                  <Box sx={{ minWidth: 0 }}>
                                    <Typography variant="body2" fontWeight={500} noWrap sx={{ maxWidth: { xs: 96, sm: 180, md: 260 } }}>
                                      {row.displayName || row.app}
                                    </Typography>
                                    {row.displayName && row.displayName !== row.app && (
                                      <Typography
                                        variant="caption"
                                        color="text.secondary"
                                        noWrap
                                        sx={{ maxWidth: { xs: 96, sm: 180, md: 260 }, display: "block" }}
                                      >
                                        {row.app}
                                      </Typography>
                                    )}
                                  </Box>
                                </Box>
                              </NoWrapTableCell>
                              {/* 公网合计 */}
                              <NoWrapTableCell align="right">
                                {internetTotal(row) > 0 ? (
                                  <Box>
                                    <Typography variant="body2" fontWeight={600}>
                                      {formatBytes(internetTotal(row))}
                                    </Typography>
                                    <Typography
                                      variant="caption"
                                      color="text.secondary"
                                      sx={{ display: { xs: "none", sm: "block" }, fontVariantNumeric: "tabular-nums" }}
                                    >
                                      ↑ {formatBytes(publicSent(row))} · ↓ {formatBytes(publicRecv(row))}
                                    </Typography>
                                  </Box>
                                ) : (
                                  <Typography variant="body2" color="text.disabled">—</Typography>
                                )}
                              </NoWrapTableCell>
                              {/* 合计 */}
                              <NoWrapTableCell align="right">
                                <Typography variant="body2" fontWeight={600} color="text.secondary">
                                  {formatBytes(displayedTotal(row))}
                                </Typography>
                              </NoWrapTableCell>
                              {/* 代理 */}
                              <NoWrapTableCell align="right" sx={COL.proxy}>
                                {socksPresent && row.proxiedBytes > 0 ? (
                                  <Typography variant="body2" color="text.secondary">
                                    {formatBytes(row.proxiedBytes)}
                                  </Typography>
                                ) : (
                                  <Typography variant="body2" color="text.disabled">—</Typography>
                                )}
                              </NoWrapTableCell>
                              {/* 局域网/本地 */}
                              <NoWrapTableCell align="right" sx={COL.lan}>
                                {row.lanTotal > 0 ? formatBytes(row.lanTotal) : (
                                  <Typography variant="body2" color="text.disabled">—</Typography>
                                )}
                              </NoWrapTableCell>
                              {/* 直连 · 出 ↑ */}
                              <NoWrapTableCell align="right" sx={COL.directUp}>
                                {row.internetSent > 0 ? formatBytes(row.internetSent) : (
                                  <Typography variant="body2" color="text.disabled">—</Typography>
                                )}
                              </NoWrapTableCell>
                              {/* 直连 · 入 ↓ */}
                              <NoWrapTableCell align="right" sx={COL.directDown}>
                                <Typography variant="body2" color="text.secondary">
                                  {row.internetRecv > 0 ? formatBytes(row.internetRecv) : "—"}
                                </Typography>
                              </NoWrapTableCell>
                            </TableRow>
                          ))}

                    </TableBody>
                  </Table>
                </TableContainer>

                <Box sx={{ mt: 1 }}>
                  <TablePagination
                    page={page}
                    totalItems={sortedRows.length}
                    rowsPerPage={rowsPerPage}
                    onChange={(_e, p) => setPage(p)}
                    onRowsPerPageChange={(n) => {
                      setRowsPerPage(n);
                      setPage(1);
                    }}
                  />
                </Box>
              </>
            )}
          </>
        )}
      </Container>
    </PageContainer>
  );
};

interface SummaryStatProps {
  icon: React.ReactNode;
  tone: string;
  label: string;
  value: React.ReactNode;
  /** Optional small line under the value (e.g. the ↑/↓ split). */
  sub?: React.ReactNode;
  loading?: boolean;
}

/** Compact icon + label + value row used in the apps summary panel. */
const SummaryStat = ({ icon, tone, label, value, sub, loading }: SummaryStatProps) => (
  <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
    <Box
      sx={{
        width: 40,
        height: 40,
        borderRadius: "10px",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        color: tone,
        backgroundColor: (theme) => (theme.palette.mode === "light" ? `${tone}1f` : `${tone}33`),
        flexShrink: 0,
      }}
    >
      {icon}
    </Box>
    <Box sx={{ minWidth: 0 }}>
      <Typography variant="caption" color="text.secondary">
        {label}
      </Typography>
      {loading ? (
        <Skeleton variant="text" width={120} height={28} />
      ) : (
        <Typography variant="h6" fontWeight={700} lineHeight={1.2}>
          {value}
        </Typography>
      )}
      {sub && !loading && (
        <Typography variant="caption" color="text.secondary" sx={{ display: "block", fontVariantNumeric: "tabular-nums" }}>
          {sub}
        </Typography>
      )}
    </Box>
  </Box>
);

export default Apps;
