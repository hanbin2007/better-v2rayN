/**
 * Tiny inline sparkline for table rows (a 24h micro-trend, live history, etc.).
 *
 * Wraps `@mui/x-charts` `SparkLineChart`. Kept deliberately small and chrome-
 * less so it sits inside a dense table cell. Renders nothing meaningful (a flat
 * baseline) when there is no data, so column widths stay stable.
 */
import { Box, useTheme } from "@mui/material";
import { SparkLineChart } from "@mui/x-charts/SparklineChart";
import { useMemo } from "react";
import { formatBytes } from "../util/format.ts";

export interface RowSparklineProps {
  data: number[];
  width?: number;
  height?: number;
  /** Override the line/area color (defaults to theme primary). */
  color?: string;
  /** Render as filled area. Defaults to true. */
  area?: boolean;
  /** Plot type. Defaults to "line". */
  plotType?: "line" | "bar";
  /** Tooltip value formatter (defaults to bytes). */
  valueFormatter?: (v: number | null) => string;
  /** Enable the hover tooltip. Defaults to false for dense tables. */
  showTooltip?: boolean;
}

const RowSparkline = ({
  data,
  width = 96,
  height = 28,
  color,
  area = true,
  plotType = "line",
  valueFormatter,
  showTooltip = false,
}: RowSparklineProps) => {
  const theme = useTheme();
  const lineColor = color ?? theme.palette.primary.main;

  // SparkLineChart requires at least 2 points to draw a line; pad a single
  // point and substitute a flat baseline for empty data.
  const series = useMemo(() => {
    if (!data || data.length === 0) return [0, 0];
    if (data.length === 1) return [data[0], data[0]];
    return data;
  }, [data]);

  return (
    <Box sx={{ width, height, display: "inline-block", verticalAlign: "middle" }}>
      <SparkLineChart
        data={series}
        width={width}
        height={height}
        plotType={plotType}
        area={area}
        showHighlight={showTooltip}
        showTooltip={showTooltip}
        curve="natural"
        colors={[lineColor]}
        valueFormatter={valueFormatter ?? ((v) => (v == null ? "—" : formatBytes(v)))}
        sx={{
          "& .MuiAreaElement-root": { fill: `${lineColor}26` },
          "& .MuiLineElement-root": { strokeWidth: 1.5 },
        }}
      />
    </Box>
  );
};

export default RowSparkline;
