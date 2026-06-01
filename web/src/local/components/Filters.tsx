import { ListItemText, MenuItem } from "@mui/material";
import { useTranslation } from "react-i18next";
import { DenseSelect } from "../../component/Common/StyledComponents.tsx";
import { SquareMenuItem } from "../../component/FileManager/ContextMenu/ContextMenu.tsx";
import { Chain } from "../api/types.ts";
import { TIME_RANGE_PRESETS, TimeRangePresetId } from "../util/timeRange.ts";

export interface TimeRangeSelectProps {
  value: TimeRangePresetId;
  onChange: (value: TimeRangePresetId) => void;
}

/** Dense time-range preset selector reusing Cloudreve's `DenseSelect`. */
export const TimeRangeSelect = ({ value, onChange }: TimeRangeSelectProps) => {
  const { t } = useTranslation("dashboard");
  return (
    <DenseSelect
      value={value}
      onChange={(e) => onChange(e.target.value as TimeRangePresetId)}
      renderValue={(v) => (
        <ListItemText
          primary={t(TIME_RANGE_PRESETS.find((p) => p.id === v)?.labelKey ?? "")}
          slotProps={{ primary: { variant: "body2" } }}
        />
      )}
    >
      {TIME_RANGE_PRESETS.map((preset) => (
        <SquareMenuItem key={preset.id} value={preset.id}>
          <ListItemText primary={t(preset.labelKey)} slotProps={{ primary: { variant: "body2" } }} />
        </SquareMenuItem>
      ))}
    </DenseSelect>
  );
};

const CHAIN_OPTIONS: { value: Chain; labelKey: string }[] = [
  { value: "all", labelKey: "local.chain.all" },
  { value: "proxy", labelKey: "local.chain.proxy" },
  { value: "direct", labelKey: "local.chain.direct" },
];

export interface ChainSelectProps {
  value: Chain;
  onChange: (value: Chain) => void;
}

/** Dense proxy/direct/all chain selector. */
export const ChainSelect = ({ value, onChange }: ChainSelectProps) => {
  const { t } = useTranslation("dashboard");
  return (
    <DenseSelect
      value={value}
      onChange={(e) => onChange(e.target.value as Chain)}
      renderValue={(v) => (
        <ListItemText
          primary={t(CHAIN_OPTIONS.find((o) => o.value === v)?.labelKey ?? "")}
          slotProps={{ primary: { variant: "body2" } }}
        />
      )}
    >
      {CHAIN_OPTIONS.map((opt) => (
        <SquareMenuItem key={opt.value} value={opt.value}>
          <ListItemText primary={t(opt.labelKey)} slotProps={{ primary: { variant: "body2" } }} />
        </SquareMenuItem>
      ))}
    </DenseSelect>
  );
};

export { MenuItem };
