import { describe, expect, it } from "bun:test";

import type { SlackMessage } from "../../slack.ts";
import { anonymise, type Sides } from "./fixture.ts";

const sides: Sides = {
  channel: "C0REAL",
  ownPeople: ["U0OWN"],
  otherPeople: ["U0OTHER"],
  ownBots: [],
  otherBots: [],
};

describe("anonymise", () => {
  it("replaces text, channel, user and timestamps, in the recorded key order", () => {
    const out = anonymise(sides, {
      type: "message",
      channel: "C0REAL",
      user: "U0OTHER",
      text: "a secret",
      ts: "1700000005.000100",
      thread_ts: "1700000001.000100",
    });
    expect(JSON.stringify(out)).toBe(
      '{"type":"message","channel":"CWATCHED1","user":"UOTHER001",' +
        '"text":"recorded text","ts":"1794900000.000002",' +
        '"thread_ts":"1794900000.000001"}',
    );
  });

  it("renumbers timestamps across the nested messages of an edit", () => {
    const out = anonymise(sides, {
      subtype: "message_changed",
      ts: "1700000009.000000",
      message: {
        ts: "1700000003.000000",
        user: "U0OWN",
        edited: { user: "U0OWN", ts: "1700000009.000000" },
      },
      previous_message: { ts: "1700000003.000000", user: "U0OWN" },
    });
    expect(JSON.stringify(out)).toBe(
      '{"subtype":"message_changed","ts":"1794900000.000002",' +
        '"message":{"user":"UOWN00001","ts":"1794900000.000001",' +
        '"edited":{"ts":"1794900000.000002","user":"UOWN00001"}},' +
        '"previous_message":{"user":"UOWN00001","ts":"1794900000.000001"}}',
    );
  });

  it("keeps nested messages in the order message, then previous_message", () => {
    const out = anonymise(sides, {
      ts: "3.0",
      previous_message: { ts: "1.0" },
      message: { ts: "2.0" },
    });
    expect(Object.keys(out)).toEqual(["ts", "message", "previous_message"]);
  });

  it("strips a chain of 3000 nested messages without overflowing the stack", () => {
    let event: SlackMessage = { ts: "1.0", text: "deepest" };
    for (let i = 0; i < 3000; i += 1) event = { ts: "2.0", message: event };
    let depth = 0;
    for (
      let m: SlackMessage | undefined = anonymise(sides, event);
      m !== undefined;
      m = m.message
    ) {
      depth += 1;
      expect(m.text === undefined || m.text === "recorded text").toBe(true);
    }
    expect(depth).toBe(3001);
  });

  it("refuses a message that holds itself", () => {
    const event: SlackMessage = { ts: "1.0" };
    event.message = event;
    expect(() => anonymise(sides, event)).toThrow("holds itself");
  });
});
