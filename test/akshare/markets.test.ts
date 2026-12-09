// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, test } from "bun:test";
import type { AkshareBridge } from "../../src/data/akshare/bridge.ts";
import { macro } from "../../src/data/akshare/macro.ts";
import { markets } from "../../src/data/akshare/markets.ts";

const SPOT = {
  columns: ["code", "name", "zxj", "zdf", "turnover", "hsl", "zsz", "stock_type", "state"],
  rows: [
    ["sh600519", "贵州茅台", "1523", "1.4", "476774", "0.25", "19038.74", "GP-A", ""],
    ["sz300215", "电科院", "6", "20", "41627", "9.52", "44.95", "GP-A-CYB", ""],
    ["sh600198", "大唐电信", "8.26", "9.99", "78213", "5", "100", "GP-A", ""],
    ["sz000001", "平安银行", "11", "-1.2", "200000", "0.5", "2000", "GP-A", ""],
    ["sh600000", "浦发银行", "9", "0", "1000", "0.1", "2600", "GP-A", "S"],
    ["bj830799", "艾融软件", "30", "29.9", "5000", "3", "40", "GP", ""],
  ],
};
const INDEX = {
  columns: ["代码", "名称", "最新价", "涨跌额", "涨跌幅", "昨收", "最高", "最低", "成交额"],
  rows: [["sh000300", "沪深300", 3995.8, -18, -0.448, 4013.8, 4004.7, 3981.2, 362830241284]],
};
const THS = {
  columns: ["板块", "涨跌幅", "上涨家数", "下跌家数", "总成交额", "净流入", "领涨股", "领涨股-涨跌幅"],
  rows: [
    ["零售", -3.19, 5, 40, 120.5, -12.3, "某股", 3],
    ["电机", 1.66, 18, 8, 48.68, -0.46, "迪贝电气", 10],
  ],
};

function fake(at: string, real = at) {
  const bridge = {
    call: async (fn: string) =>
      fn === "stock_zh_a_spot_tx" ? SPOT : fn === "index_zh_spot_sina" ? INDEX : THS,
  } as unknown as AkshareBridge;
  const clock = () => new Date(at);
  return markets(bridge, macro(bridge, clock), clock, () => Date.parse(real));
}

describe("China market views", () => {
  test("equity summary: benchmarks, breadth of trading A-shares, industries", async () => {
    const view = await fake("2026-12-09T07:00:00Z").view("equity_summary");
    expect(view.rows.map((row) => row.instrument)).toEqual(["series:cn.equity_index.csi300"]);
    expect(view.summary.breadth).toEqual({
      advancing: 3,
      declining: 1,
      unchanged: 0,
      at_limit_up: 2,
      at_limit_down: 0,
      amount_cny: 7966140000,
    });
    expect(view.summary.strongest_industries).toEqual(["电机 1.66%", "零售 -3.19%"]);
  });

  test("movers ranked, in CNY", async () => {
    const view = await fake("2026-12-09T07:00:00Z").view("most_active");
    expect(view.rows.map((row) => [row.instrument, row.amount_cny])).toEqual([
      ["XSHG:600519", 4767740000],
      ["XSHE:000001", 2000000000],
      ["XSHG:600198", 782130000],
      ["XSHE:300215", 416270000],
    ]);
  });

  test("another market's views, market us, and today's quotes in a run as of a past day are another source's", async () => {
    const view = fake("2026-12-09T07:00:00Z");
    await expect(view.view("volatility")).rejects.toMatchObject({ kind: "unsupported" });
    await expect(view.view("indices", { market: "us" })).rejects.toMatchObject({ kind: "unsupported" });
    await expect(fake("2026-06-01T07:00:00Z", "2026-12-09T07:00:00Z").view("gainers")).rejects.toMatchObject({
      kind: "unsupported",
    });
  });

  test("sector rotation: Shenwan industries as of a past day, changes over five sessions", async () => {
    const days = [
      "2026-05-22",
      "2026-05-25",
      "2026-05-26",
      "2026-05-27",
      "2026-05-28",
      "2026-05-29",
      "2026-06-01",
      "2026-06-02",
    ];
    const rows = days.flatMap((day, at) => [
      [day, "801120", "食品饮料", 100 + at * 2, 1, 20, 3, 3.5, 2, 4],
      [day, "801750", "计算机", 100 - at, -1, 50, 4, 0.8, 11, 7],
    ]);
    const bridge = {
      call: async () => ({
        columns: [
          "发布日期",
          "指数代码",
          "指数名称",
          "收盘指数",
          "涨跌幅",
          "市盈率",
          "市净率",
          "股息率",
          "成交额占比",
          "换手率",
        ],
        rows,
      }),
    } as unknown as AkshareBridge;
    const clock = () => new Date("2026-06-01T07:00:00Z");
    const view = await markets(bridge, macro(bridge, clock), clock, () =>
      Date.parse("2026-12-09T07:00:00Z"),
    ).view("sector_rotation");
    expect(view.through).toBe("2026-06-01");
    // 2026-06-01 against 2026-05-25, five sessions earlier: 112/102 and 94/99.
    expect(view.rows.map((row) => [row.industry, row.change_5d_percent])).toEqual([
      ["食品饮料", 9.8],
      ["计算机", -5.05],
    ]);
  });
});
