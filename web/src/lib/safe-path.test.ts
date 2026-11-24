import { describe, expect, it } from "vitest";
import { positiveId, safeNextPath } from "./safe-path";

describe("safeNextPath", () => {
  it("keeps same-site paths", () => {
    expect(safeNextPath("/boards/abc")).toBe("/boards/abc");
  });

  it("rejects anything that could leave the site", () => {
    for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example", "javascript:alert(1)", "/a\nb", 42, null]) {
      expect(safeNextPath(bad)).toBe("/workspaces");
    }
  });
});

describe("positiveId", () => {
  it("accepts only plain positive integers", () => {
    expect(positiveId("12")).toBe(12);
    for (const bad of ["0", "-1", "1.5", "1e3", "../2", "", "99999999999999999"]) expect(positiveId(bad)).toBeNull();
  });
});
