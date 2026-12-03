// The JSON text of a value with the keys of every object in code unit order,
// so two values that differ only in the order their keys came in give the same
// text. The copy is made with a work list, not by calling itself, so its work
// is bounded by the size of the value; a value that refers to itself is
// refused instead of looping.

type Container = Record<string, unknown> | unknown[];

// An object or array being copied: what it holds, in the order the copy takes
// it, and how far the copy has got.
type Frame = {
  readonly source: object;
  readonly target: Container;
  readonly entries: readonly [string, unknown][];
  index: number;
};

function isContainer(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

function byKey([a]: [string, unknown], [b]: [string, unknown]): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function open(source: object, active: Set<object>): Frame {
  if (active.has(source))
    throw new TypeError("sorted JSON: a value refers to itself");
  active.add(source);
  if (Array.isArray(source)) {
    const entries: [string, unknown][] = [];
    for (const [index, item] of source.entries())
      entries.push([String(index), item]);
    return { source, target: [], entries, index: 0 };
  }
  return {
    source,
    target: {},
    entries: Object.entries(source).sort(byKey),
    index: 0,
  };
}

// An own, enumerable property, even when the key is __proto__.
function put(target: Container, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function sortedCopy(root: unknown): unknown {
  if (!isContainer(root)) return root;
  const active = new Set<object>();
  const top = open(root, active);
  const stack = [top];
  for (let frame = stack.at(-1); frame !== undefined; frame = stack.at(-1)) {
    const entry = frame.entries[frame.index];
    if (entry === undefined) {
      stack.pop();
      active.delete(frame.source);
      continue;
    }
    frame.index += 1;
    const [key, child] = entry;
    if (!isContainer(child)) {
      put(frame.target, key, child);
      continue;
    }
    const inner = open(child, active);
    put(frame.target, key, inner.target);
    stack.push(inner);
  }
  return top.target;
}

export function sortedJson(value: unknown): string {
  return JSON.stringify(sortedCopy(value));
}
