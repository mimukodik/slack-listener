import { describe, expect, it } from "bun:test";

import { sortedJson } from "./sorted-json.ts";

describe("sortedJson", () => {
  const cases: [string, unknown, string][] = [
    ["keys of an object come out in order", { b: 1, a: 2 }, '{"a":2,"b":1}'],
    [
      "nested objects and objects in arrays are sorted too",
      { z: [{ y: 1, x: 2 }], a: { d: 1, c: 2 } },
      '{"a":{"c":2,"d":1},"z":[{"x":2,"y":1}]}',
    ],
    ["an array keeps its order", [3, 1, 2], "[3,1,2]"],
    ["capitals sort before small letters", { a: 1, B: 2 }, '{"B":2,"a":1}'],
    [
      "a key outside the first plane sorts by code unit",
      { "\u{1F600}": 1, "～": 2 },
      '{"😀":1,"～":2}',
    ],
    [
      "undefined is left out of an object and written null in an array",
      { a: undefined, b: [undefined, -0, 1e21, null] },
      '{"b":[null,0,1e+21,null]}',
    ],
    ["a scalar is its own text", "x", '"x"'],
    ["empty containers", { a: {}, b: [] }, '{"a":{},"b":[]}'],
  ];
  it.each(cases)("%s", (_name, value, text) => {
    expect(sortedJson(value)).toBe(text);
  });

  it("keeps a __proto__ key as a key", () => {
    expect(sortedJson(JSON.parse('{"b":1,"__proto__":{"y":1,"x":2}}'))).toBe(
      '{"__proto__":{"x":2,"y":1},"b":1}',
    );
  });

  it("copies a deep value without overflowing the stack of the copy", () => {
    let deep: unknown = { k: 1 };
    for (let i = 0; i < 2000; i += 1) deep = { b: deep, a: i };
    expect(sortedJson(deep).startsWith('{"a":1999,"b":{"a":1998,')).toBe(true);
  });

  it("refuses a value that refers to itself", () => {
    const loop: Record<string, unknown> = { a: 1 };
    loop["self"] = [loop];
    expect(() => sortedJson(loop)).toThrow("refers to itself");
  });

  it("accepts the same object twice when neither holds the other", () => {
    const shared = { b: 1, a: 2 };
    expect(sortedJson({ x: shared, y: [shared] })).toBe(
      '{"x":{"a":2,"b":1},"y":[{"a":2,"b":1}]}',
    );
  });
});
