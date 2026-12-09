// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, test } from "bun:test";
import type { AkshareBridge } from "../../src/data/akshare/bridge.ts";
import { type Reports, topHolders } from "../../src/data/akshare/holders.ts";
import type { CodeNames } from "../../src/data/akshare/names.ts";

const COLUMNS = ["名次", "股东名称", "股份类型", "持股数", "占总股本持股比例", "增减", "变动比率"];
const TABLE = {
  columns: COLUMNS,
  rows: [
    [1, "厦门瑞庭投资有限公司", "流通A股", 1019704949, 22.04, "不变", null],
    [2, "香港中央结算有限公司", "流通A股", 800682980, 17.3, "-73766226", -8.435736],
    [9, "中国人寿保险股份有限公司", "流通A股", 26401728, 0.57, "新进", null],
  ],
};
const REPORTS = [
  { period_end: "2026-09-30", announced: "2026-10-21" },
  { period_end: "2026-06-30", announced: "2026-07-31" },
  { period_end: "2026-03-31", announced: "2026-04-15" },
];

function fake(at: string, answers: Record<string, "table" | "missing"> = {}) {
  const asked: string[] = [];
  const bridge = {
    call: async (_fn: string, args: { date: string }) => {
      asked.push(args.date);
      if (answers[args.date] === "missing") throw new Error("KeyError: not in index");
      return TABLE;
    },
  } as unknown as AkshareBridge;
  const names = { peek: () => "宁德时代" } as unknown as CodeNames;
  const reports: Reports = async () => REPORTS;
  return { asked, source: topHolders(bridge, names, reports, () => new Date(at)) };
}

describe("A-share top holders", () => {
  test("the latest report announced by the as-of day, with stakes and changes", async () => {
    const { source, asked } = fake("2026-10-01T02:00:00Z");
    const answer = await source.holders("300750", { limit: 10 });
    expect(asked).toEqual(["20260630"]);
    expect(answer.quarter).toBe("2026-06-30");
    expect(answer.quarters).toEqual(["2026-06-30", "2026-03-31"]);
    expect(answer.holders.map((one) => [one.rank, one.stake_percent, one.change])).toEqual([
      [1, 22.04, "unchanged"],
      [2, 17.3, -73766226],
      [9, 0.57, "new"],
    ]);
    expect(answer.holders[0]).toMatchObject({
      form: "半年报",
      filed: "2026-07-31",
      accession: "300750:2026-06-30",
    });
  });

  test("the report before when Eastmoney does not have the latest yet", async () => {
    const { source, asked } = fake("2026-12-09T02:00:00Z", { "20260930": "missing" });
    const answer = await source.holders("300750", { limit: 10 });
    expect(asked).toEqual(["20260930", "20260630"]);
    expect(answer.quarter).toBe("2026-06-30");
  });

  test("a quarter not announced by the as-of day, pages, and insider trades are refused", async () => {
    const { source } = fake("2026-10-01T02:00:00Z");
    await expect(source.holders("300750", { limit: 10, quarter: "2026-09-30" })).rejects.toMatchObject({
      kind: "invalid",
    });
    await expect(source.holders("300750", { limit: 10, after: "x" })).rejects.toMatchObject({
      kind: "invalid",
    });
    await expect(source.transactions("300750")).rejects.toMatchObject({ kind: "invalid" });
    await expect(source.holders("AAPL", { limit: 10 })).rejects.toMatchObject({ kind: "unsupported" });
  });
});
