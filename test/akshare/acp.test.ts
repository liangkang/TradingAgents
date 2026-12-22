// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { type AcpSession, serveAcp } from "../../src/acp/server.js";
import { isClear, replayUpdates, savedEvents, sessionPage } from "../../src/cn/acp.js";
import type { EventEnvelope } from "../../src/contracts/index.js";
import { newSessionId } from "../../src/engine/engine.js";
import { fileOf } from "../../src/engine/session.js";

const usage = { inputTokens: 1, outputTokens: 1 };
const events = (...list: object[]) =>
  list.map((event, seq) => ({ seq, turn: "t1", run: "r1", event })) as unknown as EventEnvelope[];
const turn = (question: string, answer: string) => [
  { type: "turn.started", question, mode: "plan" },
  { type: "model.text.delta", text: answer },
  { type: "turn.completed", answer, usage, durationMs: 1 },
];
const text = (updates: { sessionUpdate: string }[], kind: string) =>
  updates
    .filter((u) => u.sessionUpdate === kind)
    .map((u) => (u as never as { content: { text: string } }).content.text);

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function home(): string {
  const dir = mkdtempSync(join(tmpdir(), "acp-"));
  dirs.push(dir);
  return dir;
}
function save(dir: string, id: string, list: EventEnvelope[], at: number) {
  const lines = [
    { kind: "session", id, created: "2026-01-01T00:00:00.000Z" },
    ...list.map((envelope) => ({ kind: "event", envelope })),
  ];
  mkdirSync(dirname(fileOf(dir, id)), { recursive: true });
  writeFileSync(fileOf(dir, id), `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
  utimesSync(fileOf(dir, id), at, at);
}

describe("replayUpdates", () => {
  test("shows every question and answer once, in order, without notices", () => {
    const shown = replayUpdates(
      events(
        ...turn("one", "first"),
        { type: "notice", level: "warn", text: "old" },
        ...turn("two", "second"),
      ),
    );
    expect(text(shown, "user_message_chunk")).toEqual(["one", "two"]);
    expect(text(shown, "agent_message_chunk")).toEqual(["first", "second"]);
  });

  test("a call that never finished is shown as failed", () => {
    const shown = replayUpdates(
      events(
        { type: "turn.started", question: "q", mode: "auto" },
        { type: "tool.called", call: "c1", name: "prices", args: {}, label: "" },
      ),
    );
    expect(shown.at(-1)).toEqual({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "failed" });
  });
});

describe("saved sessions", () => {
  test("lists in pages, newest first, without the ones nothing was asked in", async () => {
    const dir = home();
    const ids = Array.from({ length: 52 }, () => newSessionId());
    for (const [i, id] of ids.entries())
      save(dir, id, i === 1 ? [] : events(...turn(`q${i}`, "a")), 1_000_000 - i);
    type Page = { sessions: { sessionId: string; cwd: string; title: string }[]; nextCursor?: string };
    const first = (await sessionPage(dir, { cwd: "/work" })) as Page;
    expect(first.sessions).toHaveLength(49);
    expect(first.sessions[0]).toMatchObject({ sessionId: ids[0], cwd: "/work", title: "q0" });
    const second = (await sessionPage(dir, { cursor: first.nextCursor })) as Page;
    expect(second.sessions.map((s) => s.sessionId)).toEqual(ids.slice(50));
    expect(second.nextCursor).toBeUndefined();
    await expect(sessionPage(dir, { cursor: "x" })).rejects.toThrow("cursor");
  });

  test("a saved session's events are read whole", async () => {
    const dir = home();
    const id = newSessionId();
    save(dir, id, events(...turn("q", "a")), 1);
    expect(await savedEvents(dir, id)).toHaveLength(3);
  });
});

test("only the bare command clears", () => {
  expect(isClear(" /clear \n")).toBe(true);
  expect(isClear("/clear up this chart")).toBe(false);
});

describe("serveAcp", () => {
  /** Runs `calls` one after another against sessions s1, s2, ...; every message sent, and what was asked. */
  async function run(calls: [string, object][]) {
    // biome-ignore lint/suspicious/noExplicitAny: messages of any method, read field by field.
    const sent: Record<string, any>[] = [];
    const asked: string[] = [];
    const closed: string[] = [];
    let count = 0;
    const session = (id: string) =>
      ({
        id,
        replay: { events: [], interrupted: false },
        close: async () => void closed.push(id),
        ask: (question: string) => {
          asked.push(`${id}: ${question}`);
          return {
            events: (async function* () {
              yield* events(...turn(question, "ok"));
            })(),
            outcome: Promise.resolve({ status: "completed", usage }),
          };
        },
      }) as unknown as AcpSession;
    const input = new PassThrough();
    const waiting = new Map<number, () => void>();
    const output = {
      write(line: string) {
        const message = JSON.parse(line);
        sent.push(message);
        waiting.get(message.id)?.();
      },
    };
    const served = serveAcp(
      {
        start: async () => ({ session: session(`s${++count}`), model: "p/m", window: 100 }),
        resume: async (id) => ({ session: session(id), model: "p/m" }),
        list: async () => ({ sessions: [] }),
        history: async () => events(...turn("before", "then")),
      },
      input,
      output,
    );
    for (const [i, [method, params]] of calls.entries()) {
      const answered = new Promise<void>((resolve) => waiting.set(i, resolve));
      input.write(`${JSON.stringify({ jsonrpc: "2.0", id: i, method, params })}\n`);
      await answered;
      await Bun.sleep(5);
    }
    input.end();
    await served;
    return { sent, asked, closed };
  }
  const ask = (sessionId: string, words: string): [string, object] => [
    "session/prompt",
    { sessionId, prompt: [{ type: "text", text: words }] },
  ];

  test("/clear moves the client's session to a new one, under the id the client has", async () => {
    const { sent, asked, closed } = await run([
      ["session/new", {}],
      ["session/set_mode", { sessionId: "s1", modeId: "plan" }],
      ask("s1", "a"),
      ask("s1", "/clear"),
      ask("s1", "b"),
    ]);
    expect(asked).toEqual(["s1: a", "s2: b"]);
    expect(closed).toEqual(["s1", "s2"]);
    const updates = sent.filter((m) => m.method === "session/update").map((m) => m.params);
    expect(updates.every((p) => p.sessionId === "s1")).toBe(true);
    const config = updates.find((p) => p.update.sessionUpdate === "config_option_update");
    expect(config?.update.configOptions[0].currentValue).toBe("plan");
    expect(sent.find((m) => m.id === 3)?.result).toEqual({ stopReason: "end_turn" });
  });

  test("the commands are offered once the client knows the session", async () => {
    const { sent } = await run([["session/new", {}]]);
    expect(sent[0]?.result.sessionId).toBe("s1");
    expect(sent[1]?.params.update.availableCommands[0].name).toBe("clear");
  });

  test("session/load shows the conversation before it answers", async () => {
    const { sent } = await run([["session/load", { sessionId: "old" }]]);
    const answer = sent.findIndex((m) => m.id === 0);
    const shown = sent.slice(0, answer).map((m) => m.params.update);
    expect(text(shown, "user_message_chunk")).toEqual(["before"]);
    expect(text(shown, "agent_message_chunk")).toEqual(["then"]);
    expect(sent[answer]?.result.modes.currentModeId).toBe("auto");
  });
});
