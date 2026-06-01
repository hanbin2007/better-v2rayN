/**
 * Horizontal bar ranking of top countries by traffic.
 *
 * Built on `@mui/x-charts` `BarChart` (horizontal layout) so it visually
 * matches the rest of the dashboard's charts. Rows are pre-sorted by the caller
 * and trimmed to `limit`; each bar is labelled with the localized country name
 * (prefixed with its flag emoji). Clicking a bar reports the originating
 * `GeoRow` so the page can open a drawer / filter. Handles the loading
 * skeleton and the empty state inline so callers stay declarative.
 */
import { Box, Skeleton, useTheme } from "@mui/material";
import { BarChart } from "@mui/x-charts/BarChart";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { GeoRow } from "../api/types.ts";
import { formatBytes } from "../util/format.ts";
import { iso2ToFlagEmoji } from "./Flag.tsx";
import { EmptyState } from "./StateViews.tsx";

export interface CountryBarProps {
  rows: GeoRow[];
  /** Max number of countries to show. Defaults to 10. */
  limit?: number;
  /** Chart height in px. Defaults to a height derived from the row count. */
  height?: number;
  loading?: boolean;
  /** Invoked when a bar is clicked. */
  onSelect?: (row: GeoRow) => void;
}

/** Localized label for a geo row, prefixed with its flag emoji. */
const useRowLabel = () => {
  const { t } = useTranslation("dashboard");
  return useMemo(
    () =>
      (row: GeoRow): string => {
        const name = row.country ? row.countryName || row.country : t("local.geo.unknown");
        return `${iso2ToFlagEmoji(row.country)} ${name}`;
      },
    [t],
  );
};

const CountryBar = ({ rows, limit = 10, height, loading, onSelect }: CountryBarProps) => {
  const theme = useTheme();
  const { t } = useTranslation("dashboard");
  const rowLabel = useRowLabel();

  const top = useMemo(() => {
    return [...rows].sort((a, b) => b.total - a.total).slice(0, limit);
  }, [rows, limit]);

  // Charts render bottom-to-top, so reverse to put the largest at the top.
  const ordered = useMemo(() => [...top].reverse(), [top]);

  const labels = useMemo(() => ordered.map(rowLabel), [ordered, rowLabel]);
  const values = useMemo(() => ordered.map((r) => r.total), [ordered]);

  const chartHeight = height ?? Math.max(160, top.length * 34 + 24);

  if (loading) {
    return <Skeleton variant="rounded" height={chartHeight} />;
  }

  if (top.length === 0 || top.every((r) => r.total <= 0)) {
    return <EmptyState title={t("local.geo.empty")} description={t("local.geo.emptyDes")} />;
  }

  return (
    <Box sx={{ width: "100%" }}>
      <BarChart
        layout="horizontal"
        height={chartHeight}
        series={[
          {
            data: values,
            label: t("local.geo.colTraffic"),
            color: theme.palette.primary.main,
            valueFormatter: (v) => (v == null ? "—" : formatBytes(v)),
          },
        ]}
        yAxis={[
          {
            scaleType: "band",
            data: labels,
            tickLabelStyle: {
              fontSize: 12,
              fill: theme.palette.text.secondary,
            },
            // Keep the long flag+name labels from clipping.
            width: 150,
          } as never,
        ]}
        xAxis={[
          {
            valueFormatter: (v: number) => formatBytes(v),
            tickLabelStyle: { fontSize: 11, fill: theme.palette.text.secondary },
          },
        ]}
        margin={{ left: 158, right: 16, top: 8, bottom: 28 }}
        slotProps={{ legend: { hidden: true } }}
        onItemClick={(_event, item) => {
          if (item == null || item.dataIndex == null) return;
          const row = ordered[item.dataIndex];
          if (row && onSelect) onSelect(row);
        }}
        sx={{
          "& .MuiBarElement-root": { cursor: onSelect ? "pointer" : "default", rx: 2 },
        }}
      />
    </Box>
  );
};

export default CountryBar;
