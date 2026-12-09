// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * How money and traders have moved an A-share and the market (the cn_flows tool), through akshare:
 *
 * - margin: financing and short-selling balances (融资融券) by day, from the exchange's own daily table
 *   (SSE or SZSE). A day's table comes out after its close, so a run sees the days before its as-of day.
 * - fund_flow: Eastmoney's net inflow by order size (主力 = super-large and large orders) by day. It is the
 *   source's estimate from classifying trades by size, not exchange data.
 * - dragon_tiger: the days the stock was on the exchange's 龙虎榜 (abnormal moves), why, and the five
 *   seats that bought and sold most on the latest of them (Eastmoney).
 * - block_trades: block trades (大宗交易) in the stock, with their premium or discount to the close.
 * - limit_pools: the market's limit-up, limit-down and broken limit-up stocks (涨停/跌停/炸板) on a
 *   trading day (Eastmoney keeps a few weeks).
 * - concepts: THS's concept boards today, by change, with their net inflow (the source's estimate).
 */
import { marketDay } from "../../contracts/market.js";
import { DataError } from "../errors.js";
import { type AkshareBridge, records } from "./bridge.js";
import { isTradingDay, tradingDayBefore } from "./calendar.js";
import { listingOf, SOURCE } from "./listing.js";
import { minutesInBeijing, numberOf } from "./prices.js";
import { shared } from "./shared.js";

/** Today's tables change during a session; a past day's do not. */
const KEEP_TODAY_MS = 10 * 60_000;
const KEEP_PAST_MS = 12 * 60 * 60_000;

/** Margin days shown, and how far back to look for them. */
const MARGIN_DAYS = 10;
const MARGIN_LOOK_BACK = 16;
/** Fund-flow days shown; sums are over 5 and 20 sessions. */
const FLOW_DAYS = 10;
/** Dragon-tiger days with seats shown. */
const SEAT_DAYS = 2;
/** Block trades: the window, and the trades shown. */
const BLOCK_WINDOW_DAYS = 180;
const BLOCKS_SHOWN = 10;
/** Limit-up stocks shown, and concept boards shown at each end. */
const LIMIT_UPS_SHOWN = 15;
const CONCEPTS_SHOWN = 10;

export function flows(bridge: AkshareBridge, now: () => Date, realNow: () => number = Date.now) {
  const today = shared<Record<string, unknown>[]>(KEEP_TODAY_MS, () => now().getTime());
  const past = shared<Record<string, unknown>[]>(KEEP_PAST_MS, () => now().getTime());
  const table = (
    fn: Parameters<AkshareBridge["call"]>[0],
    args: Record<string, unknown>,
    signal?: AbortSignal,
    settled = false,
  ) =>
    (settled ? past : today)(
      `${fn}/${JSON.stringify(args)}`,
      async () => records(await bridge.call(fn, args, signal)),
      signal,
    );
  const live = () => marketDay(new Date(realNow())) === marketDay(now());

  return {
    async margin(symbol: string, call?: { signal?: AbortSignal }) {
      const listing = listingOf(symbol);
      const asOf = marketDay(now());
      const sse = listing.venue === "XSHG";
      const days: Record<string, unknown>[] = [];
      let day = asOf;
      for (let tried = 0; tried < MARGIN_LOOK_BACK && days.length < MARGIN_DAYS; tried++) {
        day = sessionBefore(day);
        let rows: Record<string, unknown>[];
        try {
          rows = await table(
            sse ? "stock_margin_detail_sse" : "stock_margin_detail_szse",
            { date: day.replaceAll("-", "") },
            call?.signal,
            true,
          );
        } catch (error) {
          // A day the exchange has not published (or a holiday the calendar did not know) answers with an error.
          if (call?.signal?.aborted) throw error;
          continue;
        }
        const row = rows.find((one) => String(one[sse ? "标的证券代码" : "证券代码"]) === listing.code);
        if (!row) continue;
        days.push({
          date: day,
          financing_balance_cny: numberOf(row.融资余额),
          financing_bought_cny: numberOf(row.融资买入额),
          ...(sse ? { financing_repaid_cny: numberOf(row.融资偿还额) } : {}),
          short_shares: numberOf(row.融券余量),
          short_sold_shares: numberOf(row.融券卖出量),
          ...(sse ? {} : { short_balance_cny: numberOf(row.融券余额) }),
        });
      }
      if (!days.length) {
        throw new DataError(
          "no_data",
          `${listing.key} has no margin trading in the ${sse ? "SSE" : "SZSE"} tables before ${asOf}: it may not be a margin-eligible stock (融资融券标的)`,
          { source: SOURCE },
        );
      }
      const first = days.at(-1)?.financing_balance_cny as number | null;
      const last = days[0]?.financing_balance_cny as number | null;
      return {
        exchange: sse ? "SSE" : "SZSE",
        as_of: asOf,
        days,
        financing_balance_change_percent:
          first && last !== null ? Math.round(((last - first) / first) * 10_000) / 100 : null,
      };
    },

    async fundFlow(symbol: string, call?: { signal?: AbortSignal }) {
      const listing = listingOf(symbol);
      const asOf = marketDay(now());
      const rows = await table(
        "stock_fund_flow_individual_hist_em",
        { symbol: listing.code, market: listing.venue === "XSHG" ? "sh" : "sz" },
        call?.signal,
      );
      const column = (row: Record<string, unknown>, pattern: RegExp) =>
        Object.entries(row).find(([name]) => pattern.test(name))?.[1];
      const days = rows
        .map((row) => ({
          date: String(column(row, /日期/) ?? "").slice(0, 10),
          close: numberOf(column(row, /收盘价/)),
          change_percent: rounded(numberOf(column(row, /涨跌幅/))),
          main_net_cny: whole(numberOf(column(row, /^主力净流入-净额$/))),
          main_net_percent: rounded(numberOf(column(row, /^主力净流入-净占比$/))),
          super_large_net_cny: whole(numberOf(column(row, /^超大单净流入-净额$/))),
          large_net_cny: whole(numberOf(column(row, /^大单净流入-净额$/))),
          medium_net_cny: whole(numberOf(column(row, /^中单净流入-净额$/))),
          small_net_cny: whole(numberOf(column(row, /^小单净流入-净额$/))),
        }))
        .filter((day) => /^\d{4}-\d{2}-\d{2}$/.test(day.date) && day.date <= asOf)
        .sort((a, b) => (a.date < b.date ? 1 : -1));
      if (!days.length) {
        throw new DataError("no_data", `Eastmoney has no fund flow of ${listing.key} by ${asOf}`, {
          source: SOURCE,
        });
      }
      const sum = (count: number) => {
        const values = days.slice(0, count).map((day) => day.main_net_cny);
        return values.length === count && values.every((value) => value !== null)
          ? values.reduce((total, value) => total + (value as number), 0)
          : null;
      };
      return {
        as_of: asOf,
        latest_is_today: days[0]?.date === asOf && live(),
        main_net_5_sessions_cny: sum(5),
        main_net_20_sessions_cny: sum(20),
        days: days.slice(0, FLOW_DAYS),
      };
    },

    async dragonTiger(symbol: string, call?: { signal?: AbortSignal }) {
      const listing = listingOf(symbol);
      const asOf = marketDay(now());
      const dated = await table("stock_lhb_stock_detail_date_em", { symbol: listing.code }, call?.signal);
      const days = [
        ...new Set(dated.map((row) => String(row.交易日 ?? "").slice(0, 10)).filter((day) => day <= asOf)),
      ]
        .filter((day) => /^\d{4}-\d{2}-\d{2}$/.test(day))
        .sort()
        .reverse();
      const yearAgo = `${Number(asOf.slice(0, 4)) - 1}${asOf.slice(4)}`;
      const seats = await Promise.all(
        days.slice(0, SEAT_DAYS).map(async (day) => {
          const side = async (flag: "买入" | "卖出") => {
            try {
              return await table(
                "stock_lhb_stock_detail_em",
                { symbol: listing.code, date: day.replaceAll("-", ""), flag },
                call?.signal,
                true,
              );
            } catch (error) {
              if (call?.signal?.aborted) throw error;
              return [];
            }
          };
          const [bought, sold] = await Promise.all([side("买入"), side("卖出")]);
          const seat = (row: Record<string, unknown>) => ({
            seat: String(row.交易营业部名称 ?? ""),
            bought_cny: whole(numberOf(row.买入金额)),
            sold_cny: whole(numberOf(row.卖出金额)),
            net_cny: whole(numberOf(row.净额)),
          });
          return {
            date: day,
            reasons: [...new Set([...bought, ...sold].map((row) => String(row.类型 ?? "").trim()))].filter(
              Boolean,
            ),
            top_buyers: bought.map(seat),
            top_sellers: sold.map(seat),
          };
        }),
      );
      return {
        as_of: asOf,
        days_listed_past_year: days.filter((day) => day > yearAgo).length,
        latest_days: days.slice(0, 8),
        seats,
      };
    },

    async blockTrades(symbol: string, call?: { signal?: AbortSignal }) {
      const listing = listingOf(symbol);
      const asOf = marketDay(now());
      const from = addDays(asOf, -BLOCK_WINDOW_DAYS);
      const rows = await table("stock_dzjy_detail_em", { symbol: listing.code }, call?.signal);
      const trades = rows
        .map((row) => ({
          date: String(row.交易日期 ?? "").slice(0, 10),
          price: numberOf(row.成交价),
          close: numberOf(row.收盘价),
          premium_percent: rounded(fractionToPercent(numberOf(row.折溢率))),
          shares: numberOf(row.成交量),
          value_cny: whole(numberOf(row.成交额)),
          buyer: String(row.买方营业部 ?? "").trim() || null,
          seller: String(row.卖方营业部 ?? "").trim() || null,
        }))
        .filter((trade) => /^\d{4}-\d{2}-\d{2}$/.test(trade.date) && trade.date <= asOf && trade.date > from)
        // Eastmoney lists some trades twice.
        .filter(
          (trade, at, all) => all.findIndex((one) => JSON.stringify(one) === JSON.stringify(trade)) === at,
        )
        .sort((a, b) => (a.date < b.date ? 1 : -1));
      const values = trades.map((trade) => trade.value_cny ?? 0);
      const premiums = trades
        .map((trade) => trade.premium_percent)
        .filter((value): value is number => value !== null);
      const institutional = (side: "buyer" | "seller") =>
        trades.filter((trade) => trade[side] === "机构专用").length;
      return {
        as_of: asOf,
        window_days: BLOCK_WINDOW_DAYS,
        trades_count: trades.length,
        total_value_cny: values.reduce((total, value) => total + value, 0),
        mean_premium_percent: premiums.length
          ? Math.round((premiums.reduce((total, value) => total + value, 0) / premiums.length) * 100) / 100
          : null,
        institutional_buyer_trades: institutional("buyer"),
        institutional_seller_trades: institutional("seller"),
        latest: trades.slice(0, BLOCKS_SHOWN),
      };
    },

    async limitPools(call?: { signal?: AbortSignal }) {
      const asOf = marketDay(now());
      const day = isTradingDay(asOf) === false ? sessionBefore(asOf) : asOf;
      const date = day.replaceAll("-", "");
      // A session's pools settle at its close (15:00 Beijing).
      const real = new Date(realNow());
      const settled = day < marketDay(real) || minutesInBeijing(real) >= 15 * 60 + 5;
      const [up, down, broken] = await Promise.all([
        table("stock_zt_pool_em", { date }, call?.signal, settled),
        table("stock_zt_pool_dtgc_em", { date }, call?.signal, settled),
        table("stock_zt_pool_zbgc_em", { date }, call?.signal, settled),
      ]);
      if (!up.length && !down.length && !broken.length) {
        throw new DataError(
          "no_data",
          `Eastmoney has no limit pools for ${day}: it keeps the last few weeks only, and a session's pools fill once it opens`,
          { source: SOURCE },
        );
      }
      const industries = new Map<string, number>();
      for (const row of up) {
        const name = String(row.所属行业 ?? "").trim();
        if (name) industries.set(name, (industries.get(name) ?? 0) + 1);
      }
      const ups = up
        .map((row) => ({
          code: String(row.代码 ?? ""),
          name: String(row.名称 ?? ""),
          streak: numberOf(row.连板数),
          seal_cny: whole(numberOf(row.封板资金)),
          first_sealed: timeOf(row.首次封板时间),
          broke_times: numberOf(row.炸板次数),
          industry: String(row.所属行业 ?? "").trim() || null,
        }))
        .sort((a, b) => (b.streak ?? 0) - (a.streak ?? 0) || (b.seal_cny ?? 0) - (a.seal_cny ?? 0));
      return {
        date: day,
        during_session: !settled,
        limit_up: up.length,
        limit_down: down.length,
        broken_limit_up: broken.length,
        // Of the stocks that touched the limit, the share still sealed (封板率).
        sealed_percent:
          up.length + broken.length
            ? Math.round((up.length / (up.length + broken.length)) * 1000) / 10
            : null,
        highest_streak: ups[0]?.streak ?? null,
        top_industries: [...industries]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 8)
          .map(([name, count]) => ({ name, count })),
        limit_ups: ups.slice(0, LIMIT_UPS_SHOWN),
        limit_downs: down.slice(0, 8).map((row) => ({
          code: String(row.代码 ?? ""),
          name: String(row.名称 ?? ""),
          streak: numberOf(row.连续跌停),
          industry: String(row.所属行业 ?? "").trim() || null,
        })),
      };
    },

    async concepts(call?: { signal?: AbortSignal }) {
      const asOf = marketDay(now());
      if (!live()) {
        throw new DataError(
          "invalid",
          `concept boards are served for today only: THS gives no past day's (this run is as of ${asOf})`,
          { source: SOURCE, retry: "change_request" },
        );
      }
      const rows = await table("stock_fund_flow_concept_ths", { symbol: "即时" }, call?.signal);
      const boards = rows
        .map((row) => ({
          name: String(row.行业 ?? ""),
          change_percent: numberOf(row["行业-涨跌幅"]),
          // THS gives yuan in 亿 (100 million).
          net_inflow_cny: whole(scaled(numberOf(row.净额), 1e8)),
          companies: numberOf(row.公司家数),
          leader: String(row.领涨股 ?? "") || null,
          leader_change_percent: numberOf(row["领涨股-涨跌幅"]),
        }))
        .filter((board) => board.name && board.change_percent !== null)
        .sort((a, b) => (b.change_percent as number) - (a.change_percent as number));
      if (!boards.length) {
        throw new DataError("no_data", "THS has no concept boards now", { source: SOURCE, retry: "later" });
      }
      return {
        as_of: asOf,
        boards_count: boards.length,
        rising: boards.filter((board) => (board.change_percent as number) > 0).length,
        strongest: boards.slice(0, CONCEPTS_SHOWN),
        weakest: boards.slice(-CONCEPTS_SHOWN).reverse(),
      };
    },
  };
}

/** The trading day before `day`: the calendar's, or the weekday before when it is not loaded. */
function sessionBefore(day: string): string {
  const known = tradingDayBefore(day);
  if (known) return known;
  let at = addDays(day, -1);
  while ([0, 6].includes(new Date(`${at}T00:00:00Z`).getUTCDay())) at = addDays(at, -1);
  return at;
}

/** "092500" as "09:25:00". */
function timeOf(value: unknown): string | null {
  const text = String(value ?? "").padStart(6, "0");
  return /^\d{6}$/.test(text) ? `${text.slice(0, 2)}:${text.slice(2, 4)}:${text.slice(4)}` : null;
}

function whole(value: number | null): number | null {
  return value === null ? null : Math.round(value);
}

function rounded(value: number | null): number | null {
  return value === null ? null : Math.round(value * 100) / 100;
}

function scaled(value: number | null, scale: number): number | null {
  return value === null ? null : value * scale;
}

/** Eastmoney's fraction (-0.2005) as a percent (-20.05). */
function fractionToPercent(value: number | null): number | null {
  return value === null ? null : value * 100;
}

function addDays(day: string, days: number): string {
  const at = new Date(`${day}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}
