import { describe, expect, it } from "bun:test";

import { offences } from "./line-length.ts";

describe("offences", () => {
  it("passes a line of exactly 100 columns", () => {
    expect(offences("x".repeat(100))).toEqual([]);
  });

  it("fails a line of 101 columns and names its number and width", () => {
    expect(offences(`ok\n${"x".repeat(101)}\nok`)).toEqual([
      { line: 2, reason: "101 columns, at most 100" },
    ]);
  });

  it("counts display columns, not bytes", () => {
    expect(offences("é".repeat(100))).toEqual([]);
  });

  it("counts a wide character as two columns", () => {
    expect(offences("漢".repeat(50))).toEqual([]);
    expect(offences(`// ${"漢".repeat(49)}`)).toEqual([
      { line: 1, reason: "101 columns, at most 100" },
    ]);
  });

  it("fails a line that holds a raw tab, however short", () => {
    expect(offences("const a = `x\ty`;")).toEqual([
      {
        line: 1,
        reason: "a raw tab, which has no fixed width; write \\t in a string",
      },
    ]);
  });

  it("passes a tab written as an escape", () => {
    expect(offences('const a = "x\\ty";')).toEqual([]);
  });
});
