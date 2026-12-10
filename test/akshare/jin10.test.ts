// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AkshareBridge } from "../../src/data/akshare/bridge.ts";
import type { CodeNames } from "../../src/data/akshare/names.ts";
import { news } from "../../src/data/akshare/news.ts";
import { eventData, type Jin10Client, jin10Client, jin10Token } from "../../src/data/jin10/client.ts";
import { jin10News } from "../../src/data/jin10/news.ts";
import { jin10Quotes } from "../../src/data/jin10/quotes.ts";

/** A fake of Jin10's endpoint: answers each JSON-RPC method, as server-sent events, and keeps what was sent. */
function server(answer: (method: string, params: Record<string, unknown>) => unknown, status = 200) {
  const sent: { method: string; params: Record<string, unknown>; auth: string | null }[] = [];
  const fetch = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as {
      id?: number;
      method: string;
      params?: Record<string, unknown>;
    };
    sent.push({
      method: body.method,
      params: body.params ?? {},
      auth: new Headers(init.headers).get("authorization"),
    });
    if (status !== 200) return new Response("invalid token: token not found", { status });
    if (body.id === undefined) return new Response("", { status: 202 });
    const result = answer(body.method, body.params ?? {});
    return new Response(
      `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: body.id, result })}\n\n`,
      {
        headers: { "content-type": "text/event-stream" },
      },
    );
  }) as unknown as typeof globalThis.fetch;
  return { fetch, sent };
}

const structured = (data: unknown) => ({
  content: [{ type: "text", text: "" }],
  structuredContent: { data },
});

describe("Jin10's MCP client", () => {
  test("opens the session once, then calls tools with the token, reading structuredContent", async () => {
    const { fetch, sent } = server((method, params) =>
      method === "initialize"
        ? { protocolVersion: "2025-11-25", serverInfo: { name: "jin10-mcp" } }
        : structured({ code: params.arguments && (params.arguments as { code: string }).code }),
    );
    const client = jin10Client({ token: "t0", fetch });
    expect(await client.call("get_quote", { code: "XAUUSD" })).toEqual({ code: "XAUUSD" });
    await client.call("get_quote", { code: "USOIL" });
    expect(sent.map((one) => one.method)).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/call",
      "tools/call",
    ]);
    expect(sent[0]?.params.protocolVersion).toBe("2025-11-25");
    expect(sent.every((one) => one.auth === "Bearer t0")).toBe(true);
    expect(client.left("get_quote")).toBe(1498);
  });

  test("a refused token, a spent day and a tool's error, each as its kind", async () => {
    await expect(
      jin10Client({ token: "bad", fetch: server(() => ({}), 401).fetch }).call("list_flash", {}),
    ).rejects.toMatchObject({ kind: "rejected" });
    const spent = server((method) =>
      method === "initialize"
        ? {}
        : { content: [{ type: "text", text: "今日该工具调用次数已达上限，请明日再试" }], isError: true },
    );
    await expect(
      jin10Client({ token: "t", fetch: spent.fetch, now: () => new Date("2026-12-10T17:00:00Z") }).call(
        "list_flash",
        {},
      ),
    ).rejects.toMatchObject({ kind: "quota", details: { resetsAt: "2026-12-11T16:00:00.000Z" } });
    const failing = server((method) =>
      method === "initialize" ? {} : { content: [{ type: "text", text: "boom" }], isError: true },
    );
    await expect(
      jin10Client({ token: "t", fetch: failing.fetch }).call("list_flash", {}),
    ).rejects.toMatchObject({
      kind: "unavailable",
    });
  });

  test("server-sent events or plain JSON", () => {
    expect(eventData('event: message\ndata: {"a":1}\n\n')).toBe('{"a":1}');
    expect(eventData('{"a":1}')).toBe('{"a":1}');
  });

  test("the token from credentials.json, only when the file is the user's alone", () => {
    const home = mkdtempSync(join(tmpdir(), "jin10-"));
    const path = join(home, "credentials.json");
    writeFileSync(path, JSON.stringify({ openai: "sk-other", jin10: " sk-jin10 " }), { mode: 0o600 });
    expect(jin10Token({ TRADINGAGENTS_HOME: home })).toBe("sk-jin10");
    chmodSync(path, 0o644);
    expect(jin10Token({ TRADINGAGENTS_HOME: home })).toBeUndefined();
    writeFileSync(join(home, "credentials.json"), JSON.stringify({ openai: "sk-other" }), { mode: 0o600 });
    chmodSync(path, 0o600);
    expect(jin10Token({ TRADINGAGENTS_HOME: home })).toBeUndefined();
    rmSync(home, { recursive: true });
  });

  test("the token from the environment, off when set empty or off", () => {
    expect(jin10Token({ TRADINGAGENTS_JIN10_TOKEN: " sk-1 " })).toBe("sk-1");
    expect(jin10Token({ TRADINGAGENTS_JIN10_TOKEN: "off" })).toBeUndefined();
    expect(jin10Token({ TRADINGAGENTS_JIN10_TOKEN: "" })).toBeUndefined();
  });
});

/** A Jin10 client answering from tables by tool. */
function fake(tools: Record<string, (args: Record<string, unknown>) => unknown>) {
  const asked: { tool: string; args: Record<string, unknown> }[] = [];
  const client: Jin10Client = {
    call: async (tool, args) => {
      asked.push({ tool, args });
      const table = tools[tool];
      if (!table) throw new Error(`no ${tool}`);
      return table(args);
    },
    read: async () => [
      { code: "XAUUSD", name: "现货黄金" },
      { code: "UKOIL", name: "布伦特原油" },
    ],
    left: () => 1500,
  };
  return { client, asked };
}

const flash = (at: string, content: string, key: string) => ({
  content,
  time: `${at}+08:00`,
  url: `https://flash.jin10.com/detail/${key}`,
});

describe("Jin10's news", () => {
  test("flash news back from a moment: the cursor is the moment in milliseconds", async () => {
    const { client, asked } = fake({
      list_flash: () => ({
        items: [flash("2026-12-10T21:30:00", "【美联储理事发言】<b>正文</b>", "1")],
        has_more: true,
        next_cursor: "x",
      }),
    });
    const page = await jin10News(client).flash(1_796_900_000);
    expect(asked[0]).toEqual({ tool: "list_flash", args: { cursor: "1796900000000" } });
    expect(page.more).toBe(true);
    expect(page.items[0]).toMatchObject({
      id: "jin10:flash:1",
      title: "美联储理事发言",
      publisher: "金十数据",
      published_at: "2026-12-10T13:30:00Z",
      annotations: { summary: "【美联储理事发言】正文" },
    });
  });

  test("a search: its articles first, then its flash news, each newest first; an article read whole", async () => {
    const { client } = fake({
      search_flash: () => ({
        items: [flash("2026-12-10T20:00:00", "原油一。", "1"), flash("2026-12-10T22:00:00", "原油二。", "2")],
      }),
      search_news: () => ({
        items: [
          { id: "7", title: "原油展望", introduction: "导语", time: "2026-12-09T10:00:00+08:00", url: "u" },
        ],
        has_more: false,
      }),
      get_news: () => ({
        id: "7",
        title: "原油展望",
        introduction: "导语",
        content: "<p>全文</p>",
        time: "2026-12-09T10:00:00+08:00",
      }),
    });
    const source = jin10News(client);
    expect((await source.search("原油")).map((one) => one.id)).toEqual([
      "jin10:news:7",
      "jin10:flash:2",
      "jin10:flash:1",
    ]);
    const article = await source.article("jin10:news:7");
    expect(article.annotations.summary).toBe("导语\n\n全文");
    await expect(source.article("jin10:flash:2")).rejects.toMatchObject({ kind: "invalid" });
  });
});

describe("China news with Jin10", () => {
  const names = { peek: () => undefined } as unknown as CodeNames;
  const bridge = {
    call: async (fn: string) => {
      if (fn === "stock_news_global_cls")
        return { columns: ["标题", "内容", "发布日期", "发布时间"], rows: [] };
      if (fn === "wscn_lives")
        return { columns: ["id", "time", "title", "text", "score", "uri", "symbols"], rows: [] };
      throw new Error(`no ${fn}`);
    },
  } as unknown as AkshareBridge;

  test("Jin10's flash news joins the market's, up to the as-of time", async () => {
    const { client } = fake({
      list_flash: () => ({
        items: [flash("2026-12-10T21:40:00", "之后。", "3"), flash("2026-12-10T21:20:00", "之前。", "2")],
        has_more: false,
      }),
    });
    const source = news(bridge, names, () => new Date("2026-12-10T13:35:00Z"), jin10News(client));
    const page = await source.articles({ limit: 5 });
    expect(page.articles.map((one) => one.id)).toEqual(["jin10:flash:2"]);
  });

  test("a search in Chinese is Jin10's, paged; in English another source's", async () => {
    const { client } = fake({
      search_flash: () => ({
        items: [
          flash("2026-12-10T21:00:00", "黄金一。", "1"),
          flash("2026-12-10T21:10:00", "黄金二。", "2"),
          flash("2026-12-10T21:50:00", "黄金三，之后。", "3"),
        ],
      }),
      search_news: () => ({ items: [], has_more: false }),
    });
    const source = news(bridge, names, () => new Date("2026-12-10T13:35:00Z"), jin10News(client));
    const first = await source.articles({ query: "黄金", limit: 1 });
    expect(first.articles.map((one) => one.id)).toEqual(["jin10:flash:2"]);
    expect(first.next_cursor).toBe("skip:1");
    const next = await source.articles({ query: "黄金", limit: 1, after: "skip:1" });
    expect(next.articles.map((one) => one.id)).toEqual(["jin10:flash:1"]);
    expect(next.next_cursor).toBeNull();
    await expect(source.articles({ query: "gold price", limit: 1 })).rejects.toMatchObject({
      kind: "unsupported",
    });
    const without = news(bridge, names, () => new Date("2026-12-10T13:35:00Z"));
    await expect(without.articles({ query: "黄金", limit: 1 })).rejects.toMatchObject({
      kind: "unsupported",
    });
    await expect(without.article("jin10:news:7")).rejects.toMatchObject({ kind: "unsupported" });
  });
});

describe("Jin10's world quotes", () => {
  const quote = (code: string) => ({
    code,
    name: code,
    close: "100.5",
    open: "100",
    high: "101",
    low: "99",
    ups_price: "-1.2",
    ups_percent: "-1.18",
    time: "2026-12-11T00:48:07+08:00",
  });

  test("the defaults, or codes and names resolved by Jin10's list; what it cannot read is said", async () => {
    const { client, asked } = fake({
      get_quote: (args) => {
        if (args.code === "NOPE") throw new Error("unknown code");
        return quote(String(args.code));
      },
    });
    const now = () => new Date("2026-12-10T17:00:00Z");
    const world = jin10Quotes(client, now, () => now().getTime());
    const all = await world.quotes(undefined);
    expect(all.quotes.length).toBe(14);
    expect(all.quotes[0]).toMatchObject({
      code: "XAUUSD",
      price: 100.5,
      change_percent: -1.18,
      time: "2026-12-11 00:48",
    });

    asked.length = 0;
    const some = await world.quotes(["布伦特原油", "nope", "黄铜"]);
    // UKOIL was read a moment ago (kept a minute); names Jin10 does not list are not asked for.
    expect(asked).toEqual([]);
    expect(some.quotes.map((one) => one.code)).toEqual(["UKOIL"]);
    expect(some.missing.length).toBe(2);
  });

  test("a run as of a past day cannot see them", async () => {
    const { client } = fake({ get_quote: (args) => quote(String(args.code)) });
    const world = jin10Quotes(
      client,
      () => new Date("2026-12-01T03:00:00Z"),
      () => Date.parse("2026-12-10T03:00:00Z"),
    );
    await expect(world.quotes(undefined)).rejects.toMatchObject({ kind: "unsupported" });
  });
});
