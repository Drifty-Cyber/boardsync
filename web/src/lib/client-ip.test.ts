import { describe, expect, it } from "vitest";
import { clientIpFrom, trustsProxy } from "./client-ip";

describe("trustsProxy", () => {
  it("trusts a proxy only when told to, or on Vercel, which overwrites the header", () => {
    expect(trustsProxy({})).toBe(false);
    expect(trustsProxy({ TRUST_PROXY: "0" })).toBe(false);
    expect(trustsProxy({ TRUST_PROXY: "1" })).toBe(true);
    expect(trustsProxy({ VERCEL: "1" })).toBe(true);
  });
});

describe("clientIpFrom", () => {
  it("ignores X-Forwarded-For entirely unless a proxy is trusted", () => {
    expect(clientIpFrom("203.0.113.9", false)).toBeNull();
  });

  it("uses the entry the trusted proxy appended, not one the client forged", () => {
    // Client sent "X-Forwarded-For: 1.2.3.4"; Caddy appended the real address.
    expect(clientIpFrom("1.2.3.4, 203.0.113.9", true)).toBe("203.0.113.9");
    expect(clientIpFrom("2001:db8::1", true)).toBe("2001:db8::1");
  });

  it("rejects anything that is not an IP address", () => {
    expect(clientIpFrom("1.2.3.4, evil\r\nX-Injected: 1", true)).toBeNull();
    expect(clientIpFrom("", true)).toBeNull();
    expect(clientIpFrom(null, true)).toBeNull();
    expect(clientIpFrom("unknown", true)).toBeNull();
  });
});
