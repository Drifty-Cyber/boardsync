import { isIP } from "node:net";

/**
 * The browser's IP address as seen by the reverse proxy in front of this
 * server, for the API's per-IP rate limits.
 *
 * `X-Forwarded-For` is only believed when `trustProxy` is set (a proxy such as
 * Caddy is known to sit in front and overwrites or appends the header), and
 * then only its last entry, which that proxy wrote. Earlier entries come from
 * the client and can say anything. Without a trusted proxy this returns null
 * and the API falls back to this server's own address.
 */
export function clientIpFrom(forwardedFor: string | null, trustProxy: boolean): string | null {
  if (!trustProxy || !forwardedFor) return null;
  const last = forwardedFor.split(",").at(-1)?.trim() ?? "";
  return isIP(last) ? last : null;
}

/**
 * Headers that tell the API which browser a request is for.
 *
 * With WEB_PROXY_SECRET (32+ characters, hosted deployments where this server
 * calls the API from shared egress addresses), the address goes in a header
 * the API believes only next to the matching secret. Without it, plain
 * X-Forwarded-For, which the API believes only from TRUSTED_PROXIES.
 */
export function clientIpHeaders(ip: string | null, secret: string | undefined): Record<string, string> {
  if (!ip || !isIP(ip)) return {};
  if (secret && secret.length >= 32) {
    return { "X-Boardsync-Proxy-Secret": secret, "X-Boardsync-Client-Ip": ip };
  }
  return { "X-Forwarded-For": ip };
}
