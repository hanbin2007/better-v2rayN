import { describe, it, expect } from "vitest";
import {
  parseCsvLine,
  parseLsLog,
  parseLsLogLine,
  isLsHeaderLine,
  lsDateToMs,
} from "../src/lsLog.js";

const HEADER =
  "date,direction,uid,ipAddress,remoteHostname,protocol,port,connectCount,denyCount,byteCountIn,byteCountOut,connectingExecutable,parentAppExecutable";

describe("parseCsvLine", () => {
  it("splits plain comma-separated fields", () => {
    expect(parseCsvLine("a,b,c")).toEqual(["a", "b", "c"]);
  });

  it("keeps commas inside double-quoted fields", () => {
    // A quoted path containing a comma must stay one field.
    expect(parseCsvLine('1,"/Apps/Foo, Bar.app/x",2')).toEqual([
      "1",
      "/Apps/Foo, Bar.app/x",
      "2",
    ]);
  });

  it("handles the doubled-quote escape inside a quoted field", () => {
    expect(parseCsvLine('"a""b",c')).toEqual(['a"b', "c"]);
  });

  it("yields an empty trailing field", () => {
    expect(parseCsvLine("a,b,")).toEqual(["a", "b", ""]);
  });
});

describe("isLsHeaderLine", () => {
  it("detects the header", () => {
    expect(isLsHeaderLine(HEADER)).toBe(true);
  });
  it("does not flag a data row", () => {
    expect(isLsHeaderLine("2026-05-30T09:50:37Z,out,501,1.2.3.4,,6,443,0,0,1,2,/x,")).toBe(false);
  });
});

describe("parseLsLogLine", () => {
  it("parses a typical outbound row with a quoted executable path", () => {
    const row = parseLsLogLine(
      '2026-05-30T09:50:37Z,out,501,203.0.113.20,example.net,6,443,0,0,58,7,"/Users/zhb/.nvm/versions/node/v22.21.0/bin/node",',
    );
    expect(row).not.toBeNull();
    expect(row).toMatchObject({
      date: "2026-05-30T09:50:37Z",
      direction: "out",
      uid: 501,
      ipAddress: "203.0.113.20",
      remoteHostname: "example.net",
      protocol: 6,
      port: 443,
      byteCountIn: 58,
      byteCountOut: 7,
      connectingExecutable: "/Users/zhb/.nvm/versions/node/v22.21.0/bin/node",
      parentAppExecutable: "",
    });
  });

  it("parses an empty-hostname row (no reverse DNS / sniffed name)", () => {
    const row = parseLsLogLine(
      '2026-05-30T09:50:37Z,out,0,203.0.113.10,,6,443,0,0,335,884,"/x/sing_box/sing-box","/Applications/v2rayN.app/Contents/MacOS/v2rayN"',
    );
    expect(row?.remoteHostname).toBe("");
    expect(row?.ipAddress).toBe("203.0.113.10");
    expect(row?.parentAppExecutable).toBe(
      "/Applications/v2rayN.app/Contents/MacOS/v2rayN",
    );
  });

  it("parses an IPv6 literal address without treating ':' as a delimiter", () => {
    const row = parseLsLogLine(
      "2026-05-30T09:50:37Z,in,501,2606:4700:4700::1111,,6,443,0,0,10,20,/usr/bin/curl,",
    );
    expect(row?.ipAddress).toBe("2606:4700:4700::1111");
    expect(row?.direction).toBe("in");
    expect(row?.port).toBe(443);
  });

  it("returns null for the header and for blank lines", () => {
    expect(parseLsLogLine(HEADER)).toBeNull();
    expect(parseLsLogLine("")).toBeNull();
    expect(parseLsLogLine("   ")).toBeNull();
  });

  it("normalizes unknown direction to 'out'", () => {
    const row = parseLsLogLine("2026-05-30T09:50:37Z,??,501,1.2.3.4,,6,443,0,0,1,2,/x,");
    expect(row?.direction).toBe("out");
  });
});

describe("parseLsLog", () => {
  it("skips the header and parses the data rows (CRLF tolerant)", () => {
    const csv = [
      HEADER,
      "2026-05-30T09:50:37Z,out,501,1.2.3.4,a.com,6,443,0,0,1,2,/x,",
      "", // blank line dropped
      "2026-05-30T09:50:38Z,in,0,192.168.0.5,,6,22,0,0,3,4,/sbin/launchd,",
    ].join("\r\n");
    const rows = parseLsLog(csv);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.remoteHostname).toBe("a.com");
    expect(rows[1]?.direction).toBe("in");
  });
});

describe("lsDateToMs", () => {
  it("parses an ISO-8601 UTC date", () => {
    expect(lsDateToMs("2026-05-30T09:50:37Z")).toBe(Date.parse("2026-05-30T09:50:37Z"));
  });
  it("returns NaN for garbage", () => {
    expect(Number.isNaN(lsDateToMs("not-a-date"))).toBe(true);
  });
});
