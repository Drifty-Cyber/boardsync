import { describe, expect, it } from "vitest";
import { stopPage } from "./page-error";

const digest = (status: number): string | undefined => {
  try {
    stopPage({ status, message: "x" }, "/boards/1?a=b");
  } catch (error) {
    return (error as { digest?: string }).digest;
  }
};

describe("stopPage", () => {
  it("sends people without a session to sign in, and back", () => {
    expect(digest(401)).toContain("/login?next=%2Fboards%2F1%3Fa%3Db");
  });

  it("hides what they may not see", () => {
    for (const status of [403, 404]) expect(digest(status)).toContain("404");
  });

  it("treats an outage as an error, not as signed out or not found", () => {
    for (const status of [429, 500, 503]) {
      expect(() => stopPage({ status, message: "x" }, "/")).toThrow(`status ${status}`);
      expect(digest(status)).toBeUndefined();
    }
  });
});
