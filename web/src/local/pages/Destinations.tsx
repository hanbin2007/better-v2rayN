/**
 * Destinations page — merged "全部流量" destination view.
 *
 * Combines Clash public destinations with Little Snitch LAN (local) and inbound
 * destinations into a single, de-duped table sorted by bytes. Each row is
 * tagged with its source (Clash / Little Snitch) and category (public / LAN /
 * inbound). Country/appCount are populated for Clash public rows only.
 *
 * When the Little Snitch collector is absent (`lsDbPresent === false`) the page
 * degrades gracefully to Clash public destinations and shows an inline hint to
 * install the collector so LAN / inbound destinations appear too.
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
  Typography,
  useTheme,
} from "@mui/material";
import type { SxProps, Theme } from "@mui/material";
import { BarChart } from "@mui/x-charts/BarChart";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import TablePagination from "../../component/Admin/Common/TablePagination.tsx";
import { NoWrapTableCell, SquareChip, StyledTableContainerPaper } from "../../component/Common/StyledComponents.tsx";
import ArrowImport from "../../component/Icons/ArrowImport.tsx";
import Earth from "../../component/Icons/Earth.tsx";
import GlobeFilled from "../../component/Icons/GlobeFilled.tsx";
import HomeIcon from "../../component/Icons/Home.tsx";
import OpenFilled from "../../component/Icons/OpenFilled.tsx";
import Search from "../../component/Icons/Search.tsx";
import ServerFilled from "../../component/Icons/ServerFilled.tsx";
import PageContainer from "../../component/Pages/PageContainer.tsx";
import PageHeader from "../../component/Pages/PageHeader.tsx";
import localApi from "../api/client.ts";
import { TotalDestCategory, TotalDestRow } from "../api/types.ts";
import { useDetailDrawer } from "../components/DetailDrawer.tsx";
import Flag from "../components/Flag.tsx";
import RefreshButton from "../components/RefreshButton.tsx";
import SortableTableCell from "../components/SortableTableCell.tsx";
import { EmptyState, ErrorState } from "../components/StateViews.tsx";
import TimeRangeControl, { ResolvedRange } from "../components/TimeRangeControl.tsx";
import { useApiResource } from "../hooks/useApiResource.ts";
import { useFilterParams } from "../hooks/useFilterParams.ts";
import { formatBytes } from "../util/format.ts";
import { getPreset, resolveWindow, TimeRangePresetId } from "../util/timeRange.ts";

type DestSortKey = "dest" | "bytes" | "appCount";

const SORT_KEYS: readonly DestSortKey[] = ["dest", "bytes", "appCount"];

/** Number of top categories charted in the summary panel. */
const TOP_CATEGORY_LIMIT = 6;

const SurfacePaper = styled(Paper)(({ theme }) => ({
  padding: theme.spacing(2.5),
  boxShadow: "none",
  border: `1px solid ${theme.palette.divider}`,
  height: "100%",
}));

/** Per-column responsive visibility (header + body share these). 目标地址 + 合计 always shown. */
const COL: Record<"category" | "source" | "country" | "apps", SxProps<Theme>> = {
  category: { display: { xs: "none", sm: "table-cell" } },
  source: { display: { xs: "none", md: "table-cell" } },
  country: { display: { xs: "none", lg: "table-cell" } },
  apps: { display: { xs: "none", lg: "table-cell" } },
};

const compareRows = (a: TotalDestRow, b: TotalDestRow, key: DestSortKey, dir: "asc" | "desc"): number => {
  let cmp: number;
  if (key === "dest") {
    cmp = a.dest.localeCompare(b.dest);
  } else {
    cmp = a[key] - b[key];
  }
  return dir === "asc" ? cmp : -cmp;
};

const CategoryChip = ({ category }: { category: TotalDestCategory }) => {
  const { t } = useTranslation("dashboard");
  const theme = useTheme();
  const map: Record<TotalDestCategory, { labelKey: string; icon: React.ReactNode; color: string }> = {
    public: { labelKey: "local.totalDests.catPublic", icon: <GlobeFilled sx={{ fontSize: 13 }} />, color: theme.palette.info.main },
    local: { labelKey: "local.totalDests.catLocal", icon: <HomeIcon sx={{ fontSize: 13 }} />, color: theme.palette.warning.main },
    inbound: {
      labelKey: "local.totalDests.catInbound",
      icon: <ArrowImport sx={{ fontSize: 13 }} />,
      color: theme.palette.success.main,
    },
  };
  const meta = map[category];
  return (
    <SquareChip
      size="small"
      variant="outlined"
      icon={<Box sx={{ display: "inline-flex", color: meta.color }}>{meta.icon}</Box>}
      label={t(meta.labelKey)}
      sx={{ borderColor: meta.color, color: meta.color }}
    />
  );
};

const Destinations = () => {
  const { t } = useTranslation("dashboard");
  const theme = useTheme();
  const { openDest, setWindow } = useDetailDrawer();
  const { range, sort, setRange, setSort } = useFilterParams<DestSortKey>({
    sortKeys: SORT_KEYS,
    defaultSortKey: "bytes",
  });

  const [page, setPage] = useState(1);
  const [rowsPerPage, setRowsPerPage] = useState(10);
  const [query, setQuery] = useState("");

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

  useEffect(() => {
    setWindow(window);
  }, [window, setWindow]);

  const resource = useApiResource(
    (signal) => localApi.getTotalDests(window, signal),
    [window.from, window.to],
  );

  useEffect(() => {
    setPage(1);
  }, [range, sort.key, sort.direction, query, window.from, window.to]);

  const allRows = useMemo<TotalDestRow[]>(() => resource.data?.rows ?? [], [resource.data]);
  const lsPresent = resource.data?.lsDbPresent ?? false;

  const filteredRows = useMemo<TotalDestRow[]>(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allRows;
    return allRows.filter(
      (r) => r.dest.toLowerCase().includes(q) || (r.countryName ?? "").toLowerCase().includes(q),
    );
  }, [allRows, query]);

  const sortedRows = useMemo<TotalDestRow[]>(
    () => [...filteredRows].sort((a, b) => compareRows(a, b, sort.key, sort.direction)),
    [filteredRows, sort],
  );

  const pagedRows = useMemo(
    () => sortedRows.slice((page - 1) * rowsPerPage, page * rowsPerPage),
    [sortedRows, page, rowsPerPage],
  );

  // Summary aggregates (across all rows in the window, pre-search).
  const totalBytes = useMemo(() => allRows.reduce((acc, r) => acc + r.bytes, 0), [allRows]);
  const countryCount = useMemo(
    () => new Set(allRows.map((r) => r.country).filter((c): c is string => !!c)).size,
    [allRows],
  );

  // Bytes per category, for the summary chart.
  const categoryChart = useMemo(() => {
    const byCat = new Map<TotalDestCategory, number>();
    for (const r of allRows) byCat.set(r.category, (byCat.get(r.category) ?? 0) + r.bytes);
    const labels: Record<TotalDestCategory, string> = {
      public: t("local.totalDests.catPublic"),
      local: t("local.totalDests.catLocal"),
      inbound: t("local.totalDests.catInbound"),
    };
    const rows = Array.from(byCat.entries()).map(([category, bytes]) => ({ category, bytes, label: labels[category] }));
    return rows.sort((a, b) => b.bytes - a.bytes).slice(0, TOP_CATEGORY_LIMIT).reverse();
  }, [allRows, t]);

  const onRefresh = useCallback(() => {
    resource.refresh();
  }, [resource]);

  const isEmpty = !resource.loading && !resource.error && allRows.length === 0;
  const noMatch = !resource.loading && !resource.error && allRows.length > 0 && sortedRows.length === 0;

  return (
    <PageContainer>
      <Container maxWidth="xl">
        <PageHeader
          title={t("local.nav.destinations")}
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

        <Typography variant="caption" color="text.secondary" sx={{ display: "block", mb: 2 }}>
          目标地址（代理目标视角，来源 Clash + 本地）：公网目标来自代理 / TUN（即经代理出去的流量去了哪），本地 / 入站目标来自 Little Snitch。这是与「概览 / 应用」页 nettop 口径互补的视角，总量不等于那两页的「出公网」。
        </Typography>

        {resource.error ? (
          <ErrorState message={resource.error.message} onRetry={onRefresh} />
        ) : isEmpty ? (
          <SurfacePaper>
            <EmptyState title={t("local.empty.noDests")} description={t("local.empty.noDestsDes")} />
          </SurfacePaper>
        ) : (
          <>
            {!resource.loading && !lsPresent && (
              <Alert severity="info" sx={{ mb: 3 }}>
                {t("local.totalDests.lsDisabledNote")}
              </Alert>
            )}

            {/* Summary header: totals + category breakdown */}
            <Grid2 container spacing={3} sx={{ mb: 3 }}>
              <Grid2 size={{ xs: 12, md: 4 }}>
                <SurfacePaper sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  <SummaryStat
                    icon={<OpenFilled />}
                    tone={theme.palette.primary.main}
                    label={t("local.dests.summaryTotal")}
                    value={formatBytes(totalBytes)}
                    loading={resource.loading}
                  />
                  <SummaryStat
                    icon={<ServerFilled />}
                    tone={theme.palette.success.main}
                    label={t("local.dests.summaryDests")}
                    value={t("local.dests.summaryDestsValue", { count: allRows.length })}
                    loading={resource.loading}
                  />
                  <SummaryStat
                    icon={<Earth />}
                    tone={theme.palette.warning.main}
                    label={t("local.dests.summaryCountries")}
                    value={t("local.dests.summaryCountriesValue", { count: countryCount })}
                    loading={resource.loading}
                  />
                </SurfacePaper>
              </Grid2>
              <Grid2 size={{ xs: 12, md: 8 }}>
                <SurfacePaper>
                  <Typography variant="subtitle1" fontWeight={600} sx={{ mb: 1 }}>
                    {t("local.total.byCategory")}
                  </Typography>
                  {resource.loading ? (
                    <Skeleton variant="rounded" height={220} />
                  ) : categoryChart.length === 0 ? (
                    <Box sx={{ height: 220, display: "flex", alignItems: "center", justifyContent: "center" }}>
                      <EmptyState title={t("local.empty.title")} description={t("local.empty.description")} />
                    </Box>
                  ) : (
                    <BarChart
                      height={220}
                      layout="horizontal"
                      margin={{ left: 110, right: 24, top: 8, bottom: 24 }}
                      yAxis={[
                        {
                          scaleType: "band",
                          data: categoryChart.map((r) => r.label),
                          tickLabelStyle: { fontSize: 12 },
                        },
                      ]}
                      xAxis={[{ valueFormatter: (v: number) => formatBytes(v) }]}
                      series={[
                        {
                          data: categoryChart.map((r) => r.bytes),
                          color: theme.palette.warning.main,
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
                placeholder={t("local.dests.searchPlaceholder")}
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
                  title={t("local.dests.noMatch", { query: query.trim() })}
                  description={t("local.empty.description")}
                  icon={<Search sx={{ fontSize: 48 }} />}
                />
              </SurfacePaper>
            ) : (
              <>
                <TableContainer component={StyledTableContainerPaper}>
                  <Table size="small" sx={{ minWidth: { xs: 0, lg: 920 } }}>
                    <TableHead>
                      <TableRow>
                        <SortableTableCell columnKey="dest" sort={sort} onSort={setSort}>
                          {t("local.dests.colDest")}
                        </SortableTableCell>
                        <NoWrapTableCell sx={[{ width: 130 }, COL.category]}>{t("local.totalDests.colCategory")}</NoWrapTableCell>
                        <NoWrapTableCell sx={[{ width: 130 }, COL.source]}>{t("local.totalDests.colSource")}</NoWrapTableCell>
                        <NoWrapTableCell sx={[{ width: 150 }, COL.country]}>{t("local.dests.colCountry")}</NoWrapTableCell>
                        <SortableTableCell columnKey="bytes" sort={sort} onSort={setSort} align="right">
                          {t("local.dests.colTotal")}
                        </SortableTableCell>
                        <SortableTableCell columnKey="appCount" sort={sort} onSort={setSort} align="right" sx={COL.apps}>
                          {t("local.dests.colApps")}
                        </SortableTableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {resource.loading
                        ? Array.from({ length: rowsPerPage }).map((_, i) => (
                            <TableRow key={i} sx={{ height: 53 }}>
                              {Array.from({ length: 6 }).map((__, j) => (
                                <TableCell key={j}>
                                  <Skeleton variant="text" />
                                </TableCell>
                              ))}
                            </TableRow>
                          ))
                        : pagedRows.map((row) => (
                            <TableRow
                              key={`${row.source}:${row.dest}`}
                              hover
                              onClick={() => openDest(row.dest)}
                              sx={{ cursor: "pointer", "&:last-child td": { border: 0 } }}
                            >
                              <NoWrapTableCell>
                                <Box sx={{ display: "flex", alignItems: "center", gap: 1, minWidth: 0 }}>
                                  {row.isDomain ? (
                                    <GlobeFilled sx={{ fontSize: 16, color: "text.secondary", flexShrink: 0 }} />
                                  ) : (
                                    <ServerFilled sx={{ fontSize: 16, color: "text.secondary", flexShrink: 0 }} />
                                  )}
                                  <Typography variant="body2" fontWeight={500} noWrap sx={{ maxWidth: 300 }}>
                                    {row.dest}
                                  </Typography>
                                  <SquareChip
                                    size="small"
                                    variant="outlined"
                                    label={row.isDomain ? t("local.dests.domain") : t("local.dests.ip")}
                                  />
                                </Box>
                              </NoWrapTableCell>
                              <NoWrapTableCell sx={[{ width: 130 }, COL.category]}>
                                <CategoryChip category={row.category} />
                              </NoWrapTableCell>
                              <NoWrapTableCell sx={[{ width: 130 }, COL.source]}>
                                <Typography variant="body2" color="text.secondary">
                                  {row.source === "ls"
                                    ? t("local.totalDests.sourceLs")
                                    : t("local.totalDests.sourceClash")}
                                </Typography>
                              </NoWrapTableCell>
                              <NoWrapTableCell sx={[{ width: 150 }, COL.country]}>
                                {row.country ? (
                                  <Flag country={row.country} countryName={row.countryName} size={16} />
                                ) : (
                                  <Typography variant="body2" color="text.disabled">
                                    {t("local.geo.unknown")}
                                  </Typography>
                                )}
                              </NoWrapTableCell>
                              <NoWrapTableCell align="right">
                                <Typography variant="body2" fontWeight={600}>
                                  {formatBytes(row.bytes)}
                                </Typography>
                              </NoWrapTableCell>
                              <NoWrapTableCell align="right" sx={COL.apps}>
                                {row.appCount > 0 ? (
                                  row.appCount.toLocaleString()
                                ) : (
                                  <Typography variant="body2" color="text.disabled">
                                    —
                                  </Typography>
                                )}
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
  loading?: boolean;
}

/** Compact icon + label + value row used in the destinations summary panel. */
const SummaryStat = ({ icon, tone, label, value, loading }: SummaryStatProps) => (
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
    </Box>
  </Box>
);

export default Destinations;
