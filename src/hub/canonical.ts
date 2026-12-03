// The canonical text of a request: the JSON of a value with the keys of every
// object in code unit order. A request's text is stored with its key and
// compared with the text of a later request under the same key, so the text
// of a value must never change. It is built with a work list, not by calling
// itself, so its work is bounded by the size of the value.
import { isKeyedObject } from "../guard.ts";

// JSON.stringify gives undefined for undefined, a function and a symbol.
const stringify: (value: unknown) => string | undefined = JSON.stringify;

// An array or object being written: the key it sits under in its parent, how
// far it has got and the parts so far.
type Frame =
  | {
      readonly kind: "array";
      readonly key: string;
      readonly source: readonly unknown[];
      readonly parts: string[];
      index: number;
    }
  | {
      readonly kind: "object";
      readonly key: string;
      readonly source: Record<string, unknown>;
      readonly keys: readonly string[];
      readonly parts: string[];
      index: number;
    };

function open(
  value: unknown,
  key: string,
  active: Set<object>,
): Frame | undefined {
  const frame: Frame | undefined = Array.isArray(value)
    ? { kind: "array", key, source: value, parts: [], index: 0 }
    : isKeyedObject(value)
      ? {
          kind: "object",
          key,
          source: value,
          keys: Object.keys(value).sort(),
          parts: [],
          index: 0,
        }
      : undefined;
  if (frame === undefined) return undefined;
  if (active.has(frame.source))
    throw new TypeError("canonical: a value refers to itself");
  active.add(frame.source);
  return frame;
}

// The next member of a frame, or undefined when it is written out.
function next(frame: Frame): { key: string; child: unknown } | undefined {
  const at = frame.index;
  if (frame.kind === "array") {
    if (at >= frame.source.length) return undefined;
    frame.index += 1;
    return { key: "", child: frame.source[at] };
  }
  const key = frame.keys[at];
  if (key === undefined) return undefined;
  frame.index += 1;
  return { key, child: frame.source[key] };
}

// A written member: an array leaves out what has no JSON text, an object
// writes the word undefined.
function part(frame: Frame, key: string, text: string | undefined): string {
  return frame.kind === "array"
    ? (text ?? "")
    : `${JSON.stringify(key)}:${String(text)}`;
}

function close(frame: Frame): string {
  return frame.kind === "array"
    ? `[${frame.parts.join(",")}]`
    : `{${frame.parts.join(",")}}`;
}

// The same JSON for the same value, whatever order its keys came in.
export function canonical(value: unknown): string {
  const active = new Set<object>();
  const top = open(value, "", active);
  if (top === undefined) return JSON.stringify(value);
  const stack = [top];
  let written = "";
  for (let frame = stack.at(-1); frame !== undefined; frame = stack.at(-1)) {
    const member = next(frame);
    if (member === undefined) {
      stack.pop();
      active.delete(frame.source);
      written = close(frame);
      const parent = stack.at(-1);
      if (parent !== undefined)
        parent.parts.push(part(parent, frame.key, written));
      continue;
    }
    const inner = open(member.child, member.key, active);
    if (inner !== undefined) stack.push(inner);
    else frame.parts.push(part(frame, member.key, stringify(member.child)));
  }
  return written;
}
