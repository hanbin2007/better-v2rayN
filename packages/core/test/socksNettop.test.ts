import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, it, expect } from "vitest";
import {
  SOCKS_PORT,
  parseNettop,
  classifyConn,
  toSocksConnMap,
  diffSocksConns,
  foldSocksBuckets,
  isSocksCoreOwner,
  type NettopConnSample,
  type SocksConnDelta,
} from "../src/socksNettop.js";

const here = dirname(fileURLToPath(import.meta.url));
const TCP_FIXTURE = resolve(here, "../../../test-fixtures/nettop_tcp_sample.txt");
const UDP_FIXTURE = resolve(here, "../../../test-fixtures/nettop_udp_sample.txt");

const EXCLUDE = ["xray", "sing-box"] as const;

function resolveAppOrDrop(s: NettopConnSample): string {
  return isSocksCoreOwner(s.ownerName, EXCLUDE) ? "" : s.ownerName;
}

function sample(p: Partial<NettopConnSample> = {}): NettopConnSample {
  return {
    pid: 1,
    ownerName: "Foo",
    ephemeralPort: 50000,
    proto: "tcp",
    category: "proxy",
    bytesIn: 0,
    bytesOut: 0,
    ...p,
  };
}

describe("SOCKS_PORT", () => {
  it("is 10808", () => {
    expect(SOCKS_PORT).toBe(10808);
  });
});

describe("classifyConn", () => {
  it("loopback :10808 -> proxy", () => {
    expect(classifyConn("127.0.0.1", 10808)).toBe("proxy");
    expect(classifyConn("localhost", 10808)).toBe("proxy");
    expect(classifyConn("::1", 10808)).toBe("proxy");
  });
  it("public IP -> direct", () => {
    expect(classifyConn("142.250.1.1", 443)).toBe("direct");
    expect(classifyConn("203.0.113.10", 443)).toBe("direct");
  });
  it("private / linklocal / multicast -> lan", () => {
    expect(classifyConn("192.168.0.113", 5900)).toBe("lan");
    expect(classifyConn("10.0.0.2", 22)).toBe("lan");
    expect(classifyConn("224.0.0.251", 5353)).toBe("lan");
  });
  it("other loopback (IPC) -> null (dropped)", () => {
    expect(classifyConn("127.0.0.1", 10814)).toBeNull();
    expect(classifyConn("127.0.0.1", 8787)).toBeNull();
  });
});

describe("parseNettop (tcp fixture)", () => {
  const text = readFileSync(TCP_FIXTURE, "utf8");
  const samples = parseNettop(text, "tcp");
  const byEphemeral = new Map(samples.map((s) => [s.ephemeralPort, s]));

  it("extracts the exchangesyncd :10808 socket as category=proxy with correct fields", () => {
    expect(byEphemeral.get(50148)).toMatchObject({
      pid: 970,
      ownerName: "exchangesyncd",
      ephemeralPort: 50148,
      proto: "tcp",
      category: "proxy",
      bytesIn: 465640,
      bytesOut: 26924,
    });
  });

  it("attaches connection rows to the right process header (state machine)", () => {
    expect(byEphemeral.get(50194)).toMatchObject({ pid: 61073, ownerName: "Google Chrome H" });
    expect(byEphemeral.get(64949)).toMatchObject({ pid: 61073, ownerName: "Google Chrome H" });
  });

  it("drops xray / sing-box mirror & relay rows (no core-owner samples survive resolveApp)", () => {
    const deltas = diffSocksConns(new Map(), samples, resolveAppOrDrop);
    expect(deltas.some((d) => d.app === "xray")).toBe(false);
    expect(deltas.some((d) => d.app === "sing-box")).toBe(false);
  });

  it("never emits the proxy side (:10808) as a local ephemeral port", () => {
    expect(samples.some((s) => s.ephemeralPort === SOCKS_PORT)).toBe(false);
  });

  it("every kept sample has a category and finite numeric bytes", () => {
    for (const s of samples) {
      expect(["proxy", "direct", "lan"]).toContain(s.category);
      expect(Number.isFinite(s.bytesIn)).toBe(true);
      expect(Number.isFinite(s.bytesOut)).toBe(true);
    }
    expect(samples.length).toBeGreaterThan(0);
  });
});

describe("parseNettop (udp fixture) — sing-box :10808 rows survive parse, dropped on core-owner", () => {
  const text = readFileSync(UDP_FIXTURE, "utf8");
  const samples = parseNettop(text, "udp");

  it("the sing-box rows are dropped by diffSocksConns via resolveApp/isSocksCoreOwner", () => {
    const deltas = diffSocksConns(new Map(), samples, resolveAppOrDrop);
    expect(deltas.some((d) => d.app === "sing-box")).toBe(false);
  });

  it("never emits xray as a sample (Listen-like :10808<->*:* dropped by regex)", () => {
    expect(samples.some((s) => s.ownerName === "xray")).toBe(false);
  });
});

describe("parseNettop — classification of remote dests (synthetic)", () => {
  it("classifies proxy(:10808) / direct(public) / lan(private); drops loopback-IPC + Listen", () => {
    const text = [
      "time,,interface,state,bytes_in,bytes_out,",
      "00:00:00.000,myapp.4242,,,0,0,",
      "00:00:00.001,tcp4 127.0.0.1:50001<->127.0.0.1:10808,lo0,Established,11,22,", // proxy
      "00:00:00.002,tcp4 127.0.0.1:50002<->localhost:10808,lo0,Established,33,44,", // proxy
      "00:00:00.003,tcp6 ::1:50003<->::1:10808,lo0,Established,55,66,", // proxy (IPv6)
      "00:00:00.004,tcp4 10.0.0.2:50005<->142.250.1.1:443,en0,Established,77,88,", // direct (public)
      "00:00:00.005,tcp4 10.0.0.2:50006<->192.168.0.113:5900,en0,Established,99,10,", // lan (private)
      "00:00:00.006,tcp4 127.0.0.1:50007<->127.0.0.1:10814,lo0,Established,1,2,", // loopback IPC -> dropped
      "00:00:00.007,tcp4 127.0.0.1:10808<->*:*,lo0,Listen,,,", // Listen -> dropped
    ].join("\n");
    const samples = parseNettop(text, "tcp");
    const byPort = new Map(samples.map((s) => [s.ephemeralPort, s]));
    expect([...byPort.keys()].sort((a, b) => a - b)).toEqual([50001, 50002, 50003, 50005, 50006]);
    expect(byPort.get(50001)?.category).toBe("proxy");
    expect(byPort.get(50003)).toMatchObject({ category: "proxy", bytesIn: 55, bytesOut: 66 });
    expect(byPort.get(50005)).toMatchObject({ category: "direct", bytesIn: 77, bytesOut: 88 });
    expect(byPort.get(50006)).toMatchObject({ category: "lan", bytesIn: 99, bytesOut: 10 });
  });

  it("skips the header, blank lines, and rows with non-numeric bytes", () => {
    const text = [
      "time,,interface,state,bytes_in,bytes_out,",
      "",
      "00:00:00.000,myapp.4242,,,0,0,",
      "00:00:00.001,tcp4 127.0.0.1:50001<->127.0.0.1:10808,lo0,Established,,,", // non-numeric -> skip
      "00:00:00.002,tcp4 127.0.0.1:50002<->127.0.0.1:10808,lo0,Established,5,6,",
    ].join("\n");
    const samples = parseNettop(text);
    expect(samples).toHaveLength(1);
    expect(samples[0]).toMatchObject({ ephemeralPort: 50002, category: "proxy", bytesIn: 5, bytesOut: 6 });
  });
});

describe("isSocksCoreOwner", () => {
  it("is true for xray / sing-box, false for app names", () => {
    expect(isSocksCoreOwner("xray", EXCLUDE)).toBe(true);
    expect(isSocksCoreOwner("sing-box", EXCLUDE)).toBe(true);
    expect(isSocksCoreOwner("Google Chrome H", EXCLUDE)).toBe(false);
    expect(isSocksCoreOwner("", EXCLUDE)).toBe(false);
  });
});

describe("diffSocksConns", () => {
  const D = (p: Partial<SocksConnDelta>): SocksConnDelta => ({
    pid: 7,
    app: "A",
    category: "proxy",
    down: 0,
    up: 0,
    ...p,
  });

  it("first sighting yields the full cumulative value, carrying category", () => {
    const cur = [sample({ pid: 7, ownerName: "A", ephemeralPort: 100, category: "direct", bytesIn: 500, bytesOut: 60 })];
    const deltas = diffSocksConns(new Map(), cur, (s) => s.ownerName);
    expect(deltas).toEqual([D({ category: "direct", down: 500, up: 60 })]);
  });

  it("normal delta = current - previous", () => {
    const prev = toSocksConnMap([sample({ pid: 7, ownerName: "A", ephemeralPort: 100, bytesIn: 500, bytesOut: 60 })]);
    const cur = [sample({ pid: 7, ownerName: "A", ephemeralPort: 100, bytesIn: 800, bytesOut: 100 })];
    expect(diffSocksConns(prev, cur, (s) => s.ownerName)).toEqual([D({ down: 300, up: 40 })]);
  });

  it("clamps to current on counter reset (current < previous)", () => {
    const prev = toSocksConnMap([sample({ pid: 7, ownerName: "A", ephemeralPort: 100, bytesIn: 500, bytesOut: 60 })]);
    const cur = [sample({ pid: 7, ownerName: "A", ephemeralPort: 100, bytesIn: 30, bytesOut: 5 })];
    expect(diffSocksConns(prev, cur, (s) => s.ownerName)).toEqual([D({ down: 30, up: 5 })]);
  });

  it("resolveApp returning '' drops the row", () => {
    const cur = [
      sample({ pid: 7, ownerName: "xray", ephemeralPort: 100, bytesIn: 9, bytesOut: 9 }),
      sample({ pid: 8, ownerName: "Foo", ephemeralPort: 200, bytesIn: 5, bytesOut: 5 }),
    ];
    expect(diffSocksConns(new Map(), cur, resolveAppOrDrop)).toEqual([D({ pid: 8, app: "Foo", down: 5, up: 5 })]);
  });

  it("keys identity per (pid, proto, port): tcp and udp on the same port are distinct", () => {
    const prev = toSocksConnMap([sample({ pid: 7, ownerName: "A", ephemeralPort: 100, proto: "tcp", bytesIn: 500, bytesOut: 60 })]);
    const cur = [
      sample({ pid: 7, ownerName: "A", ephemeralPort: 100, proto: "tcp", bytesIn: 600, bytesOut: 70 }),
      sample({ pid: 7, ownerName: "A", ephemeralPort: 100, proto: "udp", bytesIn: 42, bytesOut: 1 }),
    ];
    const deltas = diffSocksConns(prev, cur, (s) => s.ownerName);
    expect(deltas).toContainEqual(D({ down: 100, up: 10 })); // tcp diff
    expect(deltas).toContainEqual(D({ down: 42, up: 1 })); // udp first-sighting
  });
});

describe("foldSocksBuckets", () => {
  const MIN = 60_000;

  it("keys by (tsMin, app, category), sums down/up, floors to the minute", () => {
    const tsMs = 3 * MIN + 12_345;
    const deltas: SocksConnDelta[] = [
      { pid: 1, app: "A", category: "proxy", down: 10, up: 1 },
      { pid: 2, app: "A", category: "proxy", down: 5, up: 2 }, // same (app,cat) -> summed
      { pid: 3, app: "A", category: "direct", down: 7, up: 3 }, // different category -> own bucket
    ];
    const buckets = foldSocksBuckets(deltas, tsMs);
    const byKey = Object.fromEntries(buckets.map((b) => [`${b.app}:${b.category}`, b]));
    expect(byKey["A:proxy"]).toEqual({ tsMin: 3 * MIN, app: "A", category: "proxy", bytesDown: 15, bytesUp: 3 });
    expect(byKey["A:direct"]).toEqual({ tsMin: 3 * MIN, app: "A", category: "direct", bytesDown: 7, bytesUp: 3 });
  });

  it("drops zero-byte rows", () => {
    const buckets = foldSocksBuckets(
      [
        { pid: 1, app: "Zero", category: "proxy", down: 0, up: 0 },
        { pid: 2, app: "Real", category: "lan", down: 0, up: 9 },
      ],
      0,
    );
    expect(buckets).toHaveLength(1);
    expect(buckets[0]).toMatchObject({ app: "Real", category: "lan", bytesUp: 9 });
  });
});
