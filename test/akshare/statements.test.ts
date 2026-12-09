// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, test } from "bun:test";
import type { AkshareBridge } from "../../src/data/akshare/bridge.ts";
import type { CodeNames } from "../../src/data/akshare/names.ts";
import { statements } from "../../src/data/akshare/statements.ts";

const COLUMNS = [
  "报告日",
  "营业收入",
  "利息收入",
  "基本每股收益",
  "期末现金及现金等价物余额",
  "期初现金及现金等价物余额",
  "公告日期",
  "币种",
  "类型",
  "是否审计",
];
// Cumulative, as filed: 2025's four reports and 2026's first three.
const ROWS = [
  ["20260930", "300", null, "3.0", "90", "50", "20261031", "CNY", "合并期末", "未审计"],
  ["20260630", "190", null, "1.9", "70", "50", "20260815", "CNY", "合并期末", "未审计"],
  ["20260331", "100", null, "1.0", "60", "50", "20260425", "CNY", "合并期末", "未审计"],
  ["20251231", "400", null, "4.0", "50", "20", "20260417", "CNY", "合并期末", "是"],
  ["20250930", "280", null, "2.8", "40", "20", "20251030", "CNY", "合并期末", "未审计"],
  ["20250630", "170", null, "1.7", "30", "20", "20250813", "CNY", "合并期末", "未审计"],
  ["20250331", "80", null, "0.8", "25", "20", "20250428", "CNY", "合并期末", "未审计"],
];

function fake(rows = ROWS) {
  const asked: unknown[] = [];
  const bridge = {
    call: async (fn: string, args: unknown) => {
      asked.push({ fn, args });
      return { columns: COLUMNS, rows };
    },
  } as unknown as AkshareBridge;
  const names = { get: async () => new Map(), peek: () => "贵州茅台" } as unknown as CodeNames;
  return { asked, source: statements(bridge, names, () => new Date("2026-12-09T02:00:00Z")) };
}

const lineValue = (period: { lines: { line: string; value?: number | null }[] }, line: string) =>
  period.lines.find((one) => one.line === line)?.value;

describe("A-share statements", () => {
  test("quarterly: each quarter's own months, Q4 = annual less Q3, naming both reports", async () => {
    const { source, asked } = fake();
    const answer = await source.statement("600519", {
      statement: "income_statement",
      periodType: "quarterly",
      limit: 3,
    });
    expect(asked[0]).toEqual({
      fn: "stock_financial_report_sina",
      args: { symbol: "sh600519", indicator: "利润表" },
    });
    expect(answer.periods.map((p) => p.period_end)).toEqual(["2026-09-30", "2026-06-30", "2026-03-31"]);
    expect(answer.periods.map((p) => lineValue(p, "营业收入"))).toEqual([110, 90, 100]);
    expect(answer.next_cursor).toBe("2026-03-31");
    const later = await source.statement("600519", {
      statement: "income_statement",
      periodType: "quarterly",
      limit: 3,
      after: "2026-03-31",
    });
    const q4 = later.periods[0];
    expect(q4?.period_end).toBe("2025-12-31");
    expect(lineValue(q4 as never, "营业收入")).toBe(120);
    expect(q4?.lines[0]?.sources?.map((s) => s.form)).toEqual(["年报（已审计）", "三季报"]);
    expect(q4?.lines[0]?.sources?.[0]?.accepted_at).toBe("2026-04-17");
    expect(q4?.lines[0]?.period_start).toBe("2025-10-01");
    expect(q4?.lines[0]?.unit).toBe("CNY");
  });

  test("a line no company of this kind has is left out", async () => {
    const answer = await fake().source.statement("600519", {
      statement: "income_statement",
      periodType: "quarterly",
      limit: 1,
    });
    expect(answer.periods[0]?.lines.map((l) => l.line)).not.toContain("利息收入");
  });

  test("per-share lines are not differenced, and say why", async () => {
    const answer = await fake().source.statement("600519", {
      statement: "income_statement",
      periodType: "quarterly",
      limit: 3,
    });
    const [q3, , q1] = answer.periods;
    const eps = (p: typeof q3) => p?.lines.find((l) => l.line === "基本每股收益");
    expect(eps(q3)?.value).toBeNull();
    expect(eps(q3)?.unit).toBe("CNY/shares");
    expect(eps(q3)?.field_states?.value?.reason).toContain("per-share");
    expect(eps(q1)?.value).toBe(1);
  });

  test("cash balances are balances: end as filed, start the previous report's end", async () => {
    const answer = await fake().source.statement("600519", {
      statement: "cash_flow",
      periodType: "quarterly",
      limit: 1,
    });
    expect(lineValue(answer.periods[0] as never, "期末现金及现金等价物余额")).toBe(90);
    expect(lineValue(answer.periods[0] as never, "期初现金及现金等价物余额")).toBe(70);
  });

  test("cumulative and annual are the reports as filed", async () => {
    const { source } = fake();
    const cumulative = await source.statement("600519", {
      statement: "income_statement",
      periodType: "cumulative" as never,
      limit: 1,
    });
    expect(lineValue(cumulative.periods[0] as never, "营业收入")).toBe(300);
    expect(cumulative.periods[0]?.lines[0]?.period_start).toBe("2026-01-01");
    const annual = await source.statement("600519", {
      statement: "income_statement",
      periodType: "annual",
      limit: 3,
    });
    expect(annual.periods.map((p) => p.period_end)).toEqual(["2025-12-31"]);
    expect(annual.next_cursor).toBeNull();
  });

  test("a balance sheet is a point in time", async () => {
    const answer = await fake().source.statement("600519", {
      statement: "balance_sheet",
      periodType: "quarterly",
      limit: 1,
    });
    expect(lineValue(answer.periods[0] as never, "营业收入")).toBe(300);
    expect(answer.periods[0]?.lines[0]?.period_start).toBe("2026-09-30");
  });

  test("a period not yet announced is not shown", async () => {
    const rows = [["20261231", "500", null, "5", "1", "1", "20270420", "CNY", "合并期末", "是"], ...ROWS];
    const answer = await fake(rows).source.statement("600519", {
      statement: "income_statement",
      periodType: "annual",
      limit: 1,
    });
    expect(answer.periods[0]?.period_end).toBe("2025-12-31");
  });

  test("another market's symbol is another source's", async () => {
    await expect(
      fake().source.statement("AAPL", { statement: "income_statement", periodType: "annual", limit: 1 }),
    ).rejects.toMatchObject({ kind: "unsupported" });
  });
});
