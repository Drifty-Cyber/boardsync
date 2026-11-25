import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { sameOrigin } from "./proxy";

function req(headers: Record<string, string>): NextRequest {
  return new NextRequest("http://localhost:3473/boards/x/ticket", { method: "POST", headers });
}

describe("sameOrigin", () => {
  it("accepts requests whose Origin matches the Host the browser used", () => {
    expect(sameOrigin(req({ origin: "http://localhost:3473", host: "localhost:3473" }))).toBe(true);
    expect(sameOrigin(req({ origin: "http://127.0.0.1:3473", host: "127.0.0.1:3473" }))).toBe(true);
  });

  it("refuses cross-site, missing and malformed origins", () => {
    expect(sameOrigin(req({ origin: "https://evil.example", host: "localhost:3473" }))).toBe(false);
    expect(sameOrigin(req({ host: "localhost:3473" }))).toBe(false);
    expect(sameOrigin(req({ origin: "null", host: "localhost:3473" }))).toBe(false);
    expect(sameOrigin(req({ origin: "http://localhost:3473.evil.example", host: "localhost:3473" }))).toBe(false);
  });
});
