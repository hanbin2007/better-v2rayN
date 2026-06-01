/**
 * Country flag chip / inline flag.
 *
 * Renders an emoji flag derived from an ISO-3166 alpha-2 country code by
 * mapping each ASCII letter to its Regional Indicator Symbol. This needs no
 * image assets and inherits the surrounding text color/size. When the code is
 * null/unknown we render a neutral globe glyph so rows never collapse.
 *
 * The display name is resolved with `Intl.DisplayNames` in the active UI
 * language, falling back to the raw code or a caller-provided name.
 */
import { Box, SxProps, Theme, Typography } from "@mui/material";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

/** Convert an ISO2 code (e.g. "US") to its emoji flag (🇺🇸). */
export const iso2ToFlagEmoji = (iso2: string | null | undefined): string => {
  if (!iso2 || iso2.length !== 2 || !/^[a-zA-Z]{2}$/.test(iso2)) return "🌐";
  const base = 0x1f1e6; // Regional Indicator Symbol Letter A
  const upper = iso2.toUpperCase();
  return String.fromCodePoint(base + (upper.charCodeAt(0) - 65), base + (upper.charCodeAt(1) - 65));
};

/** Resolve a localized country name for an ISO2 code. */
export const useCountryName = (iso2: string | null | undefined, fallback?: string | null): string => {
  const { i18n } = useTranslation();
  return useMemo(() => {
    if (!iso2) return fallback || "";
    try {
      const dn = new Intl.DisplayNames([i18n.language || "en"], { type: "region" });
      return dn.of(iso2.toUpperCase()) || fallback || iso2.toUpperCase();
    } catch {
      return fallback || iso2.toUpperCase();
    }
  }, [iso2, fallback, i18n.language]);
};

export interface FlagProps {
  /** ISO-3166 alpha-2 country code, or null for unknown. */
  country: string | null | undefined;
  /** Optional precomputed country name (from the backend). */
  countryName?: string | null;
  /** Whether to render the country name next to the flag. */
  showName?: boolean;
  /** Emoji font size; the name follows the surrounding typography. */
  size?: number;
  sx?: SxProps<Theme>;
}

/**
 * Inline flag + optional name. Cloudreve-styled: no chip border by default,
 * sits inline in table cells and lists.
 */
const Flag = ({ country, countryName, showName = true, size = 18, sx }: FlagProps) => {
  const resolvedName = useCountryName(country, countryName);
  const emoji = iso2ToFlagEmoji(country);
  const { t } = useTranslation("dashboard");
  const label = country ? resolvedName : countryName || t("local.geo.unknown");

  return (
    <Box sx={{ display: "inline-flex", alignItems: "center", gap: 0.75, minWidth: 0, ...sx }}>
      <Box
        component="span"
        aria-hidden
        sx={{ fontSize: size, lineHeight: 1, flexShrink: 0, fontFamily: "system-ui, sans-serif" }}
      >
        {emoji}
      </Box>
      {showName && (
        <Typography variant="body2" noWrap title={label}>
          {label}
        </Typography>
      )}
    </Box>
  );
};

export default Flag;
