// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * `tradingagents acp`: the Agent Client Protocol on stdio, for editors and other clients that hold the
 * conversation themselves. Each protocol session is a saved session, resumed by its id; each prompt is one
 * question, asked in the session's mode (auto, or plan to be shown a research plan first). A question asked
 * while one runs waits its turn, as in the terminal.
 */
import type { Readable } from "node:stream";
import { COMMANDS_UPDATE, clearedUpdates, isClear, replayUpdates } from "../cn/acp.js";
import { openServers, type SessionTools, setupOf } from "../cn/acp-mcp.js";
import {
  APP_NAME,
  APP_TITLE,
  type EventEnvelope,
  errorText,
  type Mode,
  VERSION,
} from "../contracts/index.js";
import type { Session, TurnOutcome } from "../engine/index.js";
import type { Tool } from "../tools/tool.js";
import { peerOf, RPC, RpcError, type Sink, serve } from "./rpc.js";
import { promptUsage, TurnUpdates } from "./updates.js";

const PROTOCOL_VERSION = 1;

/** The modes a session offers, as a client lists them. */
const MODES: { id: Mode; name: string; description: string }[] = [
  { id: "auto", name: "Auto", description: "Decides how deep to go and which agents to ask." },
  {
    id: "plan",
    name: "Plan",
    description: "Replies with a research plan first; ask it to carry the plan out.",
  },
];

/** A session as the protocol uses it. */
export type AcpSession = Pick<Session, "id" | "ask" | "close" | "replay">;

/** A session opened: the model it runs on (`provider/model`), and that model's context window, when known. */
export type AcpOpened = { session: AcpSession; model: string; window?: number };

/** Opens sessions: a new one, or a saved one by its id, with the tools of the client's MCP servers. */
export type AcpSessions = {
  start(tools: Tool[]): Promise<AcpOpened>;
  resume(id: string, tools: Tool[]): Promise<AcpOpened>;
  /** One page of the saved sessions, as `session/list` answers. */
  list(params: unknown): Promise<object>;
  /** Every event a saved session recorded. */
  history(id: string): Promise<EventEnvelope[]>;
};

type Open = {
  /** The id the client knows it by; after /clear the session itself is another. */
  id: string;
  session: AcpSession;
  model: string;
  window: number | undefined;
  mode: Mode;
  /** The MCP servers the client gave the session; they outlive a /clear. */
  mcp: SessionTools;
  /** The results the session recorded, which an answer may cite. */
  recorded: Set<string>;
  /** The question running or waiting, which the next one waits for. */
  queue: Promise<unknown>;
  /** Stops the question running and those waiting. */
  stop: AbortController;
};

/** Serve the protocol on `input` and `output` until the input ends; every session is closed then. */
export async function serveAcp(sessions: AcpSessions, input: Readable, output: Sink): Promise<number> {
  const peer = peerOf(output);
  const open = new Map<string, Open>();
  const update = (sessionId: string, update: object) => peer.notify("session/update", { sessionId, update });

  const held = (params: unknown): Open => {
    const id = field(params, "sessionId");
    const found = open.get(id);
    if (!found) throw new RpcError(RPC.invalidParams, `No open session ${id}.`);
    return found;
  };
  /** Open a session in the folder and with the MCP servers `params` give. */
  const openWith = async (params: unknown, start: (tools: Tool[]) => Promise<AcpOpened>) => {
    let id = "";
    const mcp = await openServers(setupOf(params), (asked, signal) =>
      peer.request("session/request_permission", { sessionId: id, ...asked }, signal),
    );
    try {
      const entry = opened(await opening(() => start(mcp.tools)), mcp);
      id = entry.id;
      return entry;
    } catch (error) {
      await mcp.close();
      throw error;
    }
  };
  const opened = ({ session, model, window }: AcpOpened, mcp: SessionTools) => {
    const { events } = session.replay;
    const entry: Open = {
      id: session.id,
      session,
      model,
      window,
      // A resumed session goes on in the mode its last question was asked in.
      mode: lastMode(events) ?? "auto",
      mcp,
      recorded: new Set(recordedIds(events)),
      queue: Promise.resolve(),
      stop: new AbortController(),
    };
    open.set(session.id, entry);
    // Sent once the request that opened it is answered: the client knows the session only then.
    setTimeout(() => update(entry.id, COMMANDS_UPDATE), 0);
    return entry;
  };
  /** `/clear`: the client's session goes on in a new saved one, its mode kept. */
  const clear = async (entry: Open) => {
    const earlier = entry.session;
    const { session, model, window } = await opening(() => sessions.start(entry.mcp.tools));
    Object.assign(entry, { session, model, window, recorded: new Set<string>() });
    await earlier.close();
    for (const body of clearedUpdates(earlier.id, session.id, window)) update(entry.id, body);
    update(entry.id, { sessionUpdate: "config_option_update", configOptions: configOptions(entry) });
  };
  // The mode and the model, both as session config options and as the older modes and models. The model
  // is the one its settings chose; it is changed there (`/model` in the terminal), not here.
  const configOptions = (entry: Open) => [
    {
      id: "mode",
      name: "Mode",
      category: "mode",
      type: "select",
      currentValue: entry.mode,
      options: MODES.map(({ id, name, description }) => ({ value: id, name, description })),
    },
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: entry.model,
      options: [{ value: entry.model, name: entry.model }],
    },
  ];
  const state = (entry: Open) => ({
    configOptions: configOptions(entry),
    modes: { currentModeId: entry.mode, availableModes: MODES },
    models: { currentModelId: entry.model, availableModels: [{ modelId: entry.model, name: entry.model }] },
  });
  const setMode = (entry: Open, mode: string) => {
    if (!MODES.some((offered) => offered.id === mode))
      throw new RpcError(RPC.invalidParams, `No mode ${mode}: auto or plan.`);
    entry.mode = mode as Mode;
  };
  const setModel = (entry: Open, model: string) => {
    if (model !== entry.model)
      throw new RpcError(RPC.invalidParams, `Choose the model in ${APP_NAME}'s own settings: /model.`);
  };
  const close = async (id: string) => {
    const entry = open.get(id);
    if (!entry) return;
    open.delete(id);
    entry.stop.abort();
    await entry.queue.catch(() => {});
    await Promise.allSettled([entry.mcp.close(), entry.session.close()]);
  };

  const prompt = async (params: unknown) => {
    const entry = held(params);
    const question = promptText(params);
    if (!question.trim()) throw new RpcError(RPC.invalidParams, "The question is empty.");
    const { signal } = entry.stop;
    const asked = entry.queue.then(async () => {
      if (signal.aborted) return undefined;
      // A server that could not be used is said once, ahead of the first answer.
      for (const problem of entry.mcp.problems.splice(0))
        update(entry.id, {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: `> ${problem}\n\n` },
        });
      if (isClear(question)) {
        await clear(entry);
        return "cleared" as const;
      }
      return ask(entry, question, signal, (body) => update(entry.id, body));
    });
    entry.queue = asked.catch(() => {});
    const outcome = await asked;
    if (outcome === "cleared") return { stopReason: "end_turn" };
    if (!outcome || outcome.status === "cancelled") return { stopReason: "cancelled" };
    if (outcome.status === "failed") {
      const error = outcome.error;
      throw new RpcError(
        error?.kind === "auth" ? RPC.authRequired : RPC.internal,
        error?.message ?? "The question failed.",
      );
    }
    const stopReason =
      outcome.status === "capped"
        ? outcome.cap === "tokens"
          ? "max_tokens"
          : outcome.cap === "steps" || outcome.cap === "subagents"
            ? "max_turn_requests"
            : "end_turn"
        : "end_turn";
    return { stopReason, usage: promptUsage(outcome.usage) };
  };

  const requests = {
    initialize: () => ({
      protocolVersion: PROTOCOL_VERSION,
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: { image: false, audio: false, embeddedContext: false },
        mcpCapabilities: { http: false, sse: false },
        sessionCapabilities: { list: {}, resume: {}, close: {} },
      },
      authMethods: [],
      agentInfo: { name: APP_NAME, title: APP_TITLE, version: VERSION },
    }),
    "session/new": async (params: unknown) => {
      const entry = await openWith(params, (tools) => sessions.start(tools));
      return { sessionId: entry.id, ...state(entry) };
    },
    "session/list": (params: unknown) => sessions.list(params),
    "session/load": async (params: unknown) => {
      const id = field(params, "sessionId");
      const entry = open.get(id) ?? (await openWith(params, (tools) => sessions.resume(id, tools)));
      const events = await opening(() => sessions.history(entry.session.id));
      for (const body of replayUpdates(events)) update(id, body);
      return state(entry);
    },
    "session/resume": async (params: unknown) => {
      const id = field(params, "sessionId");
      const entry = open.get(id) ?? (await openWith(params, (tools) => sessions.resume(id, tools)));
      return state(entry);
    },
    "session/close": async (params: unknown) => {
      await close(field(params, "sessionId"));
      return {};
    },
    "session/set_mode": (params: unknown) => {
      setMode(held(params), field(params, "modeId"));
      return {};
    },
    "session/set_config_option": (params: unknown) => {
      const entry = held(params);
      const id = field(params, "configId");
      const value = field(params, "value");
      if (id === "mode") setMode(entry, value);
      else if (id === "model") setModel(entry, value);
      else throw new RpcError(RPC.invalidParams, `No option ${id}: mode or model.`);
      return { configOptions: configOptions(entry) };
    },
    "session/set_model": (params: unknown) => {
      setModel(held(params), field(params, "modelId"));
      return {};
    },
    "session/prompt": prompt,
  };
  const notifications = {
    "session/cancel": (params: unknown) => {
      const entry = open.get(field(params, "sessionId"));
      if (!entry) return;
      // The running question and those waiting stop; the next prompt starts afresh.
      entry.stop.abort();
      entry.stop = new AbortController();
    },
  };

  try {
    // A client that has gone reads no answer: what still runs stops rather than answering into the void.
    const ended = () => {
      for (const entry of open.values()) entry.stop.abort();
    };
    await serve(input, output, { requests, notifications, answered: peer.answered, ended });
  } finally {
    await Promise.allSettled([...open.keys()].map(close));
  }
  return 0;
}

/** Ask `question` in the session's mode, sending its updates as they come; its outcome once it has ended. */
async function ask(
  entry: Open,
  question: string,
  signal: AbortSignal,
  send: (update: object) => void,
): Promise<TurnOutcome> {
  const turn = entry.session.ask(question, { signal, mode: entry.mode });
  const updates = new TurnUpdates(entry.recorded, entry.window);
  for await (const envelope of turn.events) for (const update of updates.add(envelope)) send(update);
  const outcome = await turn.outcome;
  if (outcome.status !== "failed") for (const update of updates.finish()) send(update);
  return outcome;
}

/** A session that cannot be opened is refused with why (held elsewhere, missing, damaged, no model). */
async function opening<T>(open: () => Promise<T>): Promise<T> {
  try {
    return await open();
  } catch (error) {
    throw new RpcError(RPC.internal, errorText(error));
  }
}

/** The prompt's text: its text blocks, and the address of each resource it links. */
function promptText(params: unknown): string {
  const blocks = (params as { prompt?: unknown })?.prompt;
  if (!Array.isArray(blocks))
    throw new RpcError(RPC.invalidParams, "prompt must be a list of content blocks.");
  return blocks
    .flatMap((block: { type?: unknown; text?: unknown; uri?: unknown }) =>
      block?.type === "text" && typeof block.text === "string"
        ? [block.text]
        : block?.type === "resource_link" && typeof block.uri === "string"
          ? [block.uri]
          : [],
    )
    .join("\n\n");
}

function field(params: unknown, name: string): string {
  const value = (params as Record<string, unknown> | null)?.[name];
  if (typeof value !== "string" || !value) throw new RpcError(RPC.invalidParams, `${name} is required.`);
  return value;
}

function lastMode(events: readonly EventEnvelope[]): Mode | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]?.event;
    if (event?.type === "turn.started") return event.mode;
  }
  return undefined;
}

function recordedIds(events: readonly EventEnvelope[]): string[] {
  return events.flatMap(({ event }) =>
    event.type === "tool.completed" && event.evidence ? [event.evidence] : [],
  );
}
