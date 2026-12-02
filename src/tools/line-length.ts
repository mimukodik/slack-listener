// No line in src/**/*.ts is longer than 100 columns, test files included
// (PRINCIPLES.md, `line-length-limit`). Prints each offending file:line and
// its length, and exits non-zero. Dependency-free, run by `bun run lint`.

export const lineLengthMax = 100;

export interface LongLine {
  line: number;
  length: number;
}

/** A line's width in display columns: a wide character counts two, and so does a tab. */
export function columns(line: string): number {
  return Bun.stringWidth(line.replaceAll("\t", "  "));
}

/** The lines of `text` wider than `max` display columns. */
export function longLines(
  text: string,
  max: number = lineLengthMax,
): LongLine[] {
  const found: LongLine[] = [];
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const length = columns((lines[index] ?? "").replace(/\r$/, ""));
    if (length > max) {
      found.push({ line: index + 1, length });
    }
  }
  return found;
}

async function main(): Promise<number> {
  let offences = 0;
  for await (const file of new Bun.Glob("src/**/*.ts").scan({
    cwd: process.cwd(),
    dot: true,
  })) {
    for (const { line, length } of longLines(await Bun.file(file).text())) {
      console.log(
        `${file}:${line}: ${length} columns, at most ${lineLengthMax}`,
      );
      offences += 1;
    }
  }
  if (offences > 0) {
    console.log(`${offences} line(s) longer than ${lineLengthMax} columns`);
  }
  return offences > 0 ? 1 : 0;
}

if (import.meta.main) {
  process.exit(await main());
}
