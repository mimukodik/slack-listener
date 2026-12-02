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

  it("counts display columns, not bytes", () => {
    expect(longLines("é".repeat(100))).toEqual([]);
  });

  it("counts a wide character as two columns", () => {
    expect(longLines("漢".repeat(50))).toEqual([]);
    expect(longLines(`// ${"漢".repeat(49)}`)).toEqual([
      { line: 1, length: 101 },
    ]);
  });

  it("counts a tab as two columns", () => {
    expect(longLines(`\t${"x".repeat(98)}`)).toEqual([]);
    expect(longLines(`\t${"x".repeat(99)}`)).toEqual([
      { line: 1, length: 101 },
    ]);
  });
});
