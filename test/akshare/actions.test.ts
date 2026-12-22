// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, test } from "bun:test";
import { CASH_UNIT, corporateActions } from "../../src/data/akshare/actions.ts";
import type { AkshareBridge } from "../../src/data/akshare/bridge.ts";
import type { CodeNames } from "../../src/data/akshare/names.ts";

const COLUMNS = [
  "报告期",
  "送转股份-送转总比例",
  "现金分红-现金分红比例",
  "现金分红-现金分红比例描述",
  "预案公告日",
  "除权除息日",
  "方案进度",
];
const ROWS = [
  ["2022-12-31", 8, 25.2, "10转8.00派25.20元(含税)", "2023-03-10", "2023-04-26", "实施分配"],
  ["2026-06-30", null, null, "分红金额上限不超过…", "2026-08-15", null, "预披露"],
  ["2026-09-30", null, 256, "10派256.00元(含税)", "2026-10-31", null, "董事会决议通过"],
];

function fake(at: string) {
  const bridge = { call: async () => ({ columns: COLUMNS, rows: ROWS }) } as unknown as AkshareBridge;
  const names = { peek: () => "宁德时代" } as unknown as CodeNames;
  return corporateActions(bridge, names, () => new Date(at));
}

describe("A-share corporate actions", () => {
  test("per share before tax, bonus shares as a split, a plan not carried out as pending", async () => {
    const { actions } = await fake("2026-12-09T02:00:00Z").list("300750");
    expect(actions.map((one) => [one.ex_date, one.action_type, one.value, one.unit])).toEqual([
      ["2023-04-26", "dividend", 2.52, CASH_UNIT],
      ["2023-04-26", "split", 1.8, "ratio"],
      ["pending", "dividend", 25.6, CASH_UNIT],
    ]);
    expect(actions[2]?.field_states?.plan?.reason).toContain("stage 董事会决议通过, announced 2026-10-31");
    expect(actions[0]?.field_states?.plan?.reason).not.toContain("stage");
  });

  test("a plan announced after the as-of day is not shown", async () => {
    const { actions } = await fake("2026-10-01T02:00:00Z").list("300750");
    expect(actions.map((one) => one.ex_date)).toEqual(["2023-04-26", "2023-04-26"]);
  });
});
