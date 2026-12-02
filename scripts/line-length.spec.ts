import { describe, expect, it } from "bun:test";

import { longLines } from "./line-length.ts";

describe("longLines", () => {
  it("passes a line of exactly 100 columns", () => {
    expect(longLines("x".repeat(100))).toEqual([]);
  });

  it("fails a line of 101 columns and names its number and length", () => {
    expect(longLines(`ok\n${"x".repeat(101)}\nok`)).toEqual([
      { line: 2, length: 101 },
    ]);
  });

  it("counts characters, not bytes", () => {
    expect(longLines("é".repeat(100))).toEqual([]);
  });
});
