/**
 * Insights strip for the overview page.
 *
 * A dense, four-cell band surfacing the day's network "story":
 *   1. Busiest hour (and its byte volume) — from `/api/insights`.
 *   2. Biggest consumer app — from `/api/insights`; opens the detail drawer.
 *   3. Today's new destinations — from `/api/insights`; each row opens the
 *      detail drawer for that destination (with a country flag).
 *   4. A small always-on live throughput widget, backed by `useLive` (which
 *      pauses polling while the tab is hidden) with a rolling sparkline.
 *
 * Each cell is wrapped in the same bordered, shadowless Cloudreve surface used
 * across the dashboard so it stays 1:1 with the forked theme. Loading shows
 * skeletons; empty cells fall back to muted helper text so the strip never
 * collapses or leaves large gaps.
 */
import { Box, Paper, Skeleton, Stack, styled, Typography, useTheme } from "@mui/material";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import ArrowDown from "../../component/Icons/ArrowDown.tsx";
import ClockFilled from "../../component/Icons/ClockFilled.tsx";
import DataBarVerticalStar from "../../component/Icons/DataBarVerticalStar.tsx";
import GlobeFilled from "../../component/Icons/GlobeFilled.tsx";
import Pulse from "../../component/Icons/Pulse.tsx";
import { Insights } from "../api/types.ts";
import { useLive } from "../hooks/useLive.ts";
import { formatBytes, formatBytesPerSecond, formatRelativeTime } from "../util/format.ts";
import { useDetailDrawer } from "./DetailDrawer.tsx";
import Flag from "./Flag.tsx";
import RowSparkline from "./RowSparkline.tsx";

/** Rolling history length for the live sparkline (~60s at 1.5s cadence). */
const HISTORY_LEN = 40;
const NEW_DESTS_LIMIT = 4;

const CellPaper = styled(Paper)(({ theme }) => ({
  padding: theme.spacing(2),
  boxShadow: "none",
  border: `1px solid ${theme.palette.divider}`,
  height: "100%",
  display: "flex",
  flexDirection: "column",
  gap: theme.spacing(1),
  minHeight: 132,
}));

const IconBadge = styled(Box)<{ tone: string }>(({ theme, tone }) => ({
  width: 32,
  height: 32,
  borderRadius: 8,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  color: tone,
  backgroundColor: theme.palette.mode === "light" ? `${tone}1f` : `${tone}33`,
  flexShrink: 0,
}));

const CellHeader = ({ icon, tone, title }: { icon: React.ReactNode; tone: string; title: string }) => (
  <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
    <IconBadge tone={tone}>{icon}</IconBadge>
    <Typography variant="body2" color="text.secondary" noWrap>
      {title}
    </Typography>
  </Box>
);

export interface InsightsStripProps {
  data?: Insights;
  loading?: boolean;
}

const InsightsStrip = ({ data, loading }: InsightsStripProps) => {
  const { t } = useTranslation("dashboard");
  const theme = useTheme();
  const { openApp, openDest } = useDetailDrawer();

  return (
    <Box
      sx={{
        display: "grid",
        gap: 3,
        gridTemplateColumns: {
          xs: "1fr",
          sm: "1fr 1fr",
          lg: "repeat(4, 1fr)",
        },
      }}
    >
      {/* Busiest hour */}
      <CellPaper>
        <CellHeader icon={<ClockFilled sx={{ fontSize: 18 }} />} tone="#1976d2" title={t("local.insights.busiestHour")} />
        {loading ? (
          <Skeleton variant="text" width="70%" height={36} />
        ) : data && data.busiestHour !== null ? (
          <>
            <Typography variant="h5" fontWeight={700} sx={{ fontVariantNumeric: "tabular-nums" }}>
              {String(data.busiestHour).padStart(2, "0")}:00
            </Typography>
            <Typography variant="caption" color="text.secondary">
              {formatBytes(data.busiestHourBytes)}
            </Typography>
          </>
        ) : (
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
            {t("local.insights.busiestHourNone")}
          </Typography>
        )}
      </CellPaper>

      {/* Biggest consumer app */}
      <CellPaper>
        <CellHeader
          icon={<DataBarVerticalStar sx={{ fontSize: 18 }} />}
          tone="#7b1fa2"
          title={t("local.insights.topApp")}
        />
        {loading ? (
          <Skeleton variant="text" width="80%" height={36} />
        ) : data && data.topApp ? (
          <Box
            role="button"
            tabIndex={0}
            onClick={() => openApp(data.topApp!.app, data.topApp!.displayName || data.topApp!.app)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") openApp(data.topApp!.app, data.topApp!.displayName || data.topApp!.app);
            }}
            sx={{
              cursor: "pointer",
              borderRadius: 1,
              mx: -0.5,
              px: 0.5,
              py: 0.25,
              transition: "background-color 120ms ease",
              "&:hover": { backgroundColor: theme.palette.action.hover },
            }}
          >
            <Typography variant="subtitle1" fontWeight={700} noWrap title={data.topApp.displayName || data.topApp.app}>
              {data.topApp.displayName || data.topApp.app}
            </Typography>
            <Typography variant="caption" color="text.secondary">
              {formatBytes(data.topApp.total)}
            </Typography>
          </Box>
        ) : (
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
            {t("local.insights.topAppNone")}
          </Typography>
        )}
      </CellPaper>

      {/* New destinations today */}
      <CellPaper>
        <CellHeader icon={<GlobeFilled sx={{ fontSize: 18 }} />} tone="#2e7d32" title={t("local.insights.newDests")} />
        {loading ? (
          <Stack spacing={0.75} sx={{ mt: 0.5 }}>
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} variant="text" height={18} />
            ))}
          </Stack>
        ) : data && data.newDests.length > 0 ? (
          <>
            <Typography variant="caption" color="text.secondary">
              {t("local.insights.newDestsCount", { count: data.newDests.length })}
            </Typography>
            <Stack spacing={0.5} sx={{ minWidth: 0 }}>
              {data.newDests.slice(0, NEW_DESTS_LIMIT).map((d) => (
                <Box
                  key={d.dest}
                  role="button"
                  tabIndex={0}
                  onClick={() => openDest(d.dest)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") openDest(d.dest);
                  }}
                  sx={{
                    display: "flex",
                    alignItems: "center",
                    gap: 0.75,
                    minWidth: 0,
                    cursor: "pointer",
                    borderRadius: 0.75,
                    mx: -0.5,
                    px: 0.5,
                    transition: "background-color 120ms ease",
                    "&:hover": { backgroundColor: theme.palette.action.hover },
                  }}
                  title={`${d.dest} · ${formatRelativeTime(d.firstSeen)}`}
                >
                  <Flag country={d.country} showName={false} size={14} />
                  <Typography variant="body2" noWrap sx={{ flexGrow: 1 }}>
                    {d.dest}
                  </Typography>
                </Box>
              ))}
            </Stack>
          </>
        ) : (
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
            {t("local.insights.newDestsNone")}
          </Typography>
        )}
      </CellPaper>

      {/* Live throughput widget */}
      <LiveThroughputCell />
    </Box>
  );
};

/** Self-contained live throughput cell (polls `/api/live` via `useLive`). */
const LiveThroughputCell = () => {
  const { t } = useTranslation("dashboard");
  const theme = useTheme();
  const { data, paused } = useLive();

  // Rolling history of overall throughput (down+up) for the sparkline.
  const [history, setHistory] = useState<number[]>([]);
  useEffect(() => {
    if (!data) return;
    const total = (data.down ?? 0) + (data.up ?? 0);
    setHistory((prev) => {
      const next = [...prev, total];
      return next.length > HISTORY_LEN ? next.slice(next.length - HISTORY_LEN) : next;
    });
  }, [data]);

  const down = data?.down ?? 0;
  const up = data?.up ?? 0;

  return (
    <CellPaper>
      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <CellHeader
          icon={<Pulse sx={{ fontSize: 18 }} />}
          tone="#ed6c02"
          title={t("local.insights.liveThroughput")}
        />
        {paused && (
          <Box
            sx={{ width: 8, height: 8, borderRadius: "50%", bgcolor: theme.palette.text.disabled, flexShrink: 0 }}
            title={t("local.live.paused")}
          />
        )}
      </Box>

      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1, mt: 0.5 }}>
        <Stack spacing={0.25} sx={{ minWidth: 0 }}>
          <Box sx={{ display: "flex", alignItems: "center", gap: 0.4 }}>
            <ArrowDown sx={{ fontSize: 14, color: theme.palette.success.main, flexShrink: 0 }} />
            <Typography variant="body2" fontWeight={600} sx={{ fontVariantNumeric: "tabular-nums" }} noWrap>
              {formatBytesPerSecond(down)}
            </Typography>
          </Box>
          <Box sx={{ display: "flex", alignItems: "center", gap: 0.4 }}>
            <ArrowDown
              sx={{ fontSize: 14, color: theme.palette.warning.main, transform: "rotate(180deg)", flexShrink: 0 }}
            />
            <Typography variant="body2" fontWeight={600} sx={{ fontVariantNumeric: "tabular-nums" }} noWrap>
              {formatBytesPerSecond(up)}
            </Typography>
          </Box>
        </Stack>
        <Box sx={{ flexShrink: 0 }}>
          <RowSparkline
            data={history}
            width={84}
            height={40}
            area
            color={theme.palette.primary.main}
            valueFormatter={(v) => formatBytesPerSecond(v ?? 0)}
          />
        </Box>
      </Box>
    </CellPaper>
  );
};

export default InsightsStrip;
