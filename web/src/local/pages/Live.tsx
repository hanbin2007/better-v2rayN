/**
 * Realtime cockpit page (`/live`).
 *
 * A live view of network throughput backed by `useLive` (1s poll, paused while
 * the tab is hidden). It composes three pieces:
 *   - two `SpeedGauge`s for the current overall ↓ / ↑ rate;
 *   - a `LiveRollingChart` fed by a client-side 60-second ring buffer of
 *     samples (one per successful poll);
 *   - a `LiveConnectionsTable` of the active, non-core connections.
 *
 * Design notes:
 *   - The page keeps its own sample buffer (independent of the backend) so the
 *     rolling chart reflects exactly the cadence of this page's polls. The
 *     buffer is trimmed by age (last WINDOW_MS) rather than count, so a paused
 *     tab does not leave a stale flat line — old samples age out on resume.
 *   - Gauges auto-scale against a sticky rolling peak so the needle stays
 *     responsive at low speeds without pinning during bursts.
 *   - A "paused" banner appears when polling is suspended (tab backgrounded),
 *     and a non-fatal error chip keeps the last good snapshot on screen.
 */
import { Alert, Box, Chip, Container, Grid2, Paper, Stack, Typography, styled, useMediaQuery, useTheme } from "@mui/material";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import ArrowDown from "../../component/Icons/ArrowDown.tsx";
import Pulse from "../../component/Icons/Pulse.tsx";
import PageContainer from "../../component/Pages/PageContainer.tsx";
import PageHeader from "../../component/Pages/PageHeader.tsx";
import LiveConnectionsTable, { LiveSortKey } from "../components/LiveConnectionsTable.tsx";
import LiveRollingChart, { RollingSample } from "../components/LiveRollingChart.tsx";
import RefreshButton from "../components/RefreshButton.tsx";
import { SortState } from "../components/SortableTableCell.tsx";
import SpeedGauge from "../components/SpeedGauge.tsx";
import { ErrorState } from "../components/StateViews.tsx";
import { useLive } from "../hooks/useLive.ts";
import { formatBytesPerSecond } from "../util/format.ts";

const SurfacePaper = styled(Paper)(({ theme }) => ({
  padding: theme.spacing(3),
  boxShadow: "none",
  border: `1px solid ${theme.palette.divider}`,
  height: "100%",
}));

/** Poll cadence; the cockpit wants the freshest data (1s). */
const POLL_MS = 1000;
/** Rolling-window length for the chart / peak (60 seconds). */
const WINDOW_MS = 60_000;

const Live = () => {
  const { t } = useTranslation("dashboard");
  const theme = useTheme();
  // Gauges shrink below lg so two fit the (narrower) gauge card on iPad; the row
  // also wraps as a safety, so they never overflow their box.
  const gaugeSize = useMediaQuery(theme.breakpoints.down("lg")) ? 132 : 150;
  const { data, loading, error, paused, refresh } = useLive(POLL_MS);

  // Client-side ring buffer of throughput samples (one per successful poll),
  // trimmed by age so a backgrounded/resumed tab never shows a stale flat line.
  const [samples, setSamples] = useState<RollingSample[]>([]);
  const lastTickRef = useRef<number>(0);

  useEffect(() => {
    if (!data) return;
    const t0 = Date.now();
    // De-dupe back-to-back renders that share a timestamp (React StrictMode etc.)
    if (t0 - lastTickRef.current < POLL_MS / 2) return;
    lastTickRef.current = t0;
    setSamples((prev) => {
      const next = [...prev, { t: t0, down: data.down ?? 0, up: data.up ?? 0 }];
      const cutoff = t0 - WINDOW_MS;
      return next.filter((s) => s.t >= cutoff);
    });
  }, [data]);

  // Sticky rolling peak (over the retained window) for gauge auto-scaling.
  const peakDown = useMemo(() => samples.reduce((m, s) => Math.max(m, s.down), 0), [samples]);
  const peakUp = useMemo(() => samples.reduce((m, s) => Math.max(m, s.up), 0), [samples]);

  const [sort, setSortState] = useState<SortState<LiveSortKey>>({ key: "speed", direction: "desc" });
  const onSort = (key: LiveSortKey) =>
    setSortState((prev) => (prev.key === key ? { key, direction: prev.direction === "asc" ? "desc" : "asc" } : { key, direction: "desc" }));

  const down = data?.down ?? 0;
  const up = data?.up ?? 0;
  const active = data?.activeConnections ?? 0;
  const connections = data?.connections ?? [];
  const now = Date.now();

  // Only treat the error as fatal when we have never received a snapshot;
  // otherwise keep the last good data visible with a small inline warning.
  const fatalError = error && !data ? error : undefined;

  return (
    <PageContainer>
      <Container maxWidth="xl">
        <PageHeader
          title={t("local.nav.live")}
          loading={loading}
          secondaryAction={
            <Stack direction="row" spacing={1.5} alignItems="center">
              <Chip
                size="small"
                icon={<Pulse sx={{ fontSize: 16, color: `${paused ? theme.palette.text.disabled : theme.palette.primary.main} !important` }} />}
                label={paused ? t("local.live.pausedShort") : t("local.live.liveLabel")}
                variant="outlined"
                sx={{
                  borderColor: paused ? theme.palette.divider : `${theme.palette.primary.main}66`,
                  color: paused ? "text.secondary" : "primary.main",
                  fontWeight: 600,
                  "& .MuiChip-label": { px: 1 },
                }}
              />
              <RefreshButton onClick={refresh} loading={false} />
            </Stack>
          }
        />

        <Typography variant="caption" color="text.secondary" sx={{ display: "block", mb: 2 }}>
          实时连接（来源 Clash）：当前经代理 / TUN 的活跃连接与瞬时速率。这是即时视角，不参与「概览 / 应用」页 nettop 口径的历史总量对账。
        </Typography>

        {paused && (
          <Alert severity="info" icon={<Pulse fontSize="inherit" />} sx={{ mb: 3 }}>
            {t("local.live.pausedDes")}
          </Alert>
        )}
        {error && data && !paused && (
          <Alert severity="warning" sx={{ mb: 3 }}>
            {t("local.error.backendUnreachable")}
          </Alert>
        )}

        {fatalError ? (
          <SurfacePaper>
            <ErrorState message={fatalError.message} onRetry={refresh} />
          </SurfacePaper>
        ) : (
          <Stack spacing={3}>
            {/* Gauges + rolling chart */}
            <Grid2 container spacing={3}>
              <Grid2 size={{ xs: 12, md: 5, lg: 4 }}>
                <SurfacePaper>
                  <Stack sx={{ height: "100%" }} spacing={2}>
                    <Typography variant="subtitle1" fontWeight={600}>
                      {t("local.live.currentTitle")}
                    </Typography>
                    <Stack
                      direction="row"
                      spacing={2}
                      useFlexGap
                      flexWrap="wrap"
                      sx={{ flex: 1, minHeight: 0, alignItems: "center", justifyContent: "space-around" }}
                    >
                      <SpeedGauge
                        value={down}
                        peak={peakDown}
                        color={theme.palette.success.main}
                        label={t("local.live.down")}
                        icon={<ArrowDown sx={{ fontSize: 14, color: theme.palette.success.main }} />}
                        loading={loading}
                        size={gaugeSize}
                      />
                      <SpeedGauge
                        value={up}
                        peak={peakUp}
                        color={theme.palette.warning.main}
                        label={t("local.live.up")}
                        icon={
                          <ArrowDown sx={{ fontSize: 14, color: theme.palette.warning.main, transform: "rotate(180deg)" }} />
                        }
                        loading={loading}
                        size={gaugeSize}
                      />
                    </Stack>
                    <Stack direction="row" spacing={3} justifyContent="center" sx={{ color: "text.secondary" }}>
                      <Typography variant="caption" sx={{ fontVariantNumeric: "tabular-nums" }}>
                        {t("local.live.peak")} ↓ {formatBytesPerSecond(peakDown)}
                      </Typography>
                      <Typography variant="caption" sx={{ fontVariantNumeric: "tabular-nums" }}>
                        ↑ {formatBytesPerSecond(peakUp)}
                      </Typography>
                    </Stack>
                  </Stack>
                </SurfacePaper>
              </Grid2>
              <Grid2 size={{ xs: 12, md: 7, lg: 8 }}>
                <SurfacePaper>
                  <Box sx={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", mb: 1 }}>
                    <Typography variant="subtitle1" fontWeight={600}>
                      {t("local.live.rollingTitle")}
                    </Typography>
                    <Stack direction="row" spacing={2}>
                      <Typography variant="caption" color="text.secondary" sx={{ fontVariantNumeric: "tabular-nums" }}>
                        {t("local.live.down")}: {formatBytesPerSecond(down)}
                      </Typography>
                      <Typography variant="caption" color="text.secondary" sx={{ fontVariantNumeric: "tabular-nums" }}>
                        {t("local.live.up")}: {formatBytesPerSecond(up)}
                      </Typography>
                    </Stack>
                  </Box>
                  <LiveRollingChart samples={samples} loading={loading} height={236} />
                </SurfacePaper>
              </Grid2>
            </Grid2>

            {/* Active connections */}
            <Box>
              <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 1.5 }}>
                <Typography variant="subtitle1" fontWeight={600}>
                  {t("local.live.connectionsTitle")}
                </Typography>
                <Chip
                  size="small"
                  label={active}
                  sx={{ height: 22, fontWeight: 600, "& .MuiChip-label": { px: 1 } }}
                  color={active > 0 ? "primary" : "default"}
                  variant={active > 0 ? "filled" : "outlined"}
                />
              </Box>
              <LiveConnectionsTable
                connections={connections}
                sort={sort}
                onSort={onSort}
                loading={loading}
                now={now}
              />
            </Box>
          </Stack>
        )}
      </Container>
    </PageContainer>
  );
};

export default Live;
