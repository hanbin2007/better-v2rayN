import { Tooltip, Typography, TypographyProps } from "@mui/material";
import { useEffect, useMemo, useState } from "react";
import { formatAbsoluteTime, formatRelativeTime } from "../util/format.ts";

export interface RelativeTimeBadgeProps extends Omit<TypographyProps, "children"> {
  /** Epoch milliseconds, or null when unknown. */
  ts: number | null | undefined;
  /** Fallback rendered when `ts` is missing. */
  fallback?: string;
  /** Auto-refresh interval in ms (keeps the relative label fresh). */
  tickMs?: number;
}

/**
 * Self-updating relative-time label ("12s ago") with an absolute-time tooltip.
 * Re-renders on an interval so the label stays current without parent state.
 */
const RelativeTimeBadge = ({ ts, fallback = "—", tickMs = 15_000, ...rest }: RelativeTimeBadgeProps) => {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (ts == null) return;
    const id = window.setInterval(() => setNow(Date.now()), tickMs);
    return () => window.clearInterval(id);
  }, [ts, tickMs]);

  const label = useMemo(() => formatRelativeTime(ts, now, fallback), [ts, now, fallback]);
  const absolute = useMemo(() => formatAbsoluteTime(ts, fallback), [ts, fallback]);

  return (
    <Tooltip title={ts != null ? absolute : ""}>
      <Typography component="span" {...rest}>
        {label}
      </Typography>
    </Tooltip>
  );
};

export default RelativeTimeBadge;
