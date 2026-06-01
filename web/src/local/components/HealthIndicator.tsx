import { Box, Chip, Paper, Skeleton, styled, Tooltip, Typography } from "@mui/material";
import { useTranslation } from "react-i18next";
import CheckmarkCircleFilled from "../../component/Icons/CheckmarkCircleFilled.tsx";
import DismissCircleFilled from "../../component/Icons/DismissCircleFilled.tsx";
import { Health } from "../api/types.ts";
import { formatPercent } from "../util/format.ts";
import RelativeTimeBadge from "./RelativeTimeBadge.tsx";

const Surface = styled(Paper)(({ theme }) => ({
  padding: theme.spacing(2.5),
  boxShadow: "none",
  border: `1px solid ${theme.palette.divider}`,
}));

const StatusDot = ({ ok }: { ok: boolean }) =>
  ok ? (
    <CheckmarkCircleFilled sx={{ fontSize: 18, color: "success.main" }} />
  ) : (
    <DismissCircleFilled sx={{ fontSize: 18, color: "error.main" }} />
  );

export interface HealthIndicatorProps {
  health?: Health;
  loading?: boolean;
  /** Render as a bare block (no Paper surface) when embedded elsewhere. */
  bare?: boolean;
}

/**
 * Read-only collector health block: Clash reachability, collecting state, last
 * poll (relative), sniffing hit-rate and the list of excluded processes.
 */
const HealthIndicator = ({ health, loading, bare }: HealthIndicatorProps) => {
  const { t } = useTranslation("dashboard");

  const body = (
    <>
      <Typography variant="subtitle1" fontWeight={600} sx={{ mb: 2 }}>
        {t("local.health.title")}
      </Typography>
      {loading || !health ? (
        <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} variant="text" height={24} />
          ))}
        </Box>
      ) : (
        <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
          <Row
            label={t("local.health.clashReachable")}
            value={
              <Box sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
                <StatusDot ok={health.clashReachable} />
                <Typography variant="body2">
                  {health.clashReachable ? t("local.health.reachable") : t("local.health.unreachable")}
                </Typography>
              </Box>
            }
          />
          <Row
            label={t("local.health.collecting")}
            value={
              <Box sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
                <StatusDot ok={health.collecting} />
                <Typography variant="body2">
                  {health.collecting ? t("local.health.active") : t("local.health.paused")}
                </Typography>
              </Box>
            }
          />
          <Row
            label={t("local.health.lastPoll")}
            value={<RelativeTimeBadge ts={health.lastPollTs} variant="body2" fallback={t("local.health.never")} />}
          />
          <Row
            label={t("local.health.sniffingHitRate")}
            value={
              <Tooltip title={t("local.health.sniffingHitRateDes")}>
                <Typography variant="body2">{formatPercent(health.sniffingHitRate)}</Typography>
              </Tooltip>
            }
          />
          <Row
            label={t("local.health.excludedProcesses")}
            value={
              health.excludedProcesses.length === 0 ? (
                <Typography variant="body2" color="text.secondary">
                  {t("local.health.none")}
                </Typography>
              ) : (
                <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.5, justifyContent: "flex-end" }}>
                  {health.excludedProcesses.map((p) => (
                    <Chip key={p} label={p} size="small" variant="outlined" />
                  ))}
                </Box>
              )
            }
          />
        </Box>
      )}
    </>
  );

  return bare ? <Box>{body}</Box> : <Surface>{body}</Surface>;
};

const Row = ({ label, value }: { label: string; value: React.ReactNode }) => (
  <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 2 }}>
    <Typography variant="body2" color="text.secondary" sx={{ flexShrink: 0 }}>
      {label}
    </Typography>
    <Box sx={{ minWidth: 0, display: "flex", justifyContent: "flex-end" }}>{value}</Box>
  </Box>
);

export default HealthIndicator;
