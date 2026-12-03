// The one assertion every module uses. A module makes its own with the prefix
// its messages carry, so a failure names the module that stopped.

export class InvariantError extends Error {
  override name = "InvariantError";
}

export type Assert = (condition: boolean, message: string) => asserts condition;

export function assertionFor(prefix: string): Assert {
  return (condition, message) => {
    if (!condition) throw new InvariantError(`${prefix}${message}`);
  };
}
