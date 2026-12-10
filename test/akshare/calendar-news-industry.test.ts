// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, test } from "bun:test";
import { builtinCatalog } from "../../src/agents/catalog.ts";
import type { AkshareBridge } from "../../src/data/akshare/bridge.ts";
import { economicCalendar } from "../../src/data/akshare/econ-calendar.ts";
import { industries } from "../../src/data/akshare/industries.ts";
import type { CodeNames } from "../../src/data/akshare/names.ts";
import { news } from "../../src/data/akshare/news.ts";
import type { Capabilities } from "../../src/data/capabilities.ts";
import { dataTools } from "../../src/tools/catalog.ts";

/** Seconds since the epoch of a Beijing time "2026-12-10 21:30". */
const beijing = (at: string) => Date.parse(`${at.replace(" ", "T")}:00+08:00`) / 1000;

function bridgeOf(tables: Record<string, (args: Record<string, unknown>) => unknown>) {
  const asked: { fn: string; args: Record<string, unknown> }[] = [];
  const bridge = {
    call: async (fn: string, args: Record<string, unknown>) => {
      asked.push({ fn, args });
      const table = tables[fn];
      if (!table) throw new Error(`no ${fn}`);
      return table(args);
    },
  } as unknown as AkshareBridge;
  return { bridge, asked };
}

const CALENDAR = {
  columns: [
    "id",
    "time",
    "country",
    "title",
    "importance",
    "actual",
    "forecast",
    "previous",
    "revised",
    "unit",
    "kind",
    "uri",
    "preview",
  ],
  rows: [
    [
      1,
      beijing("2026-12-10 21:30"),
      "美国",
      "11月CPI同比",
      4,
      "3.7",
      "3.7",
      "3.5",
      "3.6",
      "%",
      "FD",
      "u1",
      "",
    ],
    [
      2,
      beijing("2026-12-10 12:02"),
      "中国",
      "11月M2货币供应同比",
      3,
      "",
      "",
      "7.1",
      "",
      "%",
      "FD",
      "",
      "前瞻 | 预计7.0%",
    ],
    [
      3,
      beijing("2026-12-11 03:00"),
      "美国",
      "FOMC利率决策(上限)",
      4,
      "4.25",
      "4.25",
      "4",
      "",
      "%",
      "FD",
      "",
      "",
    ],
    [4, beijing("2026-12-12 10:00"), "日本", "某讲话", 1, "", "", "", "", "", "FE", "", ""],
  ],
};

describe("economic calendar", () => {
  test("a week from the as-of day in Beijing time; no actual released after the as-of time", async () => {
    // As of 2026-12-10 22:00 Beijing: the CPI is out, the FOMC decision is not.
    const { bridge, asked } = bridgeOf({ wscn_calendar: () => CALENDAR });
    const source = economicCalendar(bridge, () => new Date("2026-12-10T14:00:00Z"));
    const answer = await source.events({ minImportance: 2 });
    expect(asked[0]).toEqual({
      fn: "wscn_calendar",
      args: { start: beijing("2026-12-10 00:00"), end: beijing("2026-12-18 00:00") },
    });
    expect(answer.start).toBe("2026-12-10");
    expect(answer.end).toBe("2026-12-17");
    expect(answer.events.map((one) => [one.beijing_time, one.event, one.actual])).toEqual([
      ["2026-12-10", "11月M2货币供应同比", null],
      ["2026-12-10 21:30", "11月CPI同比", "3.7%"],
      ["2026-12-11 03:00", "FOMC利率决策(上限)", null],
    ]);
    const cpi = answer.events[1];
    expect([cpi?.forecast, cpi?.previous, cpi?.previous_first]).toEqual(["3.7%", "3.6%", "3.5%"]);
    expect(answer.events[0]?.preview).toBe("预计7.0%");
  });

  test("regions and importance; ranges it does not read", async () => {
    const { bridge } = bridgeOf({ wscn_calendar: () => CALENDAR });
    const source = economicCalendar(bridge, () => new Date("2026-12-10T14:00:00Z"));
    const china = await source.events({ minImportance: 1, regions: ["中国"] });
    expect(china.events.map((one) => one.event)).toEqual(["11月M2货币供应同比"]);
    expect((await source.events({ minImportance: 1 })).events_count).toBe(4);
    await expect(source.events({ start: "2026-12-10", end: "2026-12-01" })).rejects.toMatchObject({
      kind: "invalid",
    });
    await expect(source.events({ start: "2026-11-01", end: "2026-12-31" })).rejects.toMatchObject({
      kind: "invalid",
    });
  });

  test("the macro agent is given the calendar", () => {
    const names = dataTools({} as Capabilities, () => new Date()).map(([, tool]) => tool.name);
    expect(names).toContain("economic_calendar");
    expect(builtinCatalog().agents.find((one) => one.name === "macro")?.tools).toContain("economic_calendar");
  });
});

const CLS = {
  columns: ["标题", "内容", "发布日期", "发布时间"],
  rows: [["", "财联社12月10日电，美股期指短线回落。", "2026-12-10", "21:33:32"]],
};
const lives = (items: [number, string, number][]) => ({
  columns: ["id", "time", "title", "text", "score", "uri", "symbols"],
  rows: items.map(([id, at, score]) => [id, beijing(at), "", `见闻${id}。正文`, score, `u/${id}`, ""]),
});

describe("China market flash news", () => {
  const names = { peek: () => undefined } as unknown as CodeNames;

  test("CLS and Wallstreetcn merged newest first, with a cursor back in time", async () => {
    const { bridge, asked } = bridgeOf({
      stock_news_global_cls: () => CLS,
      wscn_lives: () =>
        lives([
          [3, "2026-12-10 21:40", 1],
          [2, "2026-12-10 21:20", 2],
          [1, "2026-12-10 21:00", 1],
        ]),
    });
    const source = news(bridge, names, () => new Date("2026-12-10T13:35:00Z"));
    const answer = await source.articles({ limit: 2 });
    // 21:40 is after the as-of time (21:35): not shown.
    expect(answer.articles.map((one) => [one.publisher, one.published_at])).toEqual([
      ["财联社", "2026-12-10T13:33:32Z"],
      ["华尔街见闻", "2026-12-10T13:20:00Z"],
    ]);
    expect(answer.articles[1]?.id).toBe("wscn:2");
    expect(answer.articles[1]?.title).toBe("见闻2。");
    expect(answer.next_cursor).toBe(`before:${beijing("2026-12-10 21:20")}`);
    expect(asked.find((one) => one.fn === "wscn_lives")?.args).toEqual({
      channel: "a-stock-channel",
      cursor: Math.floor(Date.parse("2026-12-10T13:35:00Z") / 1000) + 1,
      limit: 50,
    });

    const next = await source.articles({ limit: 2, after: answer.next_cursor as string });
    expect(next.articles.map((one) => one.id)).toEqual(["wscn:1"]);
    expect(next.next_cursor).toBeNull();
  });

  test("as of a past day from Wallstreetcn alone; nothing kept that far back is another source's", async () => {
    const { bridge } = bridgeOf({
      stock_news_global_cls: () => CLS,
      wscn_lives: (args) =>
        Number(args.cursor) > beijing("2026-09-01 00:00") ? lives([[9, "2026-11-20 10:00", 1]]) : lives([]),
    });
    const past = news(bridge, names, () => new Date("2026-11-21T00:00:00Z"));
    expect((await past.articles({ limit: 5 })).articles.map((one) => one.id)).toEqual(["wscn:9"]);
    const older = news(bridge, names, () => new Date("2026-06-01T00:00:00Z"));
    await expect(older.articles({ limit: 5 })).rejects.toMatchObject({ kind: "unsupported" });
  });

  test("one source failing leaves the other's; a cursor not given here is refused", async () => {
    const { bridge } = bridgeOf({
      stock_news_global_cls: () => CLS,
      wscn_lives: () => {
        throw new Error("down");
      },
    });
    const source = news(bridge, names, () => new Date("2026-12-10T13:35:00Z"));
    expect((await source.articles({ limit: 5 })).articles.map((one) => one.publisher)).toEqual(["财联社"]);
    await expect(source.articles({ limit: 5, after: "x" })).rejects.toMatchObject({ kind: "invalid" });
    await expect(source.article("wscn:2")).rejects.toMatchObject({ kind: "invalid" });
  });
});

const CLASSIFICATION = {
  columns: ["symbol", "start_date", "industry_code", "update_time"],
  rows: [
    ["600519", "2001-07-31", "340301", "2015-10-27"],
    ["600519", "2021-07-30", "340501", "2022-05-09"],
    ["000858", "2021-07-30", "340501", "2022-05-09"],
    ["000568", "2021-07-30", "340501", "2022-05-09"],
    ["600600", "2021-07-30", "340601", "2022-05-09"],
    ["000001", "2021-07-30", "480301", "2022-05-09"],
    // Moved into 白酒 after the as-of day below: not a peer then.
    ["603589", "2026-12-01", "340501", "2026-12-01"],
  ],
};
const CODES = {
  columns: ["行业代码", "一级行业名称", "二级行业名称", "三级行业名称"],
  rows: [
    ["340000", "食品饮料", null, null],
    ["340500", "食品饮料", "白酒Ⅱ", null],
    ["340501", "食品饮料", "白酒Ⅱ", "白酒Ⅲ"],
    ["340601", "食品饮料", "非白酒", "啤酒"],
  ],
};

describe("Shenwan industries", () => {
  const listed = new Map([
    ["600519", "贵州茅台"],
    ["000858", "五粮液"],
  ]);
  const names = { peek: (code: string) => listed.get(code) } as unknown as CodeNames;
  const source = (at: string) =>
    industries(
      bridgeOf({ stock_industry_clf_hist_sw: () => CLASSIFICATION, sw_industry_names: () => CODES }).bridge,
      names,
      () => new Date(at),
    );

  test("the classification in force on the as-of day, and the level-3 peers then", async () => {
    const answer = await source("2026-11-01T02:00:00Z").peers("600519");
    expect(answer.industry).toEqual({
      code: "340501",
      since: "2021-07-30",
      level1: "食品饮料",
      level2: "白酒Ⅱ",
      level3: "白酒Ⅲ",
    });
    expect(answer.earlier.map((one) => [one.code, one.level1])).toEqual([["340301", null]]);
    expect([answer.level1_count, answer.level2_count, answer.level3_count]).toEqual([4, 3, 3]);
    expect(answer.level3_peers).toEqual([
      { code: "000568", name: null, since: "2021-07-30", listed_today: false },
      { code: "000858", name: "五粮液", since: "2021-07-30" },
    ]);
    const later = await source("2026-12-09T02:00:00Z").peers("600519");
    expect(later.level3_peers.map((one) => one.code)).toContain("603589");
  });

  test("a stock's industry for its profile; one not classified", async () => {
    expect((await source("2026-11-01T02:00:00Z").of("000001"))?.code).toBe("480301");
    expect(await source("2026-11-01T02:00:00Z").of("688981")).toBeNull();
    await expect(source("2026-11-01T02:00:00Z").peers("688981")).rejects.toMatchObject({ kind: "no_data" });
  });
});
