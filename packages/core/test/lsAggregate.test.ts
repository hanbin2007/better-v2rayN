import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, it, expect } from "vitest";
import {
  classifyLsRow,
  foldLsBuckets,
  pickProxyEndpoints,
  isSingBoxRow,
  isXrayRow,
  type ClassifyLsOptions,
  type LsLogRow,
} from "../src/index.js";
import { parseLsLog } from "../src/lsLog.js";
import { classifyDestType } from "../src/aggregate.js";

const SING_BOX = "/Users/zhb/Library/Application Support/v2rayN/bin/sing_box/sing-box";
const XRAY = "/Users/zhb/Library/Application Support/v2rayN/bin/xray/xray";
const VPS = { ip: "203.0.113.10", port: 443 };

const OPTS: ClassifyLsOptions = {
  proxyEndpoints: [VPS],
  excludeProcesses: ["xray", "sing-box"],
};

/** Build a minimal LsLogRow for tests. */
function row(overrides: Partial<LsLogRow> = {}): LsLogRow {
  return {
    date: "2026-05-30T09:50:37Z",
    direction: "out",
    uid: 501,
    ipAddress: "1.2.3.4",
    remoteHostname: "",
    protocol: 6,
    port: 443,
    connectCount: 1,
    denyCount: 0,
    byteCountIn: 100,
    byteCountOut: 10,
    connectingExecutable: "/Applications/Foo.app/Contents/MacOS/foo",
    parentAppExecutable: "",
    ...overrides,
  };
}

describe("classifyDestType", () => {
  it("classifies IPv4 ranges", () => {
    expect(classifyDestType("127.0.0.1")).toBe("loopback");
    expect(classifyDestType("10.0.0.5")).toBe("private");
    expect(classifyDestType("172.16.4.4")).toBe("private");
    expect(classifyDestType("172.32.0.1")).toBe("public"); // outside 172.16/12
    expect(classifyDestType("192.168.0.113")).toBe("private");
    expect(classifyDestType("169.254.1.1")).toBe("linklocal");
    expect(classifyDestType("224.0.0.251")).toBe("multicast");
    expect(classifyDestType("8.8.8.8")).toBe("public");
  });

  it("classifies IPv6 ranges", () => {
    expect(classifyDestType("::1")).toBe("loopback");
    expect(classifyDestType("fe80::1")).toBe("linklocal");
    expect(classifyDestType("fd00::abcd")).toBe("private");
    expect(classifyDestType("ff02::fb")).toBe("multicast");
    expect(classifyDestType("2606:4700::1111")).toBe("public");
  });

  it("treats hostnames / empty as public", () => {
    expect(classifyDestType("example.com")).toBe("public");
    expect(classifyDestType("")).toBe("public");
  });
});

describe("classifyLsRow", () => {
  it("drops the sing-box TUN mirror (dedup)", () => {
    const r = classifyLsRow(
      row({ connectingExecutable: SING_BOX, uid: 0, ipAddress: VPS.ip, port: VPS.port }),
      OPTS,
    );
    expect(r.drop).toBe(true);
    if (r.drop) expect(r.reason).toBe("sing-box-mirror");
    expect(isSingBoxRow(row({ connectingExecutable: SING_BOX }))).toBe(true);
  });

  it("classifies xray -> VPS as proxy_egress", () => {
    const r = classifyLsRow(
      row({ connectingExecutable: XRAY, ipAddress: VPS.ip, port: VPS.port }),
      OPTS,
    );
    expect(r.drop).toBe(false);
    if (!r.drop) {
      expect(r.category).toBe("proxy_egress");
      expect(r.app).toBe("xray");
    }
    expect(isXrayRow(row({ connectingExecutable: XRAY }))).toBe(true);
  });

  it("classifies xray -> other public as core_direct", () => {
    const r = classifyLsRow(
      row({ connectingExecutable: XRAY, ipAddress: "8.8.8.8", port: 53 }),
      OPTS,
    );
    expect(r.drop).toBe(false);
    if (!r.drop) expect(r.category).toBe("core_direct");
  });

  it("classifies a non-core app -> private dest, out, as local", () => {
    const r = classifyLsRow(
      row({ ipAddress: "192.168.0.5", port: 5353, direction: "out" }),
      OPTS,
    );
    expect(r.drop).toBe(false);
    if (!r.drop) {
      expect(r.category).toBe("local");
      expect(r.app).toBe("Foo");
    }
  });

  it("classifies any inbound non-core row as inbound", () => {
    const r = classifyLsRow(
      row({
        direction: "in",
        ipAddress: "192.168.0.113",
        port: 5900,
        connectingExecutable: "/sbin/launchd",
      }),
      OPTS,
    );
    expect(r.drop).toBe(false);
    if (!r.drop) {
      expect(r.category).toBe("inbound");
      expect(r.dir).toBe("in");
    }
  });

  it("classifies a non-core app -> public dest, out, as app_public", () => {
    const r = classifyLsRow(
      row({ ipAddress: "203.0.113.20", remoteHostname: "example.net", port: 443 }),
      OPTS,
    );
    expect(r.drop).toBe(false);
    if (!r.drop) {
      expect(r.category).toBe("app_public");
      // dest prefers the sniffed hostname.
      expect(r.dest).toBe("example.net");
    }
  });

  it("uses the IP as dest when hostname is empty, and handles IPv6", () => {
    const r = classifyLsRow(
      row({ ipAddress: "2606:4700::1111", remoteHostname: "", port: 443 }),
      OPTS,
    );
    expect(r.drop).toBe(false);
    if (!r.drop) {
      expect(r.dest).toBe("2606:4700::1111");
      expect(r.category).toBe("app_public");
    }
  });

  it("drops zero-byte rows (after the sing-box check)", () => {
    const r = classifyLsRow(row({ byteCountIn: 0, byteCountOut: 0 }), OPTS);
    expect(r.drop).toBe(true);
    if (r.drop) expect(r.reason).toBe("zero-bytes");
  });

  it("classifies an IPv6 loopback inbound row", () => {
    const r = classifyLsRow(
      row({ direction: "in", ipAddress: "::1", connectingExecutable: "/usr/sbin/sshd" }),
      OPTS,
    );
    expect(r.drop).toBe(false);
    if (!r.drop) expect(r.category).toBe("inbound");
  });
});

describe("foldLsBuckets", () => {
  const NOW = Date.parse("2026-05-30T09:50:00Z");

  it("folds rows into minute buckets keyed by (tsMin, app, dest, category, dir)", () => {
    const rows: LsLogRow[] = [
      row({ ipAddress: "192.168.0.5", port: 1, byteCountIn: 100, byteCountOut: 10 }),
      // same minute/app/dest/category/dir -> accumulates
      row({ ipAddress: "192.168.0.5", port: 1, byteCountIn: 50, byteCountOut: 5 }),
      // sing-box mirror -> dropped
      row({ connectingExecutable: SING_BOX, ipAddress: VPS.ip, port: VPS.port }),
    ];
    const buckets = foldLsBuckets(rows, NOW, OPTS);
    const local = buckets.filter((b) => b.category === "local");
    expect(local).toHaveLength(1);
    expect(local[0]).toMatchObject({
      app: "Foo",
      dest: "192.168.0.5",
      category: "local",
      dir: "out",
      bytesDown: 150,
      bytesUp: 15,
    });
  });

  it("buckets each row by its OWN date column", () => {
    const rows: LsLogRow[] = [
      row({ date: "2026-05-30T09:50:10Z", ipAddress: "192.168.0.5", byteCountIn: 1 }),
      row({ date: "2026-05-30T09:51:10Z", ipAddress: "192.168.0.5", byteCountIn: 2 }),
    ];
    const buckets = foldLsBuckets(rows, NOW, OPTS);
    const mins = new Set(buckets.map((b) => b.tsMin));
    expect(mins.size).toBe(2);
  });

  it("drops app_public when keepAppPublic=false", () => {
    const rows: LsLogRow[] = [
      row({ ipAddress: "8.8.8.8", remoteHostname: "dns.google", byteCountIn: 5 }),
    ];
    expect(foldLsBuckets(rows, NOW, OPTS)).toHaveLength(1); // default keeps it
    expect(foldLsBuckets(rows, NOW, { ...OPTS, keepAppPublic: false })).toHaveLength(0);
  });
});

describe("pickProxyEndpoints", () => {
  it("picks the no-hostname (ip,port) hit by BOTH cores", () => {
    const rows: LsLogRow[] = [
      // VPS: empty host, hit by both xray and sing-box.
      row({ connectingExecutable: XRAY, ipAddress: VPS.ip, port: VPS.port, remoteHostname: "", byteCountIn: 1000 }),
      row({ connectingExecutable: SING_BOX, ipAddress: VPS.ip, port: VPS.port, remoteHostname: "", byteCountIn: 1000 }),
      // A public dest with a hostname (app traffic) -> not a candidate.
      row({ connectingExecutable: XRAY, ipAddress: "1.1.1.1", port: 443, remoteHostname: "one.one.one.one", byteCountIn: 9999 }),
      // A public dest seen by only one core -> not a candidate.
      row({ connectingExecutable: XRAY, ipAddress: "2.2.2.2", port: 443, remoteHostname: "", byteCountIn: 5000 }),
    ];
    const eps = pickProxyEndpoints(rows);
    expect(eps).toEqual([VPS]);
  });

  it("ignores private endpoints and empty input", () => {
    expect(pickProxyEndpoints([])).toEqual([]);
    const rows: LsLogRow[] = [
      row({ connectingExecutable: XRAY, ipAddress: "192.168.0.1", port: 443, remoteHostname: "" }),
      row({ connectingExecutable: SING_BOX, ipAddress: "192.168.0.1", port: 443, remoteHostname: "" }),
    ];
    expect(pickProxyEndpoints(rows)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Real captured sample invariants (test-fixtures/ls_sample.csv)
// ---------------------------------------------------------------------------

describe("real ls_sample.csv invariants", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const fixturePath = resolve(here, "../../../test-fixtures/ls_sample.csv");
  const rows = parseLsLog(readFileSync(fixturePath, "utf8"));

  it("parses ~3929 data rows", () => {
    expect(rows.length).toBeGreaterThan(3900);
  });

  it("auto-detects the VPS at 203.0.113.10:443", () => {
    const eps = pickProxyEndpoints(rows);
    expect(eps[0]).toEqual({ ip: "203.0.113.10", port: 443 });
  });

  it("dropping sing-box loses 0 bytes (every sing-box (ip,port) has a non-mirror counterpart)", () => {
    const sbBytes = new Map<string, number>();
    const nonSbBytes = new Map<string, number>();
    for (const r of rows) {
      const k = `${r.ipAddress} ${r.port}`;
      const b = r.byteCountIn + r.byteCountOut;
      if (isSingBoxRow(r)) sbBytes.set(k, (sbBytes.get(k) ?? 0) + b);
      else nonSbBytes.set(k, (nonSbBytes.get(k) ?? 0) + b);
    }
    const orphaned = [...sbBytes.keys()].filter((k) => !nonSbBytes.has(k));
    expect(orphaned).toEqual([]);
  });

  it("proxy_egress (xray->VPS) is ~124 MB", () => {
    const eps = pickProxyEndpoints(rows);
    const buckets = foldLsBuckets(rows, Date.now(), {
      proxyEndpoints: eps,
      excludeProcesses: ["xray", "sing-box"],
    });
    const proxyEgress = buckets
      .filter((b) => b.category === "proxy_egress")
      .reduce((acc, b) => acc + b.bytesDown + b.bytesUp, 0);
    // ~124.1 MB measured; allow a generous band.
    expect(proxyEgress).toBeGreaterThan(120_000_000);
    expect(proxyEgress).toBeLessThan(130_000_000);
  });

  it("the 110 MB to 192.168.0.113:5900 is classified as inbound VNC", () => {
    const buckets = foldLsBuckets(rows, Date.now(), OPTS);
    const vnc = buckets
      .filter((b) => b.dest === "192.168.0.113" && b.category === "inbound")
      .reduce((acc, b) => acc + b.bytesDown + b.bytesUp, 0);
    expect(vnc).toBeGreaterThan(100_000_000);
  });

  it("no sing-box bytes survive folding", () => {
    const buckets = foldLsBuckets(rows, Date.now(), OPTS);
    expect(buckets.some((b) => b.app === "sing-box")).toBe(false);
  });
});
