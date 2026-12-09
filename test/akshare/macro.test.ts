// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, test } from "bun:test";
import type { AkshareBridge } from "../../src/data/akshare/bridge.ts";
import { macro, periodOf } from "../../src/data/akshare/macro.ts";

const CPI = {
  columns: ["月份", "全国-同比增长", "全国-环比增长"],
  rows: [
    ["2026年11月份", 0.6, -0.2],
    ["2026年10月份", 0.7, 0],
    ["2026年09月份", 0.4, 0.1],
    ["2025年11月份", 0.2, 0],
  ],
};
const TSF = {
  columns: ["月份", "社会融资规模增量"],
  rows: [
    ["202603", 52240],
    ["202604", 6245],
  ],
};

function fake(at: string, real = "2026-12-20T02:00:00Z") {
  const asked: { fn: string; args: unknown }[] = [];
  const bridge = {
    call: async (fn: string, args: unknown) => {
      asked.push({ fn, args });
      return fn === "macro_china_cpi" ? CPI : TSF;
    },
  } as unknown as AkshareBridge;
  return {
    asked,
    source: macro(
      bridge,
      () => new Date(at),
      () => Date.parse(real),
    ),
  };
}

describe("China macro series", () => {
  test("periods as the tables date them", () => {
    expect(periodOf("month", "2026年11月份")).toEqual({
      start: "2026-11-01",
      end: "2026-11-30",
      label: "2026-11",
    });
    expect(periodOf("yyyymm", "202602")).toEqual({
      start: "2026-02-01",
      end: "2026-02-28",
      label: "2026-02",
    });
    expect(periodOf("ytd_quarter", "2026年第1-3季度")).toEqual({
      start: "2026-07-01",
      end: "2026-09-30",
      label: "2026 Q1-Q3 (year to date)",
    });
    expect(periodOf("ytd_quarter", "2006年第1季度")?.label).toBe("2006 Q1");
  });

  test("search: China by default, another economy is another source's", async () => {
    const { source } = fake("2026-12-09T02:00:00Z");
    expect((await source.search("CPI")).map((one) => one.key)).toEqual(["cn.cpi_yoy", "cn.cpi_mom"]);
    expect((await source.search("社融")).map((one) => one.key)).toEqual(["cn.social_financing"]);
    await expect(source.search("US CPI")).rejects.toMatchObject({ kind: "unsupported" });
    await expect(source.search("10-year Treasury yield")).rejects.toMatchObject({ kind: "unsupported" });
    await expect(source.search("unemployment rate")).rejects.toMatchObject({ kind: "unsupported" });
  });

  test("observations known by the as-of day, oldest first, with where to page back", async () => {
    // CPI for November is taken as known from December 20.
    const { source } = fake("2026-12-09T02:00:00Z");
    const answer = await source.observations("cn.cpi_yoy", { limit: 2 });
    expect(answer.observations.map((one) => [one.period.label, one.value, one.known_from])).toEqual([
      ["2026-09", 0.4, "2026-10-20"],
      ["2026-10", 0.7, "2026-11-20"],
    ]);
    expect(answer.coverage?.continue_end).toBe("2025-11-01");
    expect(answer.coverage?.missing).toEqual([]);
  });

  test("a run as of today sees all the source has, known at the latest today", async () => {
    const { source } = fake("2026-12-09T02:00:00Z", "2026-12-09T05:00:00Z");
    const answer = await source.observations("cn.cpi_yoy", { limit: 1 });
    expect(answer.observations.map((one) => [one.period.label, one.known_from])).toEqual([
      ["2026-11", "2026-12-09"],
    ]);
  });

  test("a source that stopped updating says so", async () => {
    const { source } = fake("2026-12-09T02:00:00Z");
    const answer = await source.observations("cn.social_financing", { limit: 5 });
    expect(answer.observations.at(-1)?.period.label).toBe("2026-04");
    expect(answer.coverage?.missing?.[0]?.period.label).toBe("after 2026-04");
  });

  test("a key that is not China's is another source's; an unknown China key is refused", async () => {
    const { source } = fake("2026-12-09T02:00:00Z");
    await expect(source.observations("fred.unrate", { limit: 5 })).rejects.toMatchObject({
      kind: "unsupported",
    });
    await expect(source.observations("cn.unemployment", { limit: 5 })).rejects.toMatchObject({
      kind: "invalid",
    });
  });
});
