# Architecture

slack-listener is the reference implementation of how we build small, reliable services that coding agents mostly write. It is TypeScript on [Effect](https://effect.website), written to [Tiger Style](https://github.com/tigerbeetle/tigerbeetle/blob/main/docs/TIGER_STYLE.md), and tested by running the whole program in a simulated world, as FoundationDB and TigerBeetle do. This page walks through the layers, names the file that shows each one, and links the principle it rests on and the check that holds it. To build another service this way, start here.

Four documents divide the work:

- [RULES.md](RULES.md) says what the program must do;
- [PRINCIPLES.md](PRINCIPLES.md) says how it is built and whether the code holds each principle yet;
- [DECISIONS.md](DECISIONS.md) says when each choice was made, and why;
- this page says where each piece lives.

## The shape

```text
  real world: Slack (WebSocket, Web API), the session (stdio), the disk, the clock
        │                                   ┆ the simulator swaps only this layer:
        ▼                                   ┆ fake Slack, fake session, fake disk,
  Effect services                           ┆ a virtual clock, a seeded scheduler
  Clock · Random · Scheduler · HttpClient · Socket · Stdio · FileSystem
        │
        ▼
  shell (src/shell.ts): decode each input once → event → step → run its effects
        │                                                  ▲
        ▼                                                  │ results return as events
  core (src/core.ts): step(state, event, now) → { state, effects }   pure, no I/O
```

The core decides and the shell acts. Everything the program does is in the core, and everything it touches goes through the shell. The simulator replaces what lies under the shell and nothing else, so the program it tests is the one that runs in production.

## The layers

### 1. Rules first

[RULES.md](RULES.md) holds numbered rules in user terms: the listener's R1 to R22 and the task hub's T1 to T7. Safety rules say what must never happen, and progress rules say what must eventually happen. The owner approves every sentence. A rule is never edited to make a test pass, and an id is never reused. Each rule has one checker in the simulator ([src/sim/checker.ts](src/sim/checker.ts)).

Principle: `rules-are-the-source`.

### 2. A pure core

[src/core.ts](src/core.ts) is one function, `step(state, event, now)`. It returns the new state and a list of effects.

- **Inputs:** everything that happened outside arrives as an event. A frame arrived, a socket opened, a send failed, a timer fired.
- **Outputs:** everything the core wants done leaves as an effect. Acknowledge this envelope, deliver this message, save, retry later.
- **Data:** events and effects are tagged unions.
- **Limits:** they are constants (`defaultLimits`), and `step` asserts its invariants on every call, such as the queue never exceeding its limit and the generation never going backwards.

The core imports no I/O and reads no clock. Lint enforces the strictest bans on the core's files ([.oxlintrc.json](.oxlintrc.json), the `overrides` block). The task hub follows the same pattern: its transition table is [src/hub/task.ts](src/hub/task.ts), pure, with no clock, storage or service.

Principles: `decisions-are-pure`, `assert-the-invariants`, `limit-everything`.

### 3. Decode once, at the boundary

Every value from outside is decoded once, where it enters, into the type the program uses. That includes the state file read back after a restart. Effect Schema does the decoding:

- the state file in `readSaved`, and Socket Mode frames in `decodeFrame` ([src/shell.ts](src/shell.ts));
- Web API answers ([src/slack-api.ts](src/slack-api.ts));
- session lines and tool calls ([src/mcp.ts](src/mcp.ts)).

A decode failure names the field and what was expected, never the value, so message text and tokens cannot reach a log ([src/decode.ts](src/decode.ts)).

Principle: `decode-at-the-boundary`. Check: the tests for R19 to R22 in [src/shell.spec.ts](src/shell.spec.ts) feed each boundary malformed input, and the simulator sends malformed frames, answers and session lines.

### 4. The shell is an Effect program

[src/shell.ts](src/shell.ts) turns each input into an event, calls `step` and runs the effects in order. Each effect's result comes back as an event. The shell reaches the world only through Effect services, and lint bans `Date.now`, `Math.random`, timers, `fetch`, `WebSocket`, `node:fs` and `process` in it. Waiting, retrying and cleanup use Effect's own tools:

- `Schedule` for backoff;
- scoped fibers for the connection and the timers;
- typed errors (`StateFileError`, `SlackApiError`, `SinkError`) so that no failure passes unnamed.

Principles: `world-through-services`, `effect-does-the-waiting`, `failure-is-typed`, `commands-where-order-is-promised`.

### 5. One program, two worlds

[src/program.ts](src/program.ts) is the composition that both production and the simulators run. [src/main.ts](src/main.ts) is the process boundary. It is the only place that reads arguments, the configuration, the tokens and the lock file directly, and then it provides the Bun layers. The simulators provide their own layers under the same `runListener`.

Principle: `simulator-runs-the-program`.

### 6. Deterministic simulation

- **The runtime:** [src/sim/runtime.ts](src/sim/runtime.ts) is the simulation runtime. Effect asks it which fiber runs next (the Scheduler), how long to wait (the Clock) and for random numbers. Every answer comes from one seeded stream of choices, so a seed replays a run exactly, down to fiber order and the millisecond of each timer.
- **The tripwire:** [src/sim/host.ts](src/sim/host.ts) is the simulator's only contact with the real host. Its tripwire throws if the program uses a real timer.
- **The fake world:** [src/sim/world.ts](src/sim/world.ts) is the fake world under the real `fetch`, WebSocket, stdio and disk. It covers Slack, the session and the disk, and it injects duplicates, reordering, disconnects, crashes and malformed input. The fake is kept honest by recordings of real Slack ([src/sim/conformance](src/sim/conformance)): a surprise from Slack becomes a recorded fixture first and a change to the fake second.
- **The checks:** [src/sim/checker.ts](src/sim/checker.ts) checks the safety rules after every step and the progress rules at the end of a run. Two control builds, one that delivers nothing and one that delivers everything, must fail.
- **The exhaustive pass:** [src/sim/exhaustive.ts](src/sim/exhaustive.ts) runs every valid sequence of actions up to a depth, as the real program on the same fake world.

Run them with `bun run sim 2000 120` (2,000 seeds of 120 actions) and `bun run exhaustive 7`.

Principles: `one-seed-one-run`, `fakes-are-models`, `faults-are-first-class`, `check-every-step`.

**This requires a patch to Effect.** Under a seeded budget, the simulator reached three bugs in Effect itself. They are patched in [patches/effect@4.1.4.patch](patches/effect@4.1.4.patch) until upstream fixes them ([DECISIONS.md](DECISIONS.md), 2026-11-22).

### 7. Models for protocols that coordinate

Where several parties must agree, the rules are also written as a TLA+ model, and its paths are replayed through the real code:

- **The listener:** its models are in [spec/listener](spec/listener/README.md). TLC checks them locally in about 11 minutes. Each model has configurations with planted bugs, which must fail.
- **The task hub:** its model is in [spec/tasks](spec/tasks). Every path TLC finds is replayed through the hub's real actions, in CI ([src/hub/sim/replay.ts](src/hub/sim/replay.ts), `bun run sim:hub:replay`).

The hub also has a second, plain implementation of its rules, [src/hub/sim/model.ts](src/hub/sim/model.ts), that predicts every answer the store gives.

### 8. One action contract, every surface

[src/action/action.ts](src/action/action.ts) defines an operation once: its name, input and output schemas, typed errors, permission, whether it reads or writes, and its handler. The surfaces are generated from that one definition:

- REST ([src/action/http.ts](src/action/http.ts));
- MCP ([src/action/mcp.ts](src/action/mcp.ts));
- RPC ([src/action/rpc.ts](src/action/rpc.ts));
- UI atoms ([src/action/atoms.ts](src/action/atoms.ts)).

[src/action/agreement.ts](src/action/agreement.ts) runs one sequence of calls through every surface and checks that each gives the same answer and leaves the store in the same state. The task hub is the contract's first real user:

- [src/hub/actions.ts](src/hub/actions.ts) holds the actions.
- [src/hub/store.ts](src/hub/store.ts) is the store and the only writer of its tables. Each change is one write transaction.

Principle: `one-writer-per-invariant`.

## Building another service this way

Take the steps in this order. Each one runs and is checked before the next begins.

1. **Write the rules:** five to ten safety and progress rules in user terms. The owner approves them.
2. **Write the core:** events and effects as tagged unions, `step` as one pure function, limits as named constants, invariants asserted.
3. **Name the world:** list the services the program needs (clock, randomness, network, disk, stdio). Turn on the lint bans before writing the shell, so nothing reaches the world any other way.
4. **Decode at the boundary:** one Schema for each kind of input.
5. **Write the shell** with Effect's `Schedule`, bounded queues, scoped fibers and typed errors.
6. **Write the fake world** under the same services, with one checker per rule and a seed runner. Show each checker failing on a planted bug before trusting it.
7. **Add an exhaustive pass** over short runs.
8. **Model the protocol in TLA+** if parties coordinate, and replay its paths through the real code.
9. **Expose operations as actions** through the contract, not as handlers written separately for each surface.

## How close it is to Tiger Style

Measured on `main` at `3a36ac7` on 2026-11-25. The counts cover the 47 non-test source files under `src/`: 12,650 lines and 903 functions, counting every function and callback.

| Tiger Style                                                                                | Here                                                                                                                                                                                                                                  | Status                   |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| Simulation as the final line of defence: the program runs in a deterministic, seeded world | The whole program runs under seeded simulation and exhaustive enumeration. No clock, timer or random call outside the simulator                                                                                                       | holds                    |
| All errors handled                                                                         | Effect's typed errors and its lint rules. A few failures are deliberately tolerated, and [PRINCIPLES.md](PRINCIPLES.md) lists them under `failure-is-typed`                                                                           | holds                    |
| The compiler's strictest setting                                                           | `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, lint that fails on any warning, and no suppression comments anywhere                                                                                              | holds                    |
| Zero dependencies                                                                          | Three runtime dependencies, all Effect's own                                                                                                                                                                                          | close                    |
| Assertions: at least two per function, paired, positive and negative space, never compound | About 50 assertion calls in total, in six files, 40 of them in the simulator and the test harness. The core has seven, and some are compound (`a && b`). Each of the six files defines its own `assert`                               | far                      |
| Functions of at most 70 lines                                                              | 20 functions are longer. The longest is `runShell` in [src/shell.ts](src/shell.ts) at 410 lines                                                                                                                                       | far                      |
| A limit on everything: every loop, queue and wait bounded                                  | Three queues are unbounded, including the event queue that feeds the core. No outgoing request or session write has a deadline. Six `for (;;)` loops: the shell's frame loop, and five in the TLA+ value parser and the hub simulator | far                      |
| No recursion                                                                               | [PRINCIPLES.md](PRINCIPLES.md) lists seven recursive functions under `simple-control-flow`                                                                                                                                            | not met                  |
| Split compound conditions; state invariants positively                                     | 150 `if` conditions combine `&&` or `\|\|`, and 69 open with a negation                                                                                                                                                               | not yet a principle here |
| Lines of at most 100 columns                                                               | 61 lines are longer                                                                                                                                                                                                                   | not yet a principle here |
| Static allocation                                                                          | Not possible in a garbage-collected runtime. The nearest equivalent is to give every collection a capacity fixed at startup and to assert it                                                                                          | to be defined            |
| Explicitly sized types                                                                     | JavaScript numbers are doubles. The nearest equivalent is branded ids and asserting that integers stay safe integers                                                                                                                  | to be defined            |

The type system also has gaps that Tiger Style assumes away: 137 lines outside the tests cast types with `as`.

The work to close these gaps is the next stage, in this order:

1. ban the casts;
2. split the long functions;
3. raise assertion density;
4. prove the lint rules on planted bugs;
5. bound the event queue and give every request a deadline.

Each step updates the status column of [PRINCIPLES.md](PRINCIPLES.md) as it lands.

**How these were counted:**

- **Function lengths:** `oxlint` with `max-lines-per-function` set to 0, which reports every function and its length.
- **Everything else:** line-by-line pattern matches over the non-test files. These are approximate. For example, a multi-line `if` is counted only when its first line contains `&&` or `||`.

## What it does not show yet

- **Tracing:** no file under `src/` uses spans or a tracer. A trace that is the same for the same seed is still to be built.
- **The remaining faults:** fault settings, clock jumps, deadlines and crashes at every point.
- **Two simulator blind spots,** found by the swarm experiment: [two bugs no run reached](history/arch-poc/swarm/README.md#two-bugs-no-run-reached).
- **The hub as its own process,** coordinating with the listener.

[What we tried along the way, and what we dropped](experiments/README.md).
