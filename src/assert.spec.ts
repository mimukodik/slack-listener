import { describe, expect, it } from "bun:test";

import { type Assert, assertionFor, InvariantError } from "./assert.ts";

function maybeText(): string | undefined {
  return "x";
}

// What run throws, or undefined when it throws nothing.
function caught(run: () => void): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("assertionFor", () => {
  it("passes on a true condition", () => {
    const assert: Assert = assertionFor("unit: ");
    expect(() => assert(true, "never shown")).not.toThrow();
  });

  it("throws a plain Error with exactly the prefixed message on a false one", () => {
    const assert: Assert = assertionFor("unit: ");
    const thrown = caught(() => assert(false, "broken"));
    expect(thrown instanceof Error).toBe(true);
    expect(Object.getPrototypeOf(thrown)).toBe(Error.prototype);
    expect(thrown instanceof Error ? thrown.message : null).toBe(
      "unit: broken",
    );
  });

  it("throws the error the module names, when it names one", () => {
    const assert: Assert = assertionFor(
      "",
      (message) => new InvariantError(message),
    );
    const thrown = caught(() => assert(false, "broken"));
    expect(Object.getPrototypeOf(thrown)).toBe(InvariantError.prototype);
    expect(thrown instanceof Error ? thrown.message : null).toBe("broken");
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
