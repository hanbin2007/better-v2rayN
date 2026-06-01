/**
 * World choropleth of traffic by country.
 *
 * Renders a `react-simple-maps` world map (world-atlas `countries-110m`, bundled
 * locally — no network fetch) and shades each country by its total traffic on a
 * sequential scale anchored on the Cloudreve primary color. Hovering a country
 * shows a floating tooltip with the country name + byte total; clicking one
 * reports its `GeoRow` (when present) so the page can drill in.
 *
 * The world-atlas topojson keys countries by their ISO-3166-1 *numeric* code,
 * whereas our data is keyed by alpha-2. We bridge the two with a compact
 * embedded lookup table (`NUMERIC_TO_ALPHA2`).
 *
 * Robustness: the topojson is imported statically, but the whole render is
 * guarded by an error boundary — if anything in the map pipeline throws (bad
 * geometry, missing projection, etc.) we degrade gracefully to the
 * `CountryBar` ranking so the page never shows a blank slab.
 */
import { Box, Paper, Tooltip, Typography, useTheme } from "@mui/material";
import { scaleSqrt } from "d3-scale";
import { Component, ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ComposableMap, Geographies, Geography } from "react-simple-maps";
import worldTopo from "world-atlas/countries-110m.json";
import { GeoRow } from "../api/types.ts";
import { formatBytes } from "../util/format.ts";
import CountryBar from "./CountryBar.tsx";
import { iso2ToFlagEmoji } from "./Flag.tsx";

/**
 * ISO-3166-1 numeric -> alpha-2. Covers every country present in the
 * world-atlas `countries-110m` geometry. Numeric codes are the topojson `id`s.
 */
const NUMERIC_TO_ALPHA2: Record<string, string> = {
  "004": "AF", "024": "AO", "008": "AL", "784": "AE", "032": "AR", "051": "AM",
  "010": "AQ", "260": "TF", "036": "AU", "040": "AT", "031": "AZ", "108": "BI",
  "056": "BE", "204": "BJ", "854": "BF", "050": "BD", "100": "BG", "044": "BS",
  "070": "BA", "112": "BY", "084": "BZ", "068": "BO", "076": "BR", "096": "BN",
  "064": "BT", "072": "BW", "140": "CF", "124": "CA", "756": "CH", "152": "CL",
  "156": "CN", "384": "CI", "120": "CM", "180": "CD", "178": "CG", "170": "CO",
  "188": "CR", "192": "CU", "196": "CY", "203": "CZ", "276": "DE", "262": "DJ",
  "208": "DK", "214": "DO", "012": "DZ", "218": "EC", "818": "EG", "232": "ER",
  "724": "ES", "233": "EE", "231": "ET", "246": "FI", "242": "FJ", "238": "FK",
  "250": "FR", "266": "GA", "826": "GB", "268": "GE", "288": "GH", "324": "GN",
  "270": "GM", "624": "GW", "226": "GQ", "300": "GR", "304": "GL", "320": "GT",
  "328": "GY", "340": "HN", "191": "HR", "332": "HT", "348": "HU", "360": "ID",
  "356": "IN", "372": "IE", "364": "IR", "368": "IQ", "352": "IS", "376": "IL",
  "380": "IT", "388": "JM", "400": "JO", "392": "JP", "398": "KZ", "404": "KE",
  "417": "KG", "116": "KH", "410": "KR", "414": "KW", "418": "LA", "422": "LB",
  "430": "LR", "434": "LY", "144": "LK", "426": "LS", "440": "LT", "442": "LU",
  "428": "LV", "504": "MA", "498": "MD", "450": "MG", "484": "MX", "807": "MK",
  "466": "ML", "104": "MM", "499": "ME", "496": "MN", "508": "MZ", "478": "MR",
  "454": "MW", "458": "MY", "516": "NA", "540": "NC", "562": "NE", "566": "NG",
  "558": "NI", "528": "NL", "578": "NO", "524": "NP", "554": "NZ", "512": "OM",
  "586": "PK", "591": "PA", "604": "PE", "608": "PH", "598": "PG", "616": "PL",
  "630": "PR", "408": "KP", "620": "PT", "600": "PY", "634": "QA", "642": "RO",
  "643": "RU", "646": "RW", "732": "EH", "682": "SA", "729": "SD", "728": "SS",
  "686": "SN", "090": "SB", "694": "SL", "222": "SV", "706": "SO", "688": "RS",
  "740": "SR", "703": "SK", "705": "SI", "752": "SE", "748": "SZ", "760": "SY",
  "148": "TD", "768": "TG", "764": "TH", "762": "TJ", "795": "TM", "626": "TL",
  "780": "TT", "788": "TN", "792": "TR", "158": "TW", "834": "TZ", "800": "UG",
  "804": "UA", "858": "UY", "840": "US", "860": "UZ", "862": "VE", "704": "VN",
  "548": "VU", "275": "PS", "887": "YE", "710": "ZA", "894": "ZM", "716": "ZW",
};

/** Resolve the alpha-2 code for a topojson geography `id`. */
const geoToAlpha2 = (id: unknown): string | null => {
  if (id == null) return null;
  const key = String(id).padStart(3, "0");
  return NUMERIC_TO_ALPHA2[key] ?? NUMERIC_TO_ALPHA2[String(id)] ?? null;
};

interface HoverInfo {
  name: string;
  alpha2: string | null;
  total: number;
  destCount: number;
  x: number;
  y: number;
}

export interface WorldMapProps {
  rows: GeoRow[];
  /** Map height in px. Defaults to 380. */
  height?: number;
  onSelect?: (row: GeoRow) => void;
}

/** The map body (may throw on a bad render — wrapped by the boundary below). */
const WorldMapInner = ({ rows, height = 380, onSelect }: WorldMapProps) => {
  const theme = useTheme();
  const { t } = useTranslation("dashboard");
  const [hover, setHover] = useState<HoverInfo | null>(null);

  // Index geo rows by alpha-2 (ignoring the null/unknown bucket — it can't be
  // drawn on the map).
  const byAlpha2 = useMemo(() => {
    const m = new Map<string, GeoRow>();
    for (const r of rows) {
      if (r.country) m.set(r.country.toUpperCase(), r);
    }
    return m;
  }, [rows]);

  const maxTotal = useMemo(() => {
    let max = 0;
    for (const r of byAlpha2.values()) if (r.total > max) max = r.total;
    return max;
  }, [byAlpha2]);

  // Sqrt scale compresses the long tail so mid-traffic countries stay visible.
  const colorScale = useMemo(
    () => scaleSqrt<number, number>().domain([0, Math.max(1, maxTotal)]).range([0.12, 1]),
    [maxTotal],
  );

  const emptyFill = theme.palette.mode === "light" ? theme.palette.grey[200] : theme.palette.grey[800];
  const stroke = theme.palette.background.paper;
  const primary = theme.palette.primary.main;

  const fillFor = (total: number): string => {
    if (total <= 0) return emptyFill;
    // Encode intensity via alpha over the primary color (hex with 2-digit a).
    const a = Math.round(Math.min(1, Math.max(0.12, colorScale(total))) * 255);
    return `${primary}${a.toString(16).padStart(2, "0")}`;
  };

  return (
    <Box sx={{ position: "relative", width: "100%" }}>
      <ComposableMap
        projection="geoEqualEarth"
        projectionConfig={{ scale: 150 }}
        width={800}
        height={height}
        style={{ width: "100%", height: "auto" }}
      >
        <Geographies geography={worldTopo as never}>
          {({ geographies }) =>
            geographies.map((geo) => {
              const alpha2 = geoToAlpha2(geo.id);
              const row = alpha2 ? byAlpha2.get(alpha2) : undefined;
              const total = row?.total ?? 0;
              const name = (geo.properties?.name as string | undefined) ?? alpha2 ?? "";
              return (
                <Geography
                  key={geo.rsmKey}
                  geography={geo}
                  onMouseEnter={(e) =>
                    setHover({
                      name,
                      alpha2,
                      total,
                      destCount: row?.destCount ?? 0,
                      x: e.clientX,
                      y: e.clientY,
                    })
                  }
                  onMouseMove={(e) =>
                    setHover((prev) => (prev ? { ...prev, x: e.clientX, y: e.clientY } : prev))
                  }
                  onMouseLeave={() => setHover(null)}
                  onClick={() => {
                    if (row && onSelect) onSelect(row);
                  }}
                  style={{
                    default: {
                      fill: fillFor(total),
                      stroke,
                      strokeWidth: 0.4,
                      outline: "none",
                      cursor: row ? "pointer" : "default",
                      transition: "fill 120ms ease, opacity 120ms ease",
                    },
                    hover: {
                      fill: total > 0 ? primary : emptyFill,
                      stroke,
                      strokeWidth: 0.6,
                      outline: "none",
                      opacity: total > 0 ? 1 : 0.85,
                      cursor: row ? "pointer" : "default",
                    },
                    pressed: { fill: primary, stroke, strokeWidth: 0.6, outline: "none" },
                  }}
                />
              );
            })
          }
        </Geographies>
      </ComposableMap>

      {/* Floating tooltip pinned to the cursor. */}
      {hover && (
        <Tooltip
          open
          arrow
          placement="top"
          title={
            <Box sx={{ textAlign: "left" }}>
              <Typography variant="body2" fontWeight={600}>
                {iso2ToFlagEmoji(hover.alpha2)} {hover.name}
              </Typography>
              <Typography variant="caption" sx={{ display: "block" }}>
                {formatBytes(hover.total)}
              </Typography>
              {hover.destCount > 0 && (
                <Typography variant="caption" color="inherit" sx={{ opacity: 0.8 }}>
                  {t("local.geo.colDests")}: {hover.destCount.toLocaleString()}
                </Typography>
              )}
            </Box>
          }
        >
          <Box
            sx={{
              position: "fixed",
              left: hover.x,
              top: hover.y,
              width: 1,
              height: 1,
              pointerEvents: "none",
            }}
          />
        </Tooltip>
      )}

      {/* Intensity legend. */}
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, mt: 1, px: 1 }}>
        <Typography variant="caption" color="text.secondary">
          {t("local.geo.legendLess")}
        </Typography>
        <Box
          sx={{
            flex: "0 0 120px",
            height: 8,
            borderRadius: 1,
            background: `linear-gradient(to right, ${fillFor(maxTotal * 0.02 + 1)}, ${primary})`,
          }}
        />
        <Typography variant="caption" color="text.secondary">
          {t("local.geo.legendMore")}
        </Typography>
      </Box>
    </Box>
  );
};

interface BoundaryProps {
  fallback: ReactNode;
  children: ReactNode;
}

interface BoundaryState {
  hasError: boolean;
}

/**
 * Error boundary that swaps the map for a fallback (the bar ranking) if the
 * map pipeline throws. Keeps the page resilient to topojson/projection issues.
 */
class MapErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { hasError: false };

  static getDerivedStateFromError(): BoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: unknown) {
    // eslint-disable-next-line no-console
    console.warn("WorldMap render failed; falling back to country ranking.", error);
  }

  render() {
    if (this.state.hasError) return <>{this.props.fallback}</>;
    return <>{this.props.children}</>;
  }
}

/** Public WorldMap: choropleth with a graceful CountryBar fallback. */
const WorldMap = ({ rows, height, onSelect }: WorldMapProps) => {
  return (
    <MapErrorBoundary
      fallback={
        <Paper variant="outlined" sx={{ p: 2, boxShadow: "none" }}>
          <CountryBar rows={rows} onSelect={onSelect} />
        </Paper>
      }
    >
      <WorldMapInner rows={rows} height={height} onSelect={onSelect} />
    </MapErrorBoundary>
  );
};

export default WorldMap;
