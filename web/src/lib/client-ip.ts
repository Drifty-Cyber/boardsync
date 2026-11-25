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
