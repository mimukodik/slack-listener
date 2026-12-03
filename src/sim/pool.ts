// Runs independent simulator work on worker threads: subtrees of the
// exhaustive pass and ranges of seeds. Each task goes to the next idle
// worker, and the answers come back in task order, so a split run reports
// what a single thread would (BER-2207, BER-2216).
import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";

import { isKeyedObject } from "../guard.ts";
import type { ExhaustiveResult } from "./exhaustive.ts";

// More than 8 workers was slower on a 14-core Mac (BER-2207).
export const defaultWorkers = Math.min(availableParallelism(), 8);

export type Task =
  | { readonly kind: "subtree"; readonly root: string; readonly bound: number }
  | {
      readonly kind: "seeds";
      readonly first: number;
      readonly last: number;
      readonly actions: number;
    };

export type Answer<T extends Task> = T extends { readonly kind: "subtree" }
  ? ExhaustiveResult
  : readonly string[];

export type Reply =
  | { readonly index: number; readonly answer: Answer<Task> }
  | { readonly index: number; readonly error: string };

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

// The cells the pool's workers share: the next task to hand out, the
// answers so far and how many tasks have been answered.
type PoolRun<A> = {
  readonly tasks: readonly Task[];
  readonly answers: (A | undefined)[];
  next: number;
  received: number;
};

function give<A>(run: PoolRun<A>, worker: Worker): void {
  if (run.next < run.tasks.length) {
    worker.postMessage({ index: run.next, task: run.tasks[run.next] });
    run.next += 1;
  }
}

function onReply<A>(
  run: PoolRun<A>,
  worker: Worker,
  reply: unknown,
  decode: (answer: unknown) => A,
  settle: {
    readonly resolve: () => void;
    readonly reject: (error: Error) => void;
  },
): void {
  const { tasks, answers } = run;
  const { resolve, reject } = settle;
  if (!isKeyedObject(reply)) {
    reject(new Error("simulation worker: a reply that is not an object"));
    return;
  }
  if ("error" in reply) {
    reject(new Error(`simulation worker: ${String(reply["error"])}`));
    return;
  }
  const index = reply["index"];
  if (typeof index !== "number" || !(index in tasks)) {
    reject(new Error("simulation worker: a reply for no task"));
    return;
  }
  if (answers[index] !== undefined)
    reject(new Error(`simulation: task ${index} answered twice`));
  try {
    answers[index] = decode(reply["answer"]);
  } catch (error) {
    reject(
      new Error(`simulation worker: ${message(error)}`, {
        cause: error,
      }),
    );
    return;
  }
  run.received += 1;
  if (run.received === tasks.length) resolve();
  else give(run, worker);
}

// The answer to each task, in task order. A worker's reply is data from
// another thread: decode checks one answer and returns it as the type the
// caller expects, or throws, so nothing reaches the caller unchecked.
export async function runPool<A>(
  tasks: readonly Task[],
  workers: number,
  decode: (answer: unknown) => A,
): Promise<A[]> {
  // With no task no worker starts, and nothing would ever settle the wait.
  if (tasks.length === 0) return [];
  const run: PoolRun<A> = {
    tasks,
    answers: tasks.map(() => undefined),
    next: 0,
    received: 0,
  };
  const started: Worker[] = [];
  try {
    await new Promise<void>((resolve, reject) => {
      for (let i = 0; i < Math.min(workers, tasks.length); i += 1) {
        const worker = new Worker(new URL("./pool-worker.ts", import.meta.url));
        started.push(worker);
        worker.on("message", (reply: unknown) => {
          onReply(run, worker, reply, decode, { resolve, reject });
        });
        worker.on("error", reject);
        worker.on("exit", (code) => {
          if (run.received < tasks.length)
            reject(
              new Error(
                `simulation worker exited with ${code} before every task was answered`,
              ),
            );
        });
        give(run, worker);
      }
    });
  } finally {
    await Promise.all(started.map(async (worker) => worker.terminate()));
  }
  return run.answers.map((answer, index) => {
    if (answer === undefined)
      throw new Error(`simulation: task ${index} was not answered`);
    return answer;
  });
}
