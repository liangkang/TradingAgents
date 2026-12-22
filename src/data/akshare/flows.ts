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
 *   seats that bought and sold most on the latest of them (Eastmoney); with THS's key, how the branches on
 *   the latest list traded before it.
 * - dragon_tiger_list: a session's whole 龙虎榜 (THS's, with its key only).
 * - block_trades: block trades (大宗交易) in the stock, with their premium or discount to the close.
 * - limit_pools: the market's limit-up, limit-down and broken limit-up stocks (涨停/跌停/炸板) on a
 *   trading day: THS's when its key is set (a year of sessions, with each limit-up's reason and the share
 *   of each streak promoted; src/data/hithink/), else Eastmoney's (a few weeks).
 * - concepts: THS's concept boards today, by change, with their net inflow (the source's estimate);
 *   with THS's key, ranked by its concept indices, since the page of boards drops some at times.
 * - popularity: a stock's rank by popularity among Eastmoney's stock-forum readers (人气榜) by day over a
 *   year, so a past day's run reads it as of that day; today's run adds its latest rank, its hot concepts
 *   and the stocks its readers look at too.
 * - hot_rank: the market's 100 most popular stocks now, and the biggest risers since yesterday (today only); a
 *   past day's run reads THS's list of that day (about 30), with its key.
 * - moves: a stock's abnormal moves in the last 30 days, each explained (异动解读, THS's, with its key only).
 */
import { marketDay } from "../../contracts/market.js";
import { DataError } from "../errors.js";
import { HITHINK_KEY_ENV, thsCode } from "../hithink/client.js";
import type { hithinkHot } from "../hithink/hot.js";
import type { hithinkLimits } from "../hithink/limits.js";
import type { hithinkNews } from "../hithink/news.js";
import type { BranchRecord, hithinkTigers } from "../hithink/tigers.js";
import { type AkshareBridge, records } from "./bridge.js";
import { isTradingDay, tradingDayBefore } from "./calendar.js";
import { listingOf, SOURCE } from "./listing.js";
import type { CodeNames } from "./names.js";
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
/** Popularity: the days of ranks shown, and the risers kept. */
const POPULARITY_DAYS = 10;
const RISERS_KEPT = 20;

/** THS's sources (src/data/hithink/), when its key is set. */
export type ThsFlows = {
  limits: ReturnType<typeof hithinkLimits>;
  news: ReturnType<typeof hithinkNews>;
  tigers: ReturnType<typeof hithinkTigers>;
  hot: ReturnType<typeof hithinkHot>;
};

export function flows(
  bridge: AkshareBridge,
  now: () => Date,
  realNow: () => number = Date.now,
  names?: CodeNames,
  ths?: ThsFlows,
) {
  const today = shared<Record<string, unknown>[]>(KEEP_TODAY_MS, () => now().getTime());
  const past = shared<Record<string, unknown>[]>(KEEP_PAST_MS, () => now().getTime());
  const thsToday = shared<unknown>(KEEP_TODAY_MS, () => now().getTime());
  const thsPast = shared<unknown>(KEEP_PAST_MS, () => now().getTime());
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
      const latest = days[0];
      // The branches' records add to the list; it stands without them.
      const recorded: Promise<BranchRecord[]> =
        ths && latest && latest > yearAgo
          ? (
              thsPast(
                `branches/${listing.key}/${latest}`,
                () => ths.tigers.branches(thsCode(listing.code, listing.venue), latest),
                call?.signal,
              ) as Promise<BranchRecord[]>
            ).catch(() => [])
          : Promise.resolve([]);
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
      const records = await recorded;
      call?.signal?.throwIfAborted();
      return {
        as_of: asOf,
        days_listed_past_year: days.filter((day) => day > yearAgo).length,
        latest_days: days.slice(0, 8),
        seats,
        ...(records.length ? { branch_records: records } : {}),
      };
    },

    /** The latest session's whole list: today's once it is out, else the session before. */
    async dragonTigerList(call?: { signal?: AbortSignal }) {
      if (!ths) {
        throw new DataError(
          "not_configured",
          `the market's dragon-tiger list needs THS's key: set ${HITHINK_KEY_ENV} or hithink in credentials.json (a stock's own days are in dragon_tiger)`,
          { source: "hithink", retry: "never" },
        );
      }
      const asOf = marketDay(now());
      const read = (day: string) =>
        thsToday(`tigers/${day}`, () => ths.tigers.market(day), call?.signal) as ReturnType<
          ThsFlows["tigers"]["market"]
        >;
      if (isTradingDay(asOf) === false) return read(sessionBefore(asOf));
      try {
        return await read(asOf);
      } catch (error) {
        // Not out yet, or a day THS does not count as a session.
        const none = error instanceof DataError && (error.kind === "no_data" || error.kind === "unsupported");
        if (call?.signal?.aborted || !none) throw error;
        return read(sessionBefore(asOf));
      }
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
      // THS's first, when its key is set: a year of sessions, and each limit-up's reason. Eastmoney's if it fails.
      let thsFailed: string | undefined;
      if (ths) {
        try {
          const pools = (await (settled ? thsPast : thsToday)(
            `pools/${day}`,
            () => ths.limits.pools(day),
            call?.signal,
          )) as Awaited<ReturnType<ThsFlows["limits"]["pools"]>>;
          return { ...pools, during_session: !settled };
        } catch (error) {
          if (call?.signal?.aborted) throw error;
          thsFailed = (error as Error).message;
        }
      }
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
        source: "Eastmoney" as const,
        ...(thsFailed ? { ths_failed: thsFailed } : {}),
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
      // The page of boards drops whole pages of itself at times (50 boards, the strongest or weakest among
      // them) without saying so: with THS's key the ranking is of its concept indices, all of them, and the
      // page only adds each board's inflow and leader.
      const [page, indices] = await Promise.allSettled([
        table("stock_fund_flow_concept_ths", { symbol: "即时" }, call?.signal),
        ths
          ? (thsToday("concepts", () => ths.hot.concepts(), call?.signal) as ReturnType<
              ThsFlows["hot"]["concepts"]
            >)
          : Promise.resolve([]),
      ]);
      call?.signal?.throwIfAborted();
      const rows = page.status === "fulfilled" ? page.value : [];
      const onPage = new Map(
        rows.flatMap((row) => {
          const name = String(row.行业 ?? "");
          const change = numberOf(row["行业-涨跌幅"]);
          if (!name || change === null) return [];
          const board = {
            name,
            change_percent: change,
            // THS gives yuan in 亿 (100 million).
            net_inflow_cny: whole(scaled(numberOf(row.净额), 1e8)),
            companies: numberOf(row.公司家数),
            leader: String(row.领涨股 ?? "") || null,
            leader_change_percent: numberOf(row["领涨股-涨跌幅"]),
          };
          return [[name, board] as const];
        }),
      );
      const shown = <Board extends { change_percent: number }>(boards: Board[]) => ({
        as_of: asOf,
        boards_count: boards.length,
        rising: boards.filter((board) => board.change_percent > 0).length,
        strongest: boards.slice(0, CONCEPTS_SHOWN),
        weakest: boards.slice(-CONCEPTS_SHOWN).reverse(),
      });
      if (indices.status === "fulfilled" && indices.value.length) {
        return {
          source: "THS" as const,
          ...(page.status === "rejected" ? { akshare_failed: (page.reason as Error).message } : {}),
          ...shown(
            indices.value.map((index) => {
              const board = onPage.get(index.name);
              return board ? { ...board, ...index } : index;
            }),
          ),
        };
      }
      if (page.status === "rejected") throw page.reason;
      const boards = [...onPage.values()].sort((a, b) => b.change_percent - a.change_percent);
      if (!boards.length) {
        throw new DataError("no_data", "THS has no concept boards now", { source: SOURCE, retry: "later" });
      }
      // The page numbers its boards: a last number above the count means some were dropped.
      const last = Math.max(...rows.map((row) => numberOf(row.序号) ?? 0));
      return {
        ...(indices.status === "rejected" ? { ths_failed: (indices.reason as Error).message } : {}),
        ...(last > boards.length ? { boards_missing: last - boards.length } : {}),
        ...shown(boards),
      };
    },

    /**
     * A stock's popularity rank (1 is the most popular) by day to the as-of day, with its change (places up,
     * so a rise is positive), its best and worst of the year, and its readers' new and loyal shares; a
     * today's run adds the latest rank, its hot concepts and the stocks its readers look at too.
     */
    async popularity(symbol: string, call?: { signal?: AbortSignal }) {
      const listing = listingOf(symbol);
      const asOf = marketDay(now());
      // THS's rank adds to Eastmoney's; the view stands without it.
      const other = ths
        ? (
            thsToday(
              `rank/${listing.key}/${asOf}`,
              () => ths.hot.rank(thsCode(listing.code, listing.venue), asOf),
              call?.signal,
            ) as ReturnType<ThsFlows["hot"]["rank"]>
          ).catch(() => null)
        : Promise.resolve(null);
      const em = `${listing.venue === "XSHG" ? "SH" : "SZ"}${listing.code}`;
      const rows = (await table("stock_hot_rank_detail_em", { symbol: em }, call?.signal))
        .map((row) => ({
          date: String(row.时间 ?? "").slice(0, 10),
          rank: numberOf(row.排名),
          new_fans: numberOf(row.新晋粉丝),
          loyal_fans: numberOf(row.铁杆粉丝),
        }))
        .filter((row) => row.date && row.date <= asOf && row.rank !== null)
        .sort((a, b) => a.date.localeCompare(b.date));
      const latest = rows.at(-1);
      if (!latest) {
        throw new DataError("no_data", `Eastmoney has no popularity rank of ${listing.key} to ${asOf}`, {
          source: SOURCE,
        });
      }
      const rankBefore = (days: number) => {
        const day = addDays(latest.date, -days);
        return rows.findLast((row) => row.date <= day);
      };
      const change = (then: { rank: number | null } | undefined) =>
        then?.rank != null ? (then.rank as number) - (latest.rank as number) : null;
      const year = rows.filter((row) => row.date > addDays(latest.date, -365));
      const best = year.reduce((a, b) => ((b.rank as number) < (a.rank as number) ? b : a));
      const worst = year.reduce((a, b) => ((b.rank as number) > (a.rank as number) ? b : a));
      const percent = (share: number | null) => (share === null ? null : Math.round(share * 1000) / 10);
      const today = live() ? await todaysPopularity(em, call?.signal) : undefined;
      const onThs = await other;
      call?.signal?.throwIfAborted();
      return {
        as_of: asOf,
        date: latest.date,
        rank: latest.rank,
        places_up_1_day: change(rows.at(-2)),
        places_up_7_days: change(rankBefore(7)),
        places_up_30_days: change(rankBefore(30)),
        best_of_year: { rank: best.rank, date: best.date },
        worst_of_year: { rank: worst.rank, date: worst.date },
        days_in_top_100_of_30: rows.filter(
          (row) => row.date > addDays(latest.date, -30) && (row.rank as number) <= 100,
        ).length,
        new_fans_percent: percent(latest.new_fans),
        loyal_fans_percent: percent(latest.loyal_fans),
        days: rows.slice(-POPULARITY_DAYS).map((row) => ({ date: row.date, rank: row.rank })),
        ...(today ?? {}),
        ...(onThs ? { on_ths: onThs } : {}),
      };
    },

    /**
     * The market's 100 most popular stocks now, and the biggest risers since yesterday (Eastmoney's, today's
     * only); a past day's run has THS's list of that day, with its key.
     */
    async hotRank(call?: { signal?: AbortSignal }) {
      const asOf = marketDay(now());
      if (!live()) {
        if (ths) {
          return (await thsPast(`hot/${asOf}`, () => ths.hot.day(asOf), call?.signal)) as Awaited<
            ReturnType<ThsFlows["hot"]["day"]>
          >;
        }
        throw new DataError(
          "invalid",
          `the market's popularity list is served for today only (this run is as of ${asOf}); a stock's own rank by day is view popularity`,
          { source: SOURCE, retry: "change_request" },
        );
      }
      const [current, rising] = await Promise.all([
        table("em_hot_list", { kind: "current" }, call?.signal),
        table("em_hot_list", { kind: "rising" }, call?.signal),
      ]);
      if (!current.length) {
        throw new DataError("no_data", "Eastmoney's popularity list is empty now", {
          source: SOURCE,
          retry: "later",
        });
      }
      // A list of codes is no use unnamed: the code list is waited for (loaded once a day, at the start).
      const known = await names?.get(call?.signal).catch(() => undefined);
      const stock = (row: Record<string, unknown>) => {
        const sc = String(row.sc ?? "");
        const code = sc.slice(2);
        return { code, exchange: exchangeOf(sc), name: known?.get(code) ?? null };
      };
      return {
        as_of: asOf,
        top: current
          .map((row) => ({
            rank: numberOf(row.rk),
            ...stock(row),
            places_up_since_yesterday: numberOf(row.hisRc),
          }))
          .filter((row) => row.rank !== null && row.code)
          .sort((a, b) => (a.rank as number) - (b.rank as number)),
        risers: rising
          .map((row) => ({
            ...stock(row),
            rank: numberOf(row.rk),
            places_up_since_yesterday: numberOf(row.hrc),
            riser_rank: numberOf(row.hrcrk),
          }))
          .filter((row) => row.riser_rank !== null && row.code)
          .sort((a, b) => (a.riser_rank as number) - (b.riser_rank as number))
          .slice(0, RISERS_KEPT),
      };
    },

    /** A stock's abnormal moves in the 30 days to the as-of time, each explained, as THS knew them then. */
    async moves(symbol: string, call?: { signal?: AbortSignal }) {
      const listing = listingOf(symbol);
      if (!ths) {
        throw new DataError(
          "not_configured",
          `moves (异动解读) is THS's (同花顺金融数据): set its key in ${HITHINK_KEY_ENV}, HITHINK_FINANCE_API_KEY or the hithink key of credentials.json`,
          { source: SOURCE },
        );
      }
      const asOf = now();
      const code = thsCode(listing.code, listing.venue);
      const data = (await thsToday(
        `moves/${code}/${marketDay(asOf)}`,
        () => ths.news.moves(code, asOf),
        call?.signal,
      )) as Awaited<ReturnType<ThsFlows["news"]["moves"]>>;
      return { as_of: marketDay(asOf), ...data };
    },
  };

  /** Today's: the latest rank (with the market's count), hot concepts, stocks read with it. */
  async function todaysPopularity(em: string, signal?: AbortSignal) {
    const [latest, concepts, related, known] = await Promise.allSettled([
      table("stock_hot_rank_latest_em", { symbol: em }, signal),
      table("stock_hot_keyword_em", { symbol: em }, signal),
      table("stock_hot_rank_relate_em", { symbol: em }, signal),
      names ? names.get(signal) : Promise.reject(new Error("no names")),
    ]);
    const nameOf = (code: string) =>
      (known.status === "fulfilled" ? known.value.get(code) : undefined) ?? null;
    const item = (name: string) =>
      latest.status === "fulfilled" ? latest.value.find((row) => row.item === name)?.value : undefined;
    return {
      ...(latest.status === "fulfilled"
        ? {
            latest: {
              time: String(item("calcTime") ?? "") || null,
              rank: numberOf(item("rank")),
              of_stocks: numberOf(item("marketAllCount")),
              places_up_since_last: numberOf(item("rankChange")),
              places_up_since_yesterday: numberOf(item("hisRankChange")),
            },
          }
        : {}),
      ...(concepts.status === "fulfilled"
        ? {
            hot_concepts: concepts.value.map((row) => ({
              name: String(row.概念名称 ?? ""),
              heat: numberOf(row.热度),
            })),
          }
        : {}),
      ...(related.status === "fulfilled"
        ? {
            // akshare names this column 涨跌幅, but it is no price change: it differs with the stock asked
            // about, and was +20.56 for a stock down 11% that day. Shown for its order's sake only.
            read_with: related.value
              .map((row) => {
                const sc = String(row.相关股票代码 ?? "");
                return {
                  code: sc.slice(2),
                  name: nameOf(sc.slice(2)),
                  overlap_percent: numberOf(row.涨跌幅),
                };
              })
              .sort((a, b) => (b.overlap_percent ?? 0) - (a.overlap_percent ?? 0)),
          }
        : {}),
    };
  }
}

/** The exchange of an Eastmoney code (SH600519): Beijing's codes (92, 8, 4) come as SZ there. */
function exchangeOf(sc: string): "SH" | "SZ" | "BJ" {
  const code = sc.slice(2);
  if (/^(92|8|4)/.test(code)) return "BJ";
  return sc.startsWith("SH") ? "SH" : "SZ";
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
