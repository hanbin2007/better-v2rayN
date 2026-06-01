/**
 * Donut (pie with inner radius) share chart, built on `@mui/x-charts` PieChart.
 *
 * Used for proxy-vs-direct splits and "top-N + other" breakdowns. Slices are
 * passed in pre-aggregated; the component handles the empty state, a centered
 * total label, the legend and value formatting (bytes by default). It inherits
 * the forked theme palette and is sized to fit inside a Cloudreve card.
 */
import { Box, Skeleton, Typography, useTheme } from "@mui/material";
import { PieChart } from "@mui/x-charts/PieChart";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { formatBytes } from "../util/format.ts";
import { EmptyState } from "./StateViews.tsx";

export interface DonutSlice {
  /** Stable id for the slice. */
  id: string;
  label: string;
  value: number;
  /** Optional explicit color; otherwise the theme palette is used. */
  color?: string;
}

export interface DonutShareProps {
  slices: DonutSlice[];
  /** Diameter of the chart in px. */
  size?: number;
  /** Value formatter for tooltips/legend (defaults to bytes). */
  valueFormatter?: (v: number) => string;
  /** Optional centered label (e.g. total) rendered over the hole. */
  centerLabel?: string;
  centerSubLabel?: string;
  loading?: boolean;
  /** Show the legend column. Defaults to true. */
  showLegend?: boolean;
}

const DonutShare = ({
  slices,
  size = 200,
  valueFormatter = formatBytes,
  centerLabel,
  centerSubLabel,
  loading,
  showLegend = true,
}: DonutShareProps) => {
  const theme = useTheme();
  const { t } = useTranslation("dashboard");

  const palette = useMemo(
    () => [
      theme.palette.primary.main,
      theme.palette.mode === "light" ? theme.palette.grey[500] : theme.palette.grey[400],
      theme.palette.success.main,
      theme.palette.warning.main,
      theme.palette.info.main,
      theme.palette.error.main,
    ],
    [theme],
  );

  const data = useMemo(
    () =>
      slices.map((s, i) => ({
        id: s.id,
        label: s.label,
        value: s.value,
        color: s.color ?? palette[i % palette.length],
      })),
    [slices, palette],
  );

  const total = useMemo(() => slices.reduce((acc, s) => acc + s.value, 0), [slices]);

  if (loading) {
    return <Skeleton variant="circular" width={size} height={size} sx={{ mx: "auto" }} />;
  }

  if (total <= 0) {
    return (
      <Box sx={{ minHeight: size, display: "flex", alignItems: "center", justifyContent: "center" }}>
        <EmptyState title={t("local.empty.title")} description={t("local.empty.description")} />
      </Box>
    );
  }

  const radius = size / 2;

  return (
    <Box sx={{ position: "relative", display: "flex", alignItems: "center", justifyContent: "center" }}>
      <PieChart
        height={size}
        width={showLegend ? undefined : size}
        series={[
          {
            data,
            innerRadius: radius * 0.62,
            outerRadius: radius * 0.95,
            paddingAngle: 1.5,
            cornerRadius: 3,
            highlightScope: { faded: "global", highlighted: "item" },
            valueFormatter: (item) => valueFormatter(item.value),
          },
        ]}
        margin={{ top: 8, bottom: 8, left: 8, right: showLegend ? 8 : 8 }}
        slotProps={{
          legend: showLegend
            ? { direction: "column", position: { vertical: "middle", horizontal: "right" }, itemMarkWidth: 10, itemMarkHeight: 10 }
            : { hidden: true },
        }}
      />
      {centerLabel && (
        <Box
          sx={{
            position: "absolute",
            top: 0,
            bottom: 0,
            // Center over the donut hole even when the legend pushes the chart left.
            left: 0,
            width: size,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            pointerEvents: "none",
          }}
        >
          <Typography variant="h6" fontWeight={700} lineHeight={1.1}>
            {centerLabel}
          </Typography>
          {centerSubLabel && (
            <Typography variant="caption" color="text.secondary">
              {centerSubLabel}
            </Typography>
          )}
        </Box>
      )}
    </Box>
  );
};

export default DonutShare;
