import { Box, Button, Typography } from "@mui/material";
import { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import ArrowClockwiseFilled from "../../component/Icons/ArrowClockwiseFilled.tsx";
import DataHistogram from "../../component/Icons/DataHistogram.tsx";
import DismissCircleFilled from "../../component/Icons/DismissCircleFilled.tsx";

export interface EmptyStateProps {
  title?: string;
  description?: string;
  icon?: ReactNode;
  action?: ReactNode;
}

/** Centered empty placeholder shown when an endpoint returns no data. */
export const EmptyState = ({ title, description, icon, action }: EmptyStateProps) => {
  const { t } = useTranslation("dashboard");
  return (
    <Box
      sx={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        textAlign: "center",
        py: 8,
        px: 2,
        color: "text.secondary",
        gap: 1,
      }}
    >
      <Box sx={{ fontSize: 48, lineHeight: 0, color: "text.disabled", mb: 1 }}>
        {icon ?? <DataHistogram sx={{ fontSize: 48 }} />}
      </Box>
      <Typography variant="subtitle1" fontWeight={600} color="text.primary">
        {title ?? t("local.empty.title")}
      </Typography>
      <Typography variant="body2">{description ?? t("local.empty.description")}</Typography>
      {action}
    </Box>
  );
};

export interface ErrorStateProps {
  message: string;
  onRetry?: () => void;
}

/** Centered error placeholder with a retry affordance. */
export const ErrorState = ({ message, onRetry }: ErrorStateProps) => {
  const { t } = useTranslation("dashboard");
  return (
    <Box
      sx={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        textAlign: "center",
        py: 8,
        px: 2,
        gap: 1.5,
      }}
    >
      <DismissCircleFilled sx={{ fontSize: 48, color: "error.main" }} />
      <Typography variant="subtitle1" fontWeight={600}>
        {t("local.error.title")}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 480 }}>
        {message}
      </Typography>
      {onRetry && (
        <Button variant="outlined" startIcon={<ArrowClockwiseFilled />} onClick={onRetry} sx={{ mt: 1 }}>
          {t("local.error.retry")}
        </Button>
      )}
    </Box>
  );
};
