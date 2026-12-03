import { describe, expect, it } from "bun:test";

import { parseState, parseValue } from "./tla-value.ts";

describe("parseValue", () => {
  const cases: [string, string, unknown][] = [
    ["a number", "-12", -12],
    ["a string", '"a b"', "a b"],
    ["the booleans", "<<TRUE, FALSE>>", [true, false]],
    ["a model value, kept as its name", "p1", "p1"],
    ["a sequence", "<<1, 2, <<3>>>>", [1, 2, [3]]],
    ["an empty sequence", "<<>>", []],
    ["a set, read as a list", "{1, 2}", [1, 2]],
    ["an empty set", "{}", []],
    ["a record", "[a |-> 1, b |-> <<2>>]", { a: 1, b: [2] }],
    ["a record in a record", "[a |-> [b |-> TRUE]]", { a: { b: true } }],
    ["a function", "k1 :> 1 @@ k2 :> 2", { k1: 1, k2: 2 }],
    [
      "a function with a record joined on",
      "a :> 1 @@ [b |-> 2]",
      { a: 1, b: 2 },
    ],
    ["a function inside brackets", "(a :> <<1>>)", { a: [1] }],
    ["brackets around one value", "((7))", 7],
    ["a sequence of records", "<<[n |-> 1], [n |-> 2]>>", [{ n: 1 }, { n: 2 }]],
  ];
  it.each(cases)("reads %s", (_name, text, value) => {
    expect(parseValue(text)).toEqual(value as never);
  });

  const refused: [string, string, string][] = [
    ["an unclosed sequence", "<<1, 2", "tla: expected >>, got undefined"],
    [
      "a record field without a value arrow",
      "[a 1]",
      "tla: expected |->, got 1",
    ],
    ["an unclosed record", "[a |-> 1", "tla: expected ], got undefined"],
    ["an unclosed bracket", "(1", "tla: expected ), got undefined"],
    ["a trailing token", "1 2", "tla: trailing tokens"],
    ["nothing", "", "tla: expected a token, got undefined"],
    ["a character it cannot read", "<<1, ?>>", "tla: cannot read at  ?>>"],
    [
      "a record as a function key",
      "<<1>> :> 2",
      "tla: a function's key must be a scalar",
    ],
  ];
  it.each(refused)("refuses %s", (_name, text, message) => {
    expect(() => parseValue(text)).toThrow(message);
  });

  it("reads 20000 levels of nesting without overflowing the stack", () => {
    const depth = 20000;
    let value = parseValue("<<".repeat(depth) + "1" + ">>".repeat(depth));
    let levels = 0;
    while (Array.isArray(value)) {
      levels += 1;
      value = value[0] ?? 0;
    }
    expect(levels).toBe(depth);
    expect(value).toBe(1);
  });
});

describe("parseState", () => {
  it("reads one variable per line", () => {
    expect(parseState("/\\ pend = <<1>>\n/\\ log = [n |-> 2]")).toEqual({
      pend: [1],
      log: { n: 2 },
    } as never);
  });
});
