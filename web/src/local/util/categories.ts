/**
 * Shared metadata for the "全部流量" (all-traffic) categories.
 *
 * Defines the canonical order, the i18n label/description keys, and a stable
 * theme-palette color for each category in {@link TotalByCategory}. Centralized
 * so the overview donut, the stacked breakdown bar and any legend stay in sync.
 */
import { Theme } from "@mui/material";
import { TotalByCategory } from "../api/types.ts";

export type TotalCategoryId = keyof TotalByCategory;

/** Canonical render order (largest/most-important conceptual buckets first). */
export const TOTAL_CATEGORY_ORDER: readonly TotalCategoryId[] = [
  "proxy_egress",
  "core_direct",
  "direct_app",
  "local",
  "inbound",
  "bypass",
];

export interface TotalCategoryMeta {
  id: TotalCategoryId;
  /** i18n key for the short label (under `local.total.cat`). */
  labelKey: string;
  /** i18n key for the tooltip description (under `local.total.cat`). */
  descKey: string;
}

export const TOTAL_CATEGORY_META: Record<TotalCategoryId, TotalCategoryMeta> = {
  proxy_egress: { id: "proxy_egress", labelKey: "local.total.cat.proxy_egress", descKey: "local.total.cat.proxy_egressDes" },
  core_direct: { id: "core_direct", labelKey: "local.total.cat.core_direct", descKey: "local.total.cat.core_directDes" },
  direct_app: { id: "direct_app", labelKey: "local.total.cat.direct_app", descKey: "local.total.cat.direct_appDes" },
  local: { id: "local", labelKey: "local.total.cat.local", descKey: "local.total.cat.localDes" },
  inbound: { id: "inbound", labelKey: "local.total.cat.inbound", descKey: "local.total.cat.inboundDes" },
  bypass: { id: "bypass", labelKey: "local.total.cat.bypass", descKey: "local.total.cat.bypassDes" },
};

/**
 * Resolve a stable, dark-mode-aware color for each category from the theme
 * palette. `proxy_egress` is the primary accent (it is the headline bucket);
 * `bypass` uses the error tone to draw attention.
 */
export const totalCategoryColor = (theme: Theme, id: TotalCategoryId): string => {
  const dim = theme.palette.mode === "light" ? theme.palette.grey[400] : theme.palette.grey[600];
  switch (id) {
    case "proxy_egress":
      return theme.palette.primary.main;
    case "core_direct":
      return theme.palette.info.main;
    case "direct_app":
      return theme.palette.success.main;
    case "local":
      return theme.palette.warning.main;
    case "inbound":
      return theme.palette.secondary?.main ?? dim;
    case "bypass":
      return theme.palette.error.main;
    default:
      return dim;
  }
};
