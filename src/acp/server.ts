// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * `tradingagents acp`: the Agent Client Protocol on stdio, for editors and other clients that hold the
 * conversation themselves. Each protocol session is a saved session, resumed by its id; each prompt is one
 * question, asked in the session's mode (auto, or plan to be shown a research plan first). A question asked
 * while one runs waits its turn, as in the terminal.
 */
import type { Readable } from "node:stream";
import {
  APP_NAME,
  APP_TITLE,
  type EventEnvelope,
  errorText,
  type Mode,
  VERSION,
} from "../contracts/index.js";
import type { Session, TurnOutcome } from "../engine/index.js";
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

/** Opens sessions: a new one, or a saved one by its id. */
export type AcpSessions = {
  start(): Promise<AcpOpened>;
  resume(id: string): Promise<AcpOpened>;
};

type Open = {
  session: AcpSession;
  model: string;
  window: number | undefined;
  mode: Mode;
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
  const opened = ({ session, model, window }: AcpOpened) => {
    const { events } = session.replay;
    const entry: Open = {
      session,
      model,
      window,
      // A resumed session goes on in the mode its last question was asked in.
      mode: lastMode(events) ?? "auto",
      recorded: new Set(recordedIds(events)),
      queue: Promise.resolve(),
      stop: new AbortController(),
    };
    open.set(session.id, entry);
    return entry;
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
    await entry.session.close();
  };

  const prompt = async (params: unknown) => {
    const entry = held(params);
    const question = promptText(params);
    if (!question.trim()) throw new RpcError(RPC.invalidParams, "The question is empty.");
    const { signal } = entry.stop;
    const asked = entry.queue.then(() => {
      if (signal.aborted) return undefined;
      return ask(entry, question, signal, (body) => update(entry.session.id, body));
    });
    entry.queue = asked.catch(() => {});
    const outcome = await asked;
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
        loadSession: false,
        promptCapabilities: { image: false, audio: false, embeddedContext: false },
        mcpCapabilities: { http: false, sse: false },
        sessionCapabilities: { resume: {}, close: {} },
      },
      authMethods: [],
      agentInfo: { name: APP_NAME, title: APP_TITLE, version: VERSION },
    }),
    "session/new": async () => {
      const entry = opened(await opening(() => sessions.start()));
      return { sessionId: entry.session.id, ...state(entry) };
    },
    "session/resume": async (params: unknown) => {
      const id = field(params, "sessionId");
      const entry = open.get(id) ?? opened(await opening(() => sessions.resume(id)));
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
    await serve(input, output, { requests, notifications, ended });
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
