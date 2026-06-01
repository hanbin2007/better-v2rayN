/**
 * Radial speed gauge for the live cockpit.
 *
 * Wraps `@mui/x-charts` `Gauge` (a 270° radial arc) to show a single
 * instantaneous throughput value (download or upload). The numeric reading is
 * rendered as our own overlay (human-formatted bytes/sec) rather than the
 * gauge's built-in value text, so we can show the unit and a caption while the
 * arc animates smoothly toward the new value.
 *
 * The gauge auto-scales: callers pass the current raw bytes/sec plus the
 * rolling peak so far, and the arc fills relative to a "nice" ceiling derived
 * from that peak. This keeps the needle responsive at low speeds without
 * pinning at 100% during a burst, and avoids layout jank because the SVG box is
 * fixed-size.
 */
import { Box, Typography, useTheme } from "@mui/material";
import { Gauge, gaugeClasses } from "@mui/x-charts/Gauge";
import { useMemo } from "react";
import { formatBytesPerSecond } from "../util/format.ts";

export interface SpeedGaugeProps {
  /** Current rate in bytes per second. */
  value: number;
  /**
   * Rolling peak (bytes/sec) used to derive the gauge ceiling. When omitted or
   * smaller than `value`, the current value is used. Keeping the ceiling sticky
   * across renders prevents the arc from jumping around frame to frame.
   */
  peak?: number;
  /** Arc + accent color. */
  color: string;
  /** Caption under the value (e.g. "Download"). */
  label: string;
  /** Leading glyph rendered next to the caption. */
  icon?: React.ReactNode;
  /** Diameter in px. */
  size?: number;
  /** True before the first sample; renders a muted, zeroed gauge. */
  loading?: boolean;
}

/**
 * Round a raw bytes/sec ceiling up to a friendly value so the arc's implied
 * scale reads naturally (e.g. 1.5 MB/s -> 2 MB/s). Falls back to a small floor
 * so an idle gauge still shows a sensible empty arc.
 */
const niceCeiling = (raw: number): number => {
  const floor = 64 * 1024; // 64 KB/s minimum scale so idle gauges look calm.
  const target = Math.max(raw, floor);
  const pow = Math.pow(2, Math.ceil(Math.log2(target)));
  return pow;
};

const SpeedGauge = ({ value, peak, color, label, icon, size = 180, loading }: SpeedGaugeProps) => {
  const theme = useTheme();

  const safeValue = Number.isFinite(value) && value > 0 ? value : 0;
  const ceiling = useMemo(() => niceCeiling(Math.max(safeValue, peak ?? 0)), [safeValue, peak]);

  const referenceColor = theme.palette.mode === "light" ? theme.palette.grey[200] : theme.palette.grey[800];

  // Split "137.9 KB/s" into magnitude + unit so the big number and its small
  // unit can sit compactly inside the gauge's inner circle without the wider
  // readings overflowing onto the arc.
  const text = formatBytesPerSecond(safeValue);
  const spaceIdx = text.indexOf(" ");
  const valueText = spaceIdx > 0 ? text.slice(0, spaceIdx) : text;
  const unitText = spaceIdx > 0 ? text.slice(spaceIdx + 1) : "";
  // Shrink the magnitude font as the number grows so wide readings (e.g.
  // "1023.5") stay inside the inner ring instead of spilling onto the arc.
  const valueFontSize = size * (valueText.length > 4 ? 0.14 : valueText.length === 4 ? 0.16 : 0.19);

  return (
    <Box
      sx={{
        position: "relative",
        width: size,
        height: size,
        mx: "auto",
        opacity: loading ? 0.55 : 1,
        transition: "opacity 200ms ease",
      }}
    >
      <Gauge
        width={size}
        height={size}
        value={loading ? 0 : safeValue}
        valueMin={0}
        valueMax={ceiling}
        startAngle={-130}
        endAngle={130}
        innerRadius="74%"
        outerRadius="100%"
        cornerRadius="50%"
        text=""
        sx={{
          [`& .${gaugeClasses.valueArc}`]: {
            fill: color,
            transition: "all 400ms cubic-bezier(0.4, 0, 0.2, 1)",
          },
          [`& .${gaugeClasses.referenceArc}`]: {
            fill: referenceColor,
          },
        }}
      />
      {/* Centered numeric overlay (replaces the built-in value text). */}
      <Box
        sx={{
          position: "absolute",
          inset: 0,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          pointerEvents: "none",
        }}
      >
        <Box
          sx={{
            display: "flex",
            alignItems: "baseline",
            justifyContent: "center",
            gap: 0.5,
            maxWidth: size * 0.66,
            overflow: "hidden",
          }}
        >
          <Typography
            component="span"
            fontWeight={700}
            lineHeight={1.1}
            sx={{
              fontSize: valueFontSize,
              fontVariantNumeric: "tabular-nums",
              color: safeValue > 0 ? "text.primary" : "text.secondary",
            }}
            noWrap
          >
            {valueText}
          </Typography>
          {unitText && (
            <Typography component="span" variant="caption" fontWeight={600} color="text.secondary" noWrap>
              {unitText}
            </Typography>
          )}
        </Box>
        <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, mt: 0.5, color: "text.secondary" }}>
          {icon}
          <Typography variant="caption" fontWeight={500} noWrap>
            {label}
          </Typography>
        </Box>
      </Box>
    </Box>
  );
};

export default SpeedGauge;
