import { describe, it, expect, beforeEach } from "vitest";
import { existsSync } from "node:fs";
import {
  lookupCountry,
  openGeo,
  resetGeoCache,
  isIpLiteral,
  DEFAULT_GEOIP_DB_PATH,
} from "../src/geo.js";

const DB_PATH = process.env.GEOIP_DB_PATH ?? DEFAULT_GEOIP_DB_PATH;
const HAS_DB = existsSync(DB_PATH);

describe("geo.isIpLiteral", () => {
  it("accepts IPv4 literals", () => {
    expect(isIpLiteral("1.1.1.1")).toBe(true);
    expect(isIpLiteral("8.8.8.8")).toBe(true);
    expect(isIpLiteral("192.168.0.1")).toBe(true);
  });

  it("accepts IPv6 literals", () => {
    expect(isIpLiteral("2606:4700:4700::1111")).toBe(true);
    expect(isIpLiteral("::1")).toBe(true);
  });

  it("rejects domains and junk", () => {
    expect(isIpLiteral("example.com")).toBe(false);
    expect(isIpLiteral("unknown")).toBe(false);
    expect(isIpLiteral("")).toBe(false);
    expect(isIpLiteral("999.1.1.1")).toBe(false);
    expect(isIpLiteral("1.2.3")).toBe(false);
  });
});

describe("geo.lookupCountry (non-IP guards)", () => {
  beforeEach(() => resetGeoCache());

  it("returns nulls for domains, empty, and malformed input", () => {
    expect(lookupCountry("example.com")).toEqual({ country: null, countryName: null });
    expect(lookupCountry("")).toEqual({ country: null, countryName: null });
    expect(lookupCountry("not-an-ip")).toEqual({ country: null, countryName: null });
  });

  it("returns nulls when the DB path does not exist (graceful degrade)", () => {
    resetGeoCache();
    const result = lookupCountry("1.1.1.1", "/nonexistent/Country.mmdb");
    expect(result).toEqual({ country: null, countryName: null });
    expect(openGeo("/nonexistent/Country.mmdb")).toBeNull();
  });
});

// These assertions require the real GeoLite2 Country DB. They are skipped (not
// failed) when the DB is absent so the suite stays green in CI without it.
describe.skipIf(!HAS_DB)("geo.lookupCountry (real DB)", () => {
  beforeEach(() => resetGeoCache());

  it("resolves 1.1.1.1 (Cloudflare) to a country code", () => {
    const r = lookupCountry("1.1.1.1", DB_PATH);
    // 1.1.1.1 is geolocated to AU in GeoLite2.
    expect(r.country).toBe("AU");
    expect(typeof r.countryName).toBe("string");
    expect(r.countryName).toBeTruthy();
  });

  it("resolves 8.8.8.8 (Google) to US", () => {
    const r = lookupCountry("8.8.8.8", DB_PATH);
    expect(r.country).toBe("US");
  });

  it("returns nulls for private/reserved IPs not in the DB", () => {
    const r = lookupCountry("10.0.0.1", DB_PATH);
    expect(r.country).toBeNull();
  });
});
