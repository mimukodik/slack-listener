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

  private list(close: string): Value[] {
    const items: Value[] = [];
    if (this.peek() === close) {
      this.take(close);
      return items;
    }
    for (;;) {
      items.push(this.expr());
      if (this.peek() === ",") this.take(",");
      else break;
    }
    this.take(close);
    return items;
  }

  private record(): Value {
    const fields: Record<string, Value> = {};
    for (;;) {
      const name = this.take();
      this.take("|->");
      fields[name] = this.expr();
      if (this.peek() === ",") this.take(",");
      else break;
    }
    this.take("]");
    return fields;
  }

  private primary(): Value {
    const next = this.take();
    if (next === "[") return this.record();
    if (next === "<<") return this.list(">>");
    if (next === "{") return this.list("}");
    if (next === "(") {
      const inner = this.expr();
      this.take(")");
      return inner;
    }
    if (next.startsWith('"')) {
      const text: unknown = JSON.parse(next);
      if (typeof text !== "string") throw new Error(`not a string: ${next}`);
      return text;
    }
    if (/^-?\d+$/u.test(next)) return Number(next);
    if (next === "TRUE") return true;
    if (next === "FALSE") return false;
    return next;
  }

  // A function written k :> v @@ k :> v becomes an object keyed by k.
  expr(): Value {
    const pairs: [string, Value][] = [];
    let single: Value | undefined;
    for (;;) {
      const left = this.primary();
      if (this.peek() === ":>") {
        this.take(":>");
        if (typeof left === "object")
          throw new Error("tla: a function's key must be a scalar");
        pairs.push([String(left), this.primary()]);
      } else if (pairs.length === 0) single = left;
      else if (typeof left === "object" && !Array.isArray(left))
        for (const [key, inner] of Object.entries(left))
          pairs.push([key, inner]);
      if (this.peek() === "@@") this.take("@@");
      else break;
    }
    return single !== undefined && pairs.length === 0
      ? single
      : Object.fromEntries(pairs);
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
