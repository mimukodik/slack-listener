# Architecture

slack-listener is the reference implementation of how we build small, reliable services that coding agents mostly write. It is TypeScript on [Effect](https://effect.website), written under the influence of [Tiger Style](https://github.com/tigerbeetle/tigerbeetle/blob/main/docs/TIGER_STYLE.md), with the gaps measured below, and tested by running the program in a simulated world, as FoundationDB and TigerBeetle do. This page lists the layers in order, names the file that shows each one, and links the principle it rests on and the check that holds it. To build another service this way, start here.

Four documents divide the work:

- [RULES.md](RULES.md) says what the program must do;
- [PRINCIPLES.md](PRINCIPLES.md) says how it is built and whether the code holds each principle yet;
- [DECISIONS.md](DECISIONS.md) says when each choice was made, and why;
- this page says where each piece lives.

## The shape

```text
  real world: Slack (WebSocket, Web API), the session (stdio), the disk, the clock
        │                                   ┆ the simulator swaps this layer:
        ▼                                   ┆ a fake Slack under fetch and WebSocket,
  Effect services                           ┆ a fake session as Stdio, a fake disk
  Clock · Random · Scheduler · HttpClient   ┆ as FileSystem, a virtual clock and a
  Socket · Stdio · FileSystem               ┆ seeded scheduler
        │
        ▼
  shell (src/shell.ts)
    decode inputs the core decides on → event ┐
    run the step's effects in order ◄──┐      │
    outcomes the core decides on       │      │
      come back as events ─────────────┼──────┤
        │                              │      ▼
  core (src/core.ts)   step(state, event, now) → { state, effects }   pure, no I/O
```

The core decides and the shell acts. The simulator replaces what lies under the services and keeps the program above them.

## The layers

Each layer names where it lives, the principle it rests on in [PRINCIPLES.md](PRINCIPLES.md), and what checks it. The files are the description: this page only points at them.

### 1. Rules first

- **Where:** [RULES.md](RULES.md) holds numbered rules in user terms, the listener's R1 to R22 and the task hub's T1 to T7. A rule is never edited to make a test pass, and an id is never reused.
- **Principle:** `rules-are-the-source`.
- **Checks:** the simulator's checks on what the session and Slack observe ([src/sim/checker.ts](src/sim/checker.ts), [src/sim/world.ts](src/sim/world.ts)), tests that feed each boundary malformed input ([src/shell.spec.ts](src/shell.spec.ts)), and the hub's own model and simulator ([src/hub/sim](src/hub/sim)).

### 2. A pure core

- **Where:** `step(state, event, now)` in [src/core.ts](src/core.ts) returns the new state and a list of effects. Events and effects are tagged unions, and the limits are named constants (`defaultLimits`). The task hub's transition table is [src/hub/task.ts](src/hub/task.ts).
- **Principles:** `decisions-are-pure`, `assert-the-invariants`, `limit-everything`.
- **Checks:** lint's strictest bans apply to the core's files ([.oxlintrc.json](.oxlintrc.json), the `overrides` block), and the core has its own tests ([src/core.spec.ts](src/core.spec.ts)).

### 3. Decode at the boundary

- **Where:** Effect Schema decodes the state file and Socket Mode frames ([src/shell.ts](src/shell.ts)), Web API answers ([src/slack-api.ts](src/slack-api.ts)), and the session's JSON-RPC lines ([src/mcp.ts](src/mcp.ts)). [src/decode.ts](src/decode.ts) formats a decoding issue. The configuration file is still parsed and checked by hand ([src/config.ts](src/config.ts)).
- **Principle:** `decode-at-the-boundary`.
- **Checks:** the malformed-input tests in [src/shell.spec.ts](src/shell.spec.ts), and the malformed frames, answers and session lines that the sampled simulator sends.

### 4. The shell is an Effect program

- **Where:** [src/shell.ts](src/shell.ts). It uses Effect's `Schedule` for backoff, scoped fibers for the connection and the timers, and typed errors.
- **Principles:** `world-through-services`, `effect-does-the-waiting`, `failure-is-typed`, `commands-where-order-is-promised`.
- **Checks:** lint bans the direct forms it lists on the shell's files: `Date.now`, `Math.random`, timers, `fetch`, `WebSocket`, `node:fs` and `process`. It does not catch every route: `new Date()` and `globalThis.performance.now()` pass lint today.

### 5. One program, two worlds

- **Where:** `runListener` in [src/program.ts](src/program.ts) is the composition that production and the simulator both run. [src/main.ts](src/main.ts) and [src/config.ts](src/config.ts) are the process boundary. Process start-up and the `--check` and `--demo` modes stay outside the simulated program.
- **Principle:** `simulator-runs-the-program`.
- **Check:** the simulator starts `runListener` itself, under its own layers ([src/sim/world.ts](src/sim/world.ts)).

### 6. Deterministic simulation

- **Where:**
  - [src/sim/runtime.ts](src/sim/runtime.ts) is the simulation runtime: Effect's Scheduler and Clock, and the seed of Effect's Random.
  - [src/sim/world.ts](src/sim/world.ts) is the fake world: the session, the disk, and the fake Slack it builds from [src/sim/slack-fake.ts](src/sim/slack-fake.ts).
  - [src/sim/host.ts](src/sim/host.ts) holds the tripwire that throws on `setTimeout`, `setInterval` and `setImmediate` during a simulated run.
  - [src/sim/conformance](src/sim/conformance) holds recordings of real Slack that keep the fake honest, two kinds so far: a channel join and a thread reply.
  - [src/sim/exhaustive.ts](src/sim/exhaustive.ts) runs every valid sequence up to a depth, drawn from a fixed alphabet of eleven action kinds, with sampled faults off and a fixed tape of the simplest choices.
- **Principles:** `one-seed-one-run`, `fakes-are-models`, `faults-are-first-class`, `check-every-step`.
- **Checks:** `bun run sim 2000 120` (2,000 seeds of 120 actions) and `bun run exhaustive 7`. Two controls must fail, so we know the checks can fail: a simulator option that suppresses deliveries, and one that fabricates them.

Seeded runs of the action contract on this runtime led to three bugs in Effect 4.1.4 itself. They are fixed in [patches/effect@4.1.4.patch](patches/effect@4.1.4.patch), and [DECISIONS.md](DECISIONS.md) has the record under 2026-11-22.

### 7. Models for protocols that coordinate

- **Where:** the listener's TLA+ models are in [spec/listener](spec/listener/README.md), which lists the rules they cover and the ones they leave out. The task hub's model is in [spec/tasks](spec/tasks/README.md). An exporter picks representative paths from TLC's state graph of the hub model, and [src/hub/sim/replay.ts](src/hub/sim/replay.ts) replays them through the hub's real actions. A counterexample that cannot be replayed is reported as such, not run.
- **Principle:** `guardrails-are-proven`.
- **Checks:** TLC checks the listener's models locally, and each configuration with a planted bug must fail. CI replays the hub's chosen paths with `bun run sim:hub:replay`. The listener has no such replay of exported paths yet; one counterexample from its models is replayed through the core as a fixed test ([src/core.spec.ts](src/core.spec.ts)).

### 8. One action contract, every surface

- **Where:** [src/action/action.ts](src/action/action.ts) defines an operation once. REST ([src/action/http.ts](src/action/http.ts)), MCP ([src/action/mcp.ts](src/action/mcp.ts)), RPC ([src/action/rpc.ts](src/action/rpc.ts)) and UI atoms ([src/action/atoms.ts](src/action/atoms.ts)) are generated from that definition. The task hub is its first real user: [src/hub/actions.ts](src/hub/actions.ts) holds the actions, and [src/hub/store.ts](src/hub/store.ts) is the only writer of its tables.
- **Principle:** `one-writer-per-invariant`.
- **Check:** [src/action/agreement.ts](src/action/agreement.ts) runs one sequence of calls through every surface and checks that each gives the same answer and leaves the store in the same state. Agreement does not show that a change survives a crash whole: the hub's simulator checks that, by crashing the store at seeded times and at write points and checking what a restart finds ([src/hub/sim/simulator.ts](src/hub/sim/simulator.ts)).

## Where the code and the rules disagree today

Reviewing this page against the code turned up three places where the code does not do what [RULES.md](RULES.md) says. This is not a full audit. Each one waits for the owner to decide whether the code or the rule changes.

- **A log line shows an envelope id.** When an `events_api` envelope's payload does not decode, the shell's log line names the envelope id (`onFrame` in [src/shell.ts](src/shell.ts)). The rules on malformed input say such a log line shows no value from the input. The one input value they allow is the `ts` of a message that R21 skips, so the envelope id is not covered.
- **A frame whose head decodes and that has no envelope id is dropped with no decode log line,** unless it is a `hello` or a `disconnect`. That includes an `events_api` frame that has none (`decodeFrame` and `onFrame` in [src/shell.ts](src/shell.ts)). R20 says a frame whose envelope id is not a string is logged and dropped.
- **The lock file is written before the state file is read.** [src/main.ts](src/main.ts) takes the lock, and `runListener` reads the state file after it. R19 says a state file that does not decode stops the listener before it writes anything.

## Building another service this way

Take the steps in this order. Each one runs, and its check passes, before the next begins.

1. **Write the rules:** five to ten safety and progress rules in user terms, approved as RULES.md says. Check: that approval.
2. **Build the thinnest slice end to end:** a core that handles one event, a shell that runs its effects, and one entry point that both the production layers and a first fake layer call. Check: the slice runs in both worlds.
3. **Grow the core:** events and effects as tagged unions, `step` as one pure function, limits as named constants, invariants asserted. Check: unit tests, and lint's bans on the core's files.
4. **Name the world:** list the services the program needs (clock, randomness, network, disk, stdio). Turn on the lint bans before the shell grows. They stop the globals, properties and imports they list, not every route to the world. Check: a planted `Date.now()` fails lint, and the simulator's tripwire catches a real timer.
5. **Decode at the boundary:** one Schema for each kind of input. Check: malformed input of each kind, tested at each boundary.
6. **Grow the shell** with Effect's `Schedule`, bounded queues, scoped fibers and typed errors. Check: virtual-clock tests of every wait and retry.
7. **Grow the fake world:** one check per rule and a seed runner. Check: each check fails on a planted bug, and both controls fail.
8. **Add an exhaustive pass** over short runs. Check: it catches planted bugs that sampling misses.
9. **Model the protocol in TLA+** if parties coordinate. Check: TLC passes the correct model and fails each configuration with a planted bug. Then, where the model's state maps onto the code's, replay its paths through the real code. Check: each correct path passes, and each planted bug's counterexample fails where it should.
10. **Expose operations as actions** through the contract, not as handlers written separately for each surface. Make each change one write transaction once facts must survive a crash together, as the hub's store does, even with a single caller. Check: the agreement run over every surface, and for the transactions a simulator that crashes the service between writes and checks what a restart finds.

## How close it is to Tiger Style

Measured on `main` at `3a36ac7` on 2026-11-25, except where a row names a later date. The counts cover the 47 non-test source files under `src/`: 12,650 lines and 903 functions, counting every function and callback.

| Tiger Style                                                                                                              | Here                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Status                        |
| ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| Simulation as the final line of defence                                                                                  | `runListener`, the program after start-up, runs under seeded simulation and the exhaustive pass. Application code reaches the clock and randomness only through Effect's services, and no non-test file outside the two simulators' directories (`src/sim` and `src/hub/sim`) calls `Date.now`, `new Date()` with no argument, `Math.random` or `performance.now`                                                                                                                                                                                                                                                                                  | holds                         |
| All errors handled                                                                                                       | Effect's typed errors and its lint rules. A few failures are deliberately tolerated, such as a failed Socket Mode acknowledgement or log write, and [PRINCIPLES.md](PRINCIPLES.md) lists them under `failure-is-typed`                                                                                                                                                                                                                                                                                                                                                                                                                             | holds, with listed exceptions |
| All compiler warnings, at the strictest setting                                                                          | `strict`, `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes` are on, lint fails on any warning, and no file has a suppression comment. Not everything is on: for example, the unused-local and unused-parameter checks are off, declaration files are not checked (`skipLibCheck`), Effect's `unstableApiUsage` rule and its compiler suggestions are off, and lint skips the test files                                                                                                                                                                                                                                                  | close                         |
| Zero dependencies, apart from the toolchain                                                                              | Three direct runtime dependencies in `package.json`, all Effect's own                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | close                         |
| Assertions: an average of at least two per function, paired, positive and negative space, split rather than compound     | 57 assertion calls in the six source files that assert (test files aside), 44 of them in the simulator and the action contract's test harness. The core has seven, none compound. The six files share one `assert` made in `src/assert.ts`, and none joins two conditions with `&&`. Measured on 2026-12-03                                                                                                                                                                                                                                                                                                                                        | far                           |
| Functions of at most 70 lines                                                                                            | No function in a non-test file is longer, counting blank lines and comments, and lint fails on one that is (`max-lines-per-function`). The linter skips the test files, so their functions are not limited. Measured on 2026-12-03                                                                                                                                                                                                                                                                                                                                                                                                                 | holds outside the tests       |
| A limit on everything: every loop and queue bounded, and a loop that cannot end (such as an event loop) asserted as such | Three queues are created with `Queue.unbounded`: the event queue that feeds the core, the session's mark queue, and the fake session's stdin in the simulator. The simulation runtime's own queues of ready tasks and pending timers have no capacity check either. The Slack Web API calls and the session writes have no deadline set by the application; only opening the WebSocket is bounded, by Effect's 10-second default. Of the five `for (;;)` loops (counted on 2026-12-03), one is the shell's frame loop, three are parser loops in the TLA+ value reader that end on input, and one is in the hub simulator. None asserts its intent | far                           |
| No recursion                                                                                                             | The seven recursive places that [PRINCIPLES.md](PRINCIPLES.md) named under `simple-control-flow` are replaced by loops, work lists and an explicit stack, each checked against the old code on generated inputs ([DECISIONS.md](DECISIONS.md), 2026-12-03). No check refuses a new recursive function yet. Measured on 2026-12-03                                                                                                                                                                                                                                                                                                                  | holds today, not enforced     |
| Split compound conditions; state invariants positively                                                                   | 155 `if` conditions combine `&&` or `\|\|` on their first line, and 69 open with a negation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | not yet a principle here      |
| Lines of at most 100 columns                                                                                             | No line of a TypeScript file under `src/` is longer, test files included, and `bun run lint` fails on one that is. Measured on 2026-12-03                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | holds                         |
| All memory allocated at startup                                                                                          | A garbage-collected runtime can allocate buffers and collections at startup and reuse them, but nothing stops other code from allocating later. The controls this code could enforce: capacities fixed at startup and asserted on every insert, and buffers reused rather than grown                                                                                                                                                                                                                                                                                                                                                               | to be defined                 |
| Explicitly sized integer types                                                                                           | JavaScript numbers are doubles, and a TypeScript brand marks a value's meaning, not its width. The control this code could enforce: assert at each boundary that an integer is a safe integer within its stated range                                                                                                                                                                                                                                                                                                                                                                                                                              | to be defined                 |

**Casts:** four type assertions (`as`, not counting `as const`) remain in the non-test files, in two developer tools that read recorded files, and lint refuses one anywhere else (measured on 2026-12-03; 35 at `3a36ac7`). A cast tells the type checker to trust a type without proof, and it is erased before the code runs, so nothing checks it then either. A wrong cast lets a value of the wrong shape reach code that assumes the right one.

The line limit, the cast ban, the function split and the removal of recursion have landed. The remaining gaps close in this order:

1. add the lint rule that refuses recursion;
2. raise assertion density;
3. prove the lint rules on planted bugs;
4. bound the queues and give every request a deadline.

Each step updates the status column of [PRINCIPLES.md](PRINCIPLES.md) as it lands.

**How these were counted:**

- **Function lengths:** `oxlint` with `max-lines-per-function` set to 0, which reports every function and its length.
- **Casts:** `oxlint` with `typescript/consistent-type-assertions` set to `never`.
- **Everything else:** line-by-line pattern matches over the non-test files. These are approximate. For example, the compound conditions are the lines that contain `if (` followed by `&&` or `||`, so a multi-line `if` counts only when its first line has one. A negation counts only when `!` directly follows `if (`.

## What it does not show yet

- **Tracing through Effect's spans:** the simulator already records a trace of scheduler choices, delivery metadata and log lines, and the same seed with the same options gives the same trace ([src/sim/sim.spec.ts](src/sim/sim.spec.ts)). What is missing is tracing of the program's own steps: no file under `src/` defines a span or sets up a tracer or an exporter. Effect's HTTP client still makes a span for each request and, by default, adds a `traceparent` header to it, so the Slack Web API calls carry that header today.
- **The remaining faults:** fault settings, clock jumps, deadlines and crashes at every point.
- **Two simulator blind spots,** found by the swarm experiment: [two bugs no run reached](history/arch-poc/swarm/README.md#two-bugs-no-run-reached).
- **The hub as its own process,** coordinating with the listener.

[What we tried along the way, and what we dropped](experiments/README.md).
