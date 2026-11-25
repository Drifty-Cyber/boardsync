/**
 * Content-Security-Policy for every page (ADR 0009).
 *
 * Nonces are not used: Cache Components prerenders static shells, which cannot
 * carry a per-request nonce, so Next's inline bootstrap scripts need
 * 'unsafe-inline'. Everything else is locked down: no plugins, no framing, no
 * foreign forms or base URLs, and network access only to this origin and the
 * configured realtime server.
 */
export function buildCsp({ realtimeUrl, dev }: { realtimeUrl: string | undefined; dev: boolean }): string {
  const connect = ["'self'"];
  const realtime = realtimeOrigin(realtimeUrl);
  if (realtime) connect.push(realtime);
  if (dev) connect.push("ws:"); // Next's hot reload socket.

  const directives: Array<[string, string[]]> = [
    ["default-src", ["'self'"]],
    ["script-src", ["'self'", "'unsafe-inline'", ...(dev ? ["'unsafe-eval'"] : [])]],
    // Inline style attributes carry presence colours and cursor positions.
    ["style-src", ["'self'", "'unsafe-inline'"]],
    ["img-src", ["'self'", "data:", "blob:"]],
    ["font-src", ["'self'"]],
    ["connect-src", connect],
    ["object-src", ["'none'"]],
    ["base-uri", ["'self'"]],
    ["form-action", ["'self'"]],
    ["frame-ancestors", ["'none'"]],
    ["worker-src", ["'self'", "blob:"]],
  ];
  return directives.map(([name, values]) => `${name} ${values.join(" ")}`).join("; ");
}

/** The ws:// or wss:// origin of the realtime server, or null when the setting is unusable. */
export function realtimeOrigin(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") return null;
    if (parsed.username || parsed.password) return null;
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return null;
  }
}
