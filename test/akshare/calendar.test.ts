// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, test } from "bun:test";
import { calendarContext } from "../../src/cn/calendar.ts";
import type { AkshareBridge } from "../../src/data/akshare/bridge.ts";
import { isTradingDay, setTradingDays, tradingDayBefore } from "../../src/data/akshare/calendar.ts";
import type { CodeNames } from "../../src/data/akshare/names.ts";
import { prices } from "../../src/data/akshare/prices.ts";

// National Day: October 1 to 7, 2026 closed.
const DAYS = [
  "2026-09-28",
  "2026-09-29",
  "2026-09-30",
  "2026-10-08",
  "2026-10-09",
  "2026-12-08",
  "2026-12-09",
];

afterEach(() => setTradingDays(undefined));

describe("A-share trading calendar", () => {
  test("trading days, holidays, and what it does not cover", () => {
    setTradingDays(DAYS);
    expect(isTradingDay("2026-10-08")).toBe(true);
    expect(isTradingDay("2026-10-05")).toBe(false);
    expect(isTradingDay("2027-01-04")).toBeUndefined();
    expect(tradingDayBefore("2026-10-08")).toBe("2026-09-30");
  });

  test("the calendar line says it once loaded, and nothing before", () => {
    const holiday = new Date("2026-10-05T02:00:00Z");
    expect(calendarContext(holiday)).not.toContain("trading day");
    setTradingDays(DAYS);
    expect(calendarContext(holiday)).toContain(
      "today is Monday 2026-10-05, not an A-share trading day; the trading day before was Wednesday 2026-09-30",
    );
    expect(calendarContext(new Date("2026-10-08T02:00:00Z"))).toContain(
      "Thursday 2026-10-08, an A-share trading day",
    );
  });

  test("a quote on a holiday's morning is closed; every quote says when it was read", async () => {
    setTradingDays(DAYS);
    const bridge = {
      call: async (fn: string) => {
        if (fn === "index_zh_spot_sina") {
          return {
            columns: ["代码", "最新价", "昨收", "涨跌额", "涨跌幅", "今开", "最高", "最低", "成交额"],
            rows: [["sh000300", 3995.8, 4013.8, -18, -0.448, 3999, 4004.7, 3981.2, 362830241284]],
          };
        }
        return {
          columns: ["item", "value"],
          rows: [
            ["最新", 10],
            ["昨收", 9.9],
            ["总手", 1000],
            ["涨跌", 0.1],
            ["涨幅", 1],
          ],
        };
      },
    } as unknown as AkshareBridge;
    const names = { peek: () => "平安银行" } as unknown as CodeNames;
    const holiday = prices(bridge, names, () => new Date("2026-10-05T02:00:00Z"));
    const stock = await holiday.quote("000001");
    expect(stock.market_state).toBe("closed (not a trading day)");
    expect(stock.session_date).toBeUndefined();
    expect(stock.field_states?.price_time?.reason).toBe(
      "the source gives no trade time; read at 2026-10-05 10:00 Beijing time",
    );
    const trading = prices(bridge, names, () => new Date("2026-12-09T02:00:00Z"));
    const index = await trading.quote("series:cn.equity_index.csi300");
    expect(index).toMatchObject({
      price: 3995.8,
      change_percent: -0.448,
      session_date: "2026-12-09",
      price_basis: "index points",
    });
    expect(index.instrument?.name).toBe("沪深300");
  });
});
