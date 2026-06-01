/**
 * Always-on live speed widget for the app bar.
 *
 * Shows the current overall download/upload rate (bytes/sec) with a rolling
 * 60-second sparkline of total throughput, plus the active connection count.
 * Backed by `useLive`, which pauses polling when the tab is hidden. Clicking
 * the widget navigates to the `/live` page.
 *
 * It keeps a short in-component history (independent of the backend) so the
 * sparkline reflects the most recent samples at the bar's own poll cadence.
 */
import { Box, Stack, Tooltip, Typography, useMediaQuery, useTheme } from "@mui/material";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import ArrowDown from "../../component/Icons/ArrowDown.tsx";
import Pulse from "../../component/Icons/Pulse.tsx";
import { useLive } from "../hooks/useLive.ts";
import { formatBytesPerSecond } from "../util/format.ts";
import RowSparkline from "./RowSparkline.tsx";

/** Number of samples kept for the 60s sparkline (at ~1.5s cadence). */
const HISTORY_LEN = 40;
const POLL_MS = 1500;

export interface LiveSpeedBarProps {
  /** Poll cadence in ms (default 1500 -> ~60s of history at HISTORY_LEN). */
  pollMs?: number;
}

const LiveSpeedBar = ({ pollMs = POLL_MS }: LiveSpeedBarProps) => {
  const theme = useTheme();
  const { t } = useTranslation("dashboard");
  const navigate = useNavigate();
  const compact = useMediaQuery(theme.breakpoints.down("sm"));
  const { data, paused } = useLive(pollMs);

  // Rolling history of overall throughput (down+up) for the sparkline.
  const [history, setHistory] = useState<number[]>([]);
  const lastSampleRef = useRef<number>(0);

  useEffect(() => {
    if (!data) return;
    const total = (data.down ?? 0) + (data.up ?? 0);
    // Guard against duplicate renders producing identical back-to-back samples
    // when nothing changed; still record so the line keeps moving over time.
    lastSampleRef.current = total;
    setHistory((prev) => {
      const next = [...prev, total];
      return next.length > HISTORY_LEN ? next.slice(next.length - HISTORY_LEN) : next;
    });
  }, [data]);

  const down = data?.down ?? 0;
  const up = data?.up ?? 0;
  const active = data?.activeConnections ?? 0;

  const tooltip = paused
    ? t("local.live.paused")
    : t("local.live.barTooltip", { down: formatBytesPerSecond(down), up: formatBytesPerSecond(up), count: active });

  return (
    <Tooltip title={tooltip} arrow>
      <Box
        onClick={() => navigate("/live")}
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 1.5,
          px: 1.25,
          py: 0.5,
          borderRadius: 2,
          cursor: "pointer",
          border: `1px solid ${theme.palette.divider}`,
          bgcolor: theme.palette.mode === "light" ? theme.palette.grey[50] : theme.palette.action.hover,
          transition: "background-color 120ms ease",
          "&:hover": { bgcolor: theme.palette.action.hover },
        }}
      >
        {!compact && (
          <Box sx={{ display: "flex", alignItems: "center" }}>
            <RowSparkline
              data={history}
              width={64}
              height={26}
              area
              color={theme.palette.primary.main}
              valueFormatter={(v) => formatBytesPerSecond(v ?? 0)}
            />
          </Box>
        )}

        <Stack spacing={0} sx={{ minWidth: 0 }}>
          <Box sx={{ display: "flex", alignItems: "center", gap: 0.4 }}>
            <ArrowDown sx={{ fontSize: 14, color: theme.palette.success.main }} />
            <Typography variant="caption" fontWeight={600} sx={{ fontVariantNumeric: "tabular-nums", minWidth: 64 }}>
              {formatBytesPerSecond(down)}
            </Typography>
          </Box>
          <Box sx={{ display: "flex", alignItems: "center", gap: 0.4 }}>
            <ArrowDown sx={{ fontSize: 14, color: theme.palette.warning.main, transform: "rotate(180deg)" }} />
            <Typography variant="caption" fontWeight={600} sx={{ fontVariantNumeric: "tabular-nums", minWidth: 64 }}>
              {formatBytesPerSecond(up)}
            </Typography>
          </Box>
        </Stack>

        {!compact && (
          <Box sx={{ display: "flex", alignItems: "center", gap: 0.4, pl: 0.5 }}>
            <Pulse sx={{ fontSize: 16, color: paused ? theme.palette.text.disabled : theme.palette.primary.main }} />
            <Typography variant="caption" fontWeight={600} sx={{ fontVariantNumeric: "tabular-nums" }}>
              {active}
            </Typography>
          </Box>
        )}
      </Box>
    </Tooltip>
  );
};

export default LiveSpeedBar;
