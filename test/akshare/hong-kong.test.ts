// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, test } from "bun:test";
import { ahShares } from "../../src/data/akshare/ah-shares.ts";
import type { AkshareBridge } from "../../src/data/akshare/bridge.ts";
import { hkFinancials } from "../../src/data/akshare/hk-financials.ts";
import { hongKong, hongKongListing } from "../../src/data/akshare/hong-kong.ts";
import { akshareProvider } from "../../src/data/akshare/provider.ts";
import { withRequest } from "../../src/data/akshare/request.ts";
import { route } from "../../src/data/router.ts";
import { dataTools } from "../../src/tools/catalog.ts";

const now = () => new Date("2026-12-14T08:05:00Z");
const realNow = () => now().getTime();
const stock = hongKongListing("XHKG:0700");
if (!stock) throw new Error("missing test stock");
const hkStock = stock;

function table(rows: Record<string, unknown>[]) {
  const columns = [...new Set(rows.flatMap(Object.keys))];
  return { columns, rows: rows.map((row) => columns.map((key) => row[key] ?? null)) };
}
function hkQuote(code = "00700", price = "350.8", time = "2026/12/14 15:45:00") {
  const row = Array<string>(79).fill("");
  Object.assign(row, {
    1: "腾讯控股",
    2: code,
    3: price,
    4: "347.2",
    5: "354",
    6: "15762444",
    30: time,
    31: "3.6",
    32: "1.04",
    33: "356.6",
    34: "349.6",
    37: "5554810040.3",
    76: "HKD",
  });
  return row;
}
function fake(override?: (fn: string, args: Record<string, unknown>) => unknown) {
  const asked: { fn: string; args: Record<string, unknown> }[] = [];
  const bridge = {
    call: async (fn: string, args: Record<string, unknown>) => {
      asked.push({ fn, args });
      const changed = override?.(fn, args);
      if (changed !== undefined) return changed;
      if (fn === "tx_quotes") return { hk00700: hkQuote() };
      if (fn === "hk_search")
        return table([
          { code: "00700", name: "腾讯控股" },
          { code: "80700", name: "腾讯控股-R" },
        ]);
      if (fn === "stock_hk_hist_sina")
        return table([
          { date: "2026-12-11", close: 347.2, volume: 123 },
          { date: "2026-12-14", close: 350.8, volume: 456 },
          { date: "2026-12-15", close: 999, volume: 789 },
        ]);
      if (fn === "stock_financial_hk_report_em")
        return table([
          { 报告期: "2026-09-30", 股票简称: "非自然年公司", 项目名称: "营业额", 金额: 200 },
          { 报告期: "2026-03-31", 股票简称: "非自然年公司", 项目名称: "营业额", 金额: 300 },
        ]);
      if (fn === "hk_report_meta")
        return table([
          { REPORT_DATE: "2026-09-30", START_DATE: "2026-04-01", REPORT_TYPE: "中报", CURRENCY: "人民币" },
          { REPORT_DATE: "2026-03-31", START_DATE: "2025-04-01", REPORT_TYPE: "年报", CURRENCY: "港元" },
        ]);
      if (fn === "stock_hk_company_profile_em")
        return table([{ 公司名称: "腾讯控股有限公司", 所属行业: "软件", 公司介绍: "业务", 员工人数: 100 }]);
      if (fn === "stock_profile_cninfo") return table([{ H股代码: "03968", A股简称: "招商银行" }]);
      throw new Error(`unexpected ${fn}`);
    },
    background: async () => table([]),
    keep: <T>(work: Promise<T>) => work,
  } as unknown as AkshareBridge;
  return { bridge, asked };
}

describe("Hong Kong listings and prices", () => {
  test("aliases normalize to a four-digit key and five-digit source code without capturing mainland codes", () => {
    for (const key of ["700", "00700", "0700.HK", "XHKG:0700", "security:XHKG:00700"]) {
      expect(hongKongListing(key)).toEqual({ code: "00700", key: "XHKG:0700" });
    }
    for (const key of ["000001", "600519", "AAPL", "fx:HKDCNY", "XSHG:600036"])
      expect(hongKongListing(key)).toBeUndefined();
    expect(() => hongKongListing("XHKG:80700")).toThrow("primary HKD");
    expect(() => hongKongListing("XHKG:TENCENT")).toThrow("numeric");
  });

  test("quotes retain the source's delayed timestamp, HKD and share volume", async () => {
    const { bridge, asked } = fake();
    const data = hongKong(bridge, now, realNow);
    const quote = await data.quote(hkStock);
    expect(quote).toMatchObject({
      price: 350.8,
      price_time: "2026-12-14T15:45:00+08:00",
      session_date: "2026-12-14",
      instrument: { key: "XHKG:0700", currency: "HKD" },
      day: { volume: 15762444, amount: 5554810040.3 },
    });
    await data.quote(hkStock);
    expect(asked).toHaveLength(1);
  });

  test("Sina's bars are withheld through the HK closing auction and clipped to the as-of day", async () => {
    const { bridge, asked } = fake();
    const window = { from: "2026-12-01", to: "2026-12-31" };
    const before = await hongKong(bridge, now, realNow).daily(hkStock, window);
    expect(before.bars.map((bar) => bar.date)).toEqual(["2026-12-11"]);
    const after = await withRequest({ adjust: "none" }, () =>
      hongKong(bridge, () => new Date("2026-12-14T08:10:00Z"), realNow).daily(hkStock, window),
    );
    expect(after.bars.map((bar) => bar.date)).toEqual(["2026-12-11", "2026-12-14"]);
    expect(after.price_basis).toContain("as traded");
    expect(asked.at(-1)?.args.adjust).toBe("");
    const past = await hongKong(bridge, () => new Date("2026-12-11T09:00:00Z"), realNow).daily(
      hkStock,
      window,
    );
    expect(past.bars.map((bar) => bar.date)).toEqual(["2026-12-11"]);
  });

  test("current snapshots refuse a historical run before asking the network", async () => {
    const { bridge, asked } = fake();
    await expect(
      hongKong(bridge, () => new Date("2026-01-01"), realNow).quote(hkStock),
    ).rejects.toMatchObject({ kind: "invalid" });
    expect(asked).toHaveLength(0);
  });

  test("search keeps the primary counter without the RMB counter", async () => {
    const { bridge } = fake();
    expect(await hongKong(bridge, now, realNow).search("腾讯")).toEqual([
      expect.objectContaining({
        key: "XHKG:0700",
        name: "腾讯控股",
        serves: ["quotes", "priceHistory", "statements", "profiles"],
      }),
    ]);
  });
});

describe("Hong Kong financial statements", () => {
  test("annual reports use the source's fiscal year rather than requiring a December year-end", async () => {
    const { bridge, asked } = fake((fn) =>
      fn === "stock_financial_hk_report_em"
        ? table([{ 报告期: "2026-03-31", 股票简称: "非自然年公司", 项目名称: "营业额", 金额: 300 }])
        : undefined,
    );
    const result = await hkFinancials(bridge, now, realNow).statement(hkStock, {
      statement: "income_statement",
      periodType: "annual",
      limit: 1,
    });
    expect(result.periods[0]).toMatchObject({
      period_end: "2026-03-31",
      lines: [{ value: 300, period_start: "2025-04-01" }],
    });
    expect(asked.find((one) => one.fn === "stock_financial_hk_report_em")?.args.period).toBe("年度");
  });
  test("as-filed reports retain non-calendar fiscal starts, each period's currency, and pagination", async () => {
    const { bridge } = fake();
    const data = hkFinancials(bridge, now, realNow);
    const first = await data.statement(hkStock, {
      statement: "income_statement",
      periodType: "cumulative",
      limit: 1,
    });
    expect(first.periods[0]).toMatchObject({
      period_end: "2026-09-30",
      lines: [{ value: 200, unit: "CNY", period_start: "2026-04-01" }],
    });
    expect(first.next_cursor).toBe("2026-09-30");
    const second = await data.statement(hkStock, {
      statement: "income_statement",
      periodType: "cumulative",
      limit: 1,
      after: first.next_cursor as string,
    });
    expect(second.periods[0]).toMatchObject({
      period_end: "2026-03-31",
      lines: [{ value: 300, unit: "HKD", period_start: "2025-04-01" }],
    });
    expect(second.next_cursor).toBeNull();
    expect(second.periods[0]?.lines[0]?.sources?.[0]?.accepted_at).toBe("announcement date not supplied");
  });

  test("unknown currency is left unknown rather than defaulted to the quote's HKD", async () => {
    const { bridge } = fake((fn) => (fn === "hk_report_meta" ? table([]) : undefined));
    const answer = await hkFinancials(bridge, now, realNow).statement(hkStock, {
      statement: "cash_flow",
      periodType: "cumulative",
      limit: 1,
    });
    expect(answer.periods[0]?.lines[0]).toMatchObject({ value: 200, unit: null });
  });

  test("half-year flows are never passed off as single quarters; balance sheets remain points in time", async () => {
    const { bridge, asked } = fake();
    const data = hkFinancials(bridge, now, realNow);
    await expect(
      data.statement(hkStock, { statement: "income_statement", periodType: "quarterly", limit: 1 }),
    ).rejects.toMatchObject({ kind: "invalid" });
    expect(asked).toHaveLength(0);
    const balance = await data.statement(hkStock, {
      statement: "balance_sheet",
      periodType: "quarterly",
      limit: 1,
    });
    expect(balance.periods[0]?.lines[0]?.period_start).toBe("2026-09-30");
  });

  test("reports without publication dates cannot be read in a historical run", async () => {
    const { bridge, asked } = fake();
    await expect(
      hkFinancials(bridge, () => new Date("2026-01-01"), realNow).statement(hkStock, {
        statement: "balance_sheet",
        periodType: "annual",
        limit: 1,
      }),
    ).rejects.toMatchObject({ kind: "invalid" });
    expect(asked).toHaveLength(0);
  });
});

describe("A/H premium", () => {
  test("current listing relationships and quotes are not used for a historical run", async () => {
    const { bridge, asked } = fake();
    await expect(
      ahShares(bridge, () => new Date("2026-01-01"), realNow).premium("600036"),
    ).rejects.toMatchObject({ kind: "invalid" });
    expect(asked).toHaveLength(0);
  });
  function comparable(fn: string) {
    if (fn !== "tx_quotes") return undefined;
    const a = hkQuote("600036", "45", "20261214150000");
    const fx = ["310", "港元人民币", "HKDCNY", "0.9", "", "20261214160000"];
    return { sh600036: a, hk03968: hkQuote("03968", "50"), whHKDCNY: fx };
  }
  test("converts H to CNY before calculating the A premium; the source times survive", async () => {
    const { bridge } = fake(comparable);
    const answer = await ahShares(bridge, now, realNow).premium("600036");
    expect(answer).toMatchObject({
      a_premium_percent: 0,
      a: { key: "XSHG:600036", price: 45 },
      h: { key: "XHKG:3968", price: 50, price_cny: 45 },
      fx: { cny_per_hkd: 0.9 },
    });
    expect(answer.h.time).toBe("2026-12-14T15:45:00+08:00");
  });
  test("an H quote from another date is not turned into a premium", async () => {
    const { bridge } = fake((fn) => {
      const rows = comparable(fn);
      if (rows) rows.hk03968[30] = "2026/12/11 16:00:00";
      return rows;
    });
    await expect(ahShares(bridge, now, realNow).premium("600036")).rejects.toMatchObject({ kind: "no_data" });
  });
  test("a company without an H listing and a missing FX rate are refused", async () => {
    const noH = fake((fn) => (fn === "stock_profile_cninfo" ? table([{ H股代码: "" }]) : undefined));
    await expect(ahShares(noH.bridge, now, realNow).premium("600519")).rejects.toMatchObject({
      kind: "no_data",
    });
    const noFX = fake((fn) => {
      const rows = comparable(fn);
      if (rows) rows.whHKDCNY[3] = "0";
      return rows;
    });
    await expect(ahShares(noFX.bridge, now, realNow).premium("600036")).rejects.toMatchObject({
      kind: "unavailable",
    });
  });
});

test("the provider routes mixed quotes and the statements tool leaves HK fiscal periods as filed", async () => {
  const { bridge } = fake();
  const clock = () => new Date();
  const provider = akshareProvider(bridge, { now: clock, jin10: null, web: null, hithink: null });
  const { capabilities } = route({ akshare: provider });
  const quotes = await capabilities.quotes.many(["XHKG:0700", "AAPL"]);
  expect(quotes.data.quotes[0]?.quote.instrument?.currency).toBe("HKD");
  expect(quotes.data.errors[0]?.instrument).toBe("AAPL");
  const tool = dataTools(capabilities, clock, provider).find(([, one]) => one.name === "statements")?.[1];
  if (!tool || tool.kind === "control") throw new Error("missing tool");
  const answer = await tool.run(
    tool.input.parse({ symbol: "XHKG:0700", statement: "income_statement", period_type: "cumulative" }),
    { signal: new AbortController().signal, clock } as never,
  );
  expect(answer.provenance.notes?.join(" ")).toContain("No single quarters");
  expect((answer.payload as { periods: { label: string }[] }).periods[0]?.label).toContain("as filed");
});
