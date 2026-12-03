// Exports replay paths from TLC's state graph of Tasks.tla at the replay
// bounds (b1-export.cfg), plus the planted bugs' counterexamples, as JSON
// lines for the hub simulator's replay mode (bun run sim:hub:replay).
//
// Usage: bun src/hub/sim/tla/export.ts <b1-export.dot> <out.jsonl> [bug logs...]
// Run TLC first: spec/tasks/regenerate.sh does both.
//
// Selection (DECISIONS.md, B1c):
// - every Begin from a state at rest, grouped into a class by what the code
//   can tell apart: the input, its outcome (ok, a refusal's code, a repeated
//   or reused key), the task's state, whether the caller is its creator, its
//   holder or the principal it waits on, the lease left, the key's memo
//   (none, the same input, another), and whether the log is full;
// - one shortest path to a Begin of each class; an ok Begin gives three
//   paths: committed and answered, committed with the answer lost, and
//   crashed before the commit;
// - one shortest path to a Tick of each (state, lease left) class;
// - a path that is a prefix of a longer path is dropped: the longer one
//   checks each of its steps.
// - each planted bug's counterexample, with the first step whose model
//   transitions are not in the correct graph as the step it must fail at.
import { createReadStream, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

import { type Alpha, type AlphaMemo, compactOf } from "../alpha.ts";
import { parseState, parseValue, type Value } from "./tla-value.ts";

type Rec = { readonly [key: string]: Value };
const isSeq = (value: Value | undefined): value is readonly Value[] =>
  Array.isArray(value);
const rec = (value: Value | undefined): Rec =>
  typeof value === "object" && !isSeq(value) ? value : {};
const seq = (value: Value | undefined): readonly Value[] =>
  isSeq(value) ? value : [];
// A scalar's text: model values, strings, numbers and booleans.
const str = (value: Value | undefined): string =>
  typeof value === "object" ? JSON.stringify(value) : String(value);

type Inp = { op: string; t: number; arg: string };
type Info = {
  readonly view: string;
  readonly atRest: boolean;
  readonly pendOk: boolean;
  readonly logLen: number;
  readonly hasFull: boolean;
  readonly task: Rec;
  readonly memo: Rec;
};

const unescape = (text: string): string =>
  text.replace(/\\(.)/gu, (_m, c: string) => (c === "n" ? "\n" : c));

// A number the model holds in a field that is always a Nat.
const count = (value: Value | undefined): number => {
  if (typeof value !== "number")
    throw new Error(`tla export: expected a number, found ${str(value)}`);
  return value;
};

const alphaOf = (state: Record<string, Value>) => compactOf(rawAlpha(state));

function rawAlpha(state: Record<string, Value>): Alpha {
  const task = rec(seq(state["task"])[0]);
  const log = seq(state["log"]).map((each) => {
    const e = rec(each);
    return {
      t: count(e["t"]),
      kind: str(e["kind"]),
      actor: str(e["actor"]),
      key: str(e["key"]),
      arg: str(e["arg"]),
      to: str(e["to"]),
    };
  });
  const memo: Record<string, AlphaMemo> = {};
  for (const [p, keys] of Object.entries(rec(state["memo"])))
    for (const [k, entry] of Object.entries(rec(keys))) {
      if (entry === "Nil") continue;
      const inp = rec(rec(entry)["inp"]);
      const ans = rec(rec(entry)["ans"]);
      memo[`${p} ${k}`] = {
        inp: { op: str(inp["op"]), t: count(inp["t"]), arg: str(inp["arg"]) },
        ans: { code: str(ans["code"]), t: count(ans["t"]) },
      };
    }
  return {
    task: {
      st: str(task["st"]),
      creator: str(task["creator"]),
      holder: str(task["holder"]),
      left: count(task["left"]),
      waitOn: str(task["waitOn"]),
    },
    log,
    memo,
  };
}

const sortKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value === "object" && value !== null)
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, inner]) => [key, sortKeys(inner)]),
    );
  return value;
};
const canon = (value: unknown): string => JSON.stringify(sortKeys(value));

function infoOf(state: Record<string, Value>): Info {
  const pend = state["pend"];
  const memo = rec(state["memo"]);
  const view = canon([
    state["task"],
    state["log"],
    state["memo"],
    state["pend"],
    state["out"],
    state["order"],
  ]);
  let hasFull = false;
  for (const keys of Object.values(memo))
    for (const entry of Object.values(rec(keys)))
      if (str(rec(rec(entry)["ans"])["code"]) === "full") hasFull = true;
  return {
    view,
    atRest: pend === "Nil" && state["out"] === "Nil",
    pendOk: pend !== "Nil",
    logLen: seq(state["log"]).length,
    hasFull,
    task: rec(seq(state["task"])[0]),
    memo,
  };
}

function beginOf(label: string): { p: string; k: string; inp: Inp } | null {
  const match = /^Begin\((\w+),(\w+),(.*)\)$/su.exec(label);
  if (match === null) return null;
  const inp = rec(parseValue(match[3] ?? ""));
  return {
    p: match[1] ?? "",
    k: match[2] ?? "",
    inp: { op: str(inp["op"]), t: Number(inp["t"]), arg: str(inp["arg"]) },
  };
}

const relation = (who: string, actor: string): string =>
  who === "NoP" ? "none" : who === actor ? "self" : "other";

// The answer a Begin gives, from the states around it.
function answerOf(
  src: Info,
  dst: Info,
  p: string,
  k: string,
  inp: Inp,
): string {
  const prior = rec(src.memo[p])[k];
  if (prior !== undefined && prior !== "Nil") {
    const stored = rec(prior);
    return canon(stored["inp"]) === canon(inp)
      ? str(rec(stored["ans"])["code"])
      : "conflict";
  }
  if (dst.pendOk) return "ok";
  return str(rec(rec(rec(dst.memo[p])[k])["ans"])["code"]);
}

function classOf(src: Info, dst: Info, label: string): string | null {
  const begin = beginOf(label);
  if (begin === null) return null;
  const { p, k, inp } = begin;
  const task = src.task;
  const prior = rec(src.memo[p])[k];
  const memoRel =
    prior === undefined || prior === "Nil"
      ? "none"
      : canon(rec(prior)["inp"]) === canon(inp)
        ? "same"
        : "other";
  const argKind =
    inp.op === "request"
      ? relation(inp.arg, p)
      : inp.op === "answer"
        ? inp.arg === "o3"
          ? "bad"
          : "offered"
        : "-";
  return [
    inp.op,
    argKind,
    answerOf(src, dst, p, k, inp),
    str(task["st"]),
    relation(str(task["creator"]), p),
    relation(str(task["holder"]), p),
    str(task["left"]),
    relation(str(task["waitOn"]), p),
    memoRel,
    src.logLen >= 4 ? "full" : "room",
  ].join(" ");
}

type Step = Record<string, unknown>;

type Walk = {
  readonly steps: Step[];
  readonly ends: number[];
  before: Record<string, Value>;
  i: number;
};

type Move = { label: string; state: Record<string, Value> };

type Halt = { unreplayable: string | null };

// The steps for a begin move: a call that fails at once, or a transaction that
// replies, crashes or loses its reply. Undefined means the walk goes on.
function beginSteps(
  walk: Walk,
  moves: readonly Move[],
  move: Move,
  begin: { p: string; k: string; inp: Inp },
): Halt | undefined {
  const { steps, ends } = walk;
  const i = walk.i;
  const src = infoOf(walk.before);
  const dst = infoOf(move.state);
  const base = { p: begin.p, k: begin.k, inp: begin.inp };
  if (!dst.pendOk) {
    steps.push({
      do: "call",
      ...base,
      ans: answerOf(src, dst, begin.p, begin.k, begin.inp),
      expect: alphaOf(move.state),
    });
    ends.push(i);
    walk.before = move.state;
    walk.i += 1;
    return undefined;
  }
  const next = moves[i + 1];
  if (next === undefined) return { unreplayable: null };
  if (next.label === "Crash") {
    steps.push({ do: "crash", ...base, expect: alphaOf(next.state) });
    ends.push(i + 1);
    walk.before = next.state;
    walk.i += 2;
    return undefined;
  }
  if (next.label !== "Commit")
    return { unreplayable: `${next.label} inside an open transaction` };
  const after = moves[i + 2];
  if (after === undefined || after.label === "Reply") {
    const last = after ?? next;
    steps.push({
      do: "call",
      ...base,
      ans: "ok",
      expect: alphaOf(last.state),
    });
    ends.push(after === undefined ? i + 1 : i + 2);
    walk.before = last.state;
    walk.i += after === undefined ? 2 : 3;
    return undefined;
  }
  if (after.label === "LoseReply") {
    steps.push({ do: "lose", ...base, expect: alphaOf(after.state) });
    ends.push(i + 2);
    walk.before = after.state;
    walk.i += 3;
    return undefined;
  }
  return { unreplayable: `${after.label} between a commit and its reply` };
}

// The step for a move outside a transaction. Undefined means the walk goes on.
function restSteps(walk: Walk, move: Move): Halt | undefined {
  const { steps } = walk;
  if (move.label === "Tick") {
    steps.push({ do: "tick", expect: alphaOf(move.state) });
  } else if (move.label === "ReadEvent") {
    const read = seq(move.state["readLog"]);
    const event = rec(read[read.length - 1]);
    steps.push({
      do: "read",
      after: read.length - 1,
      event: {
        kind: event["kind"],
        actor: event["actor"],
        key: event["key"],
        arg: event["arg"],
        to: event["to"],
      },
      expect: alphaOf(move.state),
    });
  } else return { unreplayable: `${move.label} at rest` };
  walk.ends.push(walk.i);
  walk.before = move.state;
  walk.i += 1;
  return undefined;
}

// Model steps (labels and the states after them) as code steps.
function codeSteps(
  start: Record<string, Value>,
  moves: readonly { label: string; state: Record<string, Value> }[],
): { steps: Step[]; ends: number[]; unreplayable: string | null } {
  const walk: Walk = { steps: [], ends: [], before: start, i: 0 };
  while (walk.i < moves.length) {
    const move = moves[walk.i];
    if (move === undefined) break;
    const begin = beginOf(move.label);
    const halt =
      begin !== null
        ? beginSteps(walk, moves, move, begin)
        : restSteps(walk, move);
    if (halt !== undefined)
      return { steps: walk.steps, ends: walk.ends, ...halt };
  }
  return { steps: walk.steps, ends: walk.ends, unreplayable: null };
}

// The model's state graph as read from the dot file.
type Graph = {
  readonly raw: string[];
  readonly infos: Info[];
  readonly labels: string[];
  readonly from: number[];
  readonly via: number[];
  readonly dstOf: Int32Array;
  readonly init: number;
};

async function readGraph(dotFile: string): Promise<Graph> {
  const ids = new Map<string, number>();
  const raw: string[] = [];
  const infos: Info[] = [];
  const labels: string[] = [];
  const labelIds = new Map<string, number>();
  const from: number[] = [];
  const to: string[] = [];
  const via: number[] = [];
  let init = -1;
  const node = /^(-?\d+) \[label="((?:[^"\\]|\\.)*)"/u;
  const edge = /^(-?\d+) -> (-?\d+) \[label="((?:[^"\\]|\\.)*)"/u;
  const lines = createInterface({
    input: createReadStream(dotFile),
    crlfDelay: Infinity,
  });
  for await (const line of lines) {
    const e = edge.exec(line);
    if (e !== null) {
      const label = unescape(e[3] ?? "");
      let id = labelIds.get(label);
      if (id === undefined) {
        id = labels.length;
        labels.push(label);
        labelIds.set(label, id);
      }
      from.push(ids.get(e[1] ?? "") ?? -1);
      to.push(e[2] ?? "");
      via.push(id);
      continue;
    }
    const n = node.exec(line);
    if (n === null) continue;
    const text = unescape(n[2] ?? "");
    const index = raw.length;
    ids.set(n[1] ?? "", index);
    raw.push(text);
    infos.push(infoOf(parseState(text)));
    if (init < 0) init = index;
  }
  // Edges name their target by fingerprint; some targets come later.
  const dstOf = new Int32Array(to.length);
  for (let j = 0; j < to.length; j += 1) dstOf[j] = ids.get(to[j] ?? "") ?? -1;
  return { raw, infos, labels, from, via, dstOf, init };
}

// Out-edges per state, and the BFS tree from the initial state.
type Search = {
  readonly out: number[][];
  readonly parent: Int32Array;
  readonly depth: Int32Array;
};

// BFS from the initial state, skipping reads and states whose memo holds the
// model's "full" (the code has no task bound).
function search(g: Graph): Search {
  const { raw, infos, labels, from, via, dstOf, init } = g;
  const out: number[][] = raw.map(() => []);
  for (let j = 0; j < from.length; j += 1) {
    const src = from[j] ?? -1;
    if (src >= 0) out[src]?.push(j);
  }
  const parent = new Int32Array(raw.length).fill(-2);
  parent[init] = -1;
  const depth = new Int32Array(raw.length).fill(-1);
  depth[init] = 0;
  const queue = [init];
  for (let q = 0; q < queue.length; q += 1) {
    const s = queue[q] ?? 0;
    for (const j of out[s] ?? []) {
      const d = dstOf[j] ?? -1;
      if (d < 0 || parent[d] !== -2) continue;
      if (labels[via[j] ?? 0] === "ReadEvent" || infos[d]?.hasFull === true)
        continue;
      parent[d] = j;
      depth[d] = (depth[s] ?? 0) + 1;
      queue.push(d);
    }
  }
  return { out, parent, depth };
}

function pathTo(g: Graph, found: Search, s: number): number[] {
  const edges: number[] = [];
  let at = s;
  while ((found.parent[at] ?? -1) >= 0) {
    const j = found.parent[at] ?? 0;
    edges.unshift(j);
    at = g.from[j] ?? 0;
  }
  return edges;
}

// The classes and their shortest examples.
function chooseClasses(g: Graph, found: Search): Map<string, number> {
  const { infos, labels, from, via, dstOf } = g;
  const { depth } = found;
  const chosen = new Map<string, number>();
  for (let j = 0; j < from.length; j += 1) {
    const s = from[j] ?? -1;
    const d = dstOf[j] ?? -1;
    if (s < 0 || d < 0 || (depth[s] ?? -1) < 0) continue;
    const src = infos[s];
    const dst = infos[d];
    if (src === undefined || dst === undefined || !src.atRest || dst.hasFull)
      continue;
    const label = labels[via[j] ?? 0] ?? "";
    let key: string | null = null;
    if (label === "Tick")
      key = `tick ${str(src.task["st"])} ${str(src.task["left"])}`;
    else key = classOf(src, dst, label);
    if (key === null || key.split(" ")[2] === "full") continue;
    const best = chosen.get(key);
    if (best === undefined || (depth[s] ?? 0) < (depth[from[best] ?? 0] ?? 0))
      chosen.set(key, j);
  }
  return chosen;
}

// From an open transaction: Commit then finish, or Crash.
function continuation(
  g: Graph,
  found: Search,
  d: number,
  finish: string,
): number[] {
  const pick = (s: number, label: string): number | undefined =>
    (found.out[s] ?? []).find((j) => g.labels[g.via[j] ?? 0] === label);
  if (finish === "Crash") {
    const c = pick(d, "Crash");
    return c === undefined ? [] : [c];
  }
  const commit = pick(d, "Commit");
  if (commit === undefined) return [];
  const done = pick(g.dstOf[commit] ?? 0, finish);
  return done === undefined ? [commit] : [commit, done];
}

type ModelPath = { id: string; edges: number[] };

function classPaths(
  g: Graph,
  found: Search,
  chosen: Map<string, number>,
): ModelPath[] {
  const paths: ModelPath[] = [];
  for (const [key, j] of chosen) {
    const prefix = pathTo(g, found, g.from[j] ?? 0);
    const d = g.dstOf[j] ?? 0;
    if (g.infos[d]?.pendOk === true)
      for (const finish of ["Reply", "LoseReply", "Crash"])
        paths.push({
          id: `${key} / ${finish}`,
          edges: [...prefix, j, ...continuation(g, found, d, finish)],
        });
    else paths.push({ id: key, edges: [...prefix, j] });
  }
  return paths;
}

// Drop paths that are prefixes of longer ones. Sorts the given list.
function longestPaths(paths: ModelPath[]): ModelPath[] {
  paths.sort((a, b) => b.edges.length - a.edges.length);
  const kept: ModelPath[] = [];
  const seen = new Set<string>();
  for (const path of paths) {
    const signature = path.edges.join(",");
    if (seen.has(signature)) continue;
    kept.push(path);
    for (let n = 1; n <= path.edges.length; n += 1)
      seen.add(path.edges.slice(0, n).join(","));
  }
  return kept;
}

function stateOf(g: Graph, s: number): Record<string, Value> {
  return parseState(g.raw[s] ?? "");
}

function pathLines(g: Graph, kept: readonly ModelPath[]): string[] {
  const lines: string[] = [];
  const initial = stateOf(g, g.init);
  for (const path of kept) {
    const moves = path.edges.map((j) => ({
      label: g.labels[g.via[j] ?? 0] ?? "",
      state: stateOf(g, g.dstOf[j] ?? 0),
    }));
    const { steps, unreplayable } = codeSteps(initial, moves);
    if (unreplayable !== null)
      throw new Error(`export: ${path.id}: ${unreplayable}`);
    lines.push(JSON.stringify({ id: path.id, steps }));
  }
  return lines;
}

// The states of a TLC counterexample log.
function bugStates(textAll: string): Move[] {
  const blocks = textAll.split(/^State \d+: /mu).slice(1);
  return blocks.map((block) => {
    const header =
      /^<(.*?)(?: line \d+, col \d+ to line \d+, col \d+ of module \w+)?>\n/su.exec(
        block,
      );
    const body = block.slice(header?.[0].length ?? 0).split(/\n\n/u)[0] ?? "";
    return {
      label: (header?.[1] ?? "").replace(/\s+/gu, " "),
      state: parseState(body),
    };
  });
}

// The first model step that the correct graph does not have.
function firstWrongMove(
  g: Graph,
  found: Search,
  viewIndex: Map<string, number>,
  first: Move,
  moves: readonly Move[],
): number {
  let wrongMove = -1;
  let previous = infoOf(first.state);
  for (let m = 0; m < moves.length; m += 1) {
    const move = moves[m];
    if (move === undefined) break;
    const next = infoOf(move.state);
    const s = viewIndex.get(previous.view);
    const d = viewIndex.get(next.view);
    const label = move.label.replace(/ /gu, "").replace(/\|->/gu, " |-> ");
    const found2 =
      s !== undefined &&
      d !== undefined &&
      (found.out[s] ?? []).some(
        (j) =>
          g.dstOf[j] === d &&
          (g.labels[g.via[j] ?? 0] ?? "").replace(/\s+/gu, "") ===
            label.replace(/\s+/gu, ""),
      );
    if (!found2 && !(s !== undefined && d === s)) {
      wrongMove = m;
      break;
    }
    previous = next;
  }
  return wrongMove;
}

// The line for one planted bug's counterexample, or null for an empty log.
function bugLine(
  g: Graph,
  found: Search,
  viewIndex: Map<string, number>,
  file: string,
  textAll: string,
): string | null {
  const name = /b1-bug-(\w+)/u.exec(file)?.[1] ?? file;
  const rule = /Invariant (\w+) is violated/u.exec(textAll)?.[1] ?? "?";
  const states = bugStates(textAll);
  const first = states[0];
  if (first === undefined) return null;
  const moves = states.slice(1);
  const wrongMove = firstWrongMove(g, found, viewIndex, first, moves);
  const { steps, ends, unreplayable } = codeSteps(first.state, moves);
  const failAt = ends.findIndex((end) => end >= wrongMove);
  return JSON.stringify({
    id: `bug ${name}`,
    bug: name,
    rule,
    failAt:
      unreplayable === null ? (failAt < 0 ? steps.length - 1 : failAt) : null,
    unreplayable,
    steps,
  });
}

// The planted bugs' counterexamples.
async function bugLines(
  g: Graph,
  found: Search,
  bugLogs: readonly string[],
): Promise<string[]> {
  const lines: string[] = [];
  const viewIndex = new Map<string, number>();
  g.infos.forEach((info, index) => viewIndex.set(info.view, index));
  for (const file of bugLogs) {
    const { readFileSync } = await import("node:fs");
    const line = bugLine(g, found, viewIndex, file, readFileSync(file, "utf8"));
    if (line !== null) lines.push(line);
  }
  return lines;
}

async function main(): Promise<void> {
  const [dotFile, outFile, ...bugLogs] = process.argv.slice(2);
  if (dotFile === undefined || outFile === undefined) {
    process.stderr.write(
      "usage: bun src/hub/sim/tla/export.ts <dot> <out.jsonl> [bug logs...]\n",
    );
    process.exit(2);
  }
  const started = Date.now();
  const g = await readGraph(dotFile);
  process.stderr.write(
    `read ${g.raw.length} states, ${g.from.length} edges in ${Date.now() - started} ms\n`,
  );
  const found = search(g);
  const chosen = chooseClasses(g, found);
  const paths = classPaths(g, found, chosen);
  const kept = longestPaths(paths);
  const lines2 = pathLines(g, kept);
  lines2.push(...(await bugLines(g, found, bugLogs)));
  writeFileSync(outFile, `${lines2.join("\n")}\n`);
  process.stderr.write(
    `classes ${chosen.size}, paths ${kept.length} (of ${paths.length}), bugs ${bugLogs.length}, ` +
      `${Date.now() - started} ms\n`,
  );
}

await main();
