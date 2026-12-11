// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, test } from "bun:test";
import type { AkshareBridge } from "../../src/data/akshare/bridge.ts";
import { etfName, etfs } from "../../src/data/akshare/etfs.ts";
import { chinaInstrument, type Fund } from "../../src/data/akshare/listing.ts";
import { DataError } from "../../src/data/errors.ts";

const SINA = {
  columns: ["代码", "名称", "最新价", "涨跌额", "涨跌幅", "昨收", "今开", "最高", "最低", "成交量", "成交额"],
  rows: [
    ["sh510300", "沪深300ETF华泰柏瑞", 4.1, 0.02, 0.49, 4.08, 4.08, 4.12, 4.07, 9_000_000, 3.7e9],
    ["sz159915", "创业板ETF易方达", 2.5, 0, 0, 2.5, 0, 0, 0, 0, 0],
    ["sh518880", "黄金ETF华安", 7.2, 0.1, 1.4, 7.1, 7.1, 7.3, 7.1, 100, 720],
  ],
};

/** SSE share tables: published on weekdays only, with 510300's shares growing by a tenth each week back. */
function sseOn(date: string) {
  const day = new Date(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}T00:00:00Z`);
  if (day.getUTCDay() === 0 || day.getUTCDay() === 6) return { columns: ["基金代码", "基金份额"], rows: [] };
  const weeksBack = Math.round((Date.UTC(2026, 11, 10) - day.getTime()) / (7 * 86_400_000));
  return { columns: ["基金代码", "基金份额"], rows: [["510300", 1000 / (1 + 0.1 * weeksBack)]] };
}

function fake() {
  const asked: { fn: string; args: Record<string, unknown> }[] = [];
  const bridge = {
    call: async (fn: string, args: Record<string, unknown>) => {
      asked.push({ fn, args });
      if (fn === "fund_etf_category_sina") return SINA;
      if (fn === "fund_overview_em") {
        return {
          columns: ["基金简称", "基金类型", "跟踪标的", "管理费率", "托管费率"],
          rows: [["沪深300ETF", "指数型-股票", "沪深300指数", "0.15%（每年）", "---"]],
        };
      }
      if (fn === "etf_scale_sse") return sseOn(String(args.date));
      if (fn === "fund_etf_scale_szse") return { columns: ["基金代码", "基金份额"], rows: [["159915", 555]] };
      throw new Error(`no ${fn}`);
    },
  } as unknown as AkshareBridge;
  return { bridge, asked };
}

const LIVE = Date.parse("2026-12-10T06:00:00Z");
const fund = (key: string) => chinaInstrument(key) as Fund;

describe("China's ETFs", () => {
  test("found by name or code, each on its exchange, and named afterwards", async () => {
    const { bridge } = fake();
    const source = etfs(
      bridge,
      () => new Date(LIVE),
      () => LIVE,
    );
    expect((await source.search("黄金ETF")).map((one) => one.key)).toEqual(["XSHG:518880"]);
    expect(await source.search("1599")).toMatchObject([{ key: "XSHE:159915", type: "etf" }]);
    expect(etfName("510300")).toBe("沪深300ETF华泰柏瑞");
  });

  test("a quote from Sina's list; a fund not traded today gives its last close", async () => {
    const { bridge } = fake();
    const source = etfs(
      bridge,
      () => new Date(LIVE),
      () => LIVE,
    );
    expect(await source.quote(fund("510300"))).toMatchObject({
      quote_kind: "last",
      price: 4.1,
      change: 0.02,
    });
    expect(await source.quote(fund("159915"))).toMatchObject({
      quote_kind: "last_close",
      price: 2.5,
      change: null,
    });
  });

  test("facts: the overview, and Shanghai's shares with their change, from the last day published", async () => {
    const { bridge } = fake();
    // A Saturday: the SSE's last table is Friday's.
    const saturday = Date.parse("2026-12-12T06:00:00Z");
    const facts = await etfs(
      bridge,
      () => new Date(saturday),
      () => saturday,
    ).facts(fund("510300"));
    expect(facts).toMatchObject({
      tracks: "沪深300指数",
      management_fee: "0.15%（每年）",
      custody_fee: null,
    });
    expect(facts.shares).toMatchObject({ exchange: "SSE", date: "2026-12-11" });
    const week = (facts.shares as { changes: { days: number; change_percent: number | null }[] }).changes[0];
    expect(week).toMatchObject({ days: 7 });
    expect(week?.change_percent).toBeGreaterThan(0);
  });

  test("Shenzhen's shares are today's only: a past run has none", async () => {
    const { bridge, asked } = fake();
    const live = await etfs(
      bridge,
      () => new Date(LIVE),
      () => LIVE,
    ).facts(fund("159915"));
    expect(live.shares).toMatchObject({ exchange: "SZSE", shares: 555 });
    asked.length = 0;
    const past = await etfs(
      bridge,
      () => new Date("2026-06-01T06:00:00Z"),
      () => LIVE,
    ).facts(fund("159915"));
    expect(past.shares).not.toHaveProperty("shares");
    expect(asked.some((one) => one.fn === "fund_etf_scale_szse")).toBe(false);
  });
});

test("an overview that cannot be read leaves the shares, with a note", async () => {
  const { bridge } = fake();
  const failing = {
    call: async (fn: string, args: Record<string, unknown>) => {
      if (fn === "fund_overview_em")
        throw new DataError("unavailable", "took longer than 60s", { source: "akshare" });
      return bridge.call(fn as never, args);
    },
  } as unknown as AkshareBridge;
  const facts = await etfs(
    failing,
    () => new Date(LIVE),
    () => LIVE,
  ).facts(fund("510300"));
  expect(facts).toMatchObject({ name: "沪深300ETF华泰柏瑞", tracks: null, shares: { exchange: "SSE" } });
  expect(facts).toHaveProperty("overview");
});
