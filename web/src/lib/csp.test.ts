import { describe, expect, it } from "vitest";
import { buildCsp, realtimeOrigin } from "./csp";

function directive(csp: string, name: string): string[] {
  const part = csp.split("; ").find((d) => d.startsWith(`${name} `));
  return part ? part.split(" ").slice(1) : [];
}

describe("buildCsp", () => {
  const prod = buildCsp({ realtimeUrl: "wss://rt.example.com/socket", dev: false });

  it("forbids plugins, framing, foreign forms and base URL changes", () => {
    expect(directive(prod, "object-src")).toEqual(["'none'"]);
    expect(directive(prod, "frame-ancestors")).toEqual(["'none'"]);
    expect(directive(prod, "form-action")).toEqual(["'self'"]);
    expect(directive(prod, "base-uri")).toEqual(["'self'"]);
    expect(directive(prod, "default-src")).toEqual(["'self'"]);
  });

  it("only lets the page talk to itself and the realtime origin", () => {
    expect(directive(prod, "connect-src")).toEqual(["'self'", "wss://rt.example.com"]);
  });

  it("never allows eval in production, only in dev for React's debugging", () => {
    expect(directive(prod, "script-src")).not.toContain("'unsafe-eval'");
    expect(directive(buildCsp({ realtimeUrl: undefined, dev: true }), "script-src")).toContain("'unsafe-eval'");
  });

  it("allows no script host other than this origin", () => {
    for (const value of directive(prod, "script-src")) {
      expect(value.startsWith("'")).toBe(true);
    }
  });
});

describe("realtimeOrigin", () => {
  it("keeps only the origin of ws and wss URLs", () => {
    expect(realtimeOrigin("ws://127.0.0.1:4473")).toBe("ws://127.0.0.1:4473");
    expect(realtimeOrigin("wss://rt.example.com/path?x=1")).toBe("wss://rt.example.com");
  });

  it("drops unusable or injected values instead of widening the policy", () => {
    expect(realtimeOrigin(undefined)).toBeNull();
    expect(realtimeOrigin("https://example.com")).toBeNull();
    expect(realtimeOrigin("javascript:alert(1)")).toBeNull();
    expect(realtimeOrigin("not a url; script-src *")).toBeNull();
    expect(realtimeOrigin("ws://user:pw@example.com")).toBeNull();
  });
});
