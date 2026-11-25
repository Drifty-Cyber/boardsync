import { BlockList, isIP } from "node:net";

/**
 * Proxies (exact addresses or CIDR ranges) allowed to report the client's
 * address in X-Forwarded-For. Empty means no proxy is trusted.
 */
export function parseTrustedProxies(value: string | undefined): BlockList {
  const list = new BlockList();
  for (const entry of (value ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const [address, bits] = entry.split("/");
    const family = isIP(address ?? "");
    if (!family) throw new Error(`TRUSTED_PROXIES entries must be IP addresses or CIDR ranges, got ${entry}`);
    const type = family === 4 ? "ipv4" : "ipv6";
    if (bits === undefined) {
      list.addAddress(address!, type);
    } else {
      const prefix = Number(bits);
      if (!Number.isInteger(prefix) || prefix < 0 || prefix > (family === 4 ? 32 : 128)) {
        throw new Error(`Invalid CIDR prefix in TRUSTED_PROXIES: ${entry}`);
      }
      list.addSubnet(address!, prefix, type);
    }
  }
  return list;
}

function normalise(address: string): string {
  // Dual-stack sockets report IPv4 peers as ::ffff:a.b.c.d.
  return address.startsWith("::ffff:") && isIP(address.slice(7)) === 4 ? address.slice(7) : address;
}

/**
 * The address per-IP limits apply to. The socket peer, unless that peer is a
 * trusted proxy, in which case the last X-Forwarded-For entry (the one the
 * proxy wrote; anything before it came from the client and is ignored).
 */
export function clientIp(peer: string | undefined, forwardedFor: string | string[] | undefined, trusted: BlockList): string {
  const remote = normalise(peer ?? "unknown");
  const family = isIP(remote);
  if (!family || !trusted.check(remote, family === 4 ? "ipv4" : "ipv6")) return remote;
  const header = Array.isArray(forwardedFor) ? forwardedFor.join(",") : (forwardedFor ?? "");
  const last = normalise(header.split(",").at(-1)?.trim() ?? "");
  return isIP(last) ? last : remote;
}
