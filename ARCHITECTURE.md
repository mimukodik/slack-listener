# Architecture

slack-listener is the reference implementation of how we build small, reliable services that coding agents mostly write. It is TypeScript on [Effect](https://effect.website), written under the influence of [Tiger Style](https://github.com/tigerbeetle/tigerbeetle/blob/main/docs/TIGER_STYLE.md), with the gaps measured below, and tested by running the program in a simulated world, as FoundationDB and TigerBeetle do. This page walks through the layers in order, names the file that shows each one, and links the principle it rests on and the check that holds it. To build another service this way, start here.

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

The core decides and the shell acts. The shell runs a step's effects in the order the core lists them. Some effects start work that runs on its own fiber, such as connecting or delivering. Outcomes the core decides on come back to it as events: a delivery succeeded or failed, a reaction call finished, a catch-up's history arrived (all its pages as one event), a timer fired. Effects that need no decision afterwards end in the shell, with no event back: acknowledging an envelope, saving the state, writing a log line. The shell also settles a few frames itself, without the core:

- a frame that is not JSON, or whose head does not decode, is logged and dropped;
- a frame with no envelope id that is neither `hello` nor `disconnect` is dropped with no log line;
- Slack's disconnect frame is answered by closing the connection, which then reaches the core as a `closed` event.

Every other frame goes to the core as an event: a `hello` as a `hello` event, and a frame with an envelope id as an `envelope` event. An envelope carries no message when the frame is not a message event or its event does not decode, and on the current open connection the core answers that with an acknowledgement only. When the optional `recordFile` is set, the shell appends each raw frame to it before decoding, the dropped ones included.

The simulator replaces what lies under the services and keeps the program above them.

## The layers

### 1. Rules first

[RULES.md](RULES.md) holds numbered rules in user terms: the listener's R1 to R22 and the task hub's T1 to T7. Safety rules say what must never happen, and progress rules say what must eventually happen. The maintainer approves each change to the file. The owner must also approve any change that widens who can wake a session, lets the tool speak where it could not before, or weakens R3 or R6. A rule is never edited to make a test pass, and an id is never reused.

**Where each rule is checked:**

- **Most listener rules:** by the simulator, on what the session and Slack observe ([src/sim/checker.ts](src/sim/checker.ts), with some checks inside the fake world, [src/sim/world.ts](src/sim/world.ts)).
- **The boundary rules R19 to R22:** also by tests that feed each boundary malformed input ([src/shell.spec.ts](src/shell.spec.ts)). The fake never writes a malformed state file, so R19 rests on those tests.
- **The hub's rules:** by the hub's own model and simulator ([src/hub/sim](src/hub/sim)).

Principle: `rules-are-the-source`.

### 2. A pure core

The core's decisions enter through one function in [src/core.ts](src/core.ts), `step(state, event, now)`. It returns the new state and a list of effects. The same file holds the plain helpers it is built from, and `initialState`.

- **Inputs:** everything outside that the core must decide on arrives as an event. A message arrived, a socket opened or closed, a send failed, a timer fired.
- **Outputs:** everything the core wants done leaves as an effect. Acknowledge this envelope, deliver this message, save, retry later.
- **Data:** events and effects are tagged unions.
- **Limits:** they are named constants (`defaultLimits`), and `step` asserts its invariants on every call, such as the queue never exceeding its limit and the generation never going backwards.

The core imports no I/O and reads no clock. Lint enforces the strictest bans on the core's files ([.oxlintrc.json](.oxlintrc.json), the `overrides` block). The task hub follows the same pattern: its transition table is [src/hub/task.ts](src/hub/task.ts), pure, with no clock, storage or service.

Principles: `decisions-are-pure`, `assert-the-invariants`, `limit-everything`.

### 3. Decode at the boundary

Input from outside is decoded where it enters, before any decision sees it, into the type the program uses. That includes the state file read back after a restart. Effect Schema decodes these structures:

- the state file in `readSaved` ([src/shell.ts](src/shell.ts));
- Socket Mode frames, in stages, in `decodeFrame`: the frame's head, then the event's type, then the message ([src/shell.ts](src/shell.ts));
- Web API answers, in stages: the answer's head, then its body ([src/slack-api.ts](src/slack-api.ts));
- the session's JSON-RPC lines and the shape of its tool calls ([src/mcp.ts](src/mcp.ts)).

When decoding fails, the issue formatter names the field and what was expected, never the value ([src/decode.ts](src/decode.ts)). One caller adds the `ts` of a history message that was skipped, which [RULES.md](RULES.md) allows. The shell also adds the envelope id of a Socket Mode event whose payload does not decode, with anything shaped like a token redacted. RULES.md does not list the envelope id among the values a log line may show, so the code and the rule disagree here, and which of them changes is open.

**Checked by hand instead, for example:**

- the configuration file, parsed and checked by hand, with casts on its success path and on two error paths ([src/config.ts](src/config.ts)). Moving it to a Schema is a change of its own: a cast ban alone would still allow hand-written checks;
- the values inside a session request's parameters, which the request's Schema leaves unknown: the `ts` argument of the `done` tool is checked with a type test and a pattern, and the protocol version in `initialize` with a type test and a fallback ([src/mcp.ts](src/mcp.ts));
- the token returned by the secrets CLI at start-up ([src/main.ts](src/main.ts)).

Principle: `decode-at-the-boundary`. Check: the tests for R19 to R22 in [src/shell.spec.ts](src/shell.spec.ts), and the malformed frames, answers and session lines that the simulator sends.

### 4. The shell is an Effect program

[src/shell.ts](src/shell.ts) turns each input the core must decide on into an event, calls `step` and runs the effects. It reaches the world only through Effect services. Lint bans the direct forms it knows on the shell's files: `Date.now`, `Math.random`, timers, `fetch`, `WebSocket`, `node:fs` and `process`. It does not catch every route: `new Date()` and `globalThis.performance.now()` pass lint today. Waiting, retrying and cleanup use Effect's own tools:

- `Schedule` for backoff;
- scoped fibers for the connection and the timers;
- typed errors, such as `SlackApiError` for a Web API call and `SinkError` for a session write, so that failures carry a name. `runShell` itself can fail only with `ShellStopped`, and a state file that cannot be read fails earlier, at start-up, as `StateFileError`.

A few failures are deliberately ignored: a failed Socket Mode acknowledgement and a failed write to the log. [PRINCIPLES.md](PRINCIPLES.md) lists these, and the other accepted fallbacks, under `failure-is-typed`.

Principles: `world-through-services`, `effect-does-the-waiting`, `failure-is-typed`, `commands-where-order-is-promised`.

### 5. One program, two worlds

[src/program.ts](src/program.ts) holds `runListener`, the composition that production and both simulators run. The process boundary is [src/main.ts](src/main.ts) together with [src/config.ts](src/config.ts). `main.ts` provides the Bun layers around its whole entry program when it starts it, and the log already needs one of them, Stdio. Inside those layers, the listening path reads the arguments, the configuration and the tokens directly, takes the lock file, and then calls `runListener`. The simulators provide their own layers under the same `runListener`. Process start-up and the `--check` and `--demo` modes stay outside the simulated program.

Principle: `simulator-runs-the-program`.

### 6. Deterministic simulation

- **The runtime:** [src/sim/runtime.ts](src/sim/runtime.ts) is the simulation runtime, `SimRuntime`.
  - It is Effect's Scheduler, so it picks which fiber runs next.
  - It is the Clock. Time is virtual, and a sleep ends at its due time. When the simulator puts the process to sleep, as a laptop sleeps, its timers fire when it wakes, so a sleep can end later than asked.
  - It seeds Effect's Random from the same stream of choices.

  A seed therefore replays a run exactly, down to fiber order and the millisecond of each timer.

- **The tripwire:** [src/sim/host.ts](src/sim/host.ts) is the simulator's only contact with the real host. During a simulated run, its tripwire throws on `setTimeout`, `setInterval` and `setImmediate`.
- **The fake world:** [src/sim/world.ts](src/sim/world.ts) replaces `fetch`, the WebSocket constructor, stdio and the disk. Effect's own HTTP client stays in place above the fake `fetch`. The fake covers Slack, the session and the disk, and it injects duplicates, reordering, disconnects, crashes and malformed input.
- **Keeping the fake honest:** recordings of real Slack keep the fake honest. There are two so far, a channel join and a thread reply ([src/sim/conformance](src/sim/conformance)). A surprise from Slack becomes a recorded fixture first and a change to the fake second.
- **The checks:** safety checks are attached to points where the fake world observes the program, for example each delivery to the session, each reaction call, and each write to stderr and to the disk. A reaction call the fake fails on purpose is still checked for the own bot's authorization, and is then recorded as a failed attempt without reaching the remaining reaction checks, such as the order of the marks. Progress checks run when a run settles ([src/sim/checker.ts](src/sim/checker.ts), [src/sim/world.ts](src/sim/world.ts)). Two controls must fail, so we know the checks can fail: a simulator option that suppresses deliveries, and one that fabricates them.
- **The exhaustive pass:** [src/sim/exhaustive.ts](src/sim/exhaustive.ts) runs every valid sequence of the fake world's actions up to a depth, as the real program. It runs with sampled faults switched off and a tape of all-zero choices, the simplest choice each time. The tape is long but finite; if a run outran it, the seeded generator would take over.
- **Replaying a failure:** a failing sampled run is reported with its seed, and rerunning with the same seed and the same options gives the same run. The exhaustive pass reports a failing run by its sequence of actions.
- **Outside the simulated program:** the drivers that start runs and report on them use real worker threads and wall-clock time.

Run them with `bun run sim 2000 120` (2,000 seeds of 120 actions) and `bun run exhaustive 7`.

Principles: `one-seed-one-run`, `fakes-are-models`, `faults-are-first-class`, `check-every-step`.

**Effect needs a patch.** Seeded runs of the action contract on the simulation runtime led to three bugs in Effect 4.1.4 itself. Each was then reproduced without the simulator, with Effect's public API and a minimal server or scheduler ([DECISIONS.md](DECISIONS.md), 2026-11-22, the Effect patch). All three are fixed in [patches/effect@4.1.4.patch](patches/effect@4.1.4.patch), and [src/action/effect-liveness.spec.ts](src/action/effect-liveness.spec.ts) fails if the patch stops applying. The listener's own runs are unchanged by it.

### 7. Models for protocols that coordinate

Where several parties must agree, the rules are also written as a TLA+ model:

- **The listener:**
  - Its models are in [spec/listener](spec/listener/README.md). They cover the protocol rules, not all of them: content rules such as R3 and R6, a corrupt state file (R19) and line framing (R22) are left out, as that page lists. TLC checks the models locally in about 11 minutes, and each configuration with a planted bug must fail.
  - One finding's counterexample is replayed through the core as a fixed test ([src/core.spec.ts](src/core.spec.ts)).
  - The models' paths are not replayed through the code yet. [spec/listener/README.md](spec/listener/README.md) says what that would take.
- **The task hub:**
  - Its model is in [spec/tasks](spec/tasks/README.md). An exporter picks representative paths from TLC's state graph, and CI replays them through the hub's real actions ([src/hub/sim/replay.ts](src/hub/sim/replay.ts), `bun run sim:hub:replay`).
  - A counterexample that can't be replayed is reported as such, not run.
  - [src/hub/sim/model.ts](src/hub/sim/model.ts) is a second, plain implementation of the hub's rules. In the hub simulator it predicts each call's answer: the value of a success, and the tag of a typed failure, which is all the comparison checks for a failure.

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
10. **Expose operations as actions** through the contract, not as handlers written separately for each surface. Make each change one write transaction once facts must survive a crash together, as the hub's store does, even with a single caller. Check: the agreement run over every surface.

## How close it is to Tiger Style

Measured on `main` at `3a36ac7` on 2026-11-25. The counts cover the 47 non-test source files under `src/`: 12,650 lines and 903 functions, counting every function and callback.

| Tiger Style                                                                                                              | Here                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Status                        |
| ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| Simulation as the final line of defence                                                                                  | `runListener`, the program after start-up, runs under seeded simulation and the exhaustive pass. Application code reaches the clock and randomness only through Effect's services, and no non-test file outside the simulator calls `Date.now`, `new Date()`, `Math.random` or `performance.now`                                                                                                                                                                                               | holds                         |
| All errors handled                                                                                                       | Effect's typed errors and its lint rules. A few failures are deliberately tolerated, such as a failed Socket Mode acknowledgement or log write, and [PRINCIPLES.md](PRINCIPLES.md) lists them under `failure-is-typed`                                                                                                                                                                                                                                                                         | holds, with listed exceptions |
| All compiler warnings, at the strictest setting                                                                          | `strict`, `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes` are on, lint fails on any warning, and no file has a suppression comment. Not everything is on: for example, the unused-local and unused-parameter checks are off, declaration files are not checked (`skipLibCheck`), Effect's `unstableApiUsage` rule and its compiler suggestions are off, and lint skips the test files                                                                                              | close                         |
| Zero dependencies, apart from the toolchain                                                                              | Three direct runtime dependencies in `package.json`, all Effect's own                                                                                                                                                                                                                                                                                                                                                                                                                          | close                         |
| Assertions: an average of at least two per function, paired, positive and negative space, split rather than compound     | 49 assertion calls in total, in six files, 37 of them in the simulator and the action contract's test harness. The core has seven, and one is compound. Each of the six files defines its own `assert`                                                                                                                                                                                                                                                                                         | far                           |
| Functions of at most 70 lines                                                                                            | 20 functions are longer. The longest is `runShell` in [src/shell.ts](src/shell.ts) at 410 lines                                                                                                                                                                                                                                                                                                                                                                                                | far                           |
| A limit on everything: every loop and queue bounded, and a loop that cannot end (such as an event loop) asserted as such | Three queues are unbounded: the event queue that feeds the core, the session's mark queue, and the fake session's stdin in the simulator. The Slack Web API calls and the session writes have no deadline set by the application; only opening the WebSocket is bounded, by Effect's 10-second default. Of the six `for (;;)` loops, one is the shell's frame loop, four are parser loops in the TLA+ value reader that end on input, and one is in the hub simulator. None asserts its intent | far                           |
| No recursion                                                                                                             | [PRINCIPLES.md](PRINCIPLES.md) names six recursive functions under `simple-control-flow`, and the TLA+ value reader adds mutual recursion between three local functions                                                                                                                                                                                                                                                                                                                        | not met                       |
| Split compound conditions; state invariants positively                                                                   | 155 `if` conditions combine `&&` or `\|\|` on their first line, and 69 open with a negation                                                                                                                                                                                                                                                                                                                                                                                                    | not yet a principle here      |
| Lines of at most 100 columns                                                                                             | 61 lines are longer                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | not yet a principle here      |
| All memory allocated at startup                                                                                          | A garbage-collected runtime can allocate buffers and collections at startup and reuse them, but nothing stops other code from allocating later. The controls this code could enforce: capacities fixed at startup and asserted on every insert, and buffers reused rather than grown                                                                                                                                                                                                           | to be defined                 |
| Explicitly sized integer types                                                                                           | JavaScript numbers are doubles, and a TypeScript brand marks a value's meaning, not its width. The control this code could enforce: assert at each boundary that an integer is a safe integer within its stated range                                                                                                                                                                                                                                                                          | to be defined                 |

**Casts:** 35 type assertions (`as`, not counting `as const`) in the non-test files, most of them in the simulator and the process boundary. A cast tells the type checker to trust a type without proof, and it is erased before the code runs, so nothing checks it then either. A wrong cast lets a value of the wrong shape reach code that assumes the right one.

The work to close these gaps is the next stage, in this order:

1. ban the casts;
2. split the long functions and remove recursion;
3. raise assertion density;
4. prove the lint rules on planted bugs;
5. bound the queues and give every request a deadline.

Each step updates the status column of [PRINCIPLES.md](PRINCIPLES.md) as it lands.

**How these were counted:**

- **Function lengths:** `oxlint` with `max-lines-per-function` set to 0, which reports every function and its length.
- **Casts:** `oxlint` with `typescript/consistent-type-assertions` set to `never`.
- **Everything else:** line-by-line pattern matches over the non-test files. These are approximate. For example, the compound conditions are the lines that contain `if (` followed by `&&` or `||`, so a multi-line `if` counts only when its first line has one. A negation counts only when `!` directly follows `if (`.

## What it does not show yet

- **Tracing through Effect's spans:** the simulator already records a trace of scheduler choices, session output and log lines, and the same seed gives the same trace ([src/sim/sim.spec.ts](src/sim/sim.spec.ts)). What is missing is tracing in the program itself: no file under `src/` uses Effect's spans or a tracer.
- **The remaining faults:** fault settings, clock jumps, deadlines and crashes at every point.
- **Two simulator blind spots,** found by the swarm experiment: [two bugs no run reached](history/arch-poc/swarm/README.md#two-bugs-no-run-reached).
- **The hub as its own process,** coordinating with the listener.

[What we tried along the way, and what we dropped](experiments/README.md).
