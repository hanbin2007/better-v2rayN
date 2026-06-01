/**
 * Horizontal stacked bar that visualizes the all-traffic category breakdown
 * (proxy egress / xray direct / TUN direct / LAN / inbound / bypass).
 *
 * Each segment carries its own theme-palette color and a hover tooltip with the
 * absolute byte count and share. A legend below the bar lists every non-zero
 * category. The "proxy egress" category additionally renders an inline
 * "未按 app 归属" badge with an explanatory tooltip, per the design spec.
 *
 * Pure presentational: callers pass pre-aggregated segments. Adapts to
 * light/dark mode through the theme palette and stays chrome-less to sit inside
 * a Cloudreve surface.
 */
import { Box, Skeleton, Tooltip, Typography, useTheme } from "@mui/material";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { formatBytes, formatPercent } from "../util/format.ts";

export interface CategorySegment {
  /** Stable id (matches the i18n cat.* key). */
  id: string;
  label: string;
  value: number;
  color: string;
  /** Tooltip description explaining the category. */
  description?: string;
  /** Render the "not attributed per app" badge next to the legend label. */
  unattributed?: boolean;
}

export interface CategoryBreakdownBarProps {
  segments: CategorySegment[];
  /** Bar height in px. */
  height?: number;
  loading?: boolean;
}

const CategoryBreakdownBar = ({ segments, height = 16, loading }: CategoryBreakdownBarProps) => {
  const theme = useTheme();
  const { t } = useTranslation("dashboard");

  const total = useMemo(() => segments.reduce((acc, s) => acc + Math.max(0, s.value), 0), [segments]);
  const visible = useMemo(() => segments.filter((s) => s.value > 0), [segments]);

  if (loading) {
    return (
      <Box>
        <Skeleton variant="rounded" height={height} sx={{ borderRadius: height / 2 }} />
        <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1.5, mt: 1.5 }}>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} variant="text" width={120} height={20} />
          ))}
        </Box>
      </Box>
    );
  }

  return (
    <Box>
      <Box
        sx={{
          display: "flex",
          width: "100%",
          height,
          borderRadius: `${height / 2}px`,
          overflow: "hidden",
          backgroundColor: theme.palette.action.hover,
        }}
      >
        {total > 0 &&
          visible.map((s) => {
            const pct = s.value / total;
            return (
              <Tooltip
                key={s.id}
                title={
                  <Box>
                    <Box sx={{ fontWeight: 600 }}>{s.label}</Box>
                    <div>
                      {formatBytes(s.value)} ({formatPercent(pct)})
                    </div>
                    {s.description && <Box sx={{ mt: 0.5, maxWidth: 280 }}>{s.description}</Box>}
                  </Box>
                }
              >
                <Box sx={{ width: `${pct * 100}%`, height: "100%", backgroundColor: s.color, cursor: "default" }} />
              </Tooltip>
            );
          })}
      </Box>

      <Box sx={{ display: "flex", flexWrap: "wrap", gap: { xs: 1.25, sm: 2 }, mt: 1.5 }}>
        {visible.map((s) => {
          const pct = total > 0 ? s.value / total : 0;
          return (
            <Box key={s.id} sx={{ display: "flex", alignItems: "center", gap: 0.75, minWidth: 0 }}>
              <Box sx={{ width: 10, height: 10, borderRadius: "3px", backgroundColor: s.color, flexShrink: 0 }} />
              <Typography variant="caption" color="text.secondary" noWrap>
                {s.label}
              </Typography>
              <Typography variant="caption" fontWeight={600} sx={{ fontVariantNumeric: "tabular-nums" }} noWrap>
                {formatBytes(s.value)}
              </Typography>
              <Typography variant="caption" color="text.disabled" noWrap>
                ({formatPercent(pct)})
              </Typography>
              {s.unattributed && (
                <Tooltip title={t("local.total.unattributedTooltip")}>
                  <Box
                    component="span"
                    sx={{
                      ml: 0.25,
                      px: 0.75,
                      py: 0.1,
                      borderRadius: 1,
                      fontSize: 10,
                      lineHeight: 1.6,
                      cursor: "help",
                      color: "warning.main",
                      border: (tm) => `1px solid ${tm.palette.warning.main}`,
                      whiteSpace: "nowrap",
                    }}
                  >
                    {t("local.total.unattributedBadge")}
                  </Box>
                </Tooltip>
              )}
            </Box>
          );
        })}
      </Box>
    </Box>
  );
};

export default CategoryBreakdownBar;
