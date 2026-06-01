/**
 * 60-second rolling throughput chart for the live cockpit.
 *
 * Renders a stacked-area `@mui/x-charts` `LineChart` of download / upload
 * bytes/sec over a fixed-length client-side ring buffer of recent samples (the
 * page owns the buffer and feeds it here). The x-axis is the sample timestamp
 * (epoch ms) so unevenly-timed polls still place correctly; labels show the
 * relative age ("-30s") so the window reads as "the last minute".
 *
 * Animation is disabled (`skipAnimation`) because the data shifts every second:
 * re-animating each tick produces a distracting sweep and costs CPU. Instead the
 * line just slides as points roll off, which feels alive without jank. A fixed
 * height keeps the card from reflowing as samples accumulate.
 */
import { Box, Skeleton, Typography, useTheme } from "@mui/material";
import { LineChart } from "@mui/x-charts/LineChart";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { formatBytesPerSecond } from "../util/format.ts";

/** A single throughput sample. */
export interface RollingSample {
  /** Sample time, epoch milliseconds. */
  t: number;
  /** Download rate, bytes/sec. */
  down: number;
  /** Upload rate, bytes/sec. */
  up: number;
}

export interface LiveRollingChartProps {
  samples: RollingSample[];
  height?: number;
  /** True before the first sample arrives. */
  loading?: boolean;
}

/**
 * Round a bytes/sec value up to a friendly axis ceiling (1 / 2 / 5 × 10^n in
 * KB/s) so the y-axis ticks land on tidy values instead of arbitrary fractions
 * like "85.9 KB/s". Falls back to a calm 64 KB/s scale when idle.
 */
const niceMax = (v: number): number => {
  const KB = 1024;
  if (!Number.isFinite(v) || v <= 0) return 64 * KB;
  const kb = v / KB;
  const mag = Math.pow(10, Math.floor(Math.log10(kb)));
  const norm = kb / mag;
  const nice = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  return nice * mag * KB;
};

const LiveRollingChart = ({ samples, height = 240, loading }: LiveRollingChartProps) => {
  const theme = useTheme();
  const { t } = useTranslation("dashboard");

  const downColor = theme.palette.success.main;
  const upColor = theme.palette.warning.main;

  const model = useMemo(() => {
    const x = samples.map((s) => s.t);
    const down = samples.map((s) => Math.max(0, s.down));
    const up = samples.map((s) => Math.max(0, s.up));
    const max = [...down, ...up].reduce((m, v) => Math.max(m, v), 0);
    return {
      x,
      down,
      up,
      max,
      now: x.length > 0 ? x[x.length - 1] : Date.now(),
    };
  }, [samples]);

  if (loading && samples.length === 0) {
    return <Skeleton variant="rounded" height={height} />;
  }

  // A relative axis label so the window always reads as "the last 60 seconds".
  const axisLabel = (ts: number): string => {
    const deltaSec = Math.round((ts - model.now) / 1000);
    if (deltaSec === 0) return "now";
    return `${deltaSec}s`;
  };

  return (
    <Box sx={{ width: "100%", height, position: "relative" }}>
      {samples.length < 2 && (
        <Box
          sx={{
            position: "absolute",
            inset: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 1,
            pointerEvents: "none",
          }}
        >
          <Typography variant="body2" color="text.secondary">
            {t("local.live.warmingUp")}
          </Typography>
        </Box>
      )}
      <LineChart
        height={height}
        margin={{ left: 64, right: 16, top: 16, bottom: 32 }}
        skipAnimation
        grid={{ horizontal: true }}
        xAxis={[
          {
            data: model.x,
            scaleType: "point",
            valueFormatter: (v: number, ctx) => (ctx.location === "tick" ? axisLabel(v) : new Date(v).toLocaleTimeString()),
            tickInterval: (_v, i) => i % 10 === 0,
          },
        ]}
        yAxis={[
          {
            min: 0,
            max: niceMax(model.max),
            tickNumber: 4,
            valueFormatter: (v: number) => formatBytesPerSecond(v),
          },
        ]}
        series={[
          {
            id: "down",
            label: t("local.live.down"),
            data: model.down,
            color: downColor,
            area: true,
            showMark: false,
            curve: "monotoneX",
            valueFormatter: (v: number | null) => (v == null ? "—" : formatBytesPerSecond(v)),
          },
          {
            id: "up",
            label: t("local.live.up"),
            data: model.up,
            color: upColor,
            area: true,
            showMark: false,
            curve: "monotoneX",
            valueFormatter: (v: number | null) => (v == null ? "—" : formatBytesPerSecond(v)),
          },
        ]}
        slotProps={{
          legend: {
            direction: "row",
            position: { vertical: "top", horizontal: "right" },
          },
        }}
        sx={{
          "& .MuiAreaElement-series-down": { fill: `${downColor}26` },
          "& .MuiAreaElement-series-up": { fill: `${upColor}26` },
          "& .MuiLineElement-root": { strokeWidth: 2 },
        }}
      />
    </Box>
  );
};

export default LiveRollingChart;
