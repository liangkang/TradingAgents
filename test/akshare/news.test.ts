// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, test } from "bun:test";
import type { AkshareBridge } from "../../src/data/akshare/bridge.ts";
import type { CodeNames } from "../../src/data/akshare/names.ts";
import { news, utcOf } from "../../src/data/akshare/news.ts";

const EM = {
  columns: ["关键词", "新闻标题", "新闻内容", "发布时间", "文章来源", "新闻链接"],
  rows: [
    [
      "600519",
      "贵州茅台股价突破1500元/股",
      "人民财讯12月4日电…",
      "2026-12-04 10:33:00",
      "证券时报网",
      "http://finance.eastmoney.com/a/202612043947498681.html",
    ],
    [
      "600519",
      "贵州茅台旗下进出口公司“换帅”",
      "人民财讯12月8日电…",
      "2026-12-08 16:41:00",
      "证券时报网",
      "http://finance.eastmoney.com/a/202612083950081882.html",
    ],
  ],
};
const CLS = {
  columns: ["标题", "内容", "发布日期", "发布时间"],
  rows: [
    [
      "",
      "财联社12月9日电，纳指ETF广发(159941)将于2026年12月10日开市起至当日10:30停牌。",
      "2026-12-09",
      "19:13:25",
    ],
    ["央行公开市场操作", "【央行公开市场操作】财联社12月9日电，央行今日开展…", "2026-12-09", "09:20:00"],
  ],
};

function fake(at = "2026-12-09T12:00:00Z", name: string | null = "贵州 茅台") {
  const asked: { fn: string; args: unknown }[] = [];
  const bridge = {
    call: async (fn: string, args: unknown) => {
      asked.push({ fn, args });
      return fn === "stock_news_em" ? EM : CLS;
    },
  } as unknown as AkshareBridge;
  const names = { peek: () => name ?? undefined } as unknown as CodeNames;
  return { asked, source: news(bridge, names, () => new Date(at)) };
}

describe("China news", () => {
  test("a stock's latest, newest first, in UTC, with excerpts", async () => {
    const { source, asked } = fake();
    const answer = await source.articles({ symbol: "600519", limit: 8 });
    expect(asked[0]).toEqual({ fn: "stock_news_em", args: { symbol: "贵州茅台" } });
    expect(answer.articles.map((one) => [one.id, one.published_at])).toEqual([
      ["em:202612083950081882", "2026-12-08T08:41:00Z"],
      ["em:202612043947498681", "2026-12-04T02:33:00Z"],
    ]);
    expect(answer.articles[0]?.annotations?.summary).toBe("人民财讯12月8日电…");
    expect(answer.next_cursor).toBeNull();
  });

  test("by the code until the name list is loaded", async () => {
    const { source, asked } = fake(undefined, null);
    await source.articles({ symbol: "600519", limit: 8 });
    expect(asked[0]).toEqual({ fn: "stock_news_em", args: { symbol: "600519" } });
  });

  test("the market's latest from CLS: a telegraph without a title is named by its first sentence", async () => {
    const { source } = fake();
    const answer = await source.articles({ limit: 8 });
    expect(answer.articles.map((one) => one.title)).toEqual([
      "纳指ETF广发(159941)将于2026年12月10日开市起至当日10:30停牌。",
      "央行公开市场操作",
    ]);
    expect(answer.articles[0]?.publisher).toBe("财联社");
  });

  test("nothing published after the as-of time; an as-of time before what is served is another source's", async () => {
    const { source } = fake("2026-12-09T03:00:00Z");
    const answer = await source.articles({ limit: 8 });
    expect(answer.articles.map((one) => one.title)).toEqual(["央行公开市场操作"]);
    await expect(
      fake("2026-12-01T00:00:00Z").source.articles({ symbol: "600519", limit: 8 }),
    ).rejects.toMatchObject({ kind: "unsupported" });
  });

  test("filters, pages and searches it cannot serve", async () => {
    const { source } = fake();
    // Filters are not applied (the overlay says so): the latest are the answer.
    expect((await source.articles({ limit: 8, impact: "high" })).articles.length).toBe(2);
    await expect(source.articles({ symbol: "600519", limit: 8, after: "x" })).rejects.toMatchObject({
      kind: "invalid",
    });
    await expect(source.articles({ query: "Fed rate cut", limit: 8 })).rejects.toMatchObject({
      kind: "unsupported",
    });
    await expect(source.articles({ symbol: "AAPL", limit: 8 })).rejects.toMatchObject({
      kind: "unsupported",
    });
    await expect(source.article("em:202612083950081882")).rejects.toMatchObject({ kind: "invalid" });
    await expect(source.article("tauric-123")).rejects.toMatchObject({ kind: "unsupported" });
  });

  test("Beijing time in UTC", () => {
    expect(utcOf("2026-12-09 07:30:00")).toBe("2026-12-08T23:30:00Z");
    expect(utcOf("2026-12-09 07:30")).toBe("2026-12-08T23:30:00Z");
    expect(utcOf("soon")).toBeNull();
  });
});
