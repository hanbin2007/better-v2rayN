/**
 * Data-source health block for the "全部流量" (all-traffic) overview.
 *
 * Reports the Little Snitch collector daemon state (installed / live-stream /
 * backfill / freshness + last poll), Clash reachability, the un-attributed
 * proxy-egress share, and a bypass alert. Mirrors {@link HealthIndicator}'s
 * bordered, shadowless Cloudreve surface and dark-mode-aware status dots.
 *
 * When the LS collector database is absent (`lsDbPresent === false`) the block
 * surfaces an inline hint to install the collector and degrades the LS-derived
 * rows gracefully rather than showing misleading "down" states.
 */
import { Alert, Box, Paper, Skeleton, styled, Tooltip, Typography } from "@mui/material";
import { useTranslation } from "react-i18next";
import CheckmarkCircleFilled from "../../component/Icons/CheckmarkCircleFilled.tsx";
import CircleHintFilled from "../../component/Icons/CircleHintFilled.tsx";
import DismissCircleFilled from "../../component/Icons/DismissCircleFilled.tsx";
import { TotalHealth } from "../api/types.ts";
import { formatBytes, formatPercent } from "../util/format.ts";
import RelativeTimeBadge from "./RelativeTimeBadge.tsx";

const Surface = styled(Paper)(({ theme }) => ({
  padding: theme.spacing(2.5),
  boxShadow: "none",
  border: `1px solid ${theme.palette.divider}`,
  height: "100%",
}));

type DotTone = "ok" | "bad" | "muted";

const StatusDot = ({ tone }: { tone: DotTone }) => {
  if (tone === "ok") return <CheckmarkCircleFilled sx={{ fontSize: 18, color: "success.main" }} />;
  if (tone === "bad") return <DismissCircleFilled sx={{ fontSize: 18, color: "error.main" }} />;
  return <CircleHintFilled sx={{ fontSize: 18, color: "text.disabled" }} />;
};

const Row = ({ label, value }: { label: string; value: React.ReactNode }) => (
  <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 2 }}>
    <Typography variant="body2" color="text.secondary" sx={{ flexShrink: 0 }}>
      {label}
    </Typography>
    <Box sx={{ minWidth: 0, display: "flex", justifyContent: "flex-end" }}>{value}</Box>
  </Box>
);

const StatusValue = ({ tone, label }: { tone: DotTone; label: string }) => (
  <Box sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
    <StatusDot tone={tone} />
    <Typography variant="body2">{label}</Typography>
  </Box>
);

export interface LsHealthBarProps {
  health?: TotalHealth;
  loading?: boolean;
  /** Render as a bare block (no Paper surface) when embedded elsewhere. */
  bare?: boolean;
}

const LsHealthBar = ({ health, loading, bare }: LsHealthBarProps) => {
  const { t } = useTranslation("dashboard");

  const present = health?.lsDbPresent ?? false;

  const body = (
    <>
      <Typography variant="subtitle1" fontWeight={600} sx={{ mb: 2 }}>
        {t("local.lsHealth.title")}
      </Typography>

      {loading || !health ? (
        <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
          {[0, 1, 2, 3, 4].map((i) => (
            <Skeleton key={i} variant="text" height={24} />
          ))}
        </Box>
      ) : (
        <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
          <Row
            label={t("local.lsHealth.lsCollector")}
            value={
              <StatusValue
                tone={present ? "ok" : "bad"}
                label={present ? t("local.lsHealth.lsPresent") : t("local.lsHealth.lsAbsent")}
              />
            }
          />

          {/* When LS is absent these sub-states are meaningless: mute them. */}
          <Row
            label={t("local.lsHealth.lsStream")}
            value={
              <StatusValue
                tone={!present ? "muted" : health.lsStreamAlive ? "ok" : "bad"}
                label={
                  !present ? "—" : health.lsStreamAlive ? t("local.lsHealth.lsStreamAlive") : t("local.lsHealth.lsStreamDown")
                }
              />
            }
          />
          <Row
            label={t("local.lsHealth.lsFresh")}
            value={
              <StatusValue
                tone={!present ? "muted" : health.lsFresh ? "ok" : "bad"}
                label={!present ? "—" : health.lsFresh ? t("local.lsHealth.lsFreshYes") : t("local.lsHealth.lsFreshStale")}
              />
            }
          />
          <Row
            label={t("local.lsHealth.lastPoll")}
            value={
              present ? (
                <RelativeTimeBadge ts={health.lsLastPollTs} variant="body2" fallback={t("local.health.never")} />
              ) : (
                <Typography variant="body2" color="text.disabled">
                  —
                </Typography>
              )
            }
          />
          <Row
            label={t("local.lsHealth.clashReachable")}
            value={
              <StatusValue
                tone={health.clashReachable ? "ok" : "bad"}
                label={health.clashReachable ? t("local.health.reachable") : t("local.health.unreachable")}
              />
            }
          />
          <Row
            label={t("local.lsHealth.proxyShare")}
            value={
              <Tooltip title={t("local.lsHealth.proxyShareDes")}>
                <Typography variant="body2" sx={{ fontVariantNumeric: "tabular-nums" }}>
                  {formatPercent(health.proxyUnattributedShare)}
                </Typography>
              </Tooltip>
            }
          />
          <Row
            label={t("local.lsHealth.bypass")}
            value={
              <Tooltip title={t("local.lsHealth.bypassDes")}>
                <Typography
                  variant="body2"
                  sx={{ fontVariantNumeric: "tabular-nums" }}
                  color={health.bypassBytes > 0 ? "warning.main" : "text.primary"}
                >
                  {formatBytes(health.bypassBytes)}
                </Typography>
              </Tooltip>
            }
          />

          {!present && (
            <Alert severity="info" sx={{ mt: 0.5 }}>
              {t("local.lsHealth.lsAbsentHint")}
            </Alert>
          )}
          {present && health.bypassBytes > 0 && (
            <Alert severity="warning" sx={{ mt: 0.5 }}>
              {t("local.lsHealth.bypassAlert", { value: formatBytes(health.bypassBytes) })}
            </Alert>
          )}
        </Box>
      )}
    </>
  );

  return bare ? <Box>{body}</Box> : <Surface>{body}</Surface>;
};

export default LsHealthBar;
