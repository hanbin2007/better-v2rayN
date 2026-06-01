import { Box, Paper, Skeleton, styled, Typography } from "@mui/material";
import { ReactNode } from "react";

const CardPaper = styled(Paper)(({ theme }) => ({
  padding: theme.spacing(2.5),
  boxShadow: "none",
  border: `1px solid ${theme.palette.divider}`,
  height: "100%",
  display: "flex",
  flexDirection: "column",
  gap: theme.spacing(1),
}));

const IconBadge = styled(Box)<{ tone: string }>(({ theme, tone }) => ({
  width: 40,
  height: 40,
  borderRadius: 10,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  color: tone,
  backgroundColor: theme.palette.mode === "light" ? `${tone}1f` : `${tone}33`,
  flexShrink: 0,
}));

export interface StatCardProps {
  title: string;
  /** Primary value (already formatted). */
  value: ReactNode;
  /** Optional secondary line under the value. */
  caption?: ReactNode;
  icon?: ReactNode;
  /** Accent color (hex) for the icon badge. */
  tone?: string;
  loading?: boolean;
}

/**
 * Cloudreve-style stat card: a bordered, shadowless paper matching the admin
 * dashboard surfaces, with an accented icon badge, a large value and a caption.
 */
const StatCard = ({ title, value, caption, icon, tone = "#1976d2", loading }: StatCardProps) => {
  return (
    <CardPaper>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
        {icon && <IconBadge tone={tone}>{icon}</IconBadge>}
        <Typography variant="body2" color="text.secondary" noWrap>
          {title}
        </Typography>
      </Box>
      {loading ? (
        <Skeleton variant="text" width="60%" height={40} />
      ) : (
        <Typography variant="h5" fontWeight={600} sx={{ mt: 0.5 }}>
          {value}
        </Typography>
      )}
      {caption &&
        (loading ? (
          <Skeleton variant="text" width="40%" />
        ) : (
          <Typography variant="caption" color="text.secondary">
            {caption}
          </Typography>
        ))}
    </CardPaper>
  );
};

export default StatCard;
