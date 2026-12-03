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
  const answers: (A | undefined)[] = tasks.map(() => undefined);
  const started: Worker[] = [];
  let next = 0;
  let received = 0;
  try {
    await new Promise<void>((resolve, reject) => {
      const give = (worker: Worker): void => {
        if (next < tasks.length) {
          worker.postMessage({ index: next, task: tasks[next] });
          next += 1;
        }
      };
      for (let i = 0; i < Math.min(workers, tasks.length); i += 1) {
        const worker = new Worker(new URL("./pool-worker.ts", import.meta.url));
        started.push(worker);
        worker.on("message", (reply: unknown) => {
          if (!isKeyedObject(reply)) {
            reject(
              new Error("simulation worker: a reply that is not an object"),
            );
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
          received += 1;
          if (received === tasks.length) resolve();
          else give(worker);
        });
        worker.on("error", reject);
        worker.on("exit", (code) => {
          if (received < tasks.length)
            reject(
              new Error(
                `simulation worker exited with ${code} before every task was answered`,
              ),
            );
        });
        give(worker);
      }
    });
  } finally {
    await Promise.all(started.map(async (worker) => worker.terminate()));
  }
  return answers.map((answer, index) => {
    if (answer === undefined)
      throw new Error(`simulation: task ${index} was not answered`);
    return answer;
  });
}
