// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, test } from "bun:test";
import { corporateActions } from "../../src/data/akshare/actions.ts";
import type { AkshareBridge } from "../../src/data/akshare/bridge.ts";
import { estimates, periodEndsAround } from "../../src/data/akshare/estimates.ts";
import type { CodeNames } from "../../src/data/akshare/names.ts";

const CONSENSUS = {
  columns: ["年度", "预测机构数", "最小值", "均值", "最大值", "行业平均数"],
  rows: [["2026", 44, 809.18, 836.36, 884.97, 93.07]],
};
const DETAIL = {
  columns: ["机构名称", "研究员", "预测年报每股收益2026预测", "预测年报净利润2026预测", "报告日期"],
  rows: [
    ["华创证券", "欧阳予", 67.74, "846.79亿", "2026-11-29"],
    ["中邮证券", "蔡雪昱", 66.87, "835.92亿", "2026-11-19"],
  ],
};

function fake(at: string, real: string) {
  const asked: string[] = [];
  const bridge = {
    call: async (fn: string, args: { indicator?: string }) => {
      asked.push(`${fn}/${args.indicator ?? ""}`);
      if (fn === "stock_profit_forecast_ths")
        return args.indicator === "业绩预测详表-机构" ? DETAIL : CONSENSUS;
      throw new Error("not published");
    },
  } as unknown as AkshareBridge;
  const names = { peek: () => "贵州茅台" } as unknown as CodeNames;
  const clock = () => new Date(at);
  return {
    asked,
    source: estimates(bridge, corporateActions(bridge, names, clock), clock, () => Date.parse(real)),
  };
}

describe("A-share estimates", () => {
  test("today's consensus in CNY, and the institutions' latest forecasts", async () => {
    const { source } = fake("2026-12-09T02:00:00Z", "2026-12-09T02:00:00Z");
    const analyst = await source.analyst("600519");
    expect(analyst.net_profit_consensus_cny).toEqual([
      {
        fiscal_year: "2026",
        institutions: 44,
        low: 80918000000,
        mean: 83636000000,
        high: 88497000000,
        industry_mean: 9307000000,
      },
    ]);
    expect(analyst.latest_forecasts).toEqual([
      {
        institution: "华创证券",
        analyst: "欧阳予",
        date: "2026-11-29",
        eps: { 2026: 67.74 },
        net_profit_cny: { 2026: 84679000000 },
      },
      {
        institution: "中邮证券",
        analyst: "蔡雪昱",
        date: "2026-11-19",
        eps: { 2026: 66.87 },
        net_profit_cny: { 2026: 83592000000 },
      },
    ]);
  });

  test("a run as of a past day sees only the forecasts dated by then, and no consensus", async () => {
    const { source, asked } = fake("2026-11-20T02:00:00Z", "2026-12-09T02:00:00Z");
    const analyst = await source.analyst("600519");
    expect(asked).toEqual(["stock_profit_forecast_ths/业绩预测详表-机构"]);
    expect(analyst.consensus).toContain("not served");
    expect((analyst.latest_forecasts as { date: string }[]).map((one) => one.date)).toEqual(["2026-11-19"]);
  });

  test("the periods whose report may come next", () => {
    expect(periodEndsAround("2026-12-09")).toEqual(["2026-09-30", "2026-12-31"]);
    expect(periodEndsAround("2027-01-15")).toEqual(["2026-12-31", "2027-03-31"]);
  });
});
