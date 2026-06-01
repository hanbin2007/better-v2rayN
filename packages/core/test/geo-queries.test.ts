import { describe, it, expect } from "vitest";
import { openAndMigrate } from "../src/db/client.js";
import {
  upsertMinuteBuckets,
  upsertDestGeo,
  getKnownGeoDests,
  getGeo,
  getDests,
  getApps,
  getTimeseries,
  getInsights,
} from "../src/db/queries.js";

const HOUR = 3_600_000;
const MIN = 60_000;

function seed() {
  const db = openAndMigrate(":memory:");
  const base = 4 * HOUR;

  upsertMinuteBuckets(db, [
    { tsMin: base, app: "Chrome", dest: "1.1.1.1", chain: "proxy", bytesDown: 1000, bytesUp: 100 },
    { tsMin: base + MIN, app: "Chrome", dest: "1.1.1.1", chain: "proxy", bytesDown: 500, bytesUp: 50 },
    { tsMin: base, app: "Chrome", dest: "8.8.8.8", chain: "proxy", bytesDown: 200, bytesUp: 20 },
    { tsMin: base, app: "QQ", dest: "8.8.8.8", chain: "direct", bytesDown: 4000, bytesUp: 400 },
    { tsMin: base, app: "QQ", dest: "example.com", chain: "direct", bytesDown: 30, bytesUp: 3 },
  ]);

  // dest_geo: 1.1.1.1 -> AU, 8.8.8.8 -> US, example.com unresolved (domain).
  upsertDestGeo(db, "1.1.1.1", "AU", "Australia", base);
  upsertDestGeo(db, "8.8.8.8", "US", "United States", base);
  upsertDestGeo(db, "example.com", null, null, base + MIN);

  return { db, base };
}

describe("getGeo grouping", () => {
  it("groups bytes by resolved country with an Unknown bucket", () => {
    const { db, base } = seed();
    const range = { from: 0, to: base + HOUR };

    const { rows } = getGeo(db, { ...range, chain: "all", groupBy: "country" });
    const byCountry = Object.fromEntries(rows.map((r) => [r.country ?? "NULL", r]));

    // US: 8.8.8.8 = (200+20) + (4000+400) = 4620, across 1 distinct dest.
    expect(byCountry.US!.total).toBe(4620);
    expect(byCountry.US!.countryName).toBe("United States");
    expect(byCountry.US!.destCount).toBe(1);

    // AU: 1.1.1.1 = (1000+100)+(500+50) = 1650.
    expect(byCountry.AU!.total).toBe(1650);
    expect(byCountry.AU!.destCount).toBe(1);

    // Unknown bucket: example.com (33), reported with country=null/"Unknown".
    expect(byCountry.NULL!.total).toBe(33);
    expect(byCountry.NULL!.country).toBeNull();
    expect(byCountry.NULL!.countryName).toBe("Unknown");

    // Sorted by total desc.
    expect(rows[0]?.country).toBe("US");

    db.close();
  });

  it("respects the chain filter", () => {
    const { db, base } = seed();
    const range = { from: 0, to: base + HOUR };

    const proxy = getGeo(db, { ...range, chain: "proxy", groupBy: "country" });
    const byCountry = Object.fromEntries(proxy.rows.map((r) => [r.country ?? "NULL", r]));
    // proxy traffic: AU 1650, US only the Chrome->8.8.8.8 = 220.
    expect(byCountry.AU!.total).toBe(1650);
    expect(byCountry.US!.total).toBe(220);
    expect(byCountry.NULL).toBeUndefined(); // example.com was direct-only

    db.close();
  });
});

describe("getDests includes country (LEFT JOIN dest_geo)", () => {
  it("attaches country/countryName per dest, null for unresolved", () => {
    const { db, base } = seed();
    const { rows } = getDests(db, { from: 0, to: base + HOUR, chain: "all" });
    const byDest = Object.fromEntries(rows.map((r) => [r.dest, r]));

    expect(byDest["1.1.1.1"]!.country).toBe("AU");
    expect(byDest["1.1.1.1"]!.countryName).toBe("Australia");
    expect(byDest["8.8.8.8"]!.country).toBe("US");
    expect(byDest["example.com"]!.country).toBeNull();
    expect(byDest["example.com"]!.countryName).toBeNull();

    db.close();
  });
});

describe("getApps includes topCountry (best-effort)", () => {
  it("reports the heaviest country per app", () => {
    const { db, base } = seed();
    const { rows } = getApps(db, { from: 0, to: base + HOUR, chain: "all", sort: "total" });
    const byApp = Object.fromEntries(rows.map((r) => [r.app, r]));

    // Chrome: AU 1650 vs US 220 -> AU.
    expect(byApp.Chrome!.topCountry).toBe("AU");
    expect(byApp.Chrome!.topCountryName).toBe("Australia");
    // QQ: US 4400 vs example.com (null) -> US.
    expect(byApp.QQ!.topCountry).toBe("US");

    db.close();
  });
});

describe("getTimeseries app/dest filters", () => {
  it("filters by app", () => {
    const { db, base } = seed();
    const ts = getTimeseries(db, {
      from: 0,
      to: base + HOUR,
      groupBy: "chain",
      bucket: "hour",
      app: "QQ",
    });
    const total = ts.series.reduce(
      (acc, s) =>
        acc + s.down.reduce((a, b) => a + b, 0) + s.up.reduce((a, b) => a + b, 0),
      0,
    );
    // QQ total = 4400 + 33 = 4433.
    expect(total).toBe(4433);
    // QQ is direct-only.
    expect(ts.series.map((s) => s.key).sort()).toEqual(["direct"]);

    db.close();
  });

  it("filters by dest", () => {
    const { db, base } = seed();
    const ts = getTimeseries(db, {
      from: 0,
      to: base + HOUR,
      groupBy: "app",
      bucket: "minute",
      dest: "1.1.1.1",
    });
    const total = ts.series.reduce(
      (acc, s) =>
        acc + s.down.reduce((a, b) => a + b, 0) + s.up.reduce((a, b) => a + b, 0),
      0,
    );
    // 1.1.1.1 only ever hit by Chrome: 1650.
    expect(total).toBe(1650);
    expect(ts.series.map((s) => s.key)).toEqual(["Chrome"]);

    db.close();
  });

  it("filters by app AND dest together", () => {
    const { db, base } = seed();
    const ts = getTimeseries(db, {
      from: 0,
      to: base + HOUR,
      groupBy: "chain",
      bucket: "hour",
      app: "Chrome",
      dest: "8.8.8.8",
    });
    const total = ts.series.reduce(
      (acc, s) =>
        acc + s.down.reduce((a, b) => a + b, 0) + s.up.reduce((a, b) => a + b, 0),
      0,
    );
    // Chrome -> 8.8.8.8 = 220.
    expect(total).toBe(220);

    db.close();
  });
});

describe("getInsights", () => {
  it("reports busiest hour, top app, and new dests in range", () => {
    const { db, base } = seed();
    const insights = getInsights(db, { from: 0, to: base + HOUR });

    // All seed traffic is in one hour bucket; busiestHour is that local hour.
    expect(insights.busiestHour).toBe(new Date(base).getHours());
    // Busiest-hour bytes = sum of everything = 1650 + 4620 + 33 = 6303.
    expect(insights.busiestHourBytes).toBe(6303);

    // Top app: QQ (4433) > Chrome (1870).
    expect(insights.topApp?.app).toBe("QQ");
    expect(insights.topApp?.total).toBe(4433);

    // New dests: all three dest_geo first_seen fall within [0, base+HOUR).
    const dests = insights.newDests.map((d) => d.dest).sort();
    expect(dests).toEqual(["1.1.1.1", "8.8.8.8", "example.com"]);
    const auDest = insights.newDests.find((d) => d.dest === "1.1.1.1");
    expect(auDest?.country).toBe("AU");

    db.close();
  });

  it("excludes dests first-seen outside the window", () => {
    const { db, base } = seed();
    // Window starts after the dests were first seen -> no new dests.
    const insights = getInsights(db, { from: base + 10 * HOUR, to: base + 20 * HOUR });
    expect(insights.newDests).toEqual([]);
    expect(insights.busiestHour).toBeNull();
    expect(insights.topApp).toBeNull();

    db.close();
  });
});

describe("upsertDestGeo idempotency", () => {
  it("keeps the earliest first_seen and original country", () => {
    const db = openAndMigrate(":memory:");
    upsertDestGeo(db, "1.1.1.1", "AU", "Australia", 1000);
    // Later upsert with different data must be ignored.
    upsertDestGeo(db, "1.1.1.1", "US", "United States", 5000);

    const row = db.sqlite
      .prepare("SELECT country, country_name AS cn, first_seen AS fs FROM dest_geo WHERE dest = ?")
      .get("1.1.1.1") as { country: string; cn: string; fs: number };
    expect(row.country).toBe("AU");
    expect(row.cn).toBe("Australia");
    expect(row.fs).toBe(1000);

    expect(getKnownGeoDests(db).has("1.1.1.1")).toBe(true);

    db.close();
  });
});
