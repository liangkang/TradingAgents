// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, test } from "bun:test";
import type { AkshareBridge } from "../../src/data/akshare/bridge.ts";
import type { CodeNames } from "../../src/data/akshare/names.ts";
import { profiles } from "../../src/data/akshare/profiles.ts";

const COMPANY = {
  columns: [
    "公司名称",
    "英文名称",
    "曾用简称",
    "H股代码",
    "H股简称",
    "B股代码",
    "所属市场",
    "所属行业",
    "上市日期",
    "主营业务",
    "入选指数",
  ],
  rows: [
    [
      "宁德时代新能源科技股份有限公司",
      "CATL",
      "",
      "03750",
      "宁德时代",
      "",
      "深交所创业板",
      "电气机械和器材制造业",
      "2018-06-11",
      "动力电池",
      "创业板指,深证成指",
    ],
  ],
};
const VALUE_COLUMNS = [
  "数据日期",
  "当日收盘价",
  "总市值",
  "流通市值",
  "总股本",
  "流通股本",
  "PE(TTM)",
  "PE(静)",
  "市净率",
  "PEG值",
  "市现率",
  "市销率",
];
const VALUES = {
  columns: VALUE_COLUMNS,
  rows: [
    [
      "2026-12-09",
      199.58,
      923506492332.4,
      850000000000,
      4627249686,
      4260617083,
      10.53062257,
      11,
      2.38705575,
      0.22,
      8,
      1.58469176,
    ],
    [
      "2026-12-08",
      201.0,
      930000000000.6,
      856000000000,
      4627249686,
      4260617083,
      10.6,
      11.1,
      2.4,
      0.22,
      8,
      1.6,
    ],
  ],
};

function fake(at: string, valuation: "ok" | "fails" = "ok") {
  const bridge = {
    call: async (fn: string) => {
      if (fn === "stock_profile_cninfo") return COMPANY;
      if (valuation === "fails") throw new Error("Eastmoney did not answer");
      return VALUES;
    },
  } as unknown as AkshareBridge;
  const names = { get: async () => new Map(), peek: () => "宁德时代" } as unknown as CodeNames;
  return profiles(bridge, names, () => new Date(at));
}

describe("A-share profiles", () => {
  test("company facts and the latest valuation on or before the as-of day", async () => {
    const profile = await fake("2026-12-08T09:00:00Z").profile("300750");
    expect(profile).toMatchObject({
      industry: "电气机械和器材制造业（证监会行业分类）",
      board: "深交所创业板",
      listed: "2018-06-11",
      h_share: "03750 宁德时代",
      b_share: null,
      former_names: null,
      market_cap: 930000000001,
      market_cap_price_date: "2026-12-08",
      pe_ratio: 10.6,
      dataset_status: { refreshed_at: "2026-12-08" },
    });
  });

  test("ratios to two decimals; the facts stand without the valuation", async () => {
    expect((await fake("2026-12-09T09:00:00Z").profile("300750")).price_to_sales).toBe(1.58);
    const profile = await fake("2026-12-09T09:00:00Z", "fails").profile("300750");
    expect(profile.market_cap).toBeUndefined();
    expect(profile.field_states?.market_cap?.reason).toContain("Eastmoney");
    expect(profile.board).toBe("深交所创业板");
  });
});
