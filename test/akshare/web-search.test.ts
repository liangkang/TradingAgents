// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SEARCHES_PER_AGENT, servedElsewhere, webSearchTool } from "../../src/cn/web-search-tool.ts";
import type { ChinaExtras } from "../../src/data/akshare/provider.ts";
import { MOST_SEARCHES, webSearch, webSearchKey } from "../../src/data/websearch/deepseek.ts";

const RESULTS = [
  {
    title: "德明利：企业级存储产品进入头部客户供应链",
    site_name: "证券时报",
    authority: 4,
    date: "2026-10-08T16:00:00+00:00",
    url: "https://stcn.com/article/detail/4209218.html#1",
    summary: "德明利 10 月 9 日在互动平台表示……",
    snippet: "公司现有企业级存储产品已成功进入多家头部互联网、服务器及信创生态客户供应链。",
    content: "德明利：企业级存储产品进入头部客户供应链\n\n人民财讯10月9日电……\n\n全文。",
  },
  {
    title: "问答",
    site_name: "深交所互动易",
    authority: 4,
    date: "2026-12-12T02:00:00+00:00",
    url: "https://irm.cninfo.com.cn/ircs/question/questionDetail?questionId=1",
    snippet: "公司已与部分海外企业级客户推进业务洽谈。",
    content: "问答全文",
  },
  {
    title: "无日期的帖子",
    site_name: "股吧",
    url: "https://guba.eastmoney.com/news,001309,1.html",
    content: "帖子",
  },
  { title: "", url: "https://example.com/no-title" },
];

function fake(status = 200, body: unknown = { results: RESULTS }) {
  const asked: { url: string; init: RequestInit }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    asked.push({ url, init });
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, asked };
}

const TODAY = Date.parse("2026-12-14T06:00:00Z");

describe("DeepSeek's web search", () => {
  test("the key: DEEPSEEK_API_KEY, else credentials.json's deepseek; off turns it off", () => {
    const home = mkdtempSync(join(tmpdir(), "websearch-"));
    try {
      writeFileSync(join(home, "credentials.json"), JSON.stringify({ deepseek: "sk-stored" }), {
        mode: 0o600,
      });
      expect(webSearchKey({ TRADINGAGENTS_HOME: home })).toBe("sk-stored");
      expect(webSearchKey({ TRADINGAGENTS_HOME: home, DEEPSEEK_API_KEY: "sk-env" })).toBe("sk-env");
      expect(webSearchKey({ TRADINGAGENTS_HOME: home, TRADINGAGENTS_WEB_SEARCH: "off" })).toBeUndefined();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("today's search: the key as a Bearer token, pages read and kept by id, undated ones too", async () => {
    const { fetch, asked } = fake();
    const web = webSearch({ key: "sk-test", fetch, now: () => new Date(TODAY), realNow: () => TODAY });
    const found = await web.search("德明利 客户", 8);
    expect(asked[0]?.url).toBe("https://api.deepseek.com/v1/tools/search");
    expect((asked[0]?.init.headers as Record<string, string> | undefined)?.Authorization).toBe(
      "Bearer sk-test",
    );
    expect(JSON.parse(String(asked[0]?.init.body))).toEqual({
      query: "德明利 客户",
      count: 8,
      need_content: true,
    });
    expect(found.pages.map((page) => page.title)).toEqual([
      "德明利：企业级存储产品进入头部客户供应链",
      "问答",
      "无日期的帖子",
    ]);
    const first = found.pages[0];
    expect(first).toMatchObject({ site: "证券时报", day: "2026-10-09", authority: 4 });
    expect(first?.id).toMatch(/^web:[0-9a-f]{8}$/);
    expect(web.page(first?.id as string)?.content).toContain("全文");
    // The same search again within minutes: no second request.
    await web.search("德明利 客户", 8);
    expect(asked.length).toBe(1);
    expect(web.left()).toBe(MOST_SEARCHES - 1);
  });

  test("a past day's search: twice as many asked, pages after the day and undated ones left out", async () => {
    const { fetch, asked } = fake();
    const asOf = Date.parse("2026-11-30T07:00:00Z");
    const web = webSearch({ key: "sk-test", fetch, now: () => new Date(asOf), realNow: () => TODAY });
    const found = await web.search("德明利 客户", 5);
    expect(JSON.parse(String(asked[0]?.init.body)).count).toBe(10);
    expect(found.pages.map((page) => page.site)).toEqual(["证券时报"]);
    expect(found).toMatchObject({ after_as_of: 1, undated: 1, live: false });
  });

  test("a past day's page whose text names a later day (an answer added since) is left out", async () => {
    const answered = [
      {
        title: "问答",
        site_name: "深交所互动易",
        date: "2026-09-16T16:00:00+00:00",
        url: "https://irm.cninfo.com.cn/ircs/question/questionDetail?questionId=2",
        content:
          "请问公司是否进入海外大厂供应链？\n德明利[001309]·2026-10-09\n公司已与部分海外企业级客户推进业务洽谈。",
      },
      {
        title: "德明利半年报点评",
        date: "2026-09-01T02:00:00+00:00",
        url: "https://example.com/a",
        content: "2026年8月28日，公司披露半年报。",
      },
    ];
    const asOf = Date.parse("2026-09-30T07:00:00Z");
    const web = webSearch({
      key: "k",
      fetch: fake(200, { results: answered }).fetch,
      now: () => new Date(asOf),
      realNow: () => TODAY,
    });
    const found = await web.search("德明利 客户", 5);
    expect(found.pages.map((page) => page.title)).toEqual(["德明利半年报点评"]);
    expect(found.after_as_of).toBe(1);
  });

  test("refusals: a refused key, an empty balance, a failure, an answer not read", async () => {
    const at = { now: () => new Date(TODAY), realNow: () => TODAY };
    const kindOf = (status: number, body?: unknown) =>
      webSearch({ key: "k", fetch: fake(status, body).fetch, ...at })
        .search("x y", 3)
        .catch((error: { kind: string }) => error.kind);
    expect(await kindOf(401)).toBe("rejected");
    expect(await kindOf(402)).toBe("quota");
    expect(await kindOf(429)).toBe("rate_limited");
    expect(await kindOf(500)).toBe("unavailable");
    expect(await kindOf(200, { answer: "?" })).toBe("unavailable");
  });

  test(`at most ${MOST_SEARCHES} searches a process`, async () => {
    const web = webSearch({
      key: "k",
      fetch: fake().fetch,
      now: () => new Date(TODAY),
      realNow: () => TODAY,
    });
    for (let i = 0; i < MOST_SEARCHES; i++) await web.search(`query ${i}`, 1);
    await expect(web.search("one more", 1)).rejects.toMatchObject({ kind: "quota" });
  });
});

describe("the web_search tool", () => {
  const context = { signal: new AbortController().signal } as never;

  test("a search lists pages with their ids and summaries; read gives a page's text", async () => {
    const web = webSearch({
      key: "k",
      fetch: fake().fetch,
      now: () => new Date(TODAY),
      realNow: () => TODAY,
    });
    const tool = webSearchTool({ web } as unknown as ChinaExtras);
    const found = await tool.run({ query: "德明利 客户", count: 8 }, context);
    const pages = (found.payload.data as { pages: { id: string; content?: string }[] }).pages;
    expect(pages.length).toBe(3);
    expect(pages[0]).not.toHaveProperty("content");
    const text = tool.render(found.payload, { room: 4000 }).join("\n");
    expect(text).toContain(`${pages[0]?.id} 德明利：企业级存储产品进入头部客户供应链 (证券时报, 2026-10-09;`);
    const page = await tool.run({ read: pages[0]?.id, count: 8 }, context);
    expect(tool.render(page.payload, { room: 4000 }).join("\n")).toContain("全文。");
  });

  test("refusals: neither or both of query and read, an id not searched, search off", async () => {
    const web = webSearch({
      key: "k",
      fetch: fake().fetch,
      now: () => new Date(TODAY),
      realNow: () => TODAY,
    });
    const tool = webSearchTool({ web } as unknown as ChinaExtras);
    await expect(tool.run({ count: 8 }, context)).rejects.toMatchObject({ kind: "invalid" });
    await expect(
      tool.run({ query: "德明利", read: "web:00000000", count: 8 }, context),
    ).rejects.toMatchObject({
      kind: "invalid",
    });
    await expect(tool.run({ read: "web:00000000", count: 8 }, context)).rejects.toMatchObject({
      kind: "invalid",
    });
    const off = webSearchTool({} as ChinaExtras);
    await expect(off.run({ query: "德明利", count: 8 }, context)).rejects.toMatchObject({
      kind: "not_configured",
    });
  });
});

describe("web_search, the last resort", () => {
  test("a query about what the data tools serve is pointed to them; one asking what search is for goes on", () => {
    expect(servedElsewhere("德明利 股价")?.tools).toBe("quote and price_history");
    expect(servedElsewhere("德明利 市盈率")?.tools).toBe("cn_fundamentals (view valuation)");
    expect(servedElsewhere("德明利 PE 多少")).toMatchObject({ word: "PE" });
    expect(servedElsewhere("德明利 2026 净利润")?.tools).toBe("statements");
    expect(servedElsewhere("德明利 十大股东")?.tools).toBe("ownership");
    expect(servedElsewhere("中国 CPI 11月")?.tools).toBe("macro_series");
    expect(servedElsewhere("德明利 客户")).toBeUndefined();
    expect(servedElsewhere("德明利 前五大客户 营收占比")).toBeUndefined();
    expect(servedElsewhere("宁德时代 海外工厂 进展")).toBeUndefined();
    expect(servedElsewhere("OpenAI 新模型 发布")).toBeUndefined();
  });

  test(`at most ${SEARCHES_PER_AGENT} searches in one agent's work; the same search again and reading pages are free`, async () => {
    const { fetch, asked } = fake();
    const web = webSearch({ key: "k", fetch, now: () => new Date(TODAY), realNow: () => TODAY });
    const tool = webSearchTool({ web } as unknown as ChinaExtras);
    const inRun = (run: string) => ({ signal: new AbortController().signal, evidence: { run } }) as never;
    let id = "";
    for (let i = 0; i < SEARCHES_PER_AGENT; i++) {
      const found = await tool.run({ query: `德明利 客户 ${i}`, count: 3 }, inRun("equity-1"));
      id = (found.payload.data as { pages: { id: string }[] }).pages[0]?.id as string;
    }
    await tool.run({ query: "德明利 客户 0", count: 3 }, inRun("equity-1"));
    await tool.run({ read: id, count: 3 }, inRun("equity-1"));
    await expect(tool.run({ query: "德明利 供应商", count: 3 }, inRun("equity-1"))).rejects.toMatchObject({
      kind: "quota",
    });
    // Another agent's work has its own.
    await tool.run({ query: "德明利 供应商", count: 3 }, inRun("risk-1"));
    expect(asked.length).toBe(SEARCHES_PER_AGENT + 1);
  });

  test("a refused query asks nothing of the source", async () => {
    const { fetch, asked } = fake();
    const tool = webSearchTool({
      web: webSearch({ key: "k", fetch, now: () => new Date(TODAY), realNow: () => TODAY }),
    } as unknown as ChinaExtras);
    await expect(
      tool.run({ query: "德明利 股价", count: 3 }, { signal: new AbortController().signal } as never),
    ).rejects.toMatchObject({ kind: "invalid", message: expect.stringContaining("quote and price_history") });
    expect(asked).toEqual([]);
  });
});
