import { describe, it, expect } from "vitest";
import { openAndMigrateSocks, openSocksDbReadonly } from "../src/db/socksClient.js";
import {
  upsertSocksMinuteBuckets,
  rollupSocksMinuteToHour,
  pruneSocksRetention,
  setSocksLastPoll,
  getSocksCollectorStatus,
  recordSocksGapStart,
  closeSocksGap,
  getOpenSocksGap,
  getSocksPerApp,
  getSocksTotals,
  getSocksTimeseries,
  socksRollupCutoff,
} from "../src/db/socksQueries.js";
import type { SocksMinuteBucket } from "../src/socksNettop.js";

const HOUR = 3_600_000;
const MIN = 60_000;
const DAY = 86_400_000;

function bucket(p: Partial<SocksMinuteBucket>): SocksMinuteBucket {
  return { tsMin: 0, app: "Foo", category: "proxy", bytesDown: 0, bytesUp: 0, ...p };
}

describe("socks store: write + read + rollup", () => {
  it("upserts accumulate on (ts_min, app) and reads span minute+hour", () => {
    const db = openAndMigrateSocks(":memory:");

    const h0 = 2 * HOUR; // completed hour
    const h1 = 3 * HOUR; // live hour

    upsertSocksMinuteBuckets(db, [
      bucket({ tsMin: h0, app: "Chrome", bytesDown: 100, bytesUp: 50 }),
      bucket({ tsMin: h0 + MIN, app: "Chrome", bytesDown: 10, bytesUp: 5 }),
      bucket({ tsMin: h0, app: "QQ", bytesDown: 200, bytesUp: 20 }),
      bucket({ tsMin: h1, app: "Chrome", bytesDown: 1, bytesUp: 1 }),
    ]);

    // Accumulate-on-conflict: re-upsert the same (ts_min, app).
    upsertSocksMinuteBuckets(db, [bucket({ tsMin: h0, app: "Chrome", bytesDown: 5, bytesUp: 0 })]);

    const consumed = rollupSocksMinuteToHour(db, { olderThanTs: h1 });
    expect(consumed).toBe(3); // h0 Chrome, h0+MIN Chrome, h0 QQ

    const range = { from: 0, to: h1 + HOUR };
    const perApp = getSocksPerApp(db, range);
    const byApp = Object.fromEntries(perApp.map((a) => [a.app, a]));
    // Chrome: 100+50 +10+5 +5 (accumulated) +1+1 (live) = 172
    expect(byApp.Chrome).toEqual({ app: "Chrome", down: 100 + 10 + 5 + 1, up: 50 + 5 + 0 + 1, total: 172 });
    // QQ: 200 + 20 = 220
    expect(byApp.QQ).toEqual({ app: "QQ", down: 200, up: 20, total: 220 });

    const totals = getSocksTotals(db, range);
    expect(totals).toEqual({ down: 100 + 10 + 5 + 1 + 200, up: 50 + 5 + 1 + 20, total: 172 + 220 });

    db.close();
  });

  it("rollup does not double count (minute rows deleted after fold)", () => {
    const db = openAndMigrateSocks(":memory:");
    upsertSocksMinuteBuckets(db, [
      bucket({ tsMin: 0, app: "A", bytesDown: 10, bytesUp: 1 }),
      bucket({ tsMin: MIN, app: "A", bytesDown: 20, bytesUp: 2 }),
    ]);
    const range = { from: 0, to: HOUR };
    const before = getSocksTotals(db, range);
    rollupSocksMinuteToHour(db, { olderThanTs: HOUR });
    const after = getSocksTotals(db, range);
    expect(after).toEqual(before); // totals preserved, no double count
    // Minute table emptied (rolled into hour).
    const minuteRows = db.sqlite.prepare("SELECT COUNT(*) AS c FROM socks_app_minute").get() as {
      c: number;
    };
    expect(minuteRows.c).toBe(0);
    db.close();
  });

  it("prunes by retention", () => {
    const db = openAndMigrateSocks(":memory:");
    const now = 100 * DAY;
    upsertSocksMinuteBuckets(db, [
      bucket({ tsMin: now - 1 * MIN, app: "Recent", bytesDown: 1 }), // within 14d
      bucket({ tsMin: now - 20 * DAY, app: "Old", bytesDown: 9 }), // older than 14d
    ]);
    const pruned = pruneSocksRetention(
      db,
      { socksRetentionMinuteDays: 14, socksRetentionHourDays: 365 },
      now,
    );
    expect(pruned.minuteDeleted).toBe(1); // only the 20-day-old minute row

    const remaining = getSocksPerApp(db, { from: 0, to: now + HOUR });
    expect(remaining.map((r) => r.app)).toEqual(["Recent"]);
    db.close();
  });

  it("windowed reads respect [from, to)", () => {
    const db = openAndMigrateSocks(":memory:");
    upsertSocksMinuteBuckets(db, [
      bucket({ tsMin: 0, app: "A", bytesDown: 5 }),
      bucket({ tsMin: 10 * MIN, app: "A", bytesDown: 7 }),
      bucket({ tsMin: 100 * MIN, app: "A", bytesDown: 100 }),
    ]);
    // [0, 50*MIN) excludes the 100*MIN row.
    const totals = getSocksTotals(db, { from: 0, to: 50 * MIN });
    expect(totals.total).toBe(12);
    db.close();
  });

  it("tracks collector last-poll state", () => {
    const db = openAndMigrateSocks(":memory:");
    expect(getSocksCollectorStatus(db)).toEqual({ lastPollTs: null });
    setSocksLastPoll(db, 1234);
    expect(getSocksCollectorStatus(db)).toEqual({ lastPollTs: 1234 });
    setSocksLastPoll(db, 5678);
    expect(getSocksCollectorStatus(db)).toEqual({ lastPollTs: 5678 });
    db.close();
  });

  it("tracks collector gaps (open / close / find-open)", () => {
    const db = openAndMigrateSocks(":memory:");
    expect(getOpenSocksGap(db)).toBeNull();

    const id = recordSocksGapStart(db, 1000, "startup");
    expect(id).toBeGreaterThan(0);
    expect(getOpenSocksGap(db)).toEqual({ id, startTs: 1000, reason: "startup" });

    closeSocksGap(db, 2000);
    expect(getOpenSocksGap(db)).toBeNull();
    db.close();
  });

  it("keeps recent minutes so a mid-hour-start window survives rollup (regression: phantom unmatched gap)", () => {
    // "now" is 32 min into hour 100; a big proxied upload happened 60 min ago —
    // i.e. in the PREVIOUS hour (99:32), within the last-60-min window.
    const now = 100 * HOUR + 32 * MIN;
    const inPrevHour = now - 60 * MIN; // 99:32
    const recent = now - 5 * MIN; // 100:27 (current hour)
    const rows = [
      bucket({ tsMin: inPrevHour, app: "A", bytesUp: 70_000_000 }),
      bucket({ tsMin: recent, app: "A", bytesUp: 1_000_000 }),
    ];
    const win = { from: now - 60 * MIN, to: now + MIN };

    // FIX: keep ~48h of minutes -> nothing this recent rolls -> window sees all.
    const db = openAndMigrateSocks(":memory:");
    upsertSocksMinuteBuckets(db, rows);
    rollupSocksMinuteToHour(db, { olderThanTs: socksRollupCutoff(now) });
    expect(getSocksTotals(db, win).up).toBe(71_000_000);
    db.close();

    // OLD behavior (cutoff = current-hour start) folds 99:32 into the hour-99
    // bucket (ts_hour 99:00 < from 99:32) and the window edge drops it -> only
    // the current-hour 1MB survives. This is the phantom "unmatched" gap.
    const db2 = openAndMigrateSocks(":memory:");
    upsertSocksMinuteBuckets(db2, rows);
    rollupSocksMinuteToHour(db2, { olderThanTs: Math.floor(now / HOUR) * HOUR });
    expect(getSocksTotals(db2, win).up).toBe(1_000_000);
    db2.close();
  });

  it("getSocksTimeseries buckets per category (minute grain) with zero-filled gaps", () => {
    const db = openAndMigrateSocks(":memory:");
    upsertSocksMinuteBuckets(db, [
      bucket({ tsMin: 0, app: "A", category: "proxy", bytesDown: 10, bytesUp: 1 }),
      bucket({ tsMin: MIN, app: "A", category: "direct", bytesDown: 20, bytesUp: 2 }),
      bucket({ tsMin: MIN, app: "B", category: "proxy", bytesDown: 5, bytesUp: 0 }),
    ]);

    const ts = getSocksTimeseries(db, { from: 0, to: 2 * MIN }, "minute");
    expect(ts.buckets).toEqual([0, MIN]);

    const find = (k: string) => {
      const s = ts.series.find((x) => x.key === k);
      if (!s) throw new Error(`missing series ${k}`);
      return s;
    };
    // Always all three categories, each aligned 1:1 with the bucket axis.
    expect(ts.series.map((s) => s.key).sort()).toEqual(["direct", "lan", "proxy"]);
    expect(find("proxy").down).toEqual([10, 5]); // bucket0: A=10, bucket1: B=5
    expect(find("proxy").up).toEqual([1, 0]);
    expect(find("direct").down).toEqual([0, 20]);
    expect(find("lan").down).toEqual([0, 0]); // no lan traffic -> zero-filled
    db.close();
  });

  it("getSocksTimeseries spans rolled hour buckets (minute + hour union)", () => {
    const db = openAndMigrateSocks(":memory:");
    upsertSocksMinuteBuckets(db, [
      bucket({ tsMin: 0, app: "A", category: "proxy", bytesDown: 10, bytesUp: 1 }),
      bucket({ tsMin: HOUR + MIN, app: "A", category: "direct", bytesDown: 20, bytesUp: 2 }),
    ]);
    // Fold both hours into the hour table so the read must union both sources.
    rollupSocksMinuteToHour(db, { olderThanTs: 2 * HOUR });

    const ts = getSocksTimeseries(db, { from: 0, to: 2 * HOUR }, "hour");
    expect(ts.buckets).toEqual([0, HOUR]);
    const find = (k: string) => {
      const s = ts.series.find((x) => x.key === k);
      if (!s) throw new Error(`missing series ${k}`);
      return s;
    };
    expect(find("proxy").down).toEqual([10, 0]);
    expect(find("direct").down).toEqual([0, 20]);
    db.close();
  });

  it("openSocksDbReadonly returns null when the file is absent", () => {
    expect(openSocksDbReadonly("/nonexistent/path/to/socks_traffic.db")).toBeNull();
  });
});
