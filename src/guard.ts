// Small checks that tell the type checker what the code has proven, so no
// type assertion is needed. Each one tests the value it narrows.

// Whether value is an object with string keys: not null, not an array.
export function isKeyedObject(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// The code of an error from Node, such as "ENOENT", or undefined.
export function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error))
    return undefined;
  return typeof error.code === "string" ? error.code : undefined;
}

// The stderr a failed child process carried, or undefined.
export function errorStderr(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("stderr" in error))
    return undefined;
  return typeof error.stderr === "string" ? error.stderr : undefined;
}

// The _tag of a tagged error, or undefined.
export function errorTag(error: unknown): unknown {
  if (typeof error !== "object" || error === null || !("_tag" in error))
    return undefined;
  return error._tag;
}

// The number at key of object, for a record a worker or a file handed over.
export function numberAt(object: Record<string, unknown>, key: string): number {
  const value = object[key];
  if (typeof value !== "number") throw new Error(`${key} is not a number`);
  return value;
}
