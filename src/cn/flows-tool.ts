// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * cn_flows: how money and traders have moved an A-share and the market, one view per call (the quant and
 * macro agents' China tool, src/cn/agents.ts). Data from src/data/akshare/flows.ts (and THS's, src/data/
 * hithink/, when its key is set: the limit pools, abnormal moves and the whole dragon-tiger list). What a source estimates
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

const STOCK_VIEWS = ["margin", "fund_flow", "dragon_tiger", "block_trades", "popularity", "moves"] as const;
const MARKET_VIEWS = ["limit_pools", "dragon_tiger_list", "concepts", "hot_rank"] as const;
const MARKET = "CN market";

/** Said of popularity: what it measures, and what not to make of it. */
const POPULARITY =
  "Popularity (人气榜) is Eastmoney's rank of a stock by its stock-forum readers' attention (views, follows, posts): retail attention, not money. A stock rising fast in it is often one already moving; crowded attention can mark a top as well as a start. Weigh it with prices and flows.";

/** Said of THS's rank of a stock beside Eastmoney's. */
const ON_THS =
  "THS's rank is of what its app's users look at, another crowd than Eastmoney's: compare each with itself over time, not the two numbers with each other. Attention both show is broader than one site's.";

/** Said of the branches' records, which are THS's while the list is Eastmoney's. */
const BRANCH_RECORDS =
  "A branch's earlier listings are from THS: only days it was among a list's top seats, so its other trades, and how its buys turned out, are not known. Change is the stock's on that day, not the branch's gain.";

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
      "exchange's list of abnormal moves (龙虎榜), why, the seats that bought and sold most and how those branches traded before; block_trades, " +
      "block trades (大宗交易) with their premium or discount and who bought; popularity, its rank among " +
      "retail investors' attention by day (Eastmoney's 人气榜: its change over a day, a week and a month, its " +
      "best and worst of the year; today, its hot concepts and the stocks read with it); moves, its abnormal " +
      "moves (sharp rises and falls, limit hits) in the last 30 days, each explained (异动解读: the news, " +
      "filings and sector moves behind it). For the market (no " +
      "symbol): limit_pools, the limit-up, limit-down and broken limit-up stocks of a session (涨停/跌停/炸板) " +
      "with the longest streaks, why each rose (涨停原因) and the themes or industries; dragon_tiger_list, a session's whole 龙虎榜: " +
      "the stocks its seats bought and sold most, what institutions (机构) and named hot-money traders (游资) did; concepts, today's strongest and weakest concept boards " +
      "(概念板块) with their net inflow; hot_rank, the 100 stocks retail investors watch most now and the " +
      "biggest risers since yesterday (for a past day, the 30 most watched then).",
    kind: "data",
    parallelSafe: true,
    input: z.object({
      view: z.enum([...STOCK_VIEWS, ...MARKET_VIEWS]),
      symbol: symbol
        .optional()
        .describe("the A-share, for margin, fund_flow, dragon_tiger, block_trades, popularity and moves"),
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
                  : view === "moves"
                    ? await source.moves(key, call)
                    : view === "limit_pools"
                      ? await source.limitPools(call)
                      : view === "dragon_tiger_list"
                        ? await source.dragonTigerList(call)
                        : view === "hot_rank"
                          ? await source.hotRank(call)
                          : await source.concepts(call);
      const fields = data as unknown as Record<string, unknown>;
      const fromThs = fields.source === "THS";
      const notes = [
        ...((fromThs && FLOWS_NOTES_THS[view]) || FLOWS_NOTES[view] || []),
        ...(fields.branch_records ? [BRANCH_RECORDS] : []),
        ...(fields.on_ths ? [ON_THS] : []),
      ];
      return {
        payload: { symbol: key, view, data: fields },
        provenance: provenanceOf(
          {
            source: fromThs ? "hithink" : "akshare",
            after: fields.ths_failed ? ["hithink"] : fields.akshare_failed ? ["akshare"] : [],
            notes,
          },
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
  dragon_tiger_list: [
    "The whole dragon-tiger list (龙虎榜, THS, from the exchanges): stocks that moved abnormally, and what the seats named on it bought and sold, not all trading in them. A session's list comes out in the evening; before that this is the session before. A list may cover one session or a span of three or more (said when so); each stock is counted once, by its shortest. Hot-money names (游资) are THS's attribution of branches to traders, not disclosed identities. Being bought here is short-term attention, not a reason to hold.",
  ],
  block_trades: [
    "Block trades (大宗交易, Eastmoney): negotiated trades off the order book, at a price near the close. A discount is common; a deep one, repeated, often means holders selling. 机构专用 is institutions' seats.",
  ],
  limit_pools: [
    "Limit pools (涨停/跌停/炸板股池, Eastmoney) for one session; during a session they change. sealed_percent is the limit-ups still sealed among those that touched the limit. streak is consecutive limit-up sessions (连板).",
  ],
  concepts: [
    `Concept boards (概念板块) from THS's page, today's; it drops some boards at times, so the strongest and weakest may lack one. Net inflow: ${ESTIMATED}`,
  ],
  popularity: [
    `${POPULARITY} The rank is by day (weekends too); places up is how many places it rose (negative: fell). New and loyal are the shares of its readers who came lately (新晋粉丝) and who stay (铁杆粉丝).`,
  ],
  hot_rank: [`${POPULARITY} Today's list, as it stands now. quote gives their prices.`],
};

/** Notes of the views whose data came from THS (同花顺金融数据). */
const FLOWS_NOTES_THS: Readonly<Record<string, string[]>> = {
  limit_pools: [
    "Limit pools (涨停/跌停/炸板股票池, THS) for one session; during a session they change. sealed_percent is the limit-ups still sealed among those that touched the limit. streak is consecutive limit-up sessions (连板). The reason is THS's editors' themes for the move (涨停原因), not the company's statement; themes count the limit-ups giving each. Promotion is the share of yesterday's stocks at a streak that went on to the next today (晋级率): high means the market rewards chasing streaks.",
  ],
  concepts: [
    `Concept indices (概念指数) from THS, today's, every one ranked. Net inflow and the leading stock are from its page of boards, and not given for a board that page left out. Net inflow: ${ESTIMATED} A stock belongs to many concepts, so boards overlap.`,
  ],
  hot_rank: [
    "The stocks THS's app users looked at most that day (同花顺热股榜, about 30, by calendar day): retail attention, not money. A stock rising fast in it is often one already moving; crowded attention can mark a top as well as a start. Weigh it with prices and flows.",
  ],
  moves: [
    "Abnormal moves explained (异动解读, THS): THS's AI summaries of public news, filings and sector moves, written when the stock moved sharply (大涨/大跌, limit hits, swings). Check a claim against filings before relying on it; a move's stated cause is one reading, not proof. Only moves known by the as-of time are shown.",
  ],
};

function flowsLines(answer: Answer): string[] {
  const data = answer.data as Record<string, unknown>;
  const rows = (name: string) => (data[name] ?? []) as Record<string, unknown>[];
  const money = (value: unknown) => `${amount(value as number | null)} CNY`;
  switch (answer.view) {
    case "popularity": {
      const latest = data.latest as Record<string, unknown> | undefined;
      const onThs = data.on_ths as Record<string, unknown> | undefined;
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
        ...(onThs
          ? [
              `on THS (${onThs.date}): rank ${onThs.rank}; places up ${up(onThs.places_up_7_days)} over a week, ${up(onThs.places_up_30_days)} over a month; best of the month ${onThs.best_of_30_days}`,
            ]
          : []),
        ...(concepts.length
          ? [
              `hot concepts: ${concepts.map((one) => `${oneLine(String(one.name))} (${one.heat ?? "?"})`).join(", ")}`,
            ]
          : []),
        ...(readWith.length
          ? [
              `read with it, closest first (share of attention, not price changes): ${readWith.map((one) => `${one.name ?? one.code} ${one.overlap_percent ?? "?"}%`).join(", ")}`,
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
      if (data.source === "THS") {
        const left = rows("left_since_yesterday");
        const was = (one: Record<string, unknown>) =>
          one.rank_yesterday !== null
            ? `the day before ${one.rank_yesterday}`
            : data.yesterday_known
              ? "new"
              : "the day before not known";
        return [
          `China's most watched stocks on ${data.as_of} (THS's 热股榜): rank, name, rank the day before, days listed of the last ${data.compared_days}`,
          ...rows("top").map((one) => `${one.rank}. ${named(one)}: ${was(one)}, ${one.days_listed} days`),
          ...(left.length
            ? [
                `left the list since the day before: ${left.map((one) => `${named(one)} was ${one.rank_yesterday}`).join(", ")}`,
              ]
            : []),
        ];
      }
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
        ...rows("branch_records").map(
          (one) =>
            `${oneLine(String(one.branch))} before that: ${one.listings} listings since ${one.from}, net buyer in ${one.net_bought}, net ${money(one.net_total_cny)}; latest ${(one.recent as Record<string, unknown>[]).map((was) => `${was.date} ${oneLine(String(was.name))} (${was.change_percent ?? "?"}% that day) net ${money(was.net_cny)}`).join(", ")}`,
        ),
      ];
    }
    case "dragon_tiger_list": {
      const span = (one: Record<string, unknown>) =>
        Number(one.span_sessions) > 1 ? ` over ${one.span_sessions} sessions` : "";
      const stock = (one: Record<string, unknown>) =>
        `${one.code} ${oneLine(String(one.name))} (${one.change_percent ?? "?"}%): net ${money(one.net_cny)}${span(one)}`;
      const missing = data.missing as string[];
      const list = (title: string, name: string, line: (one: Record<string, unknown>) => string) =>
        rows(name).length ? [title, ...rows(name).map((one) => `  ${line(one)}`)] : [];
      const listed = (one: Record<string, unknown>) =>
        `${stock(one)}, ${one.net_percent_of_turnover ?? "?"}% of turnover${one.reason ? ` (${oneLine(String(one.reason))})` : ""}`;
      const institution = (one: Record<string, unknown>) =>
        `${stock(one)}; ${one.buying_seats ?? "?"} seats buying, ${one.selling_seats ?? "?"} selling`;
      return [
        `China's dragon-tiger list (龙虎榜) of ${data.date}: ${data.stocks} stocks, ${data.net_bought} net bought by the listed seats; institutions traded ${missing.includes("institutions") ? "?" : data.institutions_stocks}${missing.length ? `; not answered: ${missing.join(", ")}` : ""}`,
        ...list("most bought:", "top_bought", listed),
        ...list("most sold:", "top_sold", listed),
        ...list("institutions bought:", "institutions_bought", institution),
        ...list("institutions sold:", "institutions_sold", institution),
        ...list(
          "hot money (游资):",
          "traders",
          (one) =>
            `${oneLine(String(one.name))}: net ${money(one.net_cny)} in ${one.stocks} stocks, mostly ${(one.largest as Record<string, unknown>[]).map((held) => `${held.code} ${oneLine(String(held.name))} ${money(held.net_cny)}`).join(", ")}`,
        ),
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
    case "limit_pools": {
      const ths = data.source === "THS";
      const promotions = rows("promotions").filter((one) => one.percent !== null);
      return [
        `China's market on ${data.date} (${ths ? "THS" : "Eastmoney"})${data.during_session ? " (session in progress)" : ""}: ${data.limit_up} limit-up, ${data.limit_down} limit-down, ${data.broken_limit_up} broke their limit-up; sealed ${data.sealed_percent ?? "?"}%; longest streak ${data.highest_streak ?? "?"} sessions`,
        ths
          ? `limit-ups by theme (THS's reasons): ${rows("top_themes")
              .map((one) => `${oneLine(String(one.name))} ${one.count}`)
              .join(", ")}`
          : `limit-ups by industry: ${rows("top_industries")
              .map((one) => `${one.name} ${one.count}`)
              .join(", ")}`,
        ...(promotions.length
          ? [
              `promoted (晋级率): ${promotions.map((one) => `${one.step} ${one.percent}% (${one.stocks ?? "?"} now)`).join(", ")}`,
            ]
          : []),
        ...rows("limit_ups").map(
          (one) =>
            `up ${one.code} ${oneLine(String(one.name))}: streak ${one.streak ?? "?"}, sealed with ${money(one.seal_cny)}, first sealed ${one.first_sealed ?? "?"}, broke ${one.broke_times ?? 0} times (${oneLine(String((ths ? one.reason : one.industry) ?? "?"))})`,
        ),
        ...rows("limit_downs").map((one) =>
          ths
            ? `down ${one.code} ${oneLine(String(one.name))}: first hit ${one.first_limited ?? "?"}, last ${one.last_limited ?? "?"}, turnover ${one.turnover_percent ?? "?"}%`
            : `down ${one.code} ${oneLine(String(one.name))}: ${one.streak ?? "?"} sessions (${one.industry ?? "?"})`,
        ),
      ];
    }
    case "moves": {
      const moves = rows("moves");
      return [
        `${answer.symbol}: ${data.moves_count} abnormal moves explained (THS's 异动解读) from ${data.from} to ${data.to}${moves.length < Number(data.moves_count) ? `, the latest ${moves.length} shown` : ""}`,
        ...moves.map(
          (one) =>
            `${one.date ?? "?"} ${one.move ?? "move"}${(one.keywords as string[]).length ? ` [${(one.keywords as string[]).map(oneLine).join("; ")}]` : ""}: ${oneLine(String(one.explanation))}`,
        ),
      ];
    }
    default: {
      const board = (one: Record<string, unknown>) =>
        `${oneLine(String(one.name))} ${one.change_percent}% (${[
          ...(one.net_inflow_cny !== undefined
            ? [
                `net ${money(one.net_inflow_cny)}`,
                `${one.companies ?? "?"} stocks`,
                `led by ${oneLine(String(one.leader ?? "?"))} ${one.leader_change_percent ?? "?"}%`,
              ]
            : ["net not given"]),
          ...(one.turnover_cny !== undefined ? [`turnover ${money(one.turnover_cny)}`] : []),
        ].join(", ")})`;
      return [
        `China's concept boards (THS) on ${data.as_of}: ${data.rising} of ${data.boards_count} rising${data.boards_missing ? `; at least ${data.boards_missing} boards missing from the page, perhaps the strongest or weakest` : ""}`,
        "strongest:",
        ...rows("strongest").map((one) => `  ${board(one)}`),
        "weakest:",
        ...rows("weakest").map((one) => `  ${board(one)}`),
      ];
    }
  }
}
