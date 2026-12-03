import { expect, it } from "bun:test";

import { Effect } from "effect";
import { FetchHttpClient } from "effect/http";

import { SlackApi } from "./slack-api.ts";

// A scripted conversations.history: each answer carries one message and the
// cursor of the next page; the last one has none. Every request is recorded.
function scripted(pages: number) {
  const requests: URLSearchParams[] = [];
  const answer = async (_input: string | URL | Request, init?: RequestInit) => {
    const body = init?.body;
    const params = new URLSearchParams(
      body instanceof Uint8Array
        ? new TextDecoder().decode(body)
        : typeof body === "string" || body instanceof URLSearchParams
          ? body.toString()
          : "",
    );
    requests.push(params);
    const index = requests.length;
    return new Response(
      JSON.stringify({
        ok: true,
        messages: [
          { type: "message", ts: `${1000 + index}.000000`, text: "x" },
        ],
        response_metadata: { next_cursor: index < pages ? `c${index}` : "" },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  const fetch: typeof globalThis.fetch = Object.assign(answer, {
    preconnect: () => undefined,
  });
  const run = () =>
    Effect.runPromise(
      Effect.result(
        SlackApi.make("xoxb-test", "xapp-test").pipe(
          Effect.flatMap((api) => api.history("C0WATCH001", "1.000000")),
          Effect.provide(FetchHttpClient.layer),
          Effect.provideService(FetchHttpClient.Fetch, fetch),
        ),
      ),
    );
  return { requests, run };
}

it("a catch-up with one page asks once, without a cursor", async () => {
  const slack = scripted(1);
  const result = await slack.run();
  expect(slack.requests.length).toBe(1);
  expect(slack.requests[0]?.get("limit")).toBe("200");
  expect(slack.requests[0]?.has("cursor")).toBe(false);
  expect(result._tag === "Success" ? result.success.messages.length : -1).toBe(
    1,
  );
});

it("follows each cursor in order and returns the messages in order", async () => {
  const slack = scripted(3);
  const result = await slack.run();
  expect(slack.requests.map((request) => request.get("cursor"))).toEqual([
    null,
    "c1",
    "c2",
  ]);
  expect(
    result._tag === "Success" ? result.success.messages.map((m) => m.ts) : [],
  ).toEqual(["1001.000000", "1002.000000", "1003.000000"]);
});

it("reads 100 pages and fails on a 101st with no further call", async () => {
  const hundred = scripted(100);
  const done = await hundred.run();
  expect(hundred.requests.length).toBe(100);
  expect(done._tag === "Success" ? done.success.messages.length : -1).toBe(100);

  const endless = scripted(1000);
  const failed = await endless.run();
  expect(endless.requests.length).toBe(100);
  expect(failed._tag).toBe("Failure");
  expect(failed._tag === "Failure" ? failed.failure.reason : "").toBe(
    "more than 100 pages",
  );
  expect(failed._tag === "Failure" ? failed.failure.method : "").toBe(
    "conversations.history",
  );
});
