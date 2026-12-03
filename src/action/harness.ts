// A world in which every surface of a set of actions answers in process: one
// HTTP server with the REST API and the MCP endpoint behind a fetch function,
// MCP clients over Streamable HTTP and atom clients over that same fetch, and
// invoke called directly as the oracle. A call names its surface; every answer is reduced
// to one Observation, so the surfaces can be compared call by call.
//
// Everything runs on the services of the fiber that builds the world: its
// Scheduler, Clock and Random reach the REST and MCP requests (the web
// handler runs each request on the builder's context), the MCP clients (built
// in the same scope) and the atom registry (its tasks go to the builder's Scheduler). In a
// plain test that is Effect's default runtime; under SimRuntime it is the
// seeded one, which is what lets the agreement run under the simulator.
import {
  Cause,
  Effect,
  Exit,
  Layer,
  Result,
  Scheduler,
  Schema,
  SchemaIssue,
  Scope,
} from "effect";
import { McpProtocol } from "effect/ai";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpEffect,
  HttpRouter,
  HttpServer,
  type HttpServerRequest,
} from "effect/http";
import { AtomRegistry } from "effect/reactivity";
import {
  RpcClient,
  type RpcClientError,
  type RpcGroup,
  RpcSerialization,
} from "effect/rpc";

import { type Assert, assertionFor } from "../assert.ts";
import {
  type AnyAction,
  type Policy,
  type Principal,
  Principals,
  type ErrorSchema,
  type Fields,
  type InputOf,
  invokeDecoded,
  surfaceServices,
} from "./action.ts";
import {
  type AtomClient,
  atomClientOf,
  baseUrl,
  atomOf,
  type Fetch,
  reactivityKeys,
} from "./atoms.ts";
import { apiOf, serverLayer } from "./http.ts";
import { mcpHttpLayer, mcpPath } from "./mcp.ts";
import { inMemoryPolicy } from "./policy.ts";
import { permissions } from "./receipts.ts";
import { type ActionGroup, groupOf, rpcHttpLayer, rpcPath } from "./rpc.ts";

export const surfaces = ["rest", "mcp", "atom", "rpc", "direct"] as const;
export type Surface = (typeof surfaces)[number];

// One answer, as every surface can report it. Values and errors are their
// JSON encodings, so a decoded atom answer and a raw REST body compare.
export type Observation =
  | { readonly kind: "success"; readonly value: unknown }
  | { readonly kind: "failure"; readonly error: unknown }
  | { readonly kind: "invalid" }
  | { readonly kind: "defect" };

export type Call = {
  readonly action: string;
  readonly input: InputOf<Fields>;
  // The bearer the client sends to the hub; empty for none at all.
  readonly bearer: string;
  readonly surface: Surface;
};

export type World = {
  readonly call: (call: Call) => Effect.Effect<Observation>;
  // The fetch over the REST server, for calls a test builds itself.
  readonly fetch: Fetch;
  // Requests that reached the HTTP server, from REST, MCP and atom calls.
  readonly requests: () => number;
};

// The principals of the example world, by bearer, named as iron-control
// names them: two Slack users who may read and acknowledge, a channel that
// may only read, and a user with no grant. "t-nobody" is a bearer no
// principal has. The ids are placeholders.
export const testPrincipals: Readonly<Record<string, Principal>> = {
  "t-alice": "slack-user-t0000-u0001",
  "t-carol": "slack-user-t0000-u0002",
  "t-bob": "slack-channel-c0001",
  "t-eve": "slack-user-t0000-u0009",
};

export const testGrants = {
  "slack-user-t0000-u0001": [permissions.read, permissions.acknowledge],
  "slack-user-t0000-u0002": [permissions.read, permissions.acknowledge],
  "slack-channel-c0001": [permissions.read],
};

export const bearers = [
  "t-alice",
  "t-carol",
  "t-bob",
  "t-eve",
  "t-nobody",
  "",
] as const;

// The platform a world runs on: who a bearer is, and what they may do.
export const principalsLayer = Layer.succeed(Principals)({
  authenticate: (bearer) => testPrincipals[bearer],
});

export const platformLayer = Layer.merge(
  principalsLayer,
  inMemoryPolicy(testGrants),
);

// The MCP tool text for a failure that is not a declared error.
const invalid: Observation = { kind: "invalid" };

const mcpInternalError =
  "Tool execution failed due to an internal server error.";
const mcpInvalidParams = "Invalid parameters for tool";

const assert: Assert = assertionFor("harness: ");

// The status the error-mapping rule gives an error: the one it declares.
function statusOf(schema: ErrorSchema): number {
  const status = Schema.resolveAnnotations(schema)?.["httpApiStatus"];
  assert(typeof status === "number", `${schema.identifier} declares no status`);
  return status;
}

type Codecs = {
  readonly success: (value: unknown) => unknown;
  readonly failure: (error: unknown) => unknown;
  readonly decodeFailure: (
    encoded: unknown,
  ) => Result.Result<{ readonly _tag: string }, unknown>;
  readonly statusOf: (tag: string) => number;
};

function codecsOf(action: AnyAction<unknown>): Codecs {
  const [first, ...rest] = action.failure;
  assert(first !== undefined, "an action without failures");
  const failure = Schema.toCodecJson(Schema.Union([first, ...rest]));
  const statuses = new Map<string, number>(
    action.failure.map((schema: ErrorSchema) => [
      schema.identifier,
      statusOf(schema),
    ]),
  );
  const decodeFailure = Schema.decodeUnknownExit(failure);
  return {
    success: Schema.encodeUnknownSync(Schema.toCodecJson(action.success)),
    failure: Schema.encodeUnknownSync(failure),
    decodeFailure: (encoded) => {
      const exit = decodeFailure(encoded);
      return Exit.isSuccess(exit)
        ? Result.succeed(exit.value)
        : Result.fail(exit.cause);
    },
    statusOf: (tag) => {
      const status = statuses.get(tag);
      assert(status !== undefined, `no status for ${tag}`);
      return status;
    },
  };
}

function fromExit(
  codecs: Codecs,
  exit: Exit.Exit<unknown, unknown>,
  refusedBeforeSending: boolean,
): Observation {
  if (Exit.isSuccess(exit))
    return { kind: "success", value: codecs.success(exit.value) };
  const failure = Cause.findFail(exit.cause);
  if (Result.isSuccess(failure))
    return { kind: "failure", error: codecs.failure(failure.success.error) };
  const defect = Cause.findDefect(exit.cause);
  if (
    refusedBeforeSending &&
    Result.isSuccess(defect) &&
    isInputRefusal(defect.success)
  )
    return { kind: "invalid" };
  return { kind: "defect" };
}

// A client's refusal of an input: a SchemaError, or the Error a schema's make
// throws, whose cause is the schema issue (RpcClient builds the payload with
// make before it encodes it).
function isInputRefusal(defect: unknown): boolean {
  return (
    Schema.isSchemaError(defect) ||
    (defect instanceof Error && SchemaIssue.isIssue(defect.cause))
  );
}

function parseJson(text: string): Result.Result<unknown, string> {
  try {
    const parsed: unknown = JSON.parse(text);
    return Result.succeed(parsed);
  } catch {
    return Result.fail(text);
  }
}

// A REST answer as an outside client sees it: the status and the body.
function fromRest(codecs: Codecs, status: number, body: string): Observation {
  if (status === 200) {
    const parsed = parseJson(body);
    assert(Result.isSuccess(parsed), "a 200 without a JSON body");
    return { kind: "success", value: parsed.success };
  }
  if (body === "") {
    if (status === 400) return { kind: "invalid" };
    assert(status === 500, `an empty ${status}`);
    return { kind: "defect" };
  }
  const parsed = parseJson(body);
  assert(Result.isSuccess(parsed), `a ${status} without a JSON body`);
  const error = codecs.decodeFailure(parsed.success);
  assert(Result.isSuccess(error), `a ${status} body that is no declared error`);
  // The error-mapping rule: the status is the one the error declares.
  assert(
    codecs.statusOf(error.success._tag) === status,
    `${error.success._tag} answered with ${status}`,
  );
  return { kind: "failure", error: parsed.success };
}

// The tool result in an MCP answer: a JSON-RPC response, sent as JSON or as
// the data of a server-sent event.
const ToolResult = Schema.Struct({
  isError: Schema.optional(Schema.Boolean),
  structuredContent: Schema.optional(Schema.Unknown),
  content: Schema.Array(
    Schema.Struct({
      type: Schema.String,
      text: Schema.optional(Schema.String),
    }),
  ),
});
const decodeAnswer = Schema.decodeUnknownSync(
  Schema.Struct({ result: ToolResult }),
);

function mcpResultOf(text: string): typeof ToolResult.Type {
  const data = text
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length).trim())
    .join("\n");
  const parsed = parseJson(data === "" ? text : data);
  assert(Result.isSuccess(parsed), "an MCP answer that is not JSON");
  return decodeAnswer(parsed.success).result;
}

// An MCP tool result as an MCP client sees it.
function fromMcp(
  codecs: Codecs,
  result: {
    readonly isError?: boolean | undefined;
    readonly structuredContent?: unknown;
    readonly content: ReadonlyArray<{ readonly type: string }>;
  },
): Observation {
  if (result.isError !== true)
    return { kind: "success", value: result.structuredContent };
  const [first] = result.content;
  assert(first !== undefined, "a tool error without content");
  assert("text" in first, "a tool error whose content has no text");
  assert(
    typeof first.text === "string",
    "a tool error whose text is not a string",
  );
  const text = first.text;
  if (text === mcpInternalError) return { kind: "defect" };
  if (text.startsWith(mcpInvalidParams)) return { kind: "invalid" };
  const parsed = parseJson(text);
  assert(Result.isSuccess(parsed), "a tool error that is not JSON");
  const error = codecs.decodeFailure(parsed.success);
  assert(Result.isSuccess(error), "a tool error that is no declared error");
  return { kind: "failure", error: parsed.success };
}

function restRequest(action: AnyAction<unknown>, call: Call): Request {
  const headers = new Headers({ "content-type": "application/json" });
  if (call.bearer !== "") headers.set("authorization", `Bearer ${call.bearer}`);
  const url = new URL(`http://actions.invalid/${action.name}`);
  if (action.kind === "mutation")
    return new Request(url, {
      method: "POST",
      headers,
      body: JSON.stringify(call.input),
    });
  // A query's input is its query string, one parameter per field, as the
  // OpenAPI document describes it.
  for (const [field, value] of Object.entries(call.input))
    url.searchParams.set(
      field,
      typeof value === "string" ? value : JSON.stringify(value),
    );
  return new Request(url, { method: "GET", headers });
}

// An RPC client of the world's group, flattened: the action's name and its
// input.
export type RpcCaller = RpcClient.RpcClient.Flat<
  ActionGroup extends RpcGroup.RpcGroup<infer R> ? R : never,
  RpcClientError.RpcClientError
>;

// An RpcClient of a group over HTTP, as an outside client builds one, with
// the bearer in the Authorization header of every request, in the current
// scope.
export function rpcClientOf(group: ActionGroup, fetch: Fetch, bearer: string) {
  return Effect.gen(function* () {
    const http = (yield* HttpClient.HttpClient).pipe(
      HttpClient.mapRequest((request) =>
        bearer === ""
          ? request
          : HttpClientRequest.bearerToken(request, bearer),
      ),
      HttpClient.mapRequest(
        HttpClientRequest.prependUrl(`${baseUrl}${rpcPath}`),
      ),
    );
    const protocol = yield* RpcClient.makeProtocolHttp(http);
    const client: RpcCaller = yield* RpcClient.make(group, {
      flatten: true,
    }).pipe(Effect.provideService(RpcClient.Protocol, protocol));
    return client;
  }).pipe(
    Effect.provide(
      Layer.merge(
        RpcSerialization.layerJson,
        FetchHttpClient.layer.pipe(
          Layer.provide(Layer.succeed(FetchHttpClient.Fetch)(fetch)),
        ),
      ),
    ),
  );
}

export type WorldOptions = {
  // When the REST server's answer reaches the client: at once by default; the
  // simulator passes a seeded delay on its own clock.
  readonly answer?: ((respond: () => void) => void) | undefined;
};

// The two counters every part of a world shares: the requests the fetch has
// seen and the id of the last MCP request.
type Cells = { requests: number; mcpIds: number };

// The fetch of a world: the server's handler behind a function that counts
// the request and delivers the answer when `answer` says so.
function makeFetch(
  handler: (request: Request) => Promise<Response>,
  answer: (respond: () => void) => void,
  cells: Cells,
): Fetch {
  return Object.assign(
    async (input: string | URL | Request, init?: RequestInit) => {
      cells.requests += 1;
      const response = await handler(new Request(input, init));
      return new Promise<Response>((resolve) => {
        answer(() => resolve(response));
      });
    },
    {
      preconnect: (): void => {
        throw new Error("harness: fetch.preconnect");
      },
    },
  );
}

// MCP: a tools/call over Streamable HTTP, as any MCP client posts it on
// the stateless 2026-07-28 protocol, with the bearer in the
// Authorization header. Hand-written: Effect's McpClient is experimental.
function mcpRequest(
  id: number,
  bearer: string,
  name: string,
  args: unknown,
): { readonly headers: Headers; readonly body: string } {
  const protocolVersion = McpProtocol.v2026_07_28.protocolVersion;
  const headers = new Headers({
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": protocolVersion,
    "mcp-method": "tools/call",
    "mcp-name": name,
  });
  if (bearer !== "") headers.set("authorization", `Bearer ${bearer}`);
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: {
      name,
      arguments: args,
      // The client identity every 2026-07-28 request carries; no secret.
      _meta: {
        "io.modelcontextprotocol/protocolVersion": protocolVersion,
        "io.modelcontextprotocol/clientInfo": {
          name: "harness",
          version: "0.0.1",
        },
        "io.modelcontextprotocol/clientCapabilities": {},
      },
    },
  });
  return { headers, body };
}

const mcpCall = (
  fetch: Fetch,
  cells: Cells,
  bearer: string,
  name: string,
  args: unknown,
) =>
  Effect.gen(function* () {
    cells.mcpIds += 1;
    const { headers, body } = mcpRequest(cells.mcpIds, bearer, name, args);
    const response = yield* Effect.promise(async () =>
      fetch(`${baseUrl}${mcpPath}`, { method: "POST", headers, body }),
    );
    const text = yield* Effect.promise(async () => response.text());
    assert(response.status === 200, `MCP answered ${response.status}: ${text}`);
    return mcpResultOf(text);
  });

// Atoms: one client per bearer, one registry, whose tasks run on the
// builder's scheduler.
function makeAtoms(
  api: ReturnType<typeof apiOf>,
  fetch: Fetch,
  scheduler: Scheduler.Scheduler,
) {
  const dispatcher = scheduler.makeDispatcher();
  const registry = AtomRegistry.make({
    scheduleTask: (task) => {
      dispatcher.scheduleTask(task, 0);
      return () => {};
    },
  });
  const atomClients = new Map<string, AtomClient>();
  const atomClient = (bearer: string): AtomClient => {
    const existing = atomClients.get(bearer);
    if (existing !== undefined) return existing;
    const client = atomClientOf(api, {
      id: `action/atoms/${atomClients.size}`,
      bearer,
      fetch,
    });
    atomClients.set(bearer, client);
    return client;
  };
  return { registry, atomClient };
}

// RPC: one RpcClient per bearer over HTTP, with the bearer in the
// Authorization header of every request, built in the world's scope.
function makeRpcClients(group: ActionGroup, fetch: Fetch, scope: Scope.Scope) {
  const rpcClients = new Map<string, RpcCaller>();
  return (bearer: string) =>
    Effect.gen(function* () {
      const existing = rpcClients.get(bearer);
      if (existing !== undefined) return existing;
      const client = yield* rpcClientOf(group, fetch, bearer);
      rpcClients.set(bearer, client);
      return client;
    }).pipe(Effect.provideService(Scope.Scope, scope));
}

// What `call` needs of the world it was built in.
type CallParts = {
  readonly byName: ReadonlyMap<string, AnyAction>;
  readonly codecs: ReadonlyMap<string, ReturnType<typeof codecsOf>>;
  readonly principals: Principals["Service"];
  readonly direct: ReturnType<
    typeof surfaceServices<never>
  > extends Effect.Effect<infer A, infer _E, infer _R>
    ? A
    : never;
  readonly fetch: Fetch;
  readonly cells: Cells;
  readonly registry: AtomRegistry.AtomRegistry;
  readonly atomClient: (bearer: string) => AtomClient;
  readonly rpcClient: ReturnType<typeof makeRpcClients>;
};

// Mounted for the call, as a component mounts the atoms it uses, so the
// registry keeps the atom, and its run, until the read.
function mountAtom(parts: CallParts, action: AnyAction, input: Call) {
  const target = atomOf(parts.atomClient(input.bearer), action, input.input);
  const unmount = parts.registry.mount(target.atom);
  // A query is read afresh, as a mounted one is after a refresh.
  if (target.kind === "query") parts.registry.refresh(target.atom);
  else
    parts.registry.set(target.atom, {
      payload: input.input,
      reactivityKeys,
    });
  return { target, unmount };
}

const callWorld = (parts: CallParts, input: Call): Effect.Effect<Observation> =>
  Effect.gen(function* () {
    const { byName, codecs, principals, direct, fetch, cells, registry } =
      parts;
    const action = byName.get(input.action);
    const codec = codecs.get(input.action);
    assert(action !== undefined, `no action ${input.action}`);
    assert(codec !== undefined, `no codec for action ${input.action}`);
    switch (input.surface) {
      case "direct": {
        const decoded = Schema.decodeUnknownExit(action.inputSchema)(
          input.input,
        );
        if (Exit.isFailure(decoded)) return invalid;
        const principal = principals.authenticate(input.bearer);
        const exit = yield* Effect.exit(
          invokeDecoded(action, principal, decoded.value, direct),
        );
        return fromExit(codec, exit, false);
      }
      case "rest": {
        const response = yield* Effect.promise(async () =>
          fetch(restRequest(action, input)),
        );
        const body = yield* Effect.promise(async () => response.text());
        return fromRest(codec, response.status, body);
      }
      case "mcp": {
        const result = yield* mcpCall(
          fetch,
          cells,
          input.bearer,
          action.name,
          input.input,
        );
        return fromMcp(codec, result);
      }
      case "rpc": {
        const client = yield* parts.rpcClient(input.bearer);
        const before = cells.requests;
        // The client checks the input with make, which throws: a defect
        // here, before anything is sent.
        const exit = yield* Effect.exit(
          Effect.suspend(() => client(action.name, input.input)),
        );
        return fromExit(codec, exit, cells.requests === before);
      }
      case "atom": {
        const before = cells.requests;
        const { target, unmount } = mountAtom(parts, action, input);
        const exit = yield* Effect.exit(
          AtomRegistry.getResult(registry, target.atom, {
            suspendOnWaiting: true,
          }),
        ).pipe(Effect.ensuring(Effect.sync(unmount)));
        return fromExit(codec, exit, cells.requests === before);
      }
    }
  }).pipe(Effect.orDie);

// Builds a world for these actions, their services already provided, in the
// current scope. Principals and the Policy come from the builder's context.
export function makeWorld(
  actions: ReadonlyArray<AnyAction>,
  options: WorldOptions = {},
) {
  const answer = options.answer ?? ((respond: () => void) => respond());
  return Effect.gen(function* () {
    const byName = new Map(actions.map((action) => [action.name, action]));
    const codecs = new Map(
      actions.map((action) => [action.name, codecsOf(action)]),
    );
    const builder = yield* Effect.context<Principals | Policy>();
    const principals = yield* Principals;
    const direct = yield* surfaceServices<never>("direct");

    // REST and MCP: one server's handler over the builder's context, behind
    // fetch.
    const api = apiOf("actions", actions);
    const handlerEffect = yield* HttpRouter.toHttpEffect(
      Layer.mergeAll(
        serverLayer(api, actions),
        mcpHttpLayer(actions),
        rpcHttpLayer(actions),
      ).pipe(Layer.provide(HttpServer.layerServices)),
      // The only failure is a protocol the endpoint does not serve: a bug.
    ).pipe(Effect.orDie);
    const handler = HttpEffect.toWebHandlerWith<
      Principals | Policy,
      HttpServerRequest.HttpServerRequest | Scope.Scope | Policy
    >(builder)(handlerEffect);
    const cells: Cells = { requests: 0, mcpIds: 0 };
    const fetch = makeFetch(handler, answer, cells);

    const scheduler = yield* Scheduler.Scheduler;
    const { registry, atomClient } = makeAtoms(api, fetch, scheduler);
    yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));

    const group = groupOf(actions);
    const scope = yield* Scope.Scope;
    const rpcClient = makeRpcClients(group, fetch, scope);

    const parts: CallParts = {
      byName,
      codecs,
      principals,
      direct,
      fetch,
      cells,
      registry,
      atomClient,
      rpcClient,
    };
    const call = (input: Call): Effect.Effect<Observation> =>
      callWorld(parts, input);

    return { call, fetch, requests: () => cells.requests } satisfies World;
  });
}
