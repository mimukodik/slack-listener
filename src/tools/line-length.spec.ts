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

  it("counts a character outside printable ASCII as two columns", () => {
    expect(offences("é".repeat(50))).toEqual([]);
    expect(offences(`/${"é".repeat(50)}`)).toEqual([
      { line: 1, reason: "101 columns, at most 100" },
    ]);
    expect(offences(`// ${"漢".repeat(49)}`)).toEqual([
      { line: 1, reason: "101 columns, at most 100" },
    ]);
  });

  it("fails a line that holds a control character, however short", () => {
    const reason = "a control character, such as a raw tab; write its escape";
    expect(offences("const a = `x\ty`;")).toEqual([{ line: 1, reason }]);
    expect(offences("// x\u001B[31mred")).toEqual([{ line: 1, reason }]);
  });

  it("counts a byte order mark as two columns", () => {
    expect(offences(`\uFEFF${"x".repeat(98)}`)).toEqual([]);
    expect(offences(`\uFEFF${"x".repeat(99)}`)).toEqual([
      { line: 1, reason: "101 columns, at most 100" },
    ]);
  });

  it("passes a tab written as an escape", () => {
    expect(offences('const a = "x\\ty";')).toEqual([]);
  });
});
