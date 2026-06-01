import { describe, it, expect } from "vitest";
import { openAndMigrate } from "../src/db/client.js";
import {
  upsertMinuteBuckets,
  rollupMinuteToHour,
  getSummary,
  getApps,
  getDests,
  getTimeseries,
} from "../src/db/queries.js";

const HOUR = 3_600_000;
const MIN = 60_000;

/**
 * Regression guard for the "history disappeared after a while / restart" bug.
 *
 * `rollupMinuteToHour` moves completed hours from `traffic_minute` into
 * `traffic_hour` and DELETES the minute rows. The read queries therefore MUST
 * read BOTH tables; reading only `traffic_minute` made everything older than
 * the current hour vanish from summary/apps/dests once a rollup ran.
 */
describe("reads include rolled-up history (minute + hour union)", () => {
  it("summary/apps/dests/timeseries keep rolled-up hours plus the live minute", () => {
    const db = openAndMigrate(":memory:");

    const h0 = 2 * HOUR; // an older, completed hour
    const h1 = 3 * HOUR; // the current (not-yet-rolled-up) hour

    upsertMinuteBuckets(db, [
      { tsMin: h0, app: "QQ", dest: "1.1.1.1", chain: "direct", bytesDown: 100, bytesUp: 50 },
      { tsMin: h0 + MIN, app: "QQ", dest: "1.1.1.1", chain: "direct", bytesDown: 10, bytesUp: 5 },
      { tsMin: h0, app: "Chrome", dest: "example.com", chain: "proxy", bytesDown: 200, bytesUp: 20 },
      { tsMin: h1, app: "QQ", dest: "1.1.1.1", chain: "direct", bytesDown: 1, bytesUp: 1 },
    ]);

    // Roll up everything before the current hour: h0 rows move to traffic_hour
    // and are deleted from traffic_minute; the h1 row stays in traffic_minute.
    const consumed = rollupMinuteToHour(db, { olderThanTs: h1 });
    expect(consumed).toBe(3);

    const minuteCount = db.sqlite
      .prepare("SELECT COUNT(*) AS c FROM traffic_minute")
      .get() as { c: number };
    expect(minuteCount.c).toBe(1); // only the live-hour row remains in minute

    const range = { from: 0, to: h1 + HOUR };

    // Summary: QQ 167 (direct) + Chrome 220 (proxy) = 387, spanning both tables.
    const s = getSummary(db, range);
    expect(s.totalDown + s.totalUp).toBe(387);
    expect(s.directDown + s.directUp).toBe(167);
    expect(s.proxyDown + s.proxyUp).toBe(220);

    // Apps: both apps present with full history+live totals.
    const apps = getApps(db, { ...range, chain: "all", sort: "total" });
    const byApp = Object.fromEntries(apps.rows.map((r) => [r.app, r.total]));
    expect(byApp.QQ).toBe(167);
    expect(byApp.Chrome).toBe(220);

    // Dests: rolled-up destinations still listed; appCount distinct across tables.
    const dests = getDests(db, { ...range, chain: "all" });
    const byDest = Object.fromEntries(dests.rows.map((r) => [r.dest, r.total]));
    expect(byDest["1.1.1.1"]).toBe(167);
    expect(byDest["example.com"]).toBe(220);

    // Hourly timeseries: includes the live (un-rolled) hour, total matches.
    const ts = getTimeseries(db, { ...range, groupBy: "chain", bucket: "hour" });
    const tsSum = ts.series.reduce(
      (acc, srs) =>
        acc + srs.down.reduce((a, b) => a + b, 0) + srs.up.reduce((a, b) => a + b, 0),
      0,
    );
    expect(tsSum).toBe(387);

    db.close();
  });
});
