// The one assertion every module uses. A module makes its own with the prefix
// its messages carry, so a failure names the module that stopped, and with
// the error it throws: a plain Error unless the module names another.

export class InvariantError extends Error {
  override name = "InvariantError";
}

export type Assert = (condition: boolean, message: string) => asserts condition;

export type Failure = (message: string) => Error;

const plainError: Failure = (message) => new Error(message);

export function assertionFor(
  prefix: string,
  failure: Failure = plainError,
): Assert {
  return (condition, message) => {
    if (!condition) throw failure(`${prefix}${message}`);
  };
}
