// SPDX-License-Identifier: Apache-2.0
/**
 * What this fork adds to the Agent Client Protocol server (src/acp/server.ts): the saved sessions as
 * `session/list` gives them, a saved conversation shown again for `session/load`, and the `/clear` command.
 */
import { RPC, RpcError } from "../acp/rpc.js";
import { type SessionUpdate, TurnUpdates } from "../acp/updates.js";
import type { EventEnvelope } from "../contracts/index.js";
import { fileOf, listSessions, type SessionSummary } from "../engine/session.js";
import { readLog } from "../store/log.js";

/** The sessions one `session/list` answer holds at most. */
const PAGE = 50;

/** The commands a client offers after a slash. */
export const COMMANDS_UPDATE: SessionUpdate = {
  sessionUpdate: "available_commands_update",
  availableCommands: [
    { name: "clear", description: "Clear the context: go on in a new session; the earlier one stays saved" },
  ],
};

/** Whether a prompt is the bare `/clear` command; with more text it is a question like any other. */
export function isClear(prompt: string): boolean {
  return /^\/clear$/i.test(prompt.trim());
}

/** What a client shows once `/clear` has moved the conversation from session `from` to session `to`. */
export function clearedUpdates(from: string, to: string, window: number | undefined): SessionUpdate[] {
  return [
    {
      sessionUpdate: "agent_message_chunk",
      content: {
        type: "text",
        text: `Context cleared. This conversation goes on as session ${to}; the earlier one is saved as ${from}.`,
      },
    },
    ...(window ? [{ sessionUpdate: "usage_update", used: 0, size: window }] : []),
  ];
}

/**
 * One page of the sessions kept in `dir`, newest first. A session belongs to no folder, so it is listed under
 * whichever one the client asks for. Sessions nothing was asked in are left out.
 */
export async function sessionPage(dir: string, params: unknown) {
  const { cwd, cursor } = (params ?? {}) as { cwd?: unknown; cursor?: unknown };
  if (cursor != null && !(typeof cursor === "string" && /^\d{1,9}$/.test(cursor)))
    throw new RpcError(RPC.invalidParams, "The cursor is not one session/list gave.");
  const from = Number(cursor ?? 0);
  // One more than the page, to know whether another follows.
  const found = (await listSessions(dir, { limit: from + PAGE + 1 })).slice(from);
  const folder = typeof cwd === "string" && cwd ? cwd : process.cwd();
  return {
    sessions: found
      .slice(0, PAGE)
      .filter((one) => one.title || one.turns)
      .map((one) => sessionInfo(one, folder)),
    ...(found.length > PAGE ? { nextCursor: String(from + PAGE) } : {}),
  };
}

function sessionInfo({ id, title, updated }: SessionSummary, cwd: string) {
  const words = [...title.replace(/\s+/g, " ").trim()];
  const short = words.length > 100 ? `${words.slice(0, 99).join("")}…` : words.join("");
  return { sessionId: id, cwd, ...(short ? { title: short } : {}), updatedAt: updated.toISOString() };
}

/** Every event session `id` recorded: a resumed session itself holds only those of its last turns. */
export async function savedEvents(dir: string, id: string): Promise<EventEnvelope[]> {
  const entries = (await readLog(fileOf(dir, id))) as ({ kind?: string; envelope?: EventEnvelope } | null)[];
  return entries.flatMap((entry) => (entry?.kind === "event" && entry.envelope ? [entry.envelope] : []));
}

/** A recorded conversation as the updates that show it again: each question, then its turn as it ran. */
export function replayUpdates(events: readonly EventEnvelope[]): SessionUpdate[] {
  const shown: SessionUpdate[] = [];
  const recorded = new Set<string>();
  let turn: TurnUpdates | undefined;
  /** The turn's calls with no result yet. */
  const calls = new Set<string>();
  const show = (updates: SessionUpdate[]) => {
    for (const update of updates) {
      const call = String(update.toolCallId);
      if (update.sessionUpdate === "tool_call") calls.add(call);
      else if (update.status === "completed" || update.status === "failed") calls.delete(call);
      shown.push(update);
    }
  };
  const end = () => {
    if (turn) show(turn.finish());
    turn = undefined;
    // A turn cut short leaves calls that will never finish.
    show(
      [...calls].map((toolCallId) => ({ sessionUpdate: "tool_call_update", toolCallId, status: "failed" })),
    );
  };
  for (const envelope of events) {
    const { event } = envelope;
    if (event.type === "turn.started") {
      end();
      turn = new TurnUpdates(recorded, undefined);
      shown.push({ sessionUpdate: "user_message_chunk", content: { type: "text", text: event.question } });
    } else if (event.type !== "notice" && turn) show(turn.add(envelope));
  }
  end();
  return shown;
}
