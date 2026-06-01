import { describe, it, expect } from "vitest";
import {
  normalizeAppName,
  isCoreProcess,
  diffConnections,
  foldToBuckets,
  toConnectionMap,
  floorToMinute,
  destKey,
  effectiveChain,
  isDomain,
} from "../src/aggregate.js";
import type { ClashConnection } from "../src/types.js";

const EXCLUDED = ["xray", "sing-box"];

/** Build a minimal ClashConnection for tests. */
function conn(
  id: string,
  overrides: Partial<ClashConnection> & {
    processPath?: string;
    host?: string;
    destinationIP?: string;
  } = {},
): ClashConnection {
  const { processPath, host, destinationIP, ...rest } = overrides;
  return {
    id,
    download: 0,
    upload: 0,
    chains: ["proxy"],
    start: "2026-05-29T10:00:00-04:00",
    rule: "",
    metadata: {
      processPath: processPath ?? "/Applications/Foo.app/Contents/MacOS/foo",
      host: host ?? "",
      destinationIP: destinationIP ?? "1.2.3.4",
      destinationPort: "443",
      network: "tcp",
      sourceIP: "172.18.0.1",
      sourcePort: "5000",
      type: "tun/tun-in",
    },
    ...rest,
  };
}

describe("normalizeAppName", () => {
  it("derives the stem from a macOS .app bundle path", () => {
    expect(
      normalizeAppName(
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      ),
    ).toBe("Google Chrome");
  });

  it("uses basename for non-bundle unix paths", () => {
    expect(normalizeAppName("/usr/local/bin/curl")).toBe("curl");
  });

  it("strips .exe on windows-style paths", () => {
    expect(normalizeAppName("C:\\Program Files\\App\\app.exe")).toBe("app");
  });

  it("returns 'unknown' for an empty path", () => {
    expect(normalizeAppName("")).toBe("unknown");
    expect(normalizeAppName("   ")).toBe("unknown");
  });
});

describe("isCoreProcess", () => {
  it("excludes xray by basename", () => {
    expect(isCoreProcess("/usr/bin/xray", EXCLUDED)).toBe(true);
  });

  it("excludes sing-box by basename", () => {
    expect(isCoreProcess("/opt/cores/sing-box", EXCLUDED)).toBe(true);
  });

  it("excludes any process under a v2rayN/bin directory", () => {
    expect(
      isCoreProcess(
        "/Users/zhb/Library/Application Support/v2rayN/bin/xray/xray",
        EXCLUDED,
      ),
    ).toBe(true);
    // Even a non-listed binary under the bin dir is excluded.
    expect(
      isCoreProcess(
        "/Users/zhb/Library/Application Support/v2rayN/bin/mihomo/mihomo",
        [],
      ),
    ).toBe(true);
  });

  it("keeps a real application", () => {
    expect(
      isCoreProcess(
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        EXCLUDED,
      ),
    ).toBe(false);
  });

  it("matches case-insensitively and ignores .exe", () => {
    expect(isCoreProcess("C:\\cores\\XRAY.exe", EXCLUDED)).toBe(true);
  });

  it("returns false for an empty path", () => {
    expect(isCoreProcess("", EXCLUDED)).toBe(false);
  });
});

describe("diffConnections", () => {
  it("counts the full cumulative value on first sighting", () => {
    const prev = new Map<string, ClashConnection>();
    const cur = [conn("a", { download: 500, upload: 100 })];
    const deltas = diffConnections(prev, cur);
    expect(deltas).toHaveLength(1);
    expect(deltas[0]).toMatchObject({ id: "a", down: 500, up: 100 });
  });

  it("computes deltas across polls", () => {
    const prev = toConnectionMap([conn("a", { download: 500, upload: 100 })]);
    const cur = [conn("a", { download: 1200, upload: 350 })];
    const deltas = diffConnections(prev, cur);
    expect(deltas[0]).toMatchObject({ id: "a", down: 700, up: 250 });
  });

  it("clamps to current value on a counter reset", () => {
    // current < previous => reset; new delta is the current cumulative value.
    const prev = toConnectionMap([conn("a", { download: 5000, upload: 999 })]);
    const cur = [conn("a", { download: 80, upload: 12 })];
    const deltas = diffConnections(prev, cur);
    expect(deltas[0]).toMatchObject({ id: "a", down: 80, up: 12 });
  });

  it("drops connections that disappeared from the current poll", () => {
    const prev = toConnectionMap([conn("gone", { download: 10, upload: 10 })]);
    const cur = [conn("b", { download: 5, upload: 5 })];
    const deltas = diffConnections(prev, cur);
    expect(deltas.map((d) => d.id)).toEqual(["b"]);
  });
});

describe("foldToBuckets", () => {
  const TS = 1_700_000_123_456; // arbitrary ms
  const TS_MIN = floorToMinute(TS);

  it("excludes core processes (double-count fix)", () => {
    const deltas = diffConnections(new Map(), [
      conn("real", {
        download: 1000,
        upload: 200,
        chains: ["proxy"],
        host: "example.com",
        processPath: "/Applications/Foo.app/Contents/MacOS/foo",
      }),
      conn("core", {
        download: 1000,
        upload: 200,
        chains: ["direct"],
        destinationIP: "9.9.9.9",
        processPath:
          "/Users/zhb/Library/Application Support/v2rayN/bin/xray/xray",
      }),
    ]);

    const buckets = foldToBuckets(deltas, TS, EXCLUDED);
    expect(buckets).toHaveLength(1);
    expect(buckets[0]).toMatchObject({
      tsMin: TS_MIN,
      app: "Foo",
      dest: "example.com",
      chain: "proxy",
      bytesDown: 1000,
      bytesUp: 200,
    });
  });

  it("falls back to destination IP when host (sniffing) is empty", () => {
    const deltas = diffConnections(new Map(), [
      conn("c", {
        download: 50,
        upload: 0,
        host: "",
        destinationIP: "203.0.113.7",
        processPath: "/Applications/Bar.app/Contents/MacOS/bar",
      }),
    ]);
    const buckets = foldToBuckets(deltas, TS, EXCLUDED);
    expect(buckets[0]?.dest).toBe("203.0.113.7");
  });

  it("splits buckets by chain", () => {
    const deltas = diffConnections(new Map(), [
      conn("p", {
        download: 10,
        upload: 1,
        chains: ["proxy"],
        host: "site.com",
        processPath: "/Applications/App.app/Contents/MacOS/app",
      }),
      conn("d", {
        download: 20,
        upload: 2,
        chains: ["direct"],
        host: "site.com",
        processPath: "/Applications/App.app/Contents/MacOS/app",
      }),
    ]);
    const buckets = foldToBuckets(deltas, TS, EXCLUDED);
    expect(buckets).toHaveLength(2);
    const proxy = buckets.find((b) => b.chain === "proxy");
    const direct = buckets.find((b) => b.chain === "direct");
    expect(proxy).toMatchObject({ bytesDown: 10, bytesUp: 1 });
    expect(direct).toMatchObject({ bytesDown: 20, bytesUp: 2 });
  });

  it("accumulates multiple connections into the same bucket key", () => {
    const deltas = diffConnections(new Map(), [
      conn("x1", {
        download: 100,
        upload: 10,
        host: "dup.com",
        processPath: "/Applications/App.app/Contents/MacOS/app",
      }),
      conn("x2", {
        download: 50,
        upload: 5,
        host: "dup.com",
        processPath: "/Applications/App.app/Contents/MacOS/app",
      }),
    ]);
    const buckets = foldToBuckets(deltas, TS, EXCLUDED);
    expect(buckets).toHaveLength(1);
    expect(buckets[0]).toMatchObject({ bytesDown: 150, bytesUp: 15 });
  });

  it("drops zero-byte deltas", () => {
    const deltas = diffConnections(new Map(), [
      conn("zero", {
        download: 0,
        upload: 0,
        host: "nothing.com",
        processPath: "/Applications/App.app/Contents/MacOS/app",
      }),
    ]);
    expect(foldToBuckets(deltas, TS, EXCLUDED)).toHaveLength(0);
  });
});

describe("helpers", () => {
  it("effectiveChain classifies direct vs proxy", () => {
    expect(effectiveChain(["direct"])).toBe("direct");
    expect(effectiveChain(["proxy", "direct"])).toBe("proxy");
    expect(effectiveChain([])).toBe("proxy");
  });

  it("destKey prefers host over IP, falls back to IP then unknown", () => {
    expect(destKey(conn("a", { host: "h.com", destinationIP: "1.1.1.1" }))).toBe(
      "h.com",
    );
    expect(destKey(conn("a", { host: "", destinationIP: "1.1.1.1" }))).toBe(
      "1.1.1.1",
    );
    expect(destKey(conn("a", { host: "", destinationIP: "" }))).toBe("unknown");
  });

  it("isDomain distinguishes domains from IP literals", () => {
    expect(isDomain("example.com")).toBe(true);
    expect(isDomain("1.2.3.4")).toBe(false);
    expect(isDomain("2606:4700::1111")).toBe(false);
    expect(isDomain("")).toBe(false);
  });
});
