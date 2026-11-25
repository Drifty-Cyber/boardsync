import { describe, expect, it } from "vitest";
import { clientIp, parseTrustedProxies } from "../src/client-ip.js";

describe("clientIp", () => {
  const none = parseTrustedProxies(undefined);
  const caddy = parseTrustedProxies("172.30.0.0/24, ::1");

  it("uses the socket peer and ignores X-Forwarded-For when no proxy is trusted", () => {
    expect(clientIp("198.51.100.7", "1.2.3.4", none)).toBe("198.51.100.7");
  });

  it("ignores X-Forwarded-For from a peer that is not a trusted proxy", () => {
    expect(clientIp("198.51.100.7", "1.2.3.4", caddy)).toBe("198.51.100.7");
  });

  it("takes the last entry from a trusted proxy, so a forged first entry cannot dodge the limit", () => {
    expect(clientIp("::ffff:172.30.0.5", "1.2.3.4, 203.0.113.9", caddy)).toBe("203.0.113.9");
    expect(clientIp("::1", ["10.0.0.1", "203.0.113.10"], caddy)).toBe("203.0.113.10");
  });

  it("falls back to the proxy address when the header is missing or not an IP", () => {
    expect(clientIp("172.30.0.5", undefined, caddy)).toBe("172.30.0.5");
    expect(clientIp("172.30.0.5", "garbage", caddy)).toBe("172.30.0.5");
  });

  it("refuses malformed TRUSTED_PROXIES at startup", () => {
    expect(() => parseTrustedProxies("not-an-ip")).toThrow();
    expect(() => parseTrustedProxies("10.0.0.0/40")).toThrow();
  });
});
