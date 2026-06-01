/**
 * Geo intelligence page.
 *
 * Renders per-country traffic from `GET /api/geo`:
 *  - a world choropleth (`WorldMap`, with a graceful `CountryBar` fallback),
 *  - a top-countries bar ranking (`CountryBar`),
 *  - a country table (flag + name + down/up split + down/up/total + share +
 *    dest count). The null-country bucket is surfaced as "Unknown/Local".
 *
 * Filters live in the URL (time range + chain) via `useFilterParams`, matching
 * the Apps / Destinations pages. The chain selector ("All / Proxy / Direct")
 * re-queries the backend, which scopes the per-country totals to that chain —
 * this is how a user inspects proxy-vs-direct geography. Clicking a country on
 * the map / bar / table jumps the table to that country and highlights it.
 */
import {
  Box,
  Container,
  Grid2,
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
  Tooltip,
  Typography,
  useTheme,
} from "@mui/material";
import type { SxProps, Theme } from "@mui/material";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import TablePagination from "../../component/Admin/Common/TablePagination.tsx";
import { NoWrapTableCell, StyledTableContainerPaper } from "../../component/Common/StyledComponents.tsx";
import GlobeFilled from "../../component/Icons/GlobeFilled.tsx";
import PageContainer from "../../component/Pages/PageContainer.tsx";
import PageHeader from "../../component/Pages/PageHeader.tsx";
import localApi from "../api/client.ts";
import { GeoRow } from "../api/types.ts";
import CountryBar from "../components/CountryBar.tsx";
import { ChainSelect, TimeRangeSelect } from "../components/Filters.tsx";
import Flag from "../components/Flag.tsx";
import RefreshButton from "../components/RefreshButton.tsx";
import SortableTableCell, { SortState } from "../components/SortableTableCell.tsx";
import { EmptyState, ErrorState } from "../components/StateViews.tsx";
import WorldMap from "../components/WorldMap.tsx";
import { useApiResource } from "../hooks/useApiResource.ts";
import { useFilterParams } from "../hooks/useFilterParams.ts";
import { formatBytes, formatPercent } from "../util/format.ts";
import { resolveWindow } from "../util/timeRange.ts";

const SurfacePaper = styled(Paper)(({ theme }) => ({
  padding: theme.spacing(3),
  boxShadow: "none",
  border: `1px solid ${theme.palette.divider}`,
  height: "100%",
}));

type GeoSortKey = "country" | "down" | "up" | "total" | "destCount";

const SORT_KEYS: readonly GeoSortKey[] = ["country", "down", "up", "total", "destCount"];

/** Synthetic key for a row (the null-country bucket has no code). */
const rowKey = (r: GeoRow): string => r.country ?? "__unknown__";

/** Per-column responsive visibility (header + body share these). 国家 + 流量 + 占比 always shown. */
const COL: Record<"split" | "down" | "up" | "dests", SxProps<Theme>> = {
  split: { display: { xs: "none", md: "table-cell" } },
  down: { display: { xs: "none", lg: "table-cell" } },
  up: { display: { xs: "none", lg: "table-cell" } },
  dests: { display: { xs: "none", md: "table-cell" } },
};

const compareRows = (a: GeoRow, b: GeoRow, sort: SortState<GeoSortKey>): number => {
  const { key, direction } = sort;
  let cmp: number;
  if (key === "country") {
    cmp = (a.countryName || a.country || "").localeCompare(b.countryName || b.country || "");
  } else {
    cmp = a[key] - b[key];
  }
  return direction === "asc" ? cmp : -cmp;
};

/**
 * Down/up composition bar. The geo aggregation carries down/up (not the
 * proxy/direct split, which is selectable via the page's chain filter), so we
 * visualize the directional split here and label it explicitly in the tooltip.
 */
const DownUpBar = ({ down, up }: { down: number; up: number }) => {
  const theme = useTheme();
  const { t } = useTranslation("dashboard");
  const total = Math.max(0, down) + Math.max(0, up);
  const downPct = total > 0 ? down / total : 0;
  const upPct = total > 0 ? up / total : 0;
  const downColor = theme.palette.primary.main;
  const upColor = theme.palette.mode === "light" ? theme.palette.grey[400] : theme.palette.grey[600];
  return (
    <Tooltip
      title={
        <Box>
          <div>
            {t("local.geo.colDown")}: {formatBytes(down)} ({formatPercent(downPct)})
          </div>
          <div>
            {t("local.geo.colUp")}: {formatBytes(up)} ({formatPercent(upPct)})
          </div>
        </Box>
      }
    >
      <Box
        sx={{
          display: "flex",
          width: "100%",
          minWidth: 120,
          height: 8,
          borderRadius: 1,
          overflow: "hidden",
          backgroundColor: theme.palette.action.hover,
        }}
      >
        {total > 0 && (
          <>
            <Box sx={{ width: `${downPct * 100}%`, backgroundColor: downColor }} />
            <Box sx={{ width: `${upPct * 100}%`, backgroundColor: upColor }} />
          </>
        )}
      </Box>
    </Tooltip>
  );
};

const Geo = () => {
  const { t } = useTranslation("dashboard");
  const { range, chain, sort, setRange, setChain, setSort } = useFilterParams<GeoSortKey>({
    sortKeys: SORT_KEYS,
    defaultSortKey: "total",
  });

  const [page, setPage] = useState(1);
  const [rowsPerPage, setRowsPerPage] = useState(10);
  const [highlight, setHighlight] = useState<string | null>(null);

  const window = useMemo(() => resolveWindow(range), [range]);

  const resource = useApiResource(
    (signal) => localApi.getGeo({ ...window, chain, groupBy: "country" }, signal),
    [window.from, window.to, chain],
  );

  useEffect(() => {
    setPage(1);
    setHighlight(null);
  }, [range, chain]);

  const rows = useMemo<GeoRow[]>(() => resource.data?.rows ?? [], [resource.data]);

  // Map / bar use only countries that resolved to a code (the unknown bucket
  // can't be drawn). The table keeps the unknown bucket.
  const geoRows = useMemo(() => rows.filter((r) => r.country), [rows]);

  const grandTotal = useMemo(() => rows.reduce((acc, r) => acc + r.total, 0), [rows]);

  const sortedRows = useMemo<GeoRow[]>(() => [...rows].sort((a, b) => compareRows(a, b, sort)), [rows, sort]);

  const pagedRows = useMemo(
    () => sortedRows.slice((page - 1) * rowsPerPage, page * rowsPerPage),
    [sortedRows, page, rowsPerPage],
  );

  // When a country is selected (map / bar / row), jump the table to its page
  // and highlight the row.
  const selectCountry = (row: GeoRow) => {
    const key = rowKey(row);
    const idx = sortedRows.findIndex((r) => rowKey(r) === key);
    if (idx >= 0) {
      setPage(Math.floor(idx / rowsPerPage) + 1);
      setHighlight(key);
    }
  };

  const isEmpty = !resource.loading && !resource.error && rows.length === 0;

  return (
    <PageContainer>
      <Container maxWidth="xl">
        <PageHeader
          title={t("local.nav.geo")}
          loading={resource.refreshing}
          secondaryAction={<RefreshButton onClick={resource.refresh} loading={resource.refreshing} />}
        />

        <Stack direction={{ xs: "column", sm: "row" }} spacing={2} sx={{ mb: 1.5, alignItems: { sm: "center" } }}>
          <TimeRangeSelect value={range} onChange={setRange} />
          <ChainSelect value={chain} onChange={setChain} />
        </Stack>

        <Typography variant="caption" color="text.secondary" sx={{ display: "block", mb: 3 }}>
          代理目标视角（来源 Clash）：经代理 / TUN 出去的流量按目标国家的分布。这是与「概览 / 应用」页 nettop 口径互补的视角，来源不同，总量不等于那两页的「出公网」。
        </Typography>

        {resource.error ? (
          <ErrorState message={resource.error.message} onRetry={resource.refresh} />
        ) : isEmpty ? (
          <SurfacePaper>
            <EmptyState
              title={t("local.geo.empty")}
              description={t("local.geo.emptyDes")}
              icon={<GlobeFilled sx={{ fontSize: 48 }} />}
            />
          </SurfacePaper>
        ) : (
          <>
            {/* Map + ranking */}
            <Grid2 container spacing={3} sx={{ mb: 3 }}>
              <Grid2 size={{ xs: 12, lg: 8 }}>
                <SurfacePaper>
                  <Typography variant="subtitle1" fontWeight={600} sx={{ mb: 0.5 }}>
                    {t("local.geo.mapTitle")}
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    {t("local.geo.mapSubtitle")}
                  </Typography>
                  <Box sx={{ mt: 1 }}>
                    {resource.loading ? (
                      <Skeleton variant="rounded" height={380} />
                    ) : geoRows.length === 0 ? (
                      <EmptyState
                        title={t("local.geo.noResolved")}
                        description={t("local.geo.noResolvedDes")}
                        icon={<GlobeFilled sx={{ fontSize: 48 }} />}
                      />
                    ) : (
                      <WorldMap rows={geoRows} onSelect={selectCountry} />
                    )}
                  </Box>
                </SurfacePaper>
              </Grid2>
              <Grid2 size={{ xs: 12, lg: 4 }}>
                <SurfacePaper>
                  <Typography variant="subtitle1" fontWeight={600} sx={{ mb: 1 }}>
                    {t("local.geo.rankTitle")}
                  </Typography>
                  <CountryBar rows={geoRows} loading={resource.loading} onSelect={selectCountry} />
                </SurfacePaper>
              </Grid2>
            </Grid2>

            {/* Country table */}
            <SurfacePaper sx={{ p: 0 }}>
              <Box
                sx={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  px: 3,
                  pt: 2.5,
                  pb: 1.5,
                }}
              >
                <Typography variant="subtitle1" fontWeight={600}>
                  {t("local.geo.tableTitle")}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  {t("local.geo.tableTotal", { total: formatBytes(grandTotal) })}
                </Typography>
              </Box>
              <TableContainer component={StyledTableContainerPaper} sx={{ border: 0, boxShadow: "none" }}>
                <Table size="small" sx={{ minWidth: { xs: 0, md: 760 } }}>
                  <TableHead>
                    <TableRow>
                      <SortableTableCell columnKey="country" sort={sort} onSort={setSort}>
                        {t("local.geo.colCountry")}
                      </SortableTableCell>
                      <NoWrapTableCell sx={[{ width: 200 }, COL.split]}>{t("local.geo.colSplit")}</NoWrapTableCell>
                      <SortableTableCell columnKey="down" sort={sort} onSort={setSort} align="right" sx={COL.down}>
                        {t("local.geo.colDown")}
                      </SortableTableCell>
                      <SortableTableCell columnKey="up" sort={sort} onSort={setSort} align="right" sx={COL.up}>
                        {t("local.geo.colUp")}
                      </SortableTableCell>
                      <SortableTableCell columnKey="total" sort={sort} onSort={setSort} align="right">
                        {t("local.geo.colTraffic")}
                      </SortableTableCell>
                      <NoWrapTableCell align="right" sx={{ width: 80 }}>
                        {t("local.geo.colShare")}
                      </NoWrapTableCell>
                      <SortableTableCell columnKey="destCount" sort={sort} onSort={setSort} align="right" sx={COL.dests}>
                        {t("local.geo.colDests")}
                      </SortableTableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {resource.loading
                      ? Array.from({ length: rowsPerPage }).map((_, i) => (
                          <TableRow key={i} sx={{ height: 49 }}>
                            {Array.from({ length: 7 }).map((__, j) => (
                              <TableCell key={j}>
                                <Skeleton variant="text" />
                              </TableCell>
                            ))}
                          </TableRow>
                        ))
                      : pagedRows.map((row) => {
                          const key = rowKey(row);
                          const share = grandTotal > 0 ? row.total / grandTotal : 0;
                          return (
                            <TableRow
                              key={key}
                              hover
                              selected={highlight === key}
                              onClick={() => selectCountry(row)}
                              sx={{ cursor: "pointer", "&:last-child td": { border: 0 } }}
                            >
                              <NoWrapTableCell>
                                {row.country ? (
                                  <Flag country={row.country} countryName={row.countryName} size={18} />
                                ) : (
                                  <Box sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
                                    <GlobeFilled sx={{ fontSize: 16, color: "text.secondary" }} />
                                    <Typography variant="body2" color="text.secondary">
                                      {t("local.geo.unknownLocal")}
                                    </Typography>
                                  </Box>
                                )}
                              </NoWrapTableCell>
                              <TableCell sx={[{ width: 200 }, COL.split]}>
                                <DownUpBar down={row.down} up={row.up} />
                              </TableCell>
                              <NoWrapTableCell align="right" sx={COL.down}>{formatBytes(row.down)}</NoWrapTableCell>
                              <NoWrapTableCell align="right" sx={COL.up}>{formatBytes(row.up)}</NoWrapTableCell>
                              <NoWrapTableCell align="right">
                                <Typography variant="body2" fontWeight={600}>
                                  {formatBytes(row.total)}
                                </Typography>
                              </NoWrapTableCell>
                              <NoWrapTableCell align="right">
                                <Typography variant="caption" color="text.secondary">
                                  {formatPercent(share)}
                                </Typography>
                              </NoWrapTableCell>
                              <NoWrapTableCell align="right" sx={COL.dests}>{row.destCount.toLocaleString()}</NoWrapTableCell>
                            </TableRow>
                          );
                        })}
                  </TableBody>
                </Table>
              </TableContainer>
              <Box sx={{ px: 2, py: 1 }}>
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
            </SurfacePaper>
          </>
        )}
      </Container>
    </PageContainer>
  );
};

export default Geo;
