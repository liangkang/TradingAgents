// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * cn_flows: how money and traders have moved an A-share and the market, one view per call (the quant and
 * macro agents' China tool, src/cn/agents.ts). Data from src/data/akshare/flows.ts. What a source estimates
 * (fund flow by order size, a board's net inflow) is said to be its estimate, and not to be concluded from
 * alone.
 */
import { z } from "zod";
import type { ChinaExtras } from "../data/akshare/provider.js";
import { DataError } from "../data/errors.js";
import { referenceTo } from "../tools/references.js";
import { defineTool } from "../tools/tool.js";
import { amount, oneLine, provenanceOf, roomIn, shownOf, symbol } from "../tools/tool-text.js";
import { ANSWER, type Answer, aShare, needed } from "./tool-parts.js";

const STOCK_VIEWS = ["margin", "fund_flow", "dragon_tiger", "block_trades", "popularity"] as const;
const MARKET_VIEWS = ["limit_pools", "concepts", "hot_rank"] as const;
const MARKET = "CN market";

/** Said of popularity: what it measures, and what not to make of it. */
const POPULARITY =
  "Popularity (人气榜) is Eastmoney's rank of a stock by its stock-forum readers' attention (views, follows, posts): retail attention, not money. A stock rising fast in it is often one already moving; crowded attention can mark a top as well as a start. Weigh it with prices and flows.";

/** Said of every estimate: the label agreed for source-estimated data (docs/cn-market.md). */
const ESTIMATED =
  "Estimated by the source, not exchange data: it classifies trades by size (主力 = super-large and large orders). Do not conclude from it alone; weigh it with prices, volume and margin.";

export function flowsTool(extras: ChinaExtras | undefined) {
  return defineTool({
    name: "cn_flows",
    description:
      "How money and traders have moved an A-share or China's market, one view per call. For a stock (symbol " +
      "required): margin, financing and short balances by day from the exchange (融资融券); fund_flow, net " +
      "inflow by order size by day (资金流向, the source's estimate); dragon_tiger, the days it was on the " +
      "exchange's list of abnormal moves (龙虎榜), why, and the seats that bought and sold most; block_trades, " +
      "block trades (大宗交易) with their premium or discount and who bought; popularity, its rank among " +
      "retail investors' attention by day (Eastmoney's 人气榜: its change over a day, a week and a month, its " +
      "best and worst of the year; today, its hot concepts and the stocks read with it). For the market (no " +
      "symbol): limit_pools, the limit-up, limit-down and broken limit-up stocks of a session (涨停/跌停/炸板) " +
      "with the longest streaks and the industries; concepts, today's strongest and weakest concept boards " +
      "(概念板块) with their net inflow; hot_rank, the 100 stocks retail investors watch most now and the " +
      "biggest risers since yesterday (today only).",
    kind: "data",
    parallelSafe: true,
    input: z.object({
      view: z.enum([...STOCK_VIEWS, ...MARKET_VIEWS]),
      symbol: symbol
        .optional()
        .describe("the A-share, for margin, fund_flow, dragon_tiger, block_trades and popularity"),
    }),
    output: ANSWER,
    async run({ symbol: given, view }, { signal }) {
      const source = needed(extras).flows;
      const market = (MARKET_VIEWS as readonly string[]).includes(view);
      if (!market && !given) {
        throw new DataError("invalid", `${view} is a stock's view: give its symbol`, {
          source: "akshare",
          retry: "change_request",
        });
      }
      const key = market ? MARKET : aShare(given as string);
      const call = { signal };
      const data =
        view === "margin"
          ? await source.margin(key, call)
          : view === "fund_flow"
            ? await source.fundFlow(key, call)
            : view === "dragon_tiger"
              ? await source.dragonTiger(key, call)
              : view === "block_trades"
                ? await source.blockTrades(key, call)
                : view === "popularity"
                  ? await source.popularity(key, call)
                  : view === "limit_pools"
                    ? await source.limitPools(call)
                    : view === "hot_rank"
                      ? await source.hotRank(call)
                      : await source.concepts(call);
      return {
        payload: { symbol: key, view, data: data as unknown as Record<string, unknown> },
        provenance: provenanceOf(
          { source: "akshare", after: [], notes: FLOWS_NOTES[view] ?? [] },
          market ? {} : { subject: key },
        ),
        summary: `${view.replaceAll("_", " ")}${market ? " of China's market" : ` of ${key}`}`,
      };
    },
    render(answer, { id, room }) {
      const lines = flowsLines(answer);
      const head = lines.slice(0, 1);
      return [
        ...head,
        ...shownOf(lines.slice(1), roomIn(room, head), id ? referenceTo(id, "data") : undefined),
      ];
    },
  });
}

const FLOWS_NOTES: Readonly<Record<string, string[]>> = {
  margin: [
    "Margin from the exchange's daily table (SSE or SZSE), which comes out after the close: a run sees the sessions before its as-of day. Financing is buying with borrowed money; short shares are shares borrowed and sold, not yet returned.",
  ],
  fund_flow: [`Fund flow from Eastmoney (资金流向). ${ESTIMATED} A session in progress is counted so far.`],
  dragon_tiger: [
    "Dragon-tiger list (龙虎榜, Eastmoney, from the exchanges): a stock is listed on a day it moved abnormally (the reason given), with the five seats that bought and sold most. 机构专用 is institutions' seats; a named branch may be anyone trading through it.",
  ],
  block_trades: [
    "Block trades (大宗交易, Eastmoney): negotiated trades off the order book, at a price near the close. A discount is common; a deep one, repeated, often means holders selling. 机构专用 is institutions' seats.",
  ],
  limit_pools: [
    "Limit pools (涨停/跌停/炸板股池, Eastmoney) for one session; during a session they change. sealed_percent is the limit-ups still sealed among those that touched the limit. streak is consecutive limit-up sessions (连板).",
  ],
  concepts: [`Concept boards (概念板块) from THS, today's. Net inflow: ${ESTIMATED}`],
  popularity: [
    `${POPULARITY} The rank is by day (weekends too); places up is how many places it rose (negative: fell). New and loyal are the shares of its readers who came lately (新晋粉丝) and who stay (铁杆粉丝).`,
  ],
  hot_rank: [`${POPULARITY} Today's list, as it stands now. quote gives their prices.`],
};

function flowsLines(answer: Answer): string[] {
  const data = answer.data as Record<string, unknown>;
  const rows = (name: string) => (data[name] ?? []) as Record<string, unknown>[];
  const money = (value: unknown) => `${amount(value as number | null)} CNY`;
  switch (answer.view) {
    case "popularity": {
      const latest = data.latest as Record<string, unknown> | undefined;
      const up = (places: unknown) =>
        places === null || places === undefined ? "?" : `${Number(places) > 0 ? "+" : ""}${places}`;
      const best = data.best_of_year as Record<string, unknown>;
      const worst = data.worst_of_year as Record<string, unknown>;
      const concepts = rows("hot_concepts");
      const readWith = rows("read_with");
      return [
        `${answer.symbol}: popularity rank ${data.rank} on ${data.date} (1 is the most watched); places up ${up(data.places_up_1_day)} over a day, ${up(data.places_up_7_days)} over a week, ${up(data.places_up_30_days)} over a month; year's best ${best.rank} (${best.date}), worst ${worst.rank} (${worst.date}); in the top 100 on ${data.days_in_top_100_of_30} of the last 30 days; readers new ${data.new_fans_percent ?? "?"}%, loyal ${data.loyal_fans_percent ?? "?"}%`,
        ...(latest
          ? [
              `now (${latest.time ?? "?"}): rank ${latest.rank ?? "?"} of ${latest.of_stocks ?? "?"} stocks, places up ${up(latest.places_up_since_last)} since the last count, ${up(latest.places_up_since_yesterday)} since yesterday`,
            ]
          : []),
        ...(concepts.length
          ? [
              `hot concepts: ${concepts.map((one) => `${oneLine(String(one.name))} (${one.heat ?? "?"})`).join(", ")}`,
            ]
          : []),
        ...(readWith.length
          ? [
              `read with it: ${readWith.map((one) => `${one.name ?? one.code} ${one.change_percent ?? "?"}%`).join(", ")}`,
            ]
          : []),
        `by day: ${rows("days")
          .map((day) => `${day.date} ${day.rank}`)
          .join(", ")}`,
      ];
    }
    case "hot_rank": {
      const named = (one: Record<string, unknown>) =>
        `${one.name ?? "?"} (${one.code}${one.exchange === "BJ" ? ", Beijing" : ""})`;
      const up = (places: unknown) =>
        places === null || places === undefined ? "?" : `${Number(places) > 0 ? "+" : ""}${places}`;
      return [
        `China's most watched stocks now (Eastmoney's 人气榜, ${data.as_of}): rank, name, places up since yesterday`,
        ...rows("top").map((one) => `${one.rank}. ${named(one)} ${up(one.places_up_since_yesterday)}`),
        "Biggest risers since yesterday:",
        ...rows("risers").map(
          (one) =>
            `${one.riser_rank}. ${named(one)} now ${one.rank ?? "?"}, ${up(one.places_up_since_yesterday)} places`,
        ),
      ];
    }
    case "margin":
      return [
        `${answer.symbol}: margin trading (${data.exchange}) before ${data.as_of}; financing balance ${data.financing_balance_change_percent ?? "?"}% over the days shown`,
        ...rows("days").map(
          (day) =>
            `${day.date}: financing balance ${money(day.financing_balance_cny)}, bought ${money(day.financing_bought_cny)}${day.financing_repaid_cny !== undefined ? `, repaid ${money(day.financing_repaid_cny)}` : ""}; short ${amount(day.short_shares as number | null)} shares${day.short_balance_cny !== undefined ? ` (${money(day.short_balance_cny)})` : ""}, sold short ${amount(day.short_sold_shares as number | null)}`,
        ),
      ];
    case "fund_flow":
      return [
        `${answer.symbol}: fund flow by order size (estimated by Eastmoney) as of ${data.as_of}${data.latest_is_today ? ", today's so far" : ""}: main net ${money(data.main_net_5_sessions_cny)} over 5 sessions, ${money(data.main_net_20_sessions_cny)} over 20`,
        ...rows("days").map(
          (day) =>
            `${day.date}: close ${day.close ?? "?"} (${day.change_percent ?? "?"}%), main net ${money(day.main_net_cny)} (${day.main_net_percent ?? "?"}% of turnover): super-large ${money(day.super_large_net_cny)}, large ${money(day.large_net_cny)}, medium ${money(day.medium_net_cny)}, small ${money(day.small_net_cny)}`,
        ),
      ];
    case "dragon_tiger": {
      const seat = (one: Record<string, unknown>) => `${oneLine(String(one.seat))} net ${money(one.net_cny)}`;
      return [
        `${answer.symbol}: on the dragon-tiger list (龙虎榜) ${data.days_listed_past_year} days in the year to ${data.as_of}; latest: ${(data.latest_days as string[]).join(", ") || "none"}`,
        ...rows("seats").flatMap((day) => [
          `${day.date}: ${(day.reasons as string[]).map(oneLine).join("; ") || "reason not given"}`,
          `  top buyers: ${(day.top_buyers as Record<string, unknown>[]).map(seat).join("; ") || "not given"}`,
          `  top sellers: ${(day.top_sellers as Record<string, unknown>[]).map(seat).join("; ") || "not given"}`,
        ]),
      ];
    }
    case "block_trades":
      return [
        `${answer.symbol}: block trades in the ${data.window_days} days to ${data.as_of}: ${data.trades_count} trades, ${money(data.total_value_cny)}, mean premium ${data.mean_premium_percent ?? "?"}% to the close; institutions bought in ${data.institutional_buyer_trades}, sold in ${data.institutional_seller_trades}`,
        ...rows("latest").map(
          (one) =>
            `${one.date}: ${amount(one.shares as number | null)} shares at ${one.price} (close ${one.close}, ${one.premium_percent ?? "?"}%), ${money(one.value_cny)}; buyer ${oneLine(String(one.buyer ?? "?"))}, seller ${oneLine(String(one.seller ?? "?"))}`,
        ),
      ];
    case "limit_pools":
      return [
        `China's market on ${data.date}${data.during_session ? " (session in progress)" : ""}: ${data.limit_up} limit-up, ${data.limit_down} limit-down, ${data.broken_limit_up} broke their limit-up; sealed ${data.sealed_percent ?? "?"}%; longest streak ${data.highest_streak ?? "?"} sessions`,
        `limit-ups by industry: ${rows("top_industries")
          .map((one) => `${one.name} ${one.count}`)
          .join(", ")}`,
        ...rows("limit_ups").map(
          (one) =>
            `up ${one.code} ${oneLine(String(one.name))}: streak ${one.streak ?? "?"}, sealed with ${money(one.seal_cny)}, first sealed ${one.first_sealed ?? "?"}, broke ${one.broke_times ?? 0} times (${one.industry ?? "?"})`,
        ),
        ...rows("limit_downs").map(
          (one) =>
            `down ${one.code} ${oneLine(String(one.name))}: ${one.streak ?? "?"} sessions (${one.industry ?? "?"})`,
        ),
      ];
    default: {
      const board = (one: Record<string, unknown>) =>
        `${oneLine(String(one.name))} ${one.change_percent}% (net ${money(one.net_inflow_cny)}, ${one.companies ?? "?"} stocks, led by ${oneLine(String(one.leader ?? "?"))} ${one.leader_change_percent ?? "?"}%)`;
      return [
        `China's concept boards (THS) on ${data.as_of}: ${data.rising} of ${data.boards_count} rising`,
        "strongest:",
        ...rows("strongest").map((one) => `  ${board(one)}`),
        "weakest:",
        ...rows("weakest").map((one) => `  ${board(one)}`),
      ];
    }
  }
}
