import { describe, expect, it } from "vitest";
import { ipBucket } from "./rate-limit";

describe("ipBucket", () => {
  it("keeps each IPv4 address on its own", () => {
    expect(ipBucket("203.0.113.9")).toBe("203.0.113.9");
    expect(ipBucket("203.0.113.10")).toBe("203.0.113.10");
  });

  it("counts an IPv4-mapped IPv6 address as its IPv4 address", () => {
    expect(ipBucket("::ffff:203.0.113.9")).toBe("203.0.113.9");
    expect(ipBucket("::FFFF:203.0.113.9")).toBe("203.0.113.9");
  });

  it("groups IPv6 addresses by their /64, however they are written", () => {
    const bucket = "2001:db8:0:0::/64";
    for (const ip of ["2001:db8::1", "2001:DB8::ffff:ffff", "2001:0db8:0000:0000:0000:0000:0000:0001", "2001:db8:0:0:abcd::", "2001:db8::"]) {
      expect(ipBucket(ip)).toBe(bucket);
    }
    expect(ipBucket("2001:db8:0:1::1")).toBe("2001:db8:0:1::/64");
    expect(ipBucket("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1:2::/64");
    expect(ipBucket("::1")).toBe("0:0:0:0::/64");
    expect(ipBucket("::")).toBe("0:0:0:0::/64");
    expect(ipBucket("fe80::1%eth0")).toBe("fe80:0:0:0::/64");
  });

  it("puts missing or malformed addresses in one shared bucket", () => {
    for (const ip of [null, "", "garbage", "999.1.1.1", "203.0.113.9, 203.0.113.10", "203.0.113.9:80", "2001:db8::g", "[::1]"]) {
      expect(ipBucket(ip)).toBe("unknown");
    }
  });
});
