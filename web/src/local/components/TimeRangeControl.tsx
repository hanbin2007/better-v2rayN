/**
 * Unified time-range control for the dashboard page headers.
 *
 * Presets: 1h / 6h / 24h / 7d / 30d / custom. Selecting a preset resolves a
 * concrete `{ from, to }` window (epoch ms) and reports it via `onChange`
 * alongside the chosen preset id and a sensible chart bucket granularity.
 * "Custom" opens a popover with two `DateTimePicker`s; applying it emits an
 * explicit window.
 *
 * The control reuses Cloudreve's `DenseSelect` so it visually matches the rest
 * of the toolbar, and is designed to sit in `PageHeader`'s `secondaryAction`.
 * It is uncontrolled for the window (it owns resolution) but controlled for the
 * preset id so pages can persist it (e.g. in the URL).
 */
import { Box, ListItemText, Popover, Stack } from "@mui/material";
import { DateTimePicker, LocalizationProvider } from "@mui/x-date-pickers";
import { AdapterDayjs } from "@mui/x-date-pickers/AdapterDayjs";
import dayjs, { Dayjs } from "dayjs";
import { useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { DefaultButton, DenseSelect } from "../../component/Common/StyledComponents.tsx";
import { SquareMenuItem } from "../../component/FileManager/ContextMenu/ContextMenu.tsx";
import {
  TimeRangePresetId,
  TIME_RANGE_PRESETS,
  TimeRangeWindow,
  getPreset,
  resolveWindow,
} from "../util/timeRange.ts";

/** Preset id space extended with an explicit "custom" window. */
export type RangeSelection = TimeRangePresetId | "custom";

export interface ResolvedRange extends TimeRangeWindow {
  /** Which selection produced this window. */
  selection: RangeSelection;
  /** Suggested chart bucket for this window. */
  bucket: "minute" | "hour";
}

export interface TimeRangeControlProps {
  /** Current selection id (controlled). */
  value: RangeSelection;
  /** Custom window when `value === "custom"`. */
  customWindow?: TimeRangeWindow;
  /** Emitted whenever the resolved window changes. */
  onChange: (resolved: ResolvedRange) => void;
}

/** Choose a bucket granularity for an arbitrary (custom) window length. */
const bucketForDuration = (ms: number): "minute" | "hour" => (ms <= 6 * 60 * 60 * 1000 ? "minute" : "hour");

const TimeRangeControl = ({ value, customWindow, onChange }: TimeRangeControlProps) => {
  const { t } = useTranslation("dashboard");
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);

  // Draft state for the custom popover.
  const [draftFrom, setDraftFrom] = useState<Dayjs | null>(() =>
    customWindow ? dayjs(customWindow.from) : dayjs().subtract(1, "day"),
  );
  const [draftTo, setDraftTo] = useState<Dayjs | null>(() => (customWindow ? dayjs(customWindow.to) : dayjs()));

  const emitPreset = useCallback(
    (id: TimeRangePresetId) => {
      const win = resolveWindow(id);
      onChange({ ...win, selection: id, bucket: getPreset(id).bucket });
    },
    [onChange],
  );

  const handleSelect = useCallback(
    (next: RangeSelection) => {
      if (next === "custom") {
        setPickerOpen(true);
        return;
      }
      emitPreset(next);
    },
    [emitPreset],
  );

  const applyCustom = useCallback(() => {
    if (!draftFrom || !draftTo) return;
    let from = draftFrom.valueOf();
    let to = draftTo.valueOf();
    if (from > to) [from, to] = [to, from];
    onChange({ from, to, selection: "custom", bucket: bucketForDuration(to - from) });
    setPickerOpen(false);
  }, [draftFrom, draftTo, onChange]);

  const renderLabel = useMemo(() => {
    return (v: RangeSelection): string => {
      if (v === "custom") {
        if (customWindow) {
          return `${dayjs(customWindow.from).format("MM-DD HH:mm")} → ${dayjs(customWindow.to).format("MM-DD HH:mm")}`;
        }
        return t("local.range.custom");
      }
      const preset = getPreset(v);
      return preset.label ?? t(preset.labelKey);
    };
  }, [customWindow, t]);

  return (
    <>
      <Box ref={anchorRef} sx={{ display: "inline-flex" }}>
        <DenseSelect
          value={value}
          onChange={(e) => handleSelect(e.target.value as RangeSelection)}
          renderValue={(v) => (
            <ListItemText
              primary={renderLabel(v as RangeSelection)}
              slotProps={{ primary: { variant: "body2", noWrap: true } }}
            />
          )}
          sx={{ minWidth: 140 }}
        >
          {TIME_RANGE_PRESETS.map((preset) => (
            <SquareMenuItem key={preset.id} value={preset.id}>
              <ListItemText primary={preset.label ?? t(preset.labelKey)} slotProps={{ primary: { variant: "body2" } }} />
            </SquareMenuItem>
          ))}
          <SquareMenuItem value="custom">
            <ListItemText primary={t("local.range.custom")} slotProps={{ primary: { variant: "body2" } }} />
          </SquareMenuItem>
        </DenseSelect>
      </Box>

      <Popover
        open={pickerOpen}
        anchorEl={anchorRef.current}
        onClose={() => setPickerOpen(false)}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
        slotProps={{ paper: { sx: { p: 2, borderRadius: 2 } } }}
      >
        <LocalizationProvider dateAdapter={AdapterDayjs}>
          <Stack spacing={2} sx={{ width: 280 }}>
            <DateTimePicker
              label={t("local.range.from")}
              value={draftFrom}
              onChange={setDraftFrom}
              maxDateTime={draftTo ?? undefined}
              slotProps={{ textField: { size: "small", fullWidth: true } }}
            />
            <DateTimePicker
              label={t("local.range.to")}
              value={draftTo}
              onChange={setDraftTo}
              minDateTime={draftFrom ?? undefined}
              slotProps={{ textField: { size: "small", fullWidth: true } }}
            />
            <Stack direction="row" spacing={1} justifyContent="flex-end">
              <DefaultButton variant="text" onClick={() => setPickerOpen(false)}>
                {t("local.range.cancel")}
              </DefaultButton>
              <DefaultButton variant="contained" onClick={applyCustom} disabled={!draftFrom || !draftTo}>
                {t("local.range.apply")}
              </DefaultButton>
            </Stack>
          </Stack>
        </LocalizationProvider>
      </Popover>
    </>
  );
};

export default TimeRangeControl;
