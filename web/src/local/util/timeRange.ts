/**
 * Time-range presets shared by the apps / destinations / overview filters.
 *
 * A preset resolves to a concrete `{ from, to }` window in epoch milliseconds
 * at the moment of resolution. We resolve lazily (on demand / on refresh) so
 * the window always tracks "now".
 */

export type TimeRangePresetId = "5m" | "15m" | "30m" | "1h" | "6h" | "24h" | "7d" | "30d";

export interface TimeRangeWindow {
  from: number;
  to: number;
}

export interface TimeRangePreset {
  id: TimeRangePresetId;
  /** Duration of the window, milliseconds. */
  durationMs: number;
  /** i18n key (under the `local` namespace) for the preset label. */
  labelKey: string;
  /**
   * Optional literal label that takes precedence over `labelKey`. Used for the
   * short sub-hour presets so they render correctly even when the localStorage
   * i18n cache predates the new translation keys.
   */
  label?: string;
  /** Sensible chart bucket granularity for this range. */
  bucket: "minute" | "hour";
}

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const TIME_RANGE_PRESETS: TimeRangePreset[] = [
  { id: "5m", durationMs: 5 * MINUTE, labelKey: "local.range.last5m", label: "最近 5 分钟", bucket: "minute" },
  { id: "15m", durationMs: 15 * MINUTE, labelKey: "local.range.last15m", label: "最近 15 分钟", bucket: "minute" },
  { id: "30m", durationMs: 30 * MINUTE, labelKey: "local.range.last30m", label: "最近 30 分钟", bucket: "minute" },
  { id: "1h", durationMs: HOUR, labelKey: "local.range.last1h", bucket: "minute" },
  { id: "6h", durationMs: 6 * HOUR, labelKey: "local.range.last6h", bucket: "minute" },
  { id: "24h", durationMs: DAY, labelKey: "local.range.last24h", bucket: "hour" },
  { id: "7d", durationMs: 7 * DAY, labelKey: "local.range.last7d", bucket: "hour" },
  { id: "30d", durationMs: 30 * DAY, labelKey: "local.range.last30d", bucket: "hour" },
];

export const DEFAULT_TIME_RANGE: TimeRangePresetId = "24h";

export const getPreset = (id: TimeRangePresetId): TimeRangePreset =>
  TIME_RANGE_PRESETS.find((p) => p.id === id) ??
  TIME_RANGE_PRESETS.find((p) => p.id === DEFAULT_TIME_RANGE) ??
  TIME_RANGE_PRESETS[0];

/** Resolve a preset id to a concrete window ending "now". */
export const resolveWindow = (id: TimeRangePresetId, now: number = Date.now()): TimeRangeWindow => {
  const preset = getPreset(id);
  return { from: now - preset.durationMs, to: now };
};

/** Start-of-day (local) epoch ms for "today" windows. */
export const startOfToday = (now: number = Date.now()): number => {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

export const isTimeRangePresetId = (v: string | null | undefined): v is TimeRangePresetId =>
  v != null && TIME_RANGE_PRESETS.some((p) => p.id === v);
