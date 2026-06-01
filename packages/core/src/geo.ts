/**
 * Country-level GeoIP lookup over a MaxMind GeoLite2 Country database
 * (`Country.mmdb`).
 *
 * The database is opened lazily on first use and cached for the lifetime of the
 * process. If the file is missing or cannot be read the module degrades
 * gracefully: openGeo() returns null (logging the failure exactly once) and
 * lookupCountry() returns `{ country: null, countryName: null }` for every
 * input.
 *
 * Only IPv4 / IPv6 *literals* are looked up — domain names and other non-IP
 * inputs short-circuit to nulls (the DB is keyed by IP, never by hostname).
 *
 * Path resolution order:
 *   1. explicit `dbPath` argument to openGeo()
 *   2. GEOIP_DB_PATH env var
 *   3. the v2rayN default bundle location
 */

import { existsSync, readFileSync } from "node:fs";
import { Reader, type CountryResponse } from "maxmind";
import { rootLogger } from "./logger.js";

/** Default MaxMind Country DB location bundled with v2rayN. */
export const DEFAULT_GEOIP_DB_PATH =
  "/Users/zhb/Library/Application Support/v2rayN/bin/Country.mmdb";

/** Result of a country lookup. Both fields are null when geo is unavailable. */
export interface CountryLookup {
  /** ISO 3166-1 alpha-2 country code (uppercase), or null. */
  country: string | null;
  /** English country name, or null. */
  countryName: string | null;
}

const NULL_LOOKUP: CountryLookup = { country: null, countryName: null };

/**
 * Cached open state. `reader` is the loaded maxmind reader; `attempted` guards
 * against re-opening (and re-logging) after a failure. We cache the resolved
 * path too so a different requested path triggers a fresh open.
 */
interface GeoState {
  reader: Reader<CountryResponse> | null;
  attempted: boolean;
  path: string | null;
}

const state: GeoState = { reader: null, attempted: false, path: null };

/** Resolve the DB path from an explicit arg, env, or the default. */
function resolveDbPath(dbPath?: string): string {
  return (
    dbPath ??
    (process.env.GEOIP_DB_PATH && process.env.GEOIP_DB_PATH.length > 0
      ? process.env.GEOIP_DB_PATH
      : DEFAULT_GEOIP_DB_PATH)
  );
}

/**
 * Open (or return the cached) GeoIP reader. Returns null when the database is
 * missing or unreadable, logging the reason exactly once per resolved path.
 *
 * Synchronous: maxmind.open() is async (and maxmind.openSync throws in v5), so
 * we read the file eagerly with readFileSync and construct the mmdb-lib Reader
 * from the buffer directly. Callers (collector fold loop, per-request live
 * route) therefore do not have to await.
 */
export function openGeo(dbPath?: string): Reader<CountryResponse> | null {
  const path = resolveDbPath(dbPath);

  // Already opened against this exact path — reuse.
  if (state.reader && state.path === path) return state.reader;
  // Already failed against this exact path — do not retry / re-log.
  if (state.attempted && state.path === path) return null;

  state.attempted = true;
  state.path = path;
  state.reader = null;

  if (!existsSync(path)) {
    rootLogger.warn(
      { path, name: "geo" },
      "GeoIP database not found; country lookups disabled (set GEOIP_DB_PATH)",
    );
    return null;
  }

  try {
    const buffer = readFileSync(path);
    state.reader = new Reader<CountryResponse>(buffer);
    rootLogger.info({ path, name: "geo" }, "GeoIP database loaded");
    return state.reader;
  } catch (err) {
    rootLogger.warn(
      {
        path,
        name: "geo",
        err: err instanceof Error ? err.message : String(err),
      },
      "failed to open GeoIP database; country lookups disabled",
    );
    return null;
  }
}

/** Reset the cached reader (test-only; lets a test re-point GEOIP_DB_PATH). */
export function resetGeoCache(): void {
  state.reader = null;
  state.attempted = false;
  state.path = null;
}

/**
 * Look up the country for an IP literal. Returns nulls for empty input, domain
 * names, malformed IPs, when the DB is unavailable, or when the IP is not in
 * the database (e.g. private/reserved ranges).
 */
export function lookupCountry(ip: string, dbPath?: string): CountryLookup {
  const value = (ip ?? "").trim();
  if (!value || !isIpLiteral(value)) return NULL_LOOKUP;

  const reader = openGeo(dbPath);
  if (!reader) return NULL_LOOKUP;

  let result: CountryResponse | null;
  try {
    result = reader.get(value);
  } catch {
    return NULL_LOOKUP;
  }
  if (!result || !result.country) return NULL_LOOKUP;

  const rawCode = result.country.iso_code ?? null;
  if (!rawCode) return NULL_LOOKUP;

  const code = rawCode.toUpperCase();
  // v2rayN's bundled Country.mmdb returns synthetic pseudo-codes for
  // non-routable ranges (e.g. "PRIVATE", "LAN"). These are not real countries
  // and must degrade to null so they never appear in geo rollups.
  if (!REAL_ISO2.test(code) || PSEUDO_CODES.has(code)) return NULL_LOOKUP;

  // Prefer the DB's English name; v2rayN's slim DB omits `names`, so fall back
  // to Intl.DisplayNames (no data table / dep), then null.
  const countryName = result.country.names?.en ?? countryNameOf(code);

  return { country: code, countryName };
}

/** Exactly two ASCII letters: a real ISO 3166-1 alpha-2 shape. */
const REAL_ISO2 = /^[A-Z]{2}$/;

/** Pseudo "countries" some mmdb builds emit for non-routable space. */
const PSEUDO_CODES = new Set(["PRIVATE", "LAN", "LOCAL", "RESERVED"]);

/**
 * Map an ISO 3166-1 alpha-2 code to an English country name using the runtime
 * Intl API — no bundled data table, no dependency. Returns null for unknown
 * codes (Intl echoes the input back unchanged in that case).
 */
let regionNames: Intl.DisplayNames | null = null;
function countryNameOf(code: string): string | null {
  try {
    if (!regionNames) {
      regionNames = new Intl.DisplayNames(["en"], { type: "region" });
    }
    const name = regionNames.of(code);
    return name && name !== code ? name : null;
  } catch {
    return null;
  }
}

/**
 * Cheap guard: is `value` an IPv4 or IPv6 literal? IPv6 is detected by the
 * presence of a colon (mmdb accepts any valid v6 form); IPv4 by four dotted
 * octets each in 0..255. Anything else (hostnames, "unknown", empty) is not an
 * IP and must not be looked up.
 */
export function isIpLiteral(value: string): boolean {
  if (!value) return false;
  if (value.includes(":")) return true; // IPv6 literal (incl. compressed forms)
  const m = value.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  for (let i = 1; i <= 4; i += 1) {
    const octet = Number(m[i]);
    if (octet > 255) return false;
  }
  return true;
}
