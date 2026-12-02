// No line in src/**/*.ts is wider than 100 display columns, test files
// included (PRINCIPLES.md, `line-length-limit`). A raw tab has no fixed width,
// so a line that holds one fails too. Prints each offending file:line with the
// reason, and exits non-zero. Dependency-free, run by `bun run lint`.

export const lineLengthMax = 100;

export interface Offence {
  line: number;
  reason: string;
}

/** Why a line breaks the limit, or null when it does not. */
export function offenceOf(line: string, max: number): string | null {
  if (line.includes("\t"))
    return "a raw tab, which has no fixed width; write \\t in a string";
  const width = Bun.stringWidth(line);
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

async function main(): Promise<number> {
  let count = 0;
  for await (const file of new Bun.Glob("src/**/*.ts").scan({
    cwd: process.cwd(),
    dot: true,
  })) {
    for (const { line, reason } of offences(await Bun.file(file).text())) {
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
