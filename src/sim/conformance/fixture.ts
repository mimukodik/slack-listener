// Recorded Slack events as test fixtures. Only the fields the core reads are
// kept; ids are mapped to the simulator's placeholders by side, and texts are
// replaced, so a fixture carries the shape of a real event and nothing else.

import type { SlackMessage } from "../../slack.ts";
import { people, watchedChannel, type AuthorLabel } from "../slack-fake.ts";

export type FixtureKind =
  | "join"
  | "top_level"
  | "thread_reply"
  | "edit"
  | "broadcast"
  | "delete";

export const fixtureKinds: readonly FixtureKind[] = [
  "join",
  "top_level",
  "thread_reply",
  "edit",
  "broadcast",
  "delete",
];

export interface Fixture {
  kind: FixtureKind;
  label: AuthorLabel;
  recordedAt: string;
  event: SlackMessage;
}

export interface Sides {
  channel: string;
  ownPeople: string[];
  otherPeople: string[];
  ownBots: string[];
  otherBots: string[];
}

function isAgent(message: SlackMessage): boolean {
  return (
    message.bot_id !== undefined ||
    message.app_id !== undefined ||
    message.subtype === "bot_message"
  );
}

export function labelOf(sides: Sides, message: SlackMessage): AuthorLabel {
  const user = message.user;
  const agent = isAgent(message);
  if (user !== undefined && sides.ownPeople.includes(user))
    return agent ? "own_agent" : "own_typed";
  if (user !== undefined && sides.otherPeople.includes(user))
    return agent ? "other_agent" : "other_person";
  if (user !== undefined && sides.ownBots.includes(user)) return "own_bot";
  if (user !== undefined && sides.otherBots.includes(user)) return "other_bot";
  return message.bot_id !== undefined ? "stranger_bot" : "stranger";
}

export function kindOf(event: SlackMessage): FixtureKind {
  if (event.subtype === "message_changed") return "edit";
  if (event.subtype === "message_deleted") return "delete";
  if (event.subtype === "thread_broadcast") return "broadcast";
  if (event.subtype === "channel_join" || event.subtype === "channel_leave")
    return "join";
  if (event.thread_ts !== undefined && event.thread_ts !== event.ts)
    return "thread_reply";
  return "top_level";
}

const userFor: Record<AuthorLabel, string | undefined> = {
  other_person: people.other,
  other_agent: people.other,
  other_bot: people.otherBot,
  own_typed: people.own,
  own_agent: people.own,
  own_bot: people.ownBot,
  stranger: people.stranger,
  stranger_bot: undefined,
};

// A message of the event and where it sits: its parent's place in the list and
// the place of the nested message it holds, if any, under each key.
type Visit = {
  readonly message: SlackMessage;
  readonly parent: number;
  readonly slot: "message" | "previous_message" | undefined;
  readonly stamps: readonly string[];
  inner: number | undefined;
  previous: number | undefined;
};

// The timestamps one message holds, read in the order the first pass read them.
function stampsOf(message: SlackMessage): string[] {
  const found: string[] = [];
  for (const value of [
    message.ts,
    message.thread_ts,
    message.latest_reply,
    message.edited?.ts,
  ])
    if (value !== undefined) found.push(value);
  return found;
}

// Every message of an event, outer first, each message's own `message` before
// its `previous_message`, found with a work list: the type allows any depth.
function visitAll(event: SlackMessage): Visit[] {
  const visits: Visit[] = [];
  const active = new Set<SlackMessage>();
  type Entry = { visit: Visit } | { leaving: SlackMessage };
  const first: Visit = {
    message: event,
    parent: -1,
    slot: undefined,
    stamps: stampsOf(event),
    inner: undefined,
    previous: undefined,
  };
  const stack: Entry[] = [{ visit: first }];
  for (let top = stack.pop(); top !== undefined; top = stack.pop()) {
    if ("leaving" in top) {
      active.delete(top.leaving);
      continue;
    }
    const { visit } = top;
    if (active.has(visit.message))
      throw new TypeError("anonymise: a message holds itself");
    active.add(visit.message);
    const at = visits.length;
    visits.push(visit);
    const parent = visits[visit.parent];
    if (parent !== undefined && visit.slot === "message") parent.inner = at;
    if (parent !== undefined && visit.slot === "previous_message")
      parent.previous = at;
    stack.push({ leaving: visit.message });
    const inner = visit.message.message;
    const previous = visit.message.previous_message;
    for (const [slot, message] of [
      ["previous_message", previous],
      ["message", inner],
    ] as const) {
      if (message !== undefined)
        stack.push({
          visit: {
            message,
            parent: at,
            slot,
            stamps: stampsOf(message),
            inner: undefined,
            previous: undefined,
          },
        });
    }
  }
  return visits;
}

// Timestamps are renumbered in their real order, so a reply stays after its parent.
function renumber(visits: readonly Visit[]): (value: string) => string {
  const found = new Set<string>();
  for (const { stamps } of visits) for (const value of stamps) found.add(value);
  const order = [...found].sort((a, b) => Number(a) - Number(b));
  return (value) =>
    `1794900000.${String(order.indexOf(value) + 1).padStart(6, "0")}`;
}

// One message with its nested messages already stripped.
function stripOne(
  sides: Sides,
  ts: (value: string) => string,
  message: SlackMessage,
  nested: {
    inner?: SlackMessage | undefined;
    previous?: SlackMessage | undefined;
  },
): SlackMessage {
  const label = labelOf(sides, message);
  const mapped = userFor[label];
  // Only the fields the core reads, in the order the recorded fixtures use.
  return {
    ...(message.type !== undefined && { type: message.type }),
    ...(message.subtype !== undefined && { subtype: message.subtype }),
    ...(message.channel !== undefined && {
      channel: message.channel === sides.channel ? watchedChannel : "COTHER001",
    }),
    ...(message.user !== undefined && mapped !== undefined && { user: mapped }),
    ...(message.bot_id !== undefined && { bot_id: "BRECORDED" }),
    ...(message.app_id !== undefined && { app_id: "ARECORDED" }),
    ...(message.text !== undefined && { text: "recorded text" }),
    ts: ts(message.ts),
    ...(message.thread_ts !== undefined && {
      thread_ts: ts(message.thread_ts),
    }),
    ...(message.latest_reply !== undefined && {
      latest_reply: ts(message.latest_reply),
    }),
    ...(message.reply_count !== undefined && {
      reply_count: message.reply_count,
    }),
    ...(message.edited !== undefined && {
      edited: {
        ts: ts(message.edited.ts),
        ...(message.edited.user !== undefined && { user: mapped ?? "" }),
      },
    }),
    ...(nested.inner !== undefined && { message: nested.inner }),
    ...(nested.previous !== undefined && {
      previous_message: nested.previous,
    }),
  };
}

/** Keeps the core's fields, maps ids by side, replaces text and timestamps. */
export function anonymise(sides: Sides, event: SlackMessage): SlackMessage {
  const visits = visitAll(event);
  const ts = renumber(visits);
  // Each nested message comes after its parent in the list, so walking the
  // list backwards strips every message after the ones it holds.
  const stripped: SlackMessage[] = [];
  for (let at = visits.length - 1; at >= 0; at -= 1) {
    const visit = visits[at];
    if (visit === undefined) continue;
    const inner = visit.inner === undefined ? undefined : stripped[visit.inner];
    const previous =
      visit.previous === undefined ? undefined : stripped[visit.previous];
    stripped[at] = stripOne(sides, ts, visit.message, { inner, previous });
  }
  return stripped[0] ?? stripOne(sides, ts, event, {});
}

/** The label that matters for an event: the author of the message it is about. */
export function authorOf(event: SlackMessage): SlackMessage {
  return event.message ?? event.previous_message ?? event;
}
