import { describe, expect, it } from "vitest";
import { clientIpFrom, clientIpHeaders } from "./client-ip";

describe("clientIpHeaders", () => {
  const secret = "s".repeat(40);

  it("vouches for the browser with the shared secret when one is configured", () => {
    expect(clientIpHeaders("203.0.113.9", secret)).toEqual({
      "X-Boardsync-Proxy-Secret": secret,
      "X-Boardsync-Client-Ip": "203.0.113.9",
    });
  });

  it("falls back to X-Forwarded-For without a usable secret", () => {
    expect(clientIpHeaders("203.0.113.9", undefined)).toEqual({ "X-Forwarded-For": "203.0.113.9" });
    expect(clientIpHeaders("203.0.113.9", "too-short")).toEqual({ "X-Forwarded-For": "203.0.113.9" });
  });

  it("sends nothing, not even the secret, when the address is unknown or invalid", () => {
    expect(clientIpHeaders(null, secret)).toEqual({});
    expect(clientIpHeaders("evil\r\nX: 1", secret)).toEqual({});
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
