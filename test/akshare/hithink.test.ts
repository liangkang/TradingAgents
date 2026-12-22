// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AkshareBridge } from "../../src/data/akshare/bridge.ts";
import { setTradingDays } from "../../src/data/akshare/calendar.ts";
import { flows } from "../../src/data/akshare/flows.ts";
import type { CodeNames } from "../../src/data/akshare/names.ts";
import { news } from "../../src/data/akshare/news.ts";
import { DataError } from "../../src/data/errors.ts";
import { type HithinkClient, hithinkClient, hithinkKey } from "../../src/data/hithink/client.ts";
import { hithinkHot } from "../../src/data/hithink/hot.ts";
import { hithinkLimits } from "../../src/data/hithink/limits.ts";
import { hithinkNews, offsetBefore } from "../../src/data/hithink/news.ts";
import { hithinkTigers } from "../../src/data/hithink/tigers.ts";

/** A fake of THS's service: answers each path with its envelope (or a whole Response), and keeps what was asked. */
function service(answer: (path: string, params: URLSearchParams) => unknown) {
  const asked: { path: string; params: URLSearchParams; key: string | null }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    const at = new URL(url);
    asked.push({
      path: at.pathname,
      params: at.searchParams,
      key: new Headers(init.headers).get("x-api-key"),
    });
    const given = answer(at.pathname, at.searchParams);
    if (given instanceof Response) return given;
    return Response.json(given);
  }) as unknown as typeof globalThis.fetch;
  return { fetch, asked };
}

const ok = (data: unknown) => ({ code: 0, message: "success", request_id: "r", data });
const noPause = async () => {};

/** A client whose answers come from `answer` (path → data), without the network. */
function clientOf(answer: (path: string, params: URLSearchParams) => unknown): {
  client: HithinkClient;
  asked: { path: string; params: URLSearchParams }[];
} {
  const { fetch, asked } = service((path, params) => {
    const data = answer(path, params);
    return data instanceof Error ? { code: 5001, message: data.message, data: null } : ok(data);
  });
  return { client: hithinkClient({ key: "sk-test", fetch, pause: noPause }), asked };
}

afterEach(() => setTradingDays(undefined));

describe("THS client", () => {
  test("the key goes in its header, and an answer is its data when code is 0", async () => {
    const { fetch, asked } = service(() => ok({ item: [1] }));
    const client = hithinkClient({ key: "sk-1", fetch, pause: noPause });
    expect(await client.get("/api/a-share/prices/snapshot", { thscodes: "600519.SH" })).toEqual({
      item: [1],
    });
    expect(asked[0]?.key).toBe("sk-1");
    expect(asked[0]?.params.get("thscodes")).toBe("600519.SH");
  });

  test("a refused key is rejected, never asked again, and its message names no key", async () => {
    const { fetch, asked } = service(() => ({ code: 2003, message: "Missing X-api-key", data: null }));
    const client = hithinkClient({ key: "sk-secret", fetch, pause: noPause });
    const error = (await client.get("/api/x", {}).catch((e) => e)) as DataError;
    expect(error).toBeInstanceOf(DataError);
    expect(error.kind).toBe("rejected");
    expect(error.message).not.toContain("sk-secret");
    expect(asked).toHaveLength(1);
  });

  test("busy is asked again, then answers", async () => {
    let tries = 0;
    const { fetch, asked } = service(() =>
      ++tries === 1
        ? new Response("too many", { status: 429 })
        : tries === 2
          ? { code: 4001, message: "rate", data: null }
          : ok(7),
    );
    const client = hithinkClient({ key: "k", fetch, pause: noPause });
    expect(await client.get("/api/x", {})).toBe(7);
    expect(asked).toHaveLength(3);
  });

  test("a failing server is asked a bounded number of times; a date out of range is unsupported", async () => {
    const failing = service(() => ({ code: 5001, message: "upstream", data: null }));
    const error = (await hithinkClient({ key: "k", fetch: failing.fetch, pause: noPause })
      .get("/api/x", {})
      .catch((e) => e)) as DataError;
    expect(error.kind).toBe("unavailable");
    expect(failing.asked).toHaveLength(3);
    const old = service(() => ({ code: 1002, message: "Invalid parameter format", data: null }));
    const refused = (await hithinkClient({ key: "k", fetch: old.fetch, pause: noPause })
      .get("/api/x", {})
      .catch((e) => e)) as DataError;
    expect(refused.kind).toBe("unsupported");
    expect(old.asked).toHaveLength(1);
  });

  test("the key: our variable first (off turns THS off), then the service's own, then credentials.json", () => {
    const home = mkdtempSync(join(tmpdir(), "hithink-"));
    const path = join(home, "credentials.json");
    writeFileSync(path, JSON.stringify({ openai: "sk-other", hithink: " sk-stored " }), { mode: 0o600 });
    expect(hithinkKey({ TRADINGAGENTS_HOME: home })).toBe("sk-stored");
    expect(hithinkKey({ TRADINGAGENTS_HOME: home, HITHINK_FINANCE_API_KEY: "sk-std" })).toBe("sk-std");
    expect(hithinkKey({ TRADINGAGENTS_HOME: home, TRADINGAGENTS_HITHINK_KEY: "sk-ours" })).toBe("sk-ours");
    expect(hithinkKey({ TRADINGAGENTS_HOME: home, TRADINGAGENTS_HITHINK_KEY: "off" })).toBeUndefined();
    chmodSync(path, 0o644);
    expect(hithinkKey({ TRADINGAGENTS_HOME: home })).toBeUndefined();
    rmSync(home, { recursive: true });
  });
});

const UP = [
  {
    ticker: "603186",
    name: "华正新材",
    continue_day_cnt: 1,
    seal_money: 292393520,
    limit_up_time: "09:31",
    open_times: 1,
    limit_up_reason: "高速覆铜板+AI服务器+业绩增长",
  },
  {
    ticker: "603061",
    name: "金海通",
    continue_day_cnt: 3,
    seal_money: 42639880,
    limit_up_time: "09:41",
    open_times: null,
    limit_up_reason: "先进封装+AI服务器",
  },
];
const STATS = {
  trade_date: "2026-09-15",
  seal_rate: 0.5714285714285714,
  page_boards: [
    { board_level: "one", stock_count: 25, promotion_rate: null },
    { board_level: "two", stock_count: 3, promotion_rate: 0.07 },
    { board_level: "five_plus", stock_count: 1, promotion_rate: 1 },
  ],
};

function poolsService(day = "2026-09-15") {
  return clientOf((path, params) => {
    if (path.endsWith("limit-up-statistics")) return STATS;
    expect(params.get("date_ms")).toBe(String(Date.parse(`${day}T00:00:00+08:00`)));
    if (path.endsWith("limit-up-pool")) {
      // Two pages: the first stock on the first.
      const page = Number(params.get("page"));
      return { pagination: { pages: 2, page }, item: [UP[page - 1]] };
    }
    if (path.endsWith("limit-down-pool")) {
      return {
        pagination: { pages: 1 },
        item: [
          {
            ticker: "603137",
            name: "恒尚节能",
            first_limit_time: "09:30",
            last_limit_time: "11:29",
            turnover_ratio_pct: 4.0787,
          },
        ],
      };
    }
    return { pagination: { pages: 1 }, item: [{ ticker: "688360" }] };
  });
}

describe("THS limit pools", () => {
  test("every page of a day's pools, by streak, with reasons, themes and promotion", async () => {
    const { client } = poolsService();
    const answer = await hithinkLimits(client).pools("2026-09-15");
    expect(answer).toMatchObject({
      source: "THS",
      date: "2026-09-15",
      limit_up: 2,
      limit_down: 1,
      broken_limit_up: 1,
      sealed_percent: 57.1,
      highest_streak: 3,
    });
    expect(answer.limit_ups.map((one) => [one.code, one.reason])).toEqual([
      ["603061", "先进封装+AI服务器"],
      ["603186", "高速覆铜板+AI服务器+业绩增长"],
    ]);
    expect(answer.top_themes[0]).toEqual({ name: "AI服务器", count: 2 });
    expect(answer.promotions).toEqual([
      { step: "1→2", stocks: 3, percent: 7 },
      { step: "4→5+", stocks: 1, percent: 100 },
    ]);
    expect(answer.limit_downs[0]).toEqual({
      code: "603137",
      name: "恒尚节能",
      first_limited: "09:30",
      last_limited: "11:29",
      turnover_percent: 4.08,
    });
  });

  test("cn_flows reads a past session's pools from THS, never Eastmoney's", async () => {
    setTradingDays(["2026-09-14", "2026-09-15"]);
    const { client } = poolsService();
    const bridge = {
      call: async () => {
        throw new Error("Eastmoney should not be asked");
      },
    } as unknown as AkshareBridge;
    const at = () => new Date("2026-09-15T08:00:00Z");
    const answer = await flows(bridge, at, () => Date.parse("2026-12-16T03:00:00Z"), undefined, {
      limits: hithinkLimits(client),
      news: hithinkNews(client),
      tigers: hithinkTigers(client),
      hot: hithinkHot(client),
    }).limitPools();
    expect(answer).toMatchObject({ source: "THS", date: "2026-09-15", during_session: false });
  });

  test("THS failing, Eastmoney's pools stand in, and the failure is kept", async () => {
    setTradingDays(["2026-12-15", "2026-12-16"]);
    const { client } = clientOf(() => new Error("upstream down"));
    const bridge = {
      call: async (fn: string) =>
        fn === "stock_zt_pool_em"
          ? { columns: ["代码", "名称", "连板数", "所属行业"], rows: [["000721", "西安饮食", 2, "酒店餐饮"]] }
          : { columns: ["代码"], rows: [] },
    } as unknown as AkshareBridge;
    const at = () => new Date("2026-12-16T03:00:00Z");
    const answer = await flows(bridge, at, () => at().getTime(), undefined, {
      limits: hithinkLimits(client),
      news: hithinkNews(client),
      tigers: hithinkTigers(client),
      hot: hithinkHot(client),
    }).limitPools();
    expect(answer).toMatchObject({ source: "Eastmoney", limit_up: 1, during_session: true });
    expect((answer as { ths_failed?: string }).ths_failed).toContain("upstream down");
  });
});

describe("THS abnormal moves", () => {
  const ITEMS = [
    {
      domain: "A_SHARES",
      analysis_content: "1、黄仁勋辞职。\n\n（免责声明：本内容由AI技术搜集公开信息总结生成，仅供参考）",
      key_word_list: ["黄仁勋辞职", "CPO板块下跌"],
      tag_name: "大跌",
      link_url:
        "https://flow.10jqka.com.cn/app/anomaly_analysis/?marketId=33&thsHqCode=300308&date=2026-11-16",
      first_publish_time: Date.parse("2026-11-16T01:45:00Z"),
    },
    {
      domain: "A_SHARES",
      analysis_content: "行业原因：回归预期。",
      key_word_list: [],
      tag_name: "大涨",
      link_url: "https://flow.10jqka.com.cn/app/anomaly_analysis/?date=2026-11-24",
      first_publish_time: Date.parse("2026-11-24T02:00:00Z"),
    },
  ];

  test("in the 30 days to the as-of time, as known then, newest first, without the disclaimer", async () => {
    const { client, asked } = clientOf(() => ({ items: ITEMS }));
    const answer = await hithinkNews(client).moves("300308.SZ", new Date("2026-11-20T00:00:00Z"));
    expect(asked[0]?.params.get("begin_date")).toBe("2026-10-21");
    expect(asked[0]?.params.get("end_date")).toBe("2026-11-20");
    expect(asked[0]?.params.get("thscode")).toBe("300308.SZ");
    expect(answer.moves_count).toBe(1);
    expect(answer.moves[0]).toEqual({
      date: "2026-11-16",
      published_at: "2026-11-16T01:45:00Z",
      move: "大跌",
      keywords: ["黄仁勋辞职", "CPO板块下跌"],
      explanation: "1、黄仁勋辞职。",
    });
  });

  test("without THS's key, moves is not configured", async () => {
    const bridge = {} as AkshareBridge;
    const error = (await flows(bridge, () => new Date())
      .moves("300308")
      .catch((e) => e)) as DataError;
    expect(error.kind).toBe("not_configured");
  });
});

describe("a stock's THS news", () => {
  const item = (id: string, at: string) => ({
    id,
    title: `title ${id}`,
    source: "21世纪经济报道",
    summary: "　　据统计，12月16日…",
    publish_time_ms: Date.parse(at),
    jump_url: `https://news.10jqka.com.cn/${id}.shtml`,
  });

  function fake(answer: (params: URLSearchParams) => unknown, at = "2026-12-09T12:00:00Z") {
    const { client, asked } = clientOf((_, params) => answer(params));
    const bridgeAsked: string[] = [];
    const bridge = {
      call: async (fn: string) => {
        bridgeAsked.push(fn);
        return {
          columns: ["新闻标题", "新闻链接", "发布时间"],
          rows: [["茅台", "http://finance.eastmoney.com/a/1.html", "2026-12-09 10:00:00"]],
        };
      },
    } as unknown as AkshareBridge;
    const names = { peek: () => "贵州茅台" } as unknown as CodeNames;
    return {
      source: news(bridge, names, () => new Date(at), undefined, hithinkNews(client)),
      asked,
      bridgeAsked,
    };
  }

  test("from the as-of time back, a page, with THS's cursor to page further", async () => {
    const { source, asked, bridgeAsked } = fake(() => ({
      items: [item("1_2", "2026-12-09T11:00:00Z"), item("1_1", "2026-12-08T11:00:00Z")],
      has_more: true,
      offset: "1797152400.000001",
    }));
    const answer = await source.articles({ symbol: "600519", limit: 2 });
    expect(asked[0]?.params.get("thscode")).toBe("600519.SH");
    // The minute after the as-of time.
    expect(asked[0]?.params.get("offset")).toBe(offsetBefore(Date.parse("2026-12-09T12:01:00Z")));
    expect(answer.articles.map((one) => [one.id, one.publisher, one.published_at])).toEqual([
      ["ths:1_2", "21世纪经济报道", "2026-12-09T11:00:00Z"],
      ["ths:1_1", "21世纪经济报道", "2026-12-08T11:00:00Z"],
    ]);
    expect(answer.articles[0]?.annotations.summary).toBe("据统计，12月16日…");
    expect(answer.next_cursor).toBe("ths:1797152400.000001");
    expect(bridgeAsked).toEqual([]);
    await source.articles({ symbol: "600519", limit: 2, after: "ths:1797152400.000001" });
    expect(asked[1]?.params.get("offset")).toBe("1797152400.000001");
  });

  test("an item after the as-of time is not shown, and none older than since is paged to", async () => {
    const { source } = fake(() => ({
      items: [
        item("1_3", "2026-12-09T12:00:30Z"),
        item("1_2", "2026-12-09T11:00:00Z"),
        item("1_1", "2026-12-01T00:00:00Z"),
      ],
      has_more: true,
      offset: "x",
    }));
    const answer = await source.articles({ symbol: "600519", limit: 5, since: "2026-12-05T00:00:00Z" });
    expect(answer.articles.map((one) => one.id)).toEqual(["ths:1_2"]);
    expect(answer.next_cursor).toBeNull();
  });

  test("THS failing, the first page is Eastmoney's; a page after THS's cursor is THS's alone", async () => {
    const { source, bridgeAsked } = fake(() => new Error("upstream down"));
    const answer = await source.articles({ symbol: "600519", limit: 5 });
    expect(bridgeAsked).toEqual(["stock_news_em"]);
    expect(answer.articles[0]?.id).toBe("em:1");
    const error = (await source
      .articles({ symbol: "600519", limit: 5, after: "ths:1797152400.0" })
      .catch((e) => e)) as DataError;
    expect(error.kind).toBe("unavailable");
  });
});

describe("THS dragon-tiger lists", () => {
  const stock = (ticker: string, net: number, days = 1, more = {}) => ({
    thscode: `${ticker}.SZ`,
    ticker,
    name: `n${ticker}`,
    change: 0.09994,
    net_value: net,
    net_rate: 0.0123,
    range_days: days,
    ...more,
  });
  const flowsOf = (client: HithinkClient, at: string, bridge = {} as AkshareBridge) =>
    flows(
      bridge,
      () => new Date(at),
      () => Date.parse(at),
      undefined,
      {
        limits: hithinkLimits(client),
        news: hithinkNews(client),
        tigers: hithinkTigers(client),
        hot: hithinkHot(client),
      },
    );

  test("today's not out yet: the session before; a stock listed for two spans counts once, by the shortest", async () => {
    setTradingDays(["2026-12-21", "2026-12-22"]);
    const { client, asked } = clientOf((_, params) => {
      if (params.get("date") === "2026-12-22") return { count: 0, stock_items: [], hot_money_items: [] };
      if (params.get("board_type") === "org")
        return {
          stock_items: [stock("000001", 5, 1, { org_net_value: -70, org_buy_num: 1, org_sell_num: 2 })],
        };
      if (params.get("board_type") === "hot_money")
        return {
          hot_money_items: [
            { name: "T王", buying: -9, rows: [stock("000001", 5, 1, { hot_money_item_net_value: -9 })] },
          ],
        };
      return { stock_items: [stock("000001", 900, 3), stock("000001", 500), stock("000002", -300)] };
    });
    const answer = await flowsOf(client, "2026-12-22T05:00:00Z").dragonTigerList();
    expect(answer).toMatchObject({
      date: "2026-12-21",
      stocks: 2,
      net_bought: 1,
      top_bought: [{ code: "000001", net_cny: 500, span_sessions: 1, change_percent: 9.99 }],
      top_sold: [{ code: "000002", net_cny: -300 }],
      institutions_bought: [],
      institutions_sold: [{ code: "000001", net_cny: -70, buying_seats: 1, selling_seats: 2 }],
      traders: [{ name: "T王", net_cny: -9, stocks: 1, largest: [{ code: "000001", net_cny: -9 }] }],
      missing: [],
    });
    expect(new Set(asked.map((one) => one.params.get("date")))).toEqual(
      new Set(["2026-12-22", "2026-12-21"]),
    );
  });

  test("the list stands without institutions or hot money, and says so; a failing list is not another day's", async () => {
    setTradingDays(["2026-12-21"]);
    const partial = clientOf((_, params) =>
      params.get("board_type") === "all" ? { stock_items: [stock("000001", 5)] } : new Error("down"),
    );
    const answer = await flowsOf(partial.client, "2026-12-21T12:00:00Z").dragonTigerList();
    expect(answer.missing.sort()).toEqual(["hot money", "institutions"]);
    const down = clientOf(() => new Error("down"));
    const error = (await flowsOf(down.client, "2026-12-21T12:00:00Z")
      .dragonTigerList()
      .catch((e) => e)) as DataError;
    expect(error.kind).toBe("unavailable");
  });

  test("a branch's record: only listings before the day, one a stock and day, shared seats left out", async () => {
    const was = (trade_date: string, net_buy_amount: number, rank_type = 0) => ({
      thscode: "000009.SZ",
      name: "x",
      trade_date,
      change_ratio: 0.1,
      net_buy_amount,
      rank_type,
    });
    const { client, asked } = clientOf((path, params) => {
      if (path.endsWith("stock-institution"))
        return {
          item: [
            {
              range_days: 1,
              buy_departments: [
                { department_id: "THS59", name: "机构专用" },
                { department_id: "Q1", name: "甲营业部" },
              ],
              sell_departments: [{ department_id: "Q1", name: "甲营业部" }],
            },
          ],
        };
      return params.get("page") === "1"
        ? { item: [was("2026-12-20", 1), was("2026-12-10", 99)], pagination: { has_next: true } }
        : {
            item: [was("2026-12-09", 70, 1), was("2026-12-09", 50, 0), was("2026-12-01", -20)],
            pagination: { has_next: false },
          };
    });
    expect(await hithinkTigers(client).branches("000001.SZ", "2026-12-10")).toEqual([
      {
        branch: "甲营业部",
        listings: 2,
        from: "2026-12-01",
        net_bought: 1,
        net_total_cny: 30,
        recent: [
          { date: "2026-12-09", name: "x", change_percent: 10, net_cny: 50 },
          { date: "2026-12-01", name: "x", change_percent: 10, net_cny: -20 },
        ],
      },
    ]);
    expect(asked.filter((one) => one.path.endsWith("history"))).toHaveLength(2);
  });

  test("without THS's key, the whole list is not configured", async () => {
    const error = (await flows({} as AkshareBridge, () => new Date())
      .dragonTigerList()
      .catch((e) => e)) as DataError;
    expect(error.kind).toBe("not_configured");
  });
});

describe("THS's watched stocks and concept indices", () => {
  const flowsOf = (client: HithinkClient, at: string, real: string, bridge = {} as AkshareBridge) =>
    flows(
      bridge,
      () => new Date(at),
      () => Date.parse(real),
      undefined,
      {
        limits: hithinkLimits(client),
        news: hithinkNews(client),
        tigers: hithinkTigers(client),
        hot: hithinkHot(client),
      },
    );
  const failing = { call: async () => Promise.reject(new Error("page changed")) } as unknown as AkshareBridge;

  test("a past day's list: that day's and before only, with ranks the day before and what left", async () => {
    const lists: Record<string, [string, number][]> = {
      "2026-12-09": [
        ["000001", 1],
        ["000002", 2],
      ],
      "2026-12-08": [
        ["000002", 1],
        ["000003", 2],
      ],
      "2026-12-07": [["000002", 5]],
    };
    const { client, asked } = clientOf((_, params) => {
      const day = params.get("date") ?? "";
      const held = lists[day];
      return held
        ? { item: held.map(([ticker, rank]) => ({ ticker, rank, name: ticker })) }
        : new Error("down");
    });
    const answer = await flowsOf(client, "2026-12-09T08:00:00Z", "2026-12-20T08:00:00Z").hotRank();
    expect(answer).toMatchObject({
      source: "THS",
      as_of: "2026-12-09",
      compared_days: 3,
      top: [
        { rank: 1, code: "000001", rank_yesterday: null, days_listed: 1 },
        { rank: 2, code: "000002", rank_yesterday: 1, days_listed: 3 },
      ],
      left_since_yesterday: [{ code: "000003", rank_yesterday: 2 }],
    });
    expect(asked.every((one) => (one.params.get("date") ?? "") <= "2026-12-09")).toBe(true);
  });

  test("a stock's rank to a day: places up are positive, and no later day is read", async () => {
    const { client } = clientOf(() => ({
      item: [
        { date: "2026-11-09", rank: 300 },
        { date: "2026-12-02", rank: 20 },
        { date: "2026-12-09", rank: 50 },
        { date: "2026-12-10", rank: 1 },
      ],
    }));
    expect(await hithinkHot(client).rank("000001.SZ", "2026-12-09")).toEqual({
      date: "2026-12-09",
      rank: 50,
      places_up_7_days: -30,
      places_up_30_days: 250,
      best_of_30_days: 20,
    });
  });

  test("concept indices rank every board; the page adds inflow, or is said to have failed", async () => {
    const { client } = clientOf((path) =>
      path.endsWith("ths-index-list")
        ? {
            item: [
              { thscode: "1.TI", name: "甲" },
              { thscode: "2.TI", name: "乙" },
            ],
          }
        : {
            item: [
              { thscode: "1.TI", price_change_ratio_pct: -1.404667, turnover: 10 },
              { thscode: "2.TI", price_change_ratio_pct: 2, turnover: null },
            ],
          },
    );
    const at = "2026-12-09T03:00:00Z";
    expect(await flowsOf(client, at, at, failing).concepts()).toMatchObject({
      source: "THS",
      akshare_failed: "page changed",
      boards_count: 2,
      rising: 1,
      strongest: [
        { name: "乙", change_percent: 2, turnover_cny: null },
        { name: "甲", change_percent: -1.4 },
      ],
    });
    const row = (n: number, name: string, change: number) => [n, name, change, 3, 9, "x", 1];
    const page = {
      call: async () => ({
        columns: ["序号", "行业", "行业-涨跌幅", "净额", "公司家数", "领涨股", "领涨股-涨跌幅"],
        rows: [row(3, "甲", -1.3)],
      }),
    } as unknown as AkshareBridge;
    const joined = await flowsOf(client, at, at, page).concepts();
    expect(joined.boards_count).toBe(2);
    expect(joined.strongest[0]).toEqual({ name: "乙", change_percent: 2, turnover_cny: null });
    expect(joined.weakest[0]).toMatchObject({ name: "甲", change_percent: -1.4, net_inflow_cny: 3e8 });
    // Without THS's key the page is all there is, and the gap in its numbers is told.
    expect(
      await flows(
        page,
        () => new Date(at),
        () => Date.parse(at),
      ).concepts(),
    ).toMatchObject({
      boards_count: 1,
      boards_missing: 2,
    });
    await expect(
      flows(
        failing,
        () => new Date(at),
        () => Date.parse(at),
      ).concepts(),
    ).rejects.toThrow("page changed");
  });
});
