// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";
import { peerOf, serve } from "../../src/acp/rpc.js";
import { openServers, payloadOf, type SessionTools, setupOf } from "../../src/cn/acp-mcp.js";
import { ToolRegistry } from "../../src/tools/registry.js";
import { inputSchema } from "../../src/tools/tool.js";

const SCRIPT = join(import.meta.dir, "fake-mcp-server.mjs");
const cwd = realpathSync(mkdtempSync(join(tmpdir(), "acp-mcp-")));
const opened: SessionTools[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((one) => one.close()));
  rmSync(join(cwd, "log"), { force: true });
});

const server = (name: string, env: Record<string, string> = {}) => ({
  name,
  command: process.execPath,
  args: [SCRIPT],
  env: Object.entries(env).map(([name, value]) => ({ name, value })),
});
async function start(mcpServers: object[], answers: string[] = []) {
  const asked: { toolCall: object }[] = [];
  const session = await openServers(setupOf({ cwd, mcpServers }), async (params) => {
    asked.push(params);
    const optionId = answers.shift();
    return { outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" } };
  });
  opened.push(session);
  const registry = new ToolRegistry(session.tools);
  const names = new Set(session.tools.map((tool) => tool.name));
  const run = (name: string, args: Record<string, string>, signal = new AbortController().signal) =>
    registry.execute({ callId: "c1", name, args } as never, names, { signal });
  return { session, asked, run };
}

describe("a client's MCP servers", () => {
  test("run in the session's folder, with the given environment and none of the app's own", async () => {
    process.env.APP_SECRET = "hidden";
    try {
      const { session, asked, run } = await start([server("my files", { KEY: "given" })]);
      expect(session.problems).toEqual([]);
      expect(session.tools.map((tool) => tool.name)).toEqual([
        "mcp__my_files__where",
        "mcp__my_files__save_note",
      ]);
      const { output, failure } = await run("mcp__my_files__where", { id: "x" });
      expect(failure).toBeUndefined();
      expect(output).toContain(
        JSON.stringify({ cwd, root: pathToFileURL(cwd).href, key: "given", leaked: null }),
      );
      expect(asked).toEqual([]);
    } finally {
      delete process.env.APP_SECRET;
    }
  });

  test("the model reads the server's own schema", async () => {
    const { session } = await start([server("s")]);
    expect(inputSchema(session.tools[0] as never)).toMatchObject({
      type: "object",
      properties: { id: { $ref: "#/$defs/Id" } },
      required: ["id"],
      $defs: { Id: { type: "string" } },
    });
  });

  test("a tool not marked read-only waits for the user, who may allow it once, always, or not", async () => {
    const { asked, run } = await start([server("s")], ["reject", "once", "always"]);
    const save = () => run("mcp__s__save_note", {});
    expect((await save()).output).toContain("did not allow");
    expect((await save()).output).toContain("saved");
    expect((await save()).output).toContain("saved");
    expect((await save()).output).toContain("saved");
    expect(asked).toHaveLength(3);
    expect(asked[0]?.toolCall).toMatchObject({ toolCallId: "c1", title: "s: save.note" });
  });

  test("a client that dismisses the question has not allowed the call", async () => {
    const { run } = await start([server("s")]);
    expect((await run("mcp__s__save_note", {})).failure).toBe("refused");
  });

  test("a tool's failure is told to the model, and a cancelled call returns", async () => {
    const { run } = await start([server("s")], ["always"]);
    expect((await run("mcp__s__save_note", { bad: "1" })).output).toContain("disk full");
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 20);
    expect((await run("mcp__s__save_note", { hang: "1" }, stop.signal)).failure).toBe("cancelled");
  });

  test("one that cannot be used is a problem to show, and the others still serve", async () => {
    const { session } = await start([
      server("broken", { FAIL: "1" }),
      { ...server("missing"), command: "/no/such/program" },
      { type: "http", name: "web", url: "https://example.com", headers: [] },
      server("good"),
    ]);
    expect(session.tools).toHaveLength(2);
    expect(session.problems).toHaveLength(3);
    expect(session.problems.join("\n")).toMatch(
      /web .*only stdio[\s\S]*broken .*no licence[\s\S]*missing .*could not be started/,
    );
  });

  test("two of one name keep their tools apart, and closing ends the server", async () => {
    const LOG = join(cwd, "log");
    const { session } = await start([server("s", { LOG }), server("s")]);
    expect(new Set(session.tools.map((tool) => tool.name)).size).toBe(4);
    await session.close();
    expect(existsSync(LOG)).toBe(true);
  });
});

test("the setup is checked", () => {
  expect(() => setupOf({ cwd: "work", mcpServers: [] })).toThrow("absolute");
  expect(() => setupOf({ cwd, mcpServers: [{ name: "x" }] })).toThrow("not valid");
  expect(setupOf(undefined).servers).toEqual([]);
});

test("a result is its data when it has some, else its text", () => {
  expect(payloadOf({ structuredContent: { a: 1 }, content: [] })).toEqual({ data: { a: 1 } });
  expect(payloadOf({ content: [{ type: "text", text: "[1,2]" }] })).toEqual({ data: [1, 2] });
  expect(payloadOf({ content: [{ type: "text", text: "12" }, { type: "image" }] })).toEqual({
    text: "12\n[image: not shown]",
  });
});

test("a request to the client gets the answer with its id, or ends with its signal", async () => {
  const input = new PassThrough();
  const sent: { id: string }[] = [];
  const peer = peerOf({ write: (line) => sent.push(JSON.parse(line)) });
  const served = serve(
    input,
    { write: () => {} },
    { requests: {}, notifications: {}, answered: peer.answered },
  );
  const { signal } = new AbortController();
  const [one, two] = [peer.request("a", {}, signal), peer.request("b", {}, signal)];
  input.write(
    `${JSON.stringify({ id: sent[1]?.id, result: 2 })}\n${JSON.stringify({ id: sent[0]?.id, result: 1 })}\n`,
  );
  expect(await Promise.all([one, two])).toEqual([1, 2]);
  await expect(peer.request("c", {}, AbortSignal.timeout(5))).rejects.toThrow("cancelled");
  input.end();
  await served;
});
