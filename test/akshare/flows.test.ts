// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, test } from "bun:test";
import type { AkshareBridge } from "../../src/data/akshare/bridge.ts";
import { setTradingDays } from "../../src/data/akshare/calendar.ts";
import { events } from "../../src/data/akshare/events.ts";
import { flows } from "../../src/data/akshare/flows.ts";
import type { CodeNames } from "../../src/data/akshare/names.ts";

// 2026-12-09, 10:00 Beijing: a Wednesday session in progress.
const clock = () => new Date("2026-12-09T02:00:00Z");
const realNow = () => clock().getTime();

type Table = { columns: string[]; rows: unknown[][] };
function bridgeOf(answer: (fn: string, args: Record<string, unknown>) => Table | Error) {
  const asked: { fn: string; args: Record<string, unknown> }[] = [];
  const bridge = {
    call: async (fn: string, args: Record<string, unknown>) => {
      asked.push({ fn, args });
      const result = answer(fn, args);
      if (result instanceof Error) throw result;
      return result;
    },
  } as unknown as AkshareBridge;
  return { bridge, asked };
}

afterEach(() => setTradingDays(undefined));

describe("cn_flows data", () => {
  test("margin: the exchange's tables of the sessions before the as-of day, never its own", async () => {
    setTradingDays(["2026-12-03", "2026-12-04", "2026-12-07", "2026-12-08", "2026-12-09"]);
    const { bridge, asked } = bridgeOf((_, args) =>
      args.date === "20261208" || args.date === "20261207"
        ? {
            columns: ["标的证券代码", "融资余额", "融资买入额", "融资偿还额", "融券余量", "融券卖出量"],
            rows: [["600519", args.date === "20261208" ? 110 : 100, 5, 4, 3, 1]],
          }
        : new Error("akshare: ValueError: Length mismatch"),
    );
    const answer = await flows(bridge, clock, realNow).margin("600519");
    expect(asked[0]?.fn).toBe("stock_margin_detail_sse");
    expect(asked.map((one) => one.args.date)).not.toContain("20261209");
    expect(answer.days.map((day) => day.date)).toEqual(["2026-12-08", "2026-12-07"]);
    expect(answer.financing_balance_change_percent).toBe(10);
  });

  test("limit pools: a session in progress is said to be, and sealed is the share still sealed", async () => {
    setTradingDays(["2026-12-08", "2026-12-09"]);
    const up = {
      columns: ["代码", "名称", "连板数", "封板资金", "首次封板时间", "炸板次数", "所属行业"],
      rows: [
        ["000721", "西安饮食", 3, 1e8, "92500", 0, "酒店餐饮"],
        ["600000", "浦发银行", 1, 2e8, "093000", 1, "银行"],
        ["600001", "某某", 1, 1e8, "100000", 0, "银行"],
      ],
    };
    const { bridge } = bridgeOf((fn) =>
      fn === "stock_zt_pool_em"
        ? up
        : fn === "stock_zt_pool_zbgc_em"
          ? { columns: ["代码"], rows: [["1"]] }
          : { columns: ["代码"], rows: [] },
    );
    const answer = await flows(bridge, clock, realNow).limitPools();
    expect(answer).toMatchObject({
      date: "2026-12-09",
      during_session: true,
      limit_up: 3,
      broken_limit_up: 1,
      sealed_percent: 75,
      highest_streak: 3,
    });
    expect(answer.limit_ups[0]?.first_sealed).toBe("09:25:00");
    expect(answer.top_industries[0]).toEqual({ name: "银行", count: 2 });
  });

  test("block trades: within the window, by the as-of day, each once", async () => {
    const row = ["2026-11-02", 9, 10, -0.1, 1000, 9000, "机构专用", "某营业部"];
    const { bridge } = bridgeOf(() => ({
      columns: ["交易日期", "成交价", "收盘价", "折溢率", "成交量", "成交额", "买方营业部", "卖方营业部"],
      rows: [row, row, ["2026-12-10", 9, 10, -0.1, 1, 9, "a", "b"], ["2025-01-02", 9, 10, 0, 1, 9, "a", "b"]],
    }));
    const answer = await flows(bridge, clock, realNow).blockTrades("688981");
    expect(answer.trades_count).toBe(1);
    expect(answer.mean_premium_percent).toBe(-10);
    expect(answer.institutional_buyer_trades).toBe(1);
  });

  test("fund flow: Eastmoney's columns, days by the as-of day, sums over five sessions", async () => {
    const columns = [
      "日期",
      "收盘价",
      "涨跌幅",
      "主力净流入-净额",
      "主力净流入-净占比",
      "超大单净流入-净额",
      "超大单净流入-净占比",
      "大单净流入-净额",
      "大单净流入-净占比",
      "中单净流入-净额",
      "中单净流入-净占比",
      "小单净流入-净额",
      "小单净流入-净占比",
    ];
    const days = [
      "2026-12-02",
      "2026-12-03",
      "2026-12-04",
      "2026-12-07",
      "2026-12-08",
      "2026-12-09",
      "2026-12-10",
    ];
    const { bridge, asked } = bridgeOf(() => ({
      columns,
      rows: days.map((day, at) => [day, 10, 1, (at + 1) * 1e6, 5, 6e5, 3, 4e5, 2, -1e5, -1, -9e5, -4]),
    }));
    const answer = await flows(bridge, clock, realNow).fundFlow("600519");
    expect(asked[0]?.args).toEqual({ symbol: "600519", market: "sh" });
    expect(answer.days[0]).toMatchObject({
      date: "2026-12-09",
      main_net_cny: 6e6,
      super_large_net_cny: 6e5,
      small_net_cny: -9e5,
    });
    expect(answer.latest_is_today).toBe(true);
    // 2026-12-03 to 2026-12-09: 2 + 3 + 4 + 5 + 6 million.
    expect(answer.main_net_5_sessions_cny).toBe(20e6);
    // Six sessions are not twenty: no sum.
    expect(answer.main_net_20_sessions_cny).toBeNull();
  });

  test("concept boards and their inflow are today's: a past run is refused", async () => {
    const { bridge } = bridgeOf(() => ({ columns: [], rows: [] }));
    const later = () => new Date("2026-12-20T02:00:00Z").getTime();
    await expect(flows(bridge, clock, later).concepts()).rejects.toMatchObject({ kind: "invalid" });
  });
});

describe("popularity (人气榜)", () => {
  const names = {
    get: async () =>
      new Map([
        ["001309", "德明利"],
        ["000158", "常山北明"],
        ["603986", "兆易创新"],
      ]),
    peek: () => undefined,
  } as unknown as CodeNames;
  // Ranks by day, weekends too: a rise is a smaller number.
  const detail = {
    columns: ["时间", "排名", "证券代码", "新晋粉丝", "铁杆粉丝"],
    rows: [
      ["2026-11-01", 900, "SZ001309", 0.3, 0.7],
      ["2026-11-09", 400, "SZ001309", 0.3, 0.7],
      ["2026-12-02", 50, "SZ001309", 0.25, 0.75],
      ["2026-12-08", 120, "SZ001309", 0.24, 0.76],
      ["2026-12-09", 80, "SZ001309", 0.2357, 0.7643],
      ["2026-12-10", 10, "SZ001309", 0.2, 0.8],
    ],
  };
  const answers = (fn: string, args: Record<string, unknown>): Table | Error => {
    if (fn === "stock_hot_rank_detail_em") return args.symbol === "SZ001309" ? detail : new Error("no");
    if (fn === "stock_hot_rank_latest_em")
      return {
        columns: ["item", "value"],
        rows: [
          ["calcTime", "2026-12-09 10:00:00"],
          ["rank", 75],
          ["marketAllCount", 5582],
          ["rankChange", 5],
          ["hisRankChange", 45],
        ],
      };
    if (fn === "stock_hot_keyword_em") return { columns: ["概念名称", "热度"], rows: [["存储芯片", 263]] };
    if (fn === "stock_hot_rank_relate_em")
      return { columns: ["相关股票代码", "涨跌幅"], rows: [["SH603986", 7.55]] };
    if (fn === "em_hot_list")
      return args.kind === "current"
        ? {
            columns: ["sc", "rk", "rc", "hisRc"],
            rows: [
              ["SH600797", 2, 0, -1],
              ["SZ000158", 1, 0, 8],
            ],
          }
        : { columns: ["sc", "rk", "hrc", "hrcrk"], rows: [["SZ920906", 510, 5031, 1]] };
    return new Error(`no ${fn}`);
  };

  test("a stock's rank to the as-of day, never after, with its changes, the year's best and worst", async () => {
    const { bridge } = bridgeOf(answers);
    const answer = await flows(bridge, clock, realNow, names).popularity("001309");
    expect(answer).toMatchObject({
      date: "2026-12-09",
      rank: 80,
      places_up_1_day: 40,
      places_up_7_days: -30,
      places_up_30_days: 320,
      best_of_year: { rank: 50, date: "2026-12-02" },
      worst_of_year: { rank: 900, date: "2026-11-01" },
      days_in_top_100_of_30: 2,
      new_fans_percent: 23.6,
      loyal_fans_percent: 76.4,
    });
    expect(answer.days.at(-1)).toEqual({ date: "2026-12-09", rank: 80 });
    expect(answer).toMatchObject({
      latest: { rank: 75, of_stocks: 5582, places_up_since_yesterday: 45 },
      hot_concepts: [{ name: "存储芯片", heat: 263 }],
      read_with: [{ code: "603986", name: "兆易创新", overlap_percent: 7.55 }],
    });
  });

  test("a past day's run has the ranks to that day only, and nothing of today's", async () => {
    const { bridge, asked } = bridgeOf(answers);
    const later = () => new Date("2026-12-20T02:00:00Z").getTime();
    const answer = await flows(bridge, clock, later, names).popularity("001309");
    expect(answer.rank).toBe(80);
    expect(answer).not.toHaveProperty("latest");
    expect(asked.map((one) => one.fn)).toEqual(["stock_hot_rank_detail_em"]);
  });

  test("the market's list: today's, named, by rank; a past run is refused", async () => {
    const { bridge } = bridgeOf(answers);
    const answer = await flows(bridge, clock, realNow, names).hotRank();
    expect(answer.top.map((one) => [one.rank, one.name])).toEqual([
      [1, "常山北明"],
      [2, null],
    ]);
    expect(answer.risers[0]).toMatchObject({
      code: "920906",
      exchange: "BJ",
      places_up_since_yesterday: 5031,
    });
    const later = () => new Date("2026-12-20T02:00:00Z").getTime();
    await expect(flows(bridge, clock, later, names).hotRank()).rejects.toMatchObject({ kind: "invalid" });
  });
});

describe("cn_events data", () => {
  test("insider trades: SZSE counts in 万 shares; a trade after the as-of day is not known", async () => {
    const { bridge, asked } = bridgeOf(() => ({
      columns: [
        "变动日期",
        "股份变动人姓名",
        "职务",
        "变动人与董监高的关系",
        "变动股份数量",
        "成交均价",
        "当日结存股数",
        "变动原因",
      ],
      rows: [
        ["2026-12-10", "甲", "董事", "本人", 1, 10, 2, "竞价交易"],
        ["2026-06-01", "乙", "高管", "本人", -0.5, 20, 1.5, "竞价交易"],
        ["2026-03-01", "丙", "监事", "配偶", 0.2, 10, null, "竞价交易"],
      ],
    }));
    const answer = await events(bridge, clock, realNow).insiderTrades("000001");
    expect(asked[0]?.fn).toBe("stock_share_hold_change_szse");
    expect(answer.latest.map((one) => [one.person, one.change_shares, one.shares_after])).toEqual([
      ["乙", -5000, 15000],
      ["丙", 2000, null],
    ]);
    expect(answer.past_year).toMatchObject({ shares_bought: 2000, shares_sold: 5000, sold_cny: 100000 });
  });

  test("pledges: outstanding on the as-of day; none on record is none, not a failure", async () => {
    const columns = [
      "股东名称",
      "质押股份数量",
      "占所持股份比例",
      "占总股本比例",
      "质押机构",
      "质押开始日期",
      "质押结束日期",
      "公告日期",
      "最新价",
      "质押日收盘价",
      "预估平仓线",
    ];
    const { bridge } = bridgeOf((_, args) =>
      args.symbol === "000002"
        ? {
            columns,
            rows: [
              ["A", 100, 10, 1.234, "券商", "2025-01-02", null, "2025-01-03", 3, 16, 11],
              ["A", 50, 5, 0.5, "券商", "2025-01-02", "2026-12-01", "2025-01-03", 3, 16, 11],
              ["B", 70, 7, 0.7, "券商", "2026-12-05", null, "2026-12-10", 3, 16, 11],
            ],
          }
        : new Error("akshare: TypeError: 'NoneType' object is not subscriptable"),
    );
    const source = events(bridge, clock, realNow);
    const answer = await source.pledges("000002");
    expect(answer).toMatchObject({
      outstanding_count: 1,
      pledged_percent_of_total: 1.23,
      below_estimated_liquidation: 1,
    });
    expect(answer.holders).toEqual([{ holder: "A", percent_of_total: 1.23 }]);
    expect((await source.pledges("600519")).outstanding_count).toBe(0);
  });
});
