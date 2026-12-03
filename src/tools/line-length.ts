// No line in src/**/*.ts is wider than 100 columns, test files included
// (PRINCIPLES.md, `line-length-limit`). The width is counted the same way
// everywhere: a printable ASCII character is one column and any other
// character is two, which is the widest a terminal draws one. A control
// character, a raw tab among them, has no width of its own, so a line that
// holds one fails too. Prints each offending file:line with the reason, and
// exits non-zero. Dependency-free, run by `bun run lint`.

export const lineLengthMax = 100;

export interface Offence {
  line: number;
  reason: string;
}

const isControl = (code: number): boolean =>
  code < 0x20 || (code >= 0x7f && code <= 0x9f);

/** A line's width: one column for printable ASCII, two for anything else. */
export function widthOf(line: string): number {
  let width = 0;
  for (const character of line) {
    const code = character.codePointAt(0) ?? 0;
    width += code >= 0x20 && code <= 0x7e ? 1 : 2;
  }
  return width;
}

/** Why a line breaks the limit, or null when it does not. */
export function offenceOf(line: string, max: number): string | null {
  for (const character of line)
    if (isControl(character.codePointAt(0) ?? 0))
      return "a control character, such as a raw tab; write its escape";
  const width = widthOf(line);
  return width > max ? `${width} columns, at most ${max}` : null;
}

/** The lines of `text` that break the limit, numbered from 1. */
export function offences(text: string, max: number = lineLengthMax): Offence[] {
  const found: Offence[] = [];
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const reason = offenceOf((lines[index] ?? "").replace(/\r$/, ""), max);
    if (reason !== null) found.push({ line: index + 1, reason });
  }
  return found;
}

// Bun's own text() drops a leading byte order mark; this keeps it, so it is
// counted like any other character.
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

async function main(): Promise<number> {
  let count = 0;
  for await (const file of new Bun.Glob("src/**/*.ts").scan({
    cwd: process.cwd(),
    dot: true,
  })) {
    for (const { line, reason } of offences(
      decoder.decode(await Bun.file(file).arrayBuffer()),
    )) {
      console.log(`${file}:${line}: ${reason}`);
      count += 1;
    }
  }
  if (count > 0)
    console.log(`${count} line(s) break the ${lineLengthMax}-column limit`);
  return count > 0 ? 1 : 0;
}

if (import.meta.main) {
  process.exit(await main());
}
