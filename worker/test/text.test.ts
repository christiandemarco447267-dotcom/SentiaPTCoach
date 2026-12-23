import { describe, expect, it } from "vitest";
import { trimTrailingSlashes } from "../src/text";

describe("trimTrailingSlashes", () => {
  it("drops every trailing slash and nothing else", () => {
    expect(trimTrailingSlashes("https://sentiacoach.com/")).toBe("https://sentiacoach.com");
    expect(trimTrailingSlashes("https://sentiacoach.com///")).toBe("https://sentiacoach.com");
    expect(trimTrailingSlashes("/app/trade/")).toBe("/app/trade");
    expect(trimTrailingSlashes("/a//b")).toBe("/a//b");
    expect(trimTrailingSlashes("///")).toBe("");
    expect(trimTrailingSlashes("")).toBe("");
  });
  it("stays fast on long runs of slashes that aren't at the end", () => {
    const evil = "/".repeat(200_000) + "x";
    const t = Date.now();
    expect(trimTrailingSlashes(evil)).toBe(evil);
    expect(Date.now() - t).toBeLessThan(50);
  });
});
