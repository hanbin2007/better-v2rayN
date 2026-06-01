/**
 * Local formatting helpers: human-readable bytes, byte rates, and epoch-ms
 * relative-time strings. Kept dependency-light (dayjs is already a project dep)
 * and independent of Cloudreve's `sizeToString` (which only covers bytes).
 */
import dayjs from "dayjs";

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB", "PB", "EB"];

/**
 * Format an integer byte count into a human-readable string (binary / 1024).
 * Negative inputs are clamped to 0; non-finite inputs render as "0 B".
 */
export const formatBytes = (bytes: number, fractionDigits = 1): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const k = 1024;
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), BYTE_UNITS.length - 1);
  const value = bytes / Math.pow(k, i);
  // Whole bytes never need a fractional part.
  const digits = i === 0 ? 0 : fractionDigits;
  return `${value.toFixed(digits)} ${BYTE_UNITS[i]}`;
};

/** Format a byte-rate (bytes per second). */
export const formatBytesPerSecond = (bytesPerSecond: number): string => `${formatBytes(bytesPerSecond)}/s`;

/**
 * Relative-time label for an epoch-ms timestamp (e.g. "12s ago", "in 3m").
 * `null`/`undefined`/0 render as the provided fallback. Returns a localized
 * string when an i18n translator is supplied, otherwise an English default.
 */
export const formatRelativeTime = (
  tsMs: number | null | undefined,
  now: number = Date.now(),
  fallback = "—",
): string => {
  if (tsMs == null || tsMs === 0 || !Number.isFinite(tsMs)) return fallback;
  const diffSec = Math.round((now - tsMs) / 1000);
  const abs = Math.abs(diffSec);
  const suffix = diffSec >= 0 ? "ago" : "from now";

  if (abs < 5) return "just now";
  if (abs < 60) return `${abs}s ${suffix}`;
  const min = Math.round(abs / 60);
  if (min < 60) return `${min}m ${suffix}`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ${suffix}`;
  const day = Math.round(hr / 24);
  if (day < 30) return `${day}d ${suffix}`;
  return dayjs(tsMs).format("YYYY-MM-DD HH:mm");
};

/** Absolute local time for an epoch-ms timestamp, used for tooltips. */
export const formatAbsoluteTime = (tsMs: number | null | undefined, fallback = "—"): string => {
  if (tsMs == null || tsMs === 0 || !Number.isFinite(tsMs)) return fallback;
  return dayjs(tsMs).format("YYYY-MM-DD HH:mm:ss");
};

/** Format a [0, 1] ratio as a percentage string (e.g. 0.873 -> "87%"). */
export const formatPercent = (ratio: number, fractionDigits = 0): string => {
  if (!Number.isFinite(ratio)) return "—";
  return `${(Math.max(0, Math.min(1, ratio)) * 100).toFixed(fractionDigits)}%`;
};

/** Format a bucket timestamp for chart axes given the bucket granularity. */
export const formatBucketLabel = (tsMs: number, bucket: "minute" | "hour"): string =>
  bucket === "hour" ? dayjs(tsMs).format("MM-DD HH:00") : dayjs(tsMs).format("HH:mm");
