import { Box, Skeleton, useTheme } from "@mui/material";
import { LineChart } from "@mui/x-charts/LineChart";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Timeseries, TimeseriesBucket } from "../api/types.ts";
import { formatBucketLabel, formatBytes } from "../util/format.ts";
import { EmptyState } from "./StateViews.tsx";

export interface TrendChartProps {
  data?: Timeseries;
  bucket: TimeseriesBucket;
  loading?: boolean;
  height?: number;
}

/**
 * Proxy-vs-direct traffic trend, rendered with @mui/x-charts `LineChart`
 * (stacked area). Expects a time-series grouped by `chain` (series keys
 * "proxy" / "direct"); totals down+up per bucket are charted.
 *
 * Falls back to an empty state when there are no buckets, and to skeletons
 * while loading.
 */
const TrendChart = ({ data, bucket, loading, height = 300 }: TrendChartProps) => {
  const theme = useTheme();
  const { t } = useTranslation("dashboard");

  const model = useMemo(() => {
    if (!data) return undefined;
    const sumSeries = (key: string): number[] => {
      const s = data.series.find((x) => x.key === key);
      if (!s) return data.buckets.map(() => 0);
      return data.buckets.map((_, i) => (s.down[i] ?? 0) + (s.up[i] ?? 0));
    };
    return {
      x: data.buckets,
      proxy: sumSeries("proxy"),
      direct: sumSeries("direct"),
    };
  }, [data]);

  if (loading) {
    return <Skeleton variant="rounded" height={height} />;
  }

  if (!model || model.x.length === 0) {
    return (
      <Box sx={{ height, display: "flex", alignItems: "center", justifyContent: "center" }}>
        <EmptyState title={t("local.empty.noTrend")} description={t("local.empty.noTrendDes")} />
      </Box>
    );
  }

  const proxyColor = theme.palette.primary.main;
  const directColor = theme.palette.mode === "light" ? theme.palette.grey[500] : theme.palette.grey[500];

  return (
    <Box sx={{ width: "100%", height }}>
      <LineChart
        height={height}
        margin={{ left: 70, right: 16, top: 16, bottom: 40 }}
        xAxis={[
          {
            data: model.x,
            scaleType: "point",
            valueFormatter: (v: number) => formatBucketLabel(v, bucket),
          },
        ]}
        yAxis={[
          {
            valueFormatter: (v: number) => formatBytes(v),
          },
        ]}
        series={[
          {
            id: "proxy",
            label: t("local.chain.proxy"),
            data: model.proxy,
            color: proxyColor,
            area: true,
            showMark: false,
            stack: "total",
            valueFormatter: (v: number | null) => (v == null ? "—" : formatBytes(v)),
          },
          {
            id: "direct",
            label: t("local.chain.direct"),
            data: model.direct,
            color: directColor,
            area: true,
            showMark: false,
            stack: "total",
            valueFormatter: (v: number | null) => (v == null ? "—" : formatBytes(v)),
          },
        ]}
        slotProps={{
          legend: {
            direction: "row",
            position: { vertical: "top", horizontal: "right" },
          },
        }}
        sx={{
          "& .MuiAreaElement-series-proxy": { fill: `${proxyColor}33` },
          "& .MuiAreaElement-series-direct": { fill: `${directColor}26` },
        }}
      />
    </Box>
  );
};

export default TrendChart;
