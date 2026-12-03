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

/** Keeps the core's fields, maps ids by side, replaces text and timestamps. */
export function anonymise(sides: Sides, event: SlackMessage): SlackMessage {
  // Timestamps are renumbered in their real order, so a reply stays after its parent.
  const found = new Set<string>();
  const collect = (message: SlackMessage | undefined): void => {
    if (message === undefined) return;
    for (const value of [
      message.ts,
      message.thread_ts,
      message.latest_reply,
      message.edited?.ts,
    ])
      if (value !== undefined) found.add(value);
    collect(message.message);
    collect(message.previous_message);
  };
  collect(event);
  const order = [...found].sort((a, b) => Number(a) - Number(b));
  const ts = (value: string) =>
    `1794900000.${String(order.indexOf(value) + 1).padStart(6, "0")}`;
  const strip = (message: SlackMessage): SlackMessage => {
    const label = labelOf(sides, message);
    const mapped = userFor[label];
    // Only the fields the core reads, in the order the recorded fixtures use.
    return {
      ...(message.type !== undefined && { type: message.type }),
      ...(message.subtype !== undefined && { subtype: message.subtype }),
      ...(message.channel !== undefined && {
        channel:
          message.channel === sides.channel ? watchedChannel : "COTHER001",
      }),
      ...(message.user !== undefined &&
        mapped !== undefined && { user: mapped }),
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
      ...(message.message !== undefined && { message: strip(message.message) }),
      ...(message.previous_message !== undefined && {
        previous_message: strip(message.previous_message),
      }),
    };
  };
  return strip(event);
}

/** The label that matters for an event: the author of the message it is about. */
export function authorOf(event: SlackMessage): SlackMessage {
  return event.message ?? event.previous_message ?? event;
}
