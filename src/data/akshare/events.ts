// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * A-share events that weigh on a stock's supply of shares (the cn_events tool), through akshare:
 *
 * - unlocks: restricted shares becoming tradable (限售解禁, Eastmoney), scheduled ones ahead of the as-of
 *   day and the latest before it, each with its size against the company's market value and its free
 *   float, and, once past, the price's move in the twenty sessions before and after.
 * - insider_trades: directors', supervisors' and senior managers' own trades in the stock (董监高持股变动),
 *   from the exchange's register (SSE or SZSE), each dated, with its price and reason.
 * - pledges: major holders' shares pledged as collateral (股权质押, Eastmoney), those outstanding on the
 *   as-of day, against the total shares and each holder's stake.
 */
import { marketDay } from "../../contracts/market.js";
import { type AkshareBridge, records } from "./bridge.js";
import { listingOf } from "./listing.js";
import { numberOf } from "./prices.js";
import { shared } from "./shared.js";

const KEEP_MS = 30 * 60_000;

/** Past unlocks shown, newest first. */
const PAST_SHOWN = 4;
/** Insider trades shown, newest first, and the window their sums cover. */
const INSIDER_SHOWN = 15;
const INSIDER_WINDOW_DAYS = 365;
/** Outstanding pledges shown, largest first. */
const PLEDGES_SHOWN = 10;

export type Unlock = {
  date: string;
  holders: number | null;
  shares: number | null;
  /** The shares that actually became tradable (some stay locked by holders' own commitments). */
  tradable_shares: number | null;
  value_cny: number | null;
  /** Percent of the company's total market value, and of its free float's. */
  percent_of_market_cap: number | null;
  percent_of_float: number | null;
  kind: string | null;
  close_before: number | null;
  change_20_sessions_before_percent: number | null;
  change_20_sessions_after_percent: number | null;
};

export function events(bridge: AkshareBridge, now: () => Date, realNow: () => number = Date.now) {
  const tables = shared<Record<string, unknown>[]>(KEEP_MS, () => now().getTime());

  return {
    async unlocks(symbol: string, call?: { signal?: AbortSignal }) {
      const listing = listingOf(symbol);
      const today = marketDay(now());
      const rows = await tables(
        listing.key,
        async () =>
          records(
            await bridge.call("stock_restricted_release_queue_em", { symbol: listing.code }, call?.signal),
          ),
        call?.signal,
      );
      const all = rows
        .flatMap((row): Unlock[] => {
          const date = /^\d{4}-\d{2}-\d{2}/.exec(String(row.解禁时间 ?? ""))?.[0];
          if (!date) return [];
          const past = date <= today;
          return [
            {
              date,
              holders: numberOf(row.解禁股东数),
              shares: numberOf(row.解禁数量),
              tradable_shares: numberOf(row.实际解禁数量),
              value_cny: whole(numberOf(row.实际解禁数量市值)),
              percent_of_market_cap: percent(numberOf(row.占总市值比例)),
              percent_of_float: percent(numberOf(row.占流通市值比例)),
              kind: String(row.限售股类型 ?? "").trim() || null,
              close_before: past ? numberOf(row.解禁前一交易日收盘价) : null,
              change_20_sessions_before_percent: past ? rounded(numberOf(row.解禁前20日涨跌幅)) : null,
              // Known only twenty sessions after: not before the as-of day.
              change_20_sessions_after_percent:
                past && addDays(date, 28) <= today ? rounded(numberOf(row.解禁后20日涨跌幅)) : null,
            },
          ];
        })
        .sort((a, b) => (a.date < b.date ? -1 : 1));
      return {
        as_of: today,
        upcoming: all.filter((one) => one.date > today),
        recent: all
          .filter((one) => one.date <= today)
          .reverse()
          .slice(0, PAST_SHOWN),
      };
    },

    async insiderTrades(symbol: string, call?: { signal?: AbortSignal }) {
      const listing = listingOf(symbol);
      const today = marketDay(now());
      const sse = listing.venue === "XSHG";
      const rows = await tables(
        `insiders/${listing.key}`,
        async () =>
          records(
            await bridge.call(
              sse ? "stock_share_hold_change_sse" : "stock_share_hold_change_szse",
              { symbol: listing.code },
              call?.signal,
            ),
          ),
        call?.signal,
      );
      const trades = rows
        .map((row) => {
          // SZSE counts shares in 万 (10,000); SSE in shares.
          const shares = (value: unknown) => {
            const number = numberOf(value);
            return number === null ? null : Math.round(sse ? number : number * 10_000);
          };
          const date = dayOf(row.变动日期);
          return {
            date,
            reported: sse ? dayOf(row.填报日期) : null,
            person: String((sse ? row.姓名 : row.股份变动人姓名) ?? "").trim(),
            role: String(row.职务 ?? "").trim() || null,
            ...(sse ? {} : { relation: String(row.变动人与董监高的关系 ?? "").trim() || null }),
            change_shares: shares(sse ? row.变动数 : row.变动股份数量),
            price: numberOf(sse ? row.本次变动平均价格 : row.成交均价),
            shares_after: shares(sse ? row.变动后持股数 : row.当日结存股数),
            reason: String(row.变动原因 ?? "").trim() || null,
          };
        })
        // Known once reported (SSE says when; SZSE's register lists a trade within days).
        .filter((one) => one.date !== null && one.date <= today && (one.reported ?? one.date) <= today)
        .sort((a, b) => ((a.date as string) < (b.date as string) ? 1 : -1));
      const from = addDays(today, -INSIDER_WINDOW_DAYS);
      const recent = trades.filter((one) => (one.date as string) > from);
      const sum = (sign: 1 | -1) =>
        recent
          .filter((one) => (one.change_shares ?? 0) * sign > 0)
          .reduce((total, one) => total + Math.abs(one.change_shares ?? 0), 0);
      const value = (sign: 1 | -1) =>
        Math.round(
          recent
            .filter((one) => (one.change_shares ?? 0) * sign > 0 && one.price !== null)
            .reduce((total, one) => total + Math.abs(one.change_shares ?? 0) * (one.price as number), 0),
        );
      return {
        exchange: sse ? "SSE" : "SZSE",
        as_of: today,
        past_year: {
          trades: recent.length,
          shares_bought: sum(1),
          shares_sold: sum(-1),
          bought_cny: value(1),
          sold_cny: value(-1),
          people: new Set(recent.map((one) => one.person)).size,
        },
        latest: trades.slice(0, INSIDER_SHOWN),
      };
    },

    async pledges(symbol: string, call?: { signal?: AbortSignal }) {
      const listing = listingOf(symbol);
      const today = marketDay(now());
      const live = marketDay(new Date(realNow())) === today;
      const rows = await tables(
        `pledges/${listing.key}`,
        async () => {
          try {
            return records(
              await bridge.call(
                "stock_gpzy_individual_pledge_ratio_detail_em",
                { symbol: listing.code },
                call?.signal,
              ),
            );
          } catch (error) {
            // A stock with no pledges on record: akshare reads Eastmoney's empty answer as a missing key.
            if (/'NoneType' object is not subscriptable/.test(String((error as Error).message))) return [];
            throw error;
          }
        },
        call?.signal,
      );
      const all = rows.map((row) => ({
        holder: String(row.股东名称 ?? "").trim(),
        shares: numberOf(row.质押股份数量),
        percent_of_holding: rounded(numberOf(row.占所持股份比例)),
        percent_of_total: rounded(numberOf(row.占总股本比例)),
        pledgee: String(row.质押机构 ?? "").trim() || null,
        start: dayOf(row.质押开始日期),
        end: dayOf(row.质押结束日期),
        announced: dayOf(row.公告日期),
        close_at_pledge: rounded(numberOf(row.质押日收盘价)),
        // Eastmoney's estimate: the price where the lender may sell (平仓线), from the usual ratios.
        estimated_liquidation_price: rounded(numberOf(row.预估平仓线)),
      }));
      // Outstanding on the as-of day: announced and started by then, and not ended by then.
      const outstanding = all
        .filter(
          (one) =>
            one.announced !== null &&
            one.announced <= today &&
            (one.start ?? one.announced) <= today &&
            (one.end === null || one.end > today),
        )
        .sort((a, b) => (b.shares ?? 0) - (a.shares ?? 0));
      const byHolder = new Map<string, number>();
      for (const one of outstanding) {
        byHolder.set(one.holder, (byHolder.get(one.holder) ?? 0) + (one.percent_of_total ?? 0));
      }
      const latestPrice = live ? numberOf(rows[0]?.最新价) : null;
      return {
        as_of: today,
        outstanding_count: outstanding.length,
        // The sum of the pledges' own shares of the total: a holder's repeated pledges are each counted.
        pledged_percent_of_total:
          Math.round(outstanding.reduce((total, one) => total + (one.percent_of_total ?? 0), 0) * 100) / 100,
        holders: [...byHolder]
          .sort((a, b) => b[1] - a[1])
          .map(([holder, percent]) => ({ holder, percent_of_total: Math.round(percent * 100) / 100 })),
        ...(latestPrice !== null
          ? {
              latest_price: latestPrice,
              below_estimated_liquidation: outstanding.filter(
                (one) =>
                  one.estimated_liquidation_price !== null && latestPrice < one.estimated_liquidation_price,
              ).length,
            }
          : {}),
        largest: outstanding.slice(0, PLEDGES_SHOWN),
        released_or_ended: all.length - outstanding.length,
      };
    },
  };
}

function dayOf(value: unknown): string | null {
  return /^\d{4}-\d{2}-\d{2}/.exec(String(value ?? ""))?.[0] ?? null;
}

function whole(value: number | null): number | null {
  return value === null ? null : Math.round(value);
}

/** Eastmoney's fraction (0.0639) as a percent (6.39). */
function percent(value: number | null): number | null {
  return value === null ? null : Math.round(value * 10_000) / 100;
}

function rounded(value: number | null): number | null {
  return value === null ? null : Math.round(value * 100) / 100;
}

function addDays(day: string, days: number): string {
  const at = new Date(`${day}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}
