// A reader for the TLA+ values TLC prints: records, sequences, sets,
// functions written with :> and @@, strings, numbers, booleans and model
// values (kept as their names). Used by the local scripts in spec/tasks.
export type Value =
  | string
  | number
  | boolean
  | readonly Value[]
  | { readonly [key: string]: Value };

const token =
  /\s*(<<|>>|\|->|:>|@@|\[|\]|\(|\)|\{|\}|,|"(?:[^"\\]|\\.)*"|-?\d+|[A-Za-z_][A-Za-z0-9_]*)/y;

function tokenize(source: string): string[] {
  const tokens: string[] = [];
  token.lastIndex = 0;
  for (;;) {
    const at = token.lastIndex;
    const match = token.exec(source);
    if (match === null) {
      if (source.slice(at).trim() !== "")
        throw new Error(`tla: cannot read at ${source.slice(at, at + 40)}`);
      break;
    }
    tokens.push(match[1] ?? "");
  }
  return tokens;
}

// What the reader is in the middle of. A value that holds another is read
// with these frames on a stack of our own, not by calling the reader again, so
// the work is bounded by the length of the text and not by the stack.
type ExprFrame = {
  readonly kind: "expr";
  phase: "left" | "right";
  key: string;
  readonly pairs: [string, Value][];
  single: Value | undefined;
};
type RecordFrame = {
  readonly kind: "record";
  phase: "name" | "value";
  name: string;
  readonly fields: Record<string, Value>;
};
type ListFrame = {
  readonly kind: "list";
  phase: "start" | "item";
  readonly close: string;
  readonly items: Value[];
};
type ParenFrame = { readonly kind: "paren"; phase: "start" | "close" };
type Frame = ExprFrame | RecordFrame | ListFrame | ParenFrame;

// What a step gives: a frame to read next, or the value it has finished.
type Step = { readonly frame: Frame } | { readonly value: Value };

const newExpr = (): ExprFrame => ({
  kind: "expr",
  phase: "left",
  key: "",
  pairs: [],
  single: undefined,
});

// The value a finished frame handed up, which every waiting frame has.
function handed(value: Value | undefined): Value {
  if (value === undefined) throw new Error("tla: no value was read");
  return value;
}

class ValueReader {
  private i = 0;
  private readonly tokens: string[];

  constructor(tokens: string[]) {
    this.tokens = tokens;
  }

  done(): boolean {
    return this.i === this.tokens.length;
  }

  private peek(): string | undefined {
    return this.tokens[this.i];
  }

  private take(expected?: string): string {
    const next = this.tokens[this.i];
    if (next === undefined || (expected !== undefined && next !== expected))
      throw new Error(
        `tla: expected ${expected ?? "a token"}, got ${String(next)}`,
      );
    this.i += 1;
    return next;
  }

  // A scalar is read at once; a bracket opens the frame that reads its inside.
  private primary(): Step {
    const next = this.take();
    if (next === "[")
      return {
        frame: { kind: "record", phase: "name", name: "", fields: {} },
      };
    if (next === "<<")
      return {
        frame: { kind: "list", phase: "start", close: ">>", items: [] },
      };
    if (next === "{")
      return {
        frame: { kind: "list", phase: "start", close: "}", items: [] },
      };
    if (next === "(") return { frame: { kind: "paren", phase: "start" } };
    if (next.startsWith('"')) {
      const text: unknown = JSON.parse(next);
      if (typeof text !== "string") throw new Error(`not a string: ${next}`);
      return { value: text };
    }
    if (/^-?\d+$/u.test(next)) return { value: Number(next) };
    if (next === "TRUE") return { value: true };
    if (next === "FALSE") return { value: false };
    return { value: next };
  }

  // A function written k :> v @@ k :> v becomes an object keyed by k. Takes a
  // primary just read; gives the finished value, or undefined when the
  // expression goes on and wants another primary.
  private consume(frame: ExprFrame, left: Value): Value | undefined {
    if (frame.phase === "right") frame.pairs.push([frame.key, left]);
    else if (this.peek() === ":>") {
      this.take(":>");
      if (typeof left === "object")
        throw new Error("tla: a function's key must be a scalar");
      frame.key = String(left);
      frame.phase = "right";
      return undefined;
    } else if (frame.pairs.length === 0) frame.single = left;
    else if (typeof left === "object" && !Array.isArray(left))
      for (const [key, inner] of Object.entries(left))
        frame.pairs.push([key, inner]);
    if (this.peek() === "@@") {
      this.take("@@");
      frame.phase = "left";
      return undefined;
    }
    return frame.single !== undefined && frame.pairs.length === 0
      ? frame.single
      : Object.fromEntries(frame.pairs);
  }

  private stepExpr(frame: ExprFrame, returned: Value | undefined): Step {
    let primary = returned;
    for (;;) {
      if (primary === undefined) {
        const read = this.primary();
        if ("frame" in read) return read;
        primary = read.value;
      }
      const finished = this.consume(frame, primary);
      if (finished !== undefined) return { value: finished };
      primary = undefined;
    }
  }

  private stepRecord(frame: RecordFrame, returned: Value | undefined): Step {
    for (;;) {
      if (frame.phase === "name") {
        frame.name = this.take();
        this.take("|->");
        frame.phase = "value";
        return { frame: newExpr() };
      }
      frame.fields[frame.name] = handed(returned);
      if (this.peek() !== ",") {
        this.take("]");
        return { value: frame.fields };
      }
      this.take(",");
      frame.phase = "name";
    }
  }

  private stepList(frame: ListFrame, returned: Value | undefined): Step {
    if (frame.phase === "start") {
      if (this.peek() === frame.close) {
        this.take(frame.close);
        return { value: frame.items };
      }
      frame.phase = "item";
      return { frame: newExpr() };
    }
    frame.items.push(handed(returned));
    if (this.peek() === ",") {
      this.take(",");
      return { frame: newExpr() };
    }
    this.take(frame.close);
    return { value: frame.items };
  }

  private stepParen(frame: ParenFrame, returned: Value | undefined): Step {
    if (frame.phase === "start") {
      frame.phase = "close";
      return { frame: newExpr() };
    }
    this.take(")");
    return { value: handed(returned) };
  }

  private step(frame: Frame, returned: Value | undefined): Step {
    switch (frame.kind) {
      case "expr":
        return this.stepExpr(frame, returned);
      case "record":
        return this.stepRecord(frame, returned);
      case "list":
        return this.stepList(frame, returned);
      case "paren":
        return this.stepParen(frame, returned);
    }
  }

  expr(): Value {
    const stack: Frame[] = [newExpr()];
    let returned: Value | undefined;
    for (let frame = stack.at(-1); frame !== undefined; frame = stack.at(-1)) {
      const step = this.step(frame, returned);
      returned = undefined;
      if ("frame" in step) stack.push(step.frame);
      else {
        stack.pop();
        returned = step.value;
      }
    }
    return handed(returned);
  }
}

export function parseValue(source: string): Value {
  const reader = new ValueReader(tokenize(source));
  const value = reader.expr();
  if (!reader.done()) throw new Error("tla: trailing tokens");
  return value;
}

// A state as TLC prints it: "/\ name = value" per variable.
export function parseState(source: string): Record<string, Value> {
  const state: Record<string, Value> = {};
  const parts = source.split(/^\/\\ /mu).filter((part) => part.trim() !== "");
  for (const part of parts) {
    const at = part.indexOf(" = ");
    state[part.slice(0, at).trim()] = parseValue(part.slice(at + 3));
  }
  return state;
}
