import { Box, Tooltip, Typography, useTheme } from "@mui/material";
import { useTranslation } from "react-i18next";
import { formatBytes, formatPercent } from "../util/format.ts";

export interface TrafficSplitBarProps {
  proxyBytes: number;
  directBytes: number;
  /** Bar height in px. */
  height?: number;
  /** Show the numeric proxy/direct legend under the bar. */
  showLegend?: boolean;
}

/**
 * Horizontal stacked bar visualizing the proxy vs. direct split of a row's
 * traffic. Uses theme palette colors so it adapts to light/dark mode.
 */
const TrafficSplitBar = ({ proxyBytes, directBytes, height = 8, showLegend = true }: TrafficSplitBarProps) => {
  const theme = useTheme();
  const { t } = useTranslation("dashboard");
  const total = Math.max(0, proxyBytes) + Math.max(0, directBytes);
  const proxyPct = total > 0 ? proxyBytes / total : 0;
  const directPct = total > 0 ? directBytes / total : 0;

  const proxyColor = theme.palette.primary.main;
  const directColor = theme.palette.mode === "light" ? theme.palette.grey[400] : theme.palette.grey[600];

  return (
    <Box sx={{ minWidth: 120 }}>
      <Tooltip
        title={
          <Box>
            <div>
              {t("local.chain.proxy")}: {formatBytes(proxyBytes)} ({formatPercent(proxyPct)})
            </div>
            <div>
              {t("local.chain.direct")}: {formatBytes(directBytes)} ({formatPercent(directPct)})
            </div>
          </Box>
        }
      >
        <Box
          sx={{
            display: "flex",
            width: "100%",
            height,
            borderRadius: height / 2,
            overflow: "hidden",
            backgroundColor: theme.palette.action.hover,
          }}
        >
          {total > 0 && (
            <>
              <Box sx={{ width: `${proxyPct * 100}%`, backgroundColor: proxyColor }} />
              <Box sx={{ width: `${directPct * 100}%`, backgroundColor: directColor }} />
            </>
          )}
        </Box>
      </Tooltip>
      {showLegend && (
        <Box sx={{ display: "flex", gap: 1.5, mt: 0.5 }}>
          <LegendItem color={proxyColor} label={t("local.chain.proxy")} value={formatBytes(proxyBytes)} />
          <LegendItem color={directColor} label={t("local.chain.direct")} value={formatBytes(directBytes)} />
        </Box>
      )}
    </Box>
  );
};

const LegendItem = ({ color, label, value }: { color: string; label: string; value: string }) => (
  <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
    <Box sx={{ width: 8, height: 8, borderRadius: "2px", backgroundColor: color, flexShrink: 0 }} />
    <Typography variant="caption" color="text.secondary" noWrap>
      {label} {value}
    </Typography>
  </Box>
);

export default TrafficSplitBar;
