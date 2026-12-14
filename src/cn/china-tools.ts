// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * The China fork's own data tools, for A-share data upstream's tools have no place for. Each groups
 * several kinds of data behind a `view`, so the model reads one description, not one per kind, and each
 * goes to the specialist that uses it (src/cn/agents.ts): cn_fundamentals to the equity agent, cn_events
 * to the risk agent, cn_flows (src/cn/flows-tool.ts) to the quant and macro agents, economic_calendar
 * (src/cn/calendar-tool.ts) to the macro agent. They read akshare's China extras directly (no other source has this data); without
 * akshare running they say China market data is off.
 */
import { z } from "zod";
import { AH_NOTES } from "../data/akshare/ah-shares.js";
import type { ChinaExtras } from "../data/akshare/provider.js";
import type { Capability } from "../data/capabilities.js";
import { referenceTo } from "../tools/references.js";
import { defineTool, type Tool } from "../tools/tool.js";
import { amount, isoDate, oneLine, provenanceOf, roomIn, shownOf, symbol } from "../tools/tool-text.js";
import { calendarTool } from "./calendar-tool.js";
import { flowsTool } from "./flows-tool.js";
import { globalQuotesTool } from "./global-quotes-tool.js";
import { ANSWER, type Answer, aShare, etfOf, needed } from "./tool-parts.js";
import { webSearchTool } from "./web-search-tool.js";

/** The China tools' names, which agents may name. */
export const CHINA_TOOL_NAMES = [
  "cn_fundamentals",
  "cn_events",
  "cn_flows",
  "economic_calendar",
  "global_quotes",
  "web_search",
] as const;

/** The China tools, each with the capability it is counted under (both are served by akshare first). */
export function chinaTools(extras: ChinaExtras | undefined): [Capability, Tool][] {
  return [
    ["statements", fundamentalsTool(extras) as Tool],
    ["corporateActions", eventsTool(extras) as Tool],
    ["priceHistory", flowsTool(extras) as Tool],
    ["macroSeries", calendarTool(extras) as Tool],
    ["markets", globalQuotesTool(extras) as Tool],
    ["news", webSearchTool(extras) as Tool],
  ];
}

function fundamentalsTool(extras: ChinaExtras | undefined) {
  return defineTool({
    name: "cn_fundamentals",
    description:
      "An A-share's fundamentals that statements and profile do not give, one view per call. segments: revenue, " +
      "gross profit and margin by industry, product and region (主营构成) for a report period, beside a year earlier. " +
      "earnings_notices: the company's earnings previews (业绩预告) and flash reports (业绩快报) for the periods " +
      "around now, before their reports. valuation: P/E (TTM and static), P/B and P/S against their own history " +
      "(percentiles over 3 and 5 years) and the industry's static P/E. industry: its Shenwan industry (申万行业, " +
      "levels 1 to 3), earlier classifications, and the other stocks of its level-3 industry (its peers, for comps). " +
      "etf (for an ETF, 场内基金: codes 51, 56, 58 in Shanghai, 159 in Shenzhen): the index it tracks, its benchmark, " +
      "size, manager and fees, and its shares outstanding (份额) with their change over a week, a month and a quarter " +
      "(Shanghai's; Shenzhen's today's only). An ETF's quote and daily bars are quote's and price_history's. " +
      "ah_premium (supply the A-share symbol): cninfo's corresponding H share, both latest unadjusted prices, " +
      "HKD/CNY and the A-share premium after converting the H price to CNY, with each source time; today only.",
    kind: "data",
    parallelSafe: true,
    input: z.object({
      symbol,
      view: z.enum(["segments", "earnings_notices", "valuation", "industry", "etf", "ah_premium"]),
      period: isoDate
        .optional()
        .describe("segments: the report period's end, such as 2026-06-30 (the latest announced by default)"),
    }),
    output: ANSWER,
    async run({ symbol: given, view, period }, { signal }) {
      if (view === "etf") {
        const fund = etfOf(given);
        const data = await needed(extras).etfs.facts(fund, signal);
        return {
          payload: { symbol: fund.key, view, data: data as unknown as Record<string, unknown> },
          provenance: provenanceOf(
            { source: "akshare", after: [], notes: FUNDAMENTALS_NOTES.etf ?? [] },
            { subject: fund.key },
          ),
          summary: `ETF facts of ${fund.key}`,
        };
      }
      const key = aShare(given);
      const source = needed(extras).fundamentals;
      const data =
        view === "ah_premium"
          ? await needed(extras).ah.premium(key, { signal })
          : view === "segments"
            ? await source.segments(key, period ? { period } : {}, { signal })
            : view === "earnings_notices"
              ? await source.earningsNotices(key, { signal })
              : view === "industry"
                ? await needed(extras).industries.peers(key, { signal })
                : await source.valuation(key, { signal });
      return {
        payload: { symbol: key, view, data: data as Record<string, unknown> },
        provenance: provenanceOf(
          { source: "akshare", after: [], notes: FUNDAMENTALS_NOTES[view] ?? [] },
          { subject: key },
        ),
        summary: `${view.replaceAll("_", " ")} of ${key}`,
      };
    },
    render(answer, { id, room }) {
      const lines = fundamentalsLines(answer);
      return [
        lines[0] as string,
        ...shownOf(
          lines.slice(1),
          roomIn(room, [lines[0] as string]),
          id ? referenceTo(id, "data") : undefined,
        ),
      ];
    },
  });
}

const FUNDAMENTALS_NOTES: Readonly<Record<string, string[]>> = {
  ah_premium: AH_NOTES,
  segments: [
    "Segments as the company reports them (Eastmoney's 主营构成), twice a year: half-year and annual reports. Shares and margins are fractions of the period's segment revenue; segments are named as filed.",
  ],
  earnings_notices: [
    "Earnings previews (业绩预告) give a range; forecast_cny is its midpoint as Eastmoney computes it. A flash report (业绩快报) is unaudited; the periodic report that follows may differ.",
  ],
  industry: [
    "Shenwan's industry classification (申万行业分类, 2021 standard: 31 level-1, 134 level-2, 346 level-3 industries), from Shenwan Hongyuan's tables: the one in force on the as-of day. Peers are the other stocks of the same level-3 industry, by code; an old-standard code (before 2021) has no name.",
  ],
  etf: [
    "An ETF's facts from Eastmoney's fund overview (sizes as of the date it gives); shares outstanding (份额) from the exchange's own table: Shanghai's by day, so their change shows creations and redemptions (money flowing in or out); Shenzhen's is today's only.",
  ],
  valuation: [
    "Eastmoney's daily valuation since 2018. A percentile is the share of days in the span at or below today's value. The industry's P/E is cninfo's static P/E for the industry cninfo's profile names the company under.",
  ],
};

function fundamentalsLines(answer: Answer): string[] {
  const data = answer.data as Record<string, unknown>;
  if (answer.view === "ah_premium") {
    const a = data.a as Record<string, unknown>;
    const h = data.h as Record<string, unknown>;
    const fx = data.fx as Record<string, unknown>;
    return [
      `${oneLine(String(data.name))}: A/H comparison on ${data.date}; A-share premium ${data.a_premium_percent}%`,
      `A: ${a.key}, ${a.price} CNY (${a.time})`,
      `H: ${h.key}, ${h.price} HKD = ${h.price_cny} CNY (${h.time})`,
      `FX: 1 HKD = ${fx.cny_per_hkd} CNY (${fx.time})`,
    ];
  }
  if (answer.view === "segments") {
    const classes = (data.classifications ?? {}) as Record<string, Record<string, number | string | null>[]>;
    return [
      `${answer.symbol}: revenue by segment (主营构成) for the period ending ${data.period}, from the report announced ${data.announced ?? "?"}; periods: ${(data.periods as string[] | undefined)?.join(", ") ?? "?"}`,
      ...Object.entries(classes).flatMap(([kind, segments]) => [
        `${kind}:`,
        ...segments.map((one) => {
          const revenue = one.revenue_cny as number | null;
          const before = one.revenue_a_year_earlier_cny as number | null;
          const growth =
            revenue !== null && before !== null && before !== 0
              ? `, ${Number((((revenue - before) / Math.abs(before)) * 100).toFixed(1))}% on a year earlier (${amount(before)})`
              : "";
          const margin =
            one.gross_margin === null
              ? ""
              : `, gross margin ${Number(((one.gross_margin as number) * 100).toFixed(1))}%`;
          const share =
            one.revenue_share === null
              ? ""
              : ` (${Number(((one.revenue_share as number) * 100).toFixed(1))}% of revenue)`;
          return `  ${oneLine(String(one.name))}: revenue ${amount(revenue)} CNY${share}${margin}${growth}`;
        }),
      ]),
    ];
  }
  if (answer.view === "earnings_notices") {
    const previews = (data.previews ?? []) as Record<string, unknown>[];
    const flashes = (data.flash_reports ?? []) as Record<string, unknown>[];
    return [
      `${answer.symbol}: earnings previews and flash reports for the periods ending ${(data.periods as string[]).join(", ")}${previews.length || flashes.length ? "" : ": none announced"}`,
      // A preview's reason is given once per period, though it covers each measure.
      ...previews.map((one, at) => {
        const said = previews
          .slice(0, at)
          .some((earlier) => earlier.period_end === one.period_end && earlier.reason === one.reason);
        return `preview for ${one.period_end}, announced ${one.announced}: ${one.kind ?? ""} ${oneLine(String(one.measure))}: ${oneLine(String(one.statement))}${one.reason && !said ? ` Reason given: ${oneLine(String(one.reason))}` : ""}`;
      }),
      ...flashes.map(
        (one) =>
          `flash report for ${one.period_end}, announced ${one.announced}: revenue ${amount(one.revenue_cny as number | null)} CNY (${one.revenue_growth_percent ?? "?"}% on a year earlier), net profit ${amount(one.net_profit_cny as number | null)} CNY (${one.net_profit_growth_percent ?? "?"}%), EPS ${one.eps ?? "?"}, ROE ${one.roe_percent ?? "?"}%`,
      ),
    ];
  }
  if (answer.view === "etf") {
    const shares = (data.shares ?? {}) as Record<string, unknown>;
    const changes = (shares.changes ?? []) as Record<string, unknown>[];
    return [
      `${answer.symbol} ${data.name ?? ""}: ETF tracking ${data.tracks ?? "?"} (${data.type ?? "?"}), as of ${data.as_of}`.replace(
        "  ",
        " ",
      ),
      ...(data.overview ? [String(data.overview)] : []),
      `full name ${data.full_name ?? "?"}; manager ${data.manager ?? "?"} (fund managers ${data.fund_managers ?? "?"}), custodian ${data.custodian ?? "?"}`,
      `benchmark ${data.benchmark ?? "?"}; founded ${data.founded ?? "?"}; net assets ${data.net_assets ?? "?"}; shares ${data.shares_reported ?? "?"}`,
      `fees: management ${data.management_fee ?? "?"}, custody ${data.custody_fee ?? "?"}; distributions ${data.distributions ?? "none stated"}`,
      `shares outstanding (${shares.exchange}${shares.date ? `, ${shares.date}` : ""}): ${typeof shares.shares === "number" ? `${shares.shares} (${(shares.shares / 1e8).toFixed(2)}亿份)` : "not known"}${shares.note ? ` (${shares.note})` : ""}`,
      ...changes.map(
        (one) =>
          `  over ${one.days} days (from ${one.from ?? "?"}): ${one.change_percent === null ? "not known" : `${(one.change_percent as number) > 0 ? "+" : ""}${one.change_percent}%`}`,
      ),
    ];
  }
  if (answer.view === "industry") {
    const levels = (one: Record<string, unknown>) =>
      [one.level1, one.level2, one.level3].filter(Boolean).join(" > ") || "a code of the old standard";
    const own = data.industry as Record<string, unknown>;
    const peers = (data.level3_peers ?? []) as Record<string, unknown>[];
    const earlier = (data.earlier ?? []) as Record<string, unknown>[];
    return [
      `${answer.symbol}: Shenwan industry ${levels(own)} (code ${own.code}, since ${own.since}) on ${data.as_of}; stocks: level 1 ${data.level1_count}, level 2 ${data.level2_count}, level 3 ${data.level3_count}`,
      ...earlier.map((one) => `earlier, from ${one.since}: ${levels(one)} (code ${one.code})`),
      `level-3 peers (${peers.length}${peers.length < (data.level3_count as number) - 1 ? ` of ${(data.level3_count as number) - 1}` : ""}): ${peers.map((one) => `${one.code} ${one.name ?? ""}${one.listed_today === false ? " (no longer listed)" : ""}`.trim()).join(", ") || "none"}`,
    ];
  }
  const measures = (data.measures ?? {}) as Record<
    string,
    Record<string, Record<string, unknown> | number | null>
  >;
  const span = (name: string, one: Record<string, unknown> | number | null | undefined) => {
    if (!one || typeof one !== "object" || one.percentile === null) return `${name}: not available`;
    return `${name} percentile ${one.percentile}% (low ${one.low}, median ${one.median}, high ${one.high}${one.from ? `, since ${one.from}` : ""})`;
  };
  const industry = data.industry as Record<string, unknown> | string | null;
  return [
    `${answer.symbol}: valuation on ${data.date} against its own history`,
    ...Object.entries(measures).map(
      ([name, one]) =>
        `${name} ${one.latest ?? "no value"}: ${span("3 years", one.three_years)}; ${span("5 years", one.five_years)}; ${span("all", one.since_start)}`,
    ),
    industry && typeof industry === "object"
      ? `industry ${industry.name} (${industry.classification ?? "cninfo"}, ${industry.date}): static P/E weighted ${industry.pe_static_weighted}, median ${industry.pe_static_median}, over ${industry.companies_counted} of ${industry.companies} companies`
      : `industry: ${industry ?? "not known"}`,
  ];
}

function eventsTool(extras: ChinaExtras | undefined) {
  return defineTool({
    name: "cn_events",
    description:
      "An A-share's events that change who holds its shares and how many can be sold, one view per call. " +
      "unlocks: restricted shares becoming tradable (限售解禁), the scheduled ones ahead and the latest before, " +
      "each against the market value and the free float, and past ones' price move in the 20 sessions before " +
      "and after. insider_trades: directors', supervisors' and senior managers' own buying and selling " +
      "(董监高增减持, the exchange's register), with the past year's totals. pledges: major holders' shares " +
      "pledged as collateral (股权质押) and outstanding, against the total shares, with the source's estimate " +
      "of each pledge's liquidation price.",
    kind: "data",
    parallelSafe: true,
    input: z.object({
      symbol,
      view: z.enum(["unlocks", "insider_trades", "pledges"]).default("unlocks"),
    }),
    output: ANSWER,
    async run({ symbol: given, view }, { signal }) {
      const key = aShare(given);
      const source = needed(extras).events;
      const data =
        view === "insider_trades"
          ? await source.insiderTrades(key, { signal })
          : view === "pledges"
            ? await source.pledges(key, { signal })
            : await source.unlocks(key, { signal });
      return {
        payload: { symbol: key, view, data: data as unknown as Record<string, unknown> },
        provenance: provenanceOf(
          { source: "akshare", after: [], notes: EVENTS_NOTES[view] ?? [] },
          { subject: key },
        ),
        summary: `${view.replaceAll("_", " ")} of ${key}`,
      };
    },
    render(answer, { id, room }) {
      const lines = eventsLines(answer);
      const head = lines.slice(0, 1);
      return [
        ...head,
        ...shownOf(lines.slice(1), roomIn(room, head), id ? referenceTo(id, "data") : undefined),
      ];
    },
  });
}

const EVENTS_NOTES: Readonly<Record<string, string[]>> = {
  unlocks: [
    "Unlocks from Eastmoney (限售解禁). A scheduled unlock may be postponed by holders' commitments; tradable_shares is what becomes tradable, valued at the close before a past unlock and at a recent price for a scheduled one.",
  ],
  insider_trades: [
    "From the exchange's register of directors', supervisors' and senior managers' share changes (董监高持股变动): each person's own trades and, on SZSE, their relatives'. Major shareholders that are not officers are not in it; their plans are announcements (filings). A change by 二级市场买卖/竞价交易 is a market trade; others (股权激励, 送转) are not buying or selling.",
  ],
  pledges: [
    "Pledges from Eastmoney (股权质押): outstanding on the as-of day means announced and begun by then and not ended by then. pledged_percent_of_total sums the pledges' own shares of the total shares. The liquidation price (平仓线) is Eastmoney's estimate from the usual ratios, not the contract's; a price below it is a risk, not a forced sale.",
  ],
};

function eventsLines(answer: Answer): string[] {
  const data = answer.data as Record<string, unknown>;
  if (answer.view === "insider_trades") {
    const year = data.past_year as Record<string, number>;
    const latest = (data.latest ?? []) as Record<string, unknown>[];
    return [
      `${answer.symbol}: officers' own trades (董监高, ${data.exchange} register) as of ${data.as_of}`,
      `past year: ${year.trades} changes by ${year.people} people; bought ${amount(year.shares_bought)} shares (${amount(year.bought_cny)} CNY), sold ${amount(year.shares_sold)} shares (${amount(year.sold_cny)} CNY)`,
      latest.length ? "latest:" : "latest: none",
      ...latest.map(
        (one) =>
          `  ${one.date}: ${oneLine(String(one.person))}${one.role ? ` (${oneLine(String(one.role))}${one.relation && one.relation !== "本人" ? `, ${oneLine(String(one.relation))}` : ""})` : ""} ${(one.change_shares as number) >= 0 ? "+" : ""}${amount(one.change_shares as number | null)} shares${one.price !== null ? ` at ${one.price}` : ""}, ${one.reason ?? "reason not given"}${one.shares_after !== null ? `; holds ${amount(one.shares_after as number)} after` : ""}`,
      ),
    ];
  }
  if (answer.view === "pledges") {
    const holders = (data.holders ?? []) as Record<string, unknown>[];
    const largest = (data.largest ?? []) as Record<string, unknown>[];
    return [
      `${answer.symbol}: pledged shares outstanding as of ${data.as_of}: ${data.outstanding_count} pledges, ${data.pledged_percent_of_total}% of the total shares${data.latest_price !== undefined ? `; latest price ${data.latest_price}, ${data.below_estimated_liquidation} pledges below their estimated liquidation price` : ""}`,
      holders.length
        ? `by holder: ${holders.map((one) => `${oneLine(String(one.holder))} ${one.percent_of_total}%`).join("; ")}`
        : "by holder: none outstanding",
      ...largest.map(
        (one) =>
          `  ${oneLine(String(one.holder))}: ${amount(one.shares as number | null)} shares (${one.percent_of_holding ?? "?"}% of its stake, ${one.percent_of_total ?? "?"}% of the total) to ${oneLine(String(one.pledgee ?? "?"))}, from ${one.start ?? "?"} (announced ${one.announced})${one.end ? ` to ${one.end}` : ""}; close then ${one.close_at_pledge ?? "?"}, estimated liquidation ${one.estimated_liquidation_price ?? "?"}`,
      ),
      `${data.released_or_ended} earlier pledges released or not yet announced by then`,
    ];
  }
  const unlocks = data as {
    as_of: string;
    upcoming: Record<string, unknown>[];
    recent: Record<string, unknown>[];
  };
  const line = (one: Record<string, unknown>) =>
    `${one.date}: ${amount(one.tradable_shares as number | null)} shares (${one.kind ?? "type not given"}, ${one.holders ?? "?"} holders), ${one.percent_of_market_cap ?? "?"}% of market value, ${one.percent_of_float ?? "?"}% of the free float${one.value_cny !== null ? `, worth ${amount(one.value_cny as number)} CNY` : ""}${one.change_20_sessions_before_percent !== null && one.change_20_sessions_before_percent !== undefined ? `; price ${one.change_20_sessions_before_percent}% in the 20 sessions before` : ""}${one.change_20_sessions_after_percent !== null && one.change_20_sessions_after_percent !== undefined ? `, ${one.change_20_sessions_after_percent}% in the 20 after` : ""}`;
  return [
    `${answer.symbol}: restricted share unlocks as of ${unlocks.as_of}`,
    unlocks.upcoming.length ? "scheduled:" : "scheduled: none",
    ...unlocks.upcoming.map((one) => `  ${line(one)}`),
    unlocks.recent.length ? "latest before:" : "latest before: none",
    ...unlocks.recent.map((one) => `  ${line(one)}`),
  ];
}
