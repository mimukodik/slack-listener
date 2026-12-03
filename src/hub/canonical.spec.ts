import { describe, expect, it } from "bun:test";

import { canonical } from "./canonical.ts";

// A request's canonical text is stored with its key and compared with the
// text of a later request under the same key, so each text here is fixed.
describe("canonical", () => {
  const cases: [string, unknown, string][] = [
    [
      "a create request, keys in order",
      { title: "t", labels: ["b", "a"], _tag: "create" },
      '{"_tag":"create","labels":["b","a"],"title":"t"}',
    ],
    [
      "a move request nests a command",
      {
        taskId: "T1",
        command: { result: "ok", _tag: "complete" },
        _tag: "move",
      },
      '{"_tag":"move","command":{"_tag":"complete","result":"ok"},"taskId":"T1"}',
    ],
    ["an array keeps its order", [3, 1, 2], "[3,1,2]"],
    [
      "keys sort by code unit, so 10 comes before 9",
      { "9": 1, "10": 2 },
      '{"10":2,"9":1}',
    ],
    ["capitals sort before small letters", { a: 1, B: 2 }, '{"B":2,"a":1}'],
    ["numbers as JSON writes them", [-0, 1e21, NaN, 1.5], "[0,1e+21,null,1.5]"],
    ["a string is quoted", "a\nb", '"a\\nb"'],
    ["empty containers", { a: {}, b: [] }, '{"a":{},"b":[]}'],
    ["null stays null", { a: null }, '{"a":null}'],
    [
      "a property that is undefined is written as the word undefined",
      { a: undefined },
      '{"a":undefined}',
    ],
    [
      "an undefined array member leaves its place empty",
      [undefined, 1],
      "[,1]",
    ],
  ];
  it.each(cases)("%s", (_name, value, text) => {
    expect(canonical(value)).toBe(text);
  });

  it("gives no text to undefined, as JSON does not", () => {
    expect(canonical(undefined)).toBeUndefined();
  });

  it("writes a deep value without overflowing the stack of the writer", () => {
    let deep: unknown = 0;
    for (let i = 0; i < 2000; i += 1) deep = { b: deep, a: [i] };
    expect(canonical(deep).startsWith('{"a":[1999],"b":{"a":[1998],')).toBe(
      true,
    );
  });

  it("refuses a value that refers to itself", () => {
    const loop: Record<string, unknown> = {};
    loop["self"] = [loop];
    expect(() => canonical(loop)).toThrow("refers to itself");
  });
});
