import { describe, it, expect } from "vitest";
import { openAndMigrateLs, openLsDbReadonly } from "../src/db/lsClient.js";
import {
  upsertLsMinuteBuckets,
  rollupLsMinuteToHour,
  pruneLsRetention,
  getLsCategoryTotals,
  getLsAppCategoryTotals,
  getLsCollectorStatus,
  setLsWatermark,
  setLsStreamAlive,
  setLsBackfillDone,
} from "../src/db/lsQueries.js";
import type { LsMinuteBucket } from "../src/lsAggregate.js";

const HOUR = 3_600_000;
const MIN = 60_000;
const DAY = 86_400_000;

function bucket(p: Partial<LsMinuteBucket>): LsMinuteBucket {
  return {
    tsMin: 0,
    app: "Foo",
    dest: "1.2.3.4",
    category: "local",
    dir: "out",
    bytesDown: 0,
    bytesUp: 0,
    ...p,
  };
}

describe("ls store: write + read + rollup", () => {
  it("upserts accumulate on the composite key and reads span minute+hour", () => {
    const db = openAndMigrateLs(":memory:");

    const h0 = 2 * HOUR; // completed hour
    const h1 = 3 * HOUR; // live hour

    upsertLsMinuteBuckets(db, [
      bucket({ tsMin: h0, category: "proxy_egress", app: "xray", dest: "203.0.113.10", bytesDown: 100, bytesUp: 50 }),
      bucket({ tsMin: h0 + MIN, category: "proxy_egress", app: "xray", dest: "203.0.113.10", bytesDown: 10, bytesUp: 5 }),
      bucket({ tsMin: h0, category: "inbound", app: "launchd", dest: "192.168.0.113", dir: "in", bytesDown: 200, bytesUp: 20 }),
      bucket({ tsMin: h1, category: "local", app: "Foo", dest: "192.168.0.5", bytesDown: 1, bytesUp: 1 }),
    ]);

    // Accumulate-on-conflict: re-upsert one of the rows.
    upsertLsMinuteBuckets(db, [
      bucket({ tsMin: h0, category: "proxy_egress", app: "xray", dest: "203.0.113.10", bytesDown: 5, bytesUp: 0 }),
    ]);

    const consumed = rollupLsMinuteToHour(db, { olderThanTs: h1 });
    expect(consumed).toBe(3); // h0 + h0+MIN folded into 2 rows but 3 minute rows deleted

    const range = { from: 0, to: h1 + HOUR };
    const cats = getLsCategoryTotals(db, range);
    const byCat = Object.fromEntries(cats.map((c) => [c.category, c.total]));
    expect(byCat.proxy_egress).toBe(100 + 50 + 10 + 5 + 5); // 170
    expect(byCat.inbound).toBe(220);
    expect(byCat.local).toBe(2);

    const apps = getLsAppCategoryTotals(db, range);
    const xrayProxy = apps.find((a) => a.app === "xray" && a.category === "proxy_egress");
    expect(xrayProxy?.total).toBe(170);

    db.close();
  });

  it("prunes by retention", () => {
    const db = openAndMigrateLs(":memory:");
    const now = 100 * DAY;
    upsertLsMinuteBuckets(db, [
      bucket({ tsMin: now - 1 * MIN, bytesDown: 1 }), // recent minute
    ]);
    rollupLsMinuteToHour(db, { olderThanTs: 0 }); // nothing old; keep minute row
    const pruned = pruneLsRetention(
      db,
      { lsRetentionMinuteDays: 14, lsRetentionHourDays: 365 },
      now,
    );
    expect(pruned.minuteDeleted).toBe(0); // within 14 days
    db.close();
  });

  it("tracks collector state (watermark/liveness/backfill)", () => {
    const db = openAndMigrateLs(":memory:");
    expect(getLsCollectorStatus(db)).toMatchObject({
      lastTs: null,
      streamAlive: false,
      backfillDone: false,
    });

    setLsWatermark(db, 1000, 2000);
    setLsWatermark(db, 500, 3000); // lastTs stays at MAX(1000, 500) = 1000
    setLsStreamAlive(db, true);
    setLsBackfillDone(db, true);

    expect(getLsCollectorStatus(db)).toMatchObject({
      lastTs: 1000,
      lastPollTs: 3000,
      streamAlive: true,
      backfillDone: true,
    });
    db.close();
  });

  it("openLsDbReadonly returns null when the file is absent", () => {
    expect(openLsDbReadonly("/nonexistent/path/to/ls_traffic.db")).toBeNull();
  });
});
