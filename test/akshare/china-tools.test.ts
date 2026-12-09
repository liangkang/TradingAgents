// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, test } from "bun:test";
import { builtinCatalog } from "../../src/agents/catalog.ts";
import type { AkshareBridge } from "../../src/data/akshare/bridge.ts";
import { events } from "../../src/data/akshare/events.ts";
import { noticePeriods } from "../../src/data/akshare/fundamentals.ts";
import type { Capabilities } from "../../src/data/capabilities.ts";
import { dataToolNames, dataTools } from "../../src/tools/catalog.ts";

const clock = () => new Date("2026-12-09T02:00:00Z");

describe("China tools", () => {
  test("offered and nameable; the specialists are given theirs", () => {
    const names = dataTools({} as Capabilities, clock).map(([, tool]) => tool.name);
    expect(names).toContain("cn_fundamentals");
    expect(names).toContain("cn_events");
    expect(dataToolNames()).toContain("cn_fundamentals");
    const agents = builtinCatalog().agents;
    expect(agents.find((one) => one.name === "equity")?.tools).toContain("cn_fundamentals");
    expect(agents.find((one) => one.name === "risk")?.tools).toContain("cn_events");
    expect(agents.find((one) => one.name === "quant")?.tools).toContain("cn_flows");
    expect(agents.find((one) => one.name === "macro")?.tools).toContain("cn_flows");
  });

  test("without akshare they say China market data is off; another market's symbol is refused", async () => {
    const tool = dataTools({} as Capabilities, clock).find(([, one]) => one.name === "cn_events")?.[1];
    if (!tool || tool.kind === "control") throw new Error("no cn_events");
    const signal = new AbortController().signal;
    await expect(tool.run(tool.input.parse({ symbol: "600519" }), { signal } as never)).rejects.toMatchObject(
      {
        kind: "not_configured",
      },
    );
    await expect(tool.run(tool.input.parse({ symbol: "AAPL" }), { signal } as never)).rejects.toMatchObject({
      kind: "invalid",
    });
  });

  test("earnings notices: the running period and the two before", () => {
    expect(noticePeriods("2026-12-09")).toEqual(["2026-12-31", "2026-09-30", "2026-06-30"]);
    expect(noticePeriods("2027-01-20")).toEqual(["2027-03-31", "2026-12-31", "2026-09-30"]);
  });

  test("unlocks: scheduled ahead, latest before; a move after is not known within twenty sessions", async () => {
    const bridge = {
      call: async () => ({
        columns: [
          "解禁时间",
          "解禁股东数",
          "解禁数量",
          "实际解禁数量",
          "实际解禁数量市值",
          "占总市值比例",
          "占流通市值比例",
          "限售股类型",
          "解禁前一交易日收盘价",
          "解禁前20日涨跌幅",
          "解禁后20日涨跌幅",
        ],
        rows: [
          [
            "2027-06-23",
            5,
            547182073,
            547182073,
            71407260527,
            0.063905,
            0.27351,
            "定向增发机构配售股份",
            130.5,
            null,
            null,
          ],
          ["2026-12-01", 2, 1000, 1000, 100000, 0.001, 0.002, "首发战略配售股份", 50, -3.2, 1.1],
          [
            "2022-07-18",
            2,
            67424800,
            67424800,
            2805545928,
            0.008533,
            0.034783,
            "首发战略配售股份",
            41.61,
            -8.641425,
            4.119941,
          ],
        ],
      }),
    } as unknown as AkshareBridge;
    const answer = await events(bridge, clock).unlocks("688981");
    expect(answer.upcoming.map((one) => [one.date, one.percent_of_market_cap, one.close_before])).toEqual([
      ["2027-06-23", 6.39, null],
    ]);
    expect(answer.recent.map((one) => [one.date, one.change_20_sessions_after_percent])).toEqual([
      ["2026-12-01", null],
      ["2022-07-18", 4.12],
    ]);
  });
});
