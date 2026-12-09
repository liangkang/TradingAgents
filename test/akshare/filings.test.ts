// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, test } from "bun:test";
import { chinaDataTools } from "../../src/cn/tools.ts";
import type { AkshareBridge } from "../../src/data/akshare/bridge.ts";
import { filings, periodicReport } from "../../src/data/akshare/filings.ts";
import type { CodeNames } from "../../src/data/akshare/names.ts";
import type { Capabilities } from "../../src/data/capabilities.ts";
import { DataError } from "../../src/data/errors.ts";
import { DATA_TOOLS } from "../../src/tools/catalog.ts";

const COLUMNS = ["代码", "简称", "公告标题", "公告时间", "公告链接"];
const link = (id: string, day: string) =>
  `http://www.cninfo.com.cn/new/disclosure/detail?stockCode=600519&announcementId=${id}&orgId=gssh0600519&announcementTime=${day}`;
const row = (id: string, day: string, title: string) => ["600519", "贵州茅台", title, day, link(id, day)];
// cninfo's order is not trusted: the list sorts.
const ROWS = [
  row("1225649896", "2026-10-31", "贵州茅台2026年第三季度报告"),
  row("1225692814", "2026-11-28", "贵州茅台第五届董事会2026年度第八次会议决议公告"),
  row("1225692801", "2026-11-28", "贵州茅台2026年中期利润分配方案公告"),
  row("1225475868", "2026-08-15", "贵州茅台2026年半年度报告"),
  row("1225475860", "2026-08-15", "贵州茅台2026年半年度报告摘要"),
];

function fake(rows = ROWS) {
  const asked: { fn: string; args: Record<string, unknown> }[] = [];
  const bridge = {
    call: async (fn: string, args: Record<string, unknown>) => {
      asked.push({ fn, args });
      return { columns: COLUMNS, rows };
    },
  } as unknown as AkshareBridge;
  const names = { get: async () => new Map(), peek: () => "贵州茅台" } as unknown as CodeNames;
  return { asked, source: filings(bridge, names, () => new Date("2026-12-09T02:00:00Z")) };
}

describe("A-share announcements", () => {
  test("a year back from today, newest first, periodic reports named and dated", async () => {
    const { source, asked } = fake();
    const answer = await source.list("600519", { limit: 3 });
    expect(asked[0]).toEqual({
      fn: "stock_zh_a_disclosure_report_cninfo",
      args: {
        symbol: "600519",
        market: "沪深京",
        category: "",
        start_date: "20251208",
        end_date: "20261209",
      },
    });
    expect(answer.data.map((one) => [one.accession, one.form, one.report_date])).toEqual([
      ["1225692814", "临时公告", null],
      ["1225692801", "临时公告", null],
      ["1225649896", "三季报", "2026-09-30"],
    ]);
    expect(answer.data[0]?.title).toBe("贵州茅台第五届董事会2026年度第八次会议决议公告");
    expect(answer.next_cursor).toBe("2026-10-31:1225649896");
  });

  test("the cursor pages older within the range, then on from where the range starts", async () => {
    const { source, asked } = fake();
    const answer = await source.list("600519", { limit: 3, after: "2026-10-31:1225649896" });
    expect(answer.data.map((one) => one.accession)).toEqual(["1225475868", "1225475860"]);
    expect(answer.data.map((one) => one.form)).toEqual(["半年报", "半年报"]);
    expect(asked[0]?.args.end_date).toBe("20261031");
    expect(answer.next_cursor).toBe("2025-10-29:");
  });

  test("categories: each searched, the category is the form, ten years read", async () => {
    const { source, asked } = fake([row("1225692801", "2026-11-28", "贵州茅台2026年中期利润分配方案公告")]);
    const answer = await source.list("600519", { limit: 5, forms: ["权益分派"] });
    expect(asked[0]?.args).toMatchObject({ category: "权益分派", start_date: "20161208" });
    expect(answer.data.map((one) => one.form)).toEqual(["权益分派"]);
  });

  test("a form cninfo does not have, and another market's symbol, are refused", async () => {
    const { source } = fake();
    await expect(source.list("600519", { limit: 3, forms: ["10-K"] })).rejects.toMatchObject({
      kind: "invalid",
    });
    await expect(source.list("AAPL", { limit: 3 })).rejects.toMatchObject({ kind: "unsupported" });
    await expect(source.section({ symbol: "600519" })).rejects.toBeInstanceOf(DataError);
  });

  test("periodic report titles", () => {
    expect(periodicReport("贵州茅台2025年年度报告")).toEqual({ form: "年报", end: "2025-12-31" });
    expect(periodicReport("贵州茅台2026年半年度报告摘要")).toEqual({ form: "半年报", end: "2026-06-30" });
    expect(periodicReport("平安银行2026年第一季度报告")).toEqual({ form: "一季报", end: "2026-03-31" });
    expect(periodicReport("贵州茅台2025年年度报告（英文版）")).toEqual({ form: "年报", end: "2025-12-31" });
    expect(periodicReport("贵州茅台关于召开2026年第三季度业绩说明会的公告")).toBeUndefined();
    expect(periodicReport("贵州茅台2025年年度报告的更正公告")).toBeUndefined();
  });
});

describe("filings overlay", () => {
  const clock = () => new Date("2026-12-09T02:00:00Z");
  const { source } = fake();
  const data = {
    filings: {
      list: async (symbol: string, query: { limit: number; forms?: string[]; after?: string }) => ({
        data: await source.list(symbol, query),
        source: "akshare",
        notes: [],
        after: [],
      }),
    },
  } as unknown as Capabilities;
  const tool = chinaDataTools(
    DATA_TOOLS.filter((entry) => entry.name === "filings").map((entry) => [
      entry.capability,
      entry.make(data, clock),
    ]),
    data,
  )[0]?.[1];

  test("forms: cninfo's categories and SEC forms", () => {
    expect(tool?.input.safeParse({ symbol: "600519", forms: ["业绩预告"] }).success).toBe(true);
    expect(tool?.input.safeParse({ symbol: "AAPL", forms: ["10-K"] }).success).toBe(true);
    expect(tool?.input.safeParse({ symbol: "600519", forms: ["季报"] }).success).toBe(false);
  });

  test("an A-share's announcements are listed with their titles", async () => {
    if (!tool || tool.kind === "control") throw new Error("no filings tool");
    const input = tool.input.parse({ symbol: "600519", limit: 2 });
    const answer = await tool.run(input, { signal: new AbortController().signal } as never);
    if (!("payload" in answer)) throw new Error("no payload");
    const lines = tool.render?.(answer.payload, { room: 4000 }) ?? [];
    expect(lines.join("\n")).toContain("2026-11-28 临时公告 贵州茅台2026年中期利润分配方案公告");
    expect(lines.join("\n")).toContain("after=2026-11-28:1225692801");
    expect(answer.provenance.notes?.join(" ")).toContain("cninfo");
  });

  test("a US-listed company with an A-share category is refused", async () => {
    if (!tool || tool.kind === "control") throw new Error("no filings tool");
    const input = tool.input.parse({ symbol: "AAPL", forms: ["年报"] });
    await expect(tool.run(input, { signal: new AbortController().signal } as never)).rejects.toMatchObject({
      kind: "invalid",
    });
  });
});
