import { IconButton, keyframes, styled, Tooltip } from "@mui/material";
import { useTranslation } from "react-i18next";
import ArrowClockwiseFilled from "../../component/Icons/ArrowClockwiseFilled.tsx";

const spin = keyframes`
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
`;

const SpinningIcon = styled(ArrowClockwiseFilled, {
  shouldForwardProp: (prop) => prop !== "spinning",
})<{ spinning?: boolean }>(({ spinning }) => ({
  animation: spinning ? `${spin} 0.8s linear infinite` : "none",
}));

export interface RefreshButtonProps {
  onClick: () => void;
  loading?: boolean;
  size?: "small" | "medium" | "large";
}

/** Refresh icon button that spins while a refresh is in flight. */
const RefreshButton = ({ onClick, loading, size = "medium" }: RefreshButtonProps) => {
  const { t } = useTranslation("dashboard");
  return (
    <Tooltip title={t("local.refresh")}>
      <span>
        <IconButton onClick={onClick} disabled={loading} size={size}>
          <SpinningIcon spinning={loading} />
        </IconButton>
      </span>
    </Tooltip>
  );
};

export default RefreshButton;
