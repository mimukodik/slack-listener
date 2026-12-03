import { describe, expect, it } from "bun:test";

import { type Assert, assertionFor, InvariantError } from "./assert.ts";

function maybeText(): string | undefined {
  return "x";
}

describe("assertionFor", () => {
  it("passes on a true condition", () => {
    const assert: Assert = assertionFor("unit: ");
    expect(() => assert(true, "never shown")).not.toThrow();
  });

  it("throws a plain Error with the prefixed message on a false one", () => {
    const assert: Assert = assertionFor("unit: ");
    expect(() => assert(false, "broken")).toThrow("unit: broken");
    expect(() => assert(false, "broken")).not.toThrow(InvariantError);
  });

  it("throws the error the module names, when it names one", () => {
    const assert: Assert = assertionFor(
      "",
      (message) => new InvariantError(message),
    );
    expect(() => assert(false, "broken")).toThrow(InvariantError);
    expect(() => assert(false, "broken")).toThrow("broken");
  });

  it("an empty prefix leaves the message as written", () => {
    const assert: Assert = assertionFor("");
    expect(() => assert(false, "broken")).toThrow("broken");
  });

  it("narrows the type after a passing call", () => {
    const assert: Assert = assertionFor("unit: ");
    // The declared return type hides the value, so only the assertion can
    // narrow it: without `asserts condition`, value.length does not compile.
    const value = maybeText();
    assert(value !== undefined, "defined");
    expect(value.length).toBe(1);
  });
});
