import { describe, expect, it } from "vitest";
import { parseTusd, secs } from "./format";

describe("parseTusd", () => {
  it("parses whole and fractional amounts", () => {
    expect(parseTusd("10")).toBe(10_000_000n);
    expect(parseTusd("0.5")).toBe(500_000n);
    expect(parseTusd("1,250.25")).toBe(1_250_250_000n);
  });
  it("rejects empty, zero and junk", () => {
    for (const x of ["", ".", "0", "abc", "-1", "1e3"]) expect(parseTusd(x)).toBeUndefined();
  });
});

describe("secs", () => {
  it("reads naturally", () => {
    expect(secs(2.04)).toBe("2 s");
    expect(secs(2.16)).toBe("2.2 s");
    expect(secs(45)).toBe("45 s");
    expect(secs(130)).toBe("2.2 min");
    expect(secs(7200)).toBe("2 h");
  });
});
