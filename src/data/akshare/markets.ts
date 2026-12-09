// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * China's market at a glance through akshare: the views a question that names no market means China's
 * for (`CHINA_VIEWS`), and only those; the others (the VIX, commodities, crypto...) are another source's,
 * as is any view asked for with `market: "us"` (the markets overlay passes it with the call).
 *
 * - indices: the benchmarks, from Sina's index quotes.
 * - equity_summary: the benchmarks, the market's breadth (from Tencent's quotes of every A-share), and the
 *   strongest and weakest industries.
 * - sectors: THS's industries (同花顺行业) ranked by the day's change, with their breadth.
 * - gainers, losers, most_active: A-shares ranked by the day's change or turnover.
 * - yield_curve: ChinaBond's government bond curve (中债国债收益率曲线).
 * - sector_rotation: Shenwan's level-1 industries (申万一级行业) over 1, 5 and 20 sessions, with their
 *   valuation and share of turnover, from SW's daily index analysis (dated: published after the close).
 * - macro: China's latest indicators, from the macro series.
 *
 * The quotes are the sites' latest: during a session they move, and on a day without one they are the last
 * session's. `fetched_at` says when they were read (Beijing time). A run as of a past day cannot see them
 * (they are today's); the curve and the macro view, which are dated, it can.
 */
import { marketDay } from "../../contracts/market.js";
import type { MarketView, MarketViewName } from "../capabilities.js";
import { DataError } from "../errors.js";
import { type AkshareBridge, records } from "./bridge.js";
import { INDICES, listingOf, SOURCE } from "./listing.js";
import type { macro } from "./macro.js";
import { numberOf } from "./prices.js";
import { shared } from "./shared.js";

/** The views that are China's when no market is named. */
export const CHINA_VIEWS: ReadonlySet<MarketViewName> = new Set<MarketViewName>([
  "equity_summary",
  "indices",
  "sectors",
  "gainers",
  "losers",
  "most_active",
  "yield_curve",
  "sector_rotation",
  "macro",
]);

/** The views whose data is dated, which a run as of a past day can see as it was. */
const DATED: ReadonlySet<MarketViewName> = new Set<MarketViewName>([
  "yield_curve",
  "sector_rotation",
  "macro",
]);

/** The indicators the macro view shows, by series key. */
const MACRO_VIEW = [
  "cpi_yoy",
  "ppi_yoy",
  "pmi_manufacturing",
  "pmi_non_manufacturing",
  "m2_yoy",
  "retail_sales_yoy",
  "gdp_ytd_yoy",
  "lpr_1y",
  "lpr_5y",
  "cgb_10y",
  "usdcny",
];

/** Rows a ranking shows. */
const RANKED = 20;

/** Quotes are kept this long: a question's agents read the same market. */
const QUOTES_MS = 60_000;
const CURVE_MS = 30 * 60_000;

type Row = Record<string, unknown>;

export function markets(
  bridge: AkshareBridge,
  series: ReturnType<typeof macro>,
  now: () => Date,
  realNow: () => number = Date.now,
) {
  const quotes = shared<Row[]>(QUOTES_MS, () => now().getTime());
  const curves = shared<Row[]>(CURVE_MS, () => now().getTime());
  const table = (fn: Parameters<AkshareBridge["call"]>[0], args: Row, signal?: AbortSignal) =>
    quotes(`${fn}/${JSON.stringify(args)}`, async () => records(await bridge.call(fn, args, signal)), signal);

  const indices = async (signal?: AbortSignal) => {
    const byCode = new Map(
      (await table("index_zh_spot_sina", {}, signal)).map((row) => [String(row.代码), row]),
    );
    return Object.entries(INDICES).flatMap(([name, index]) => {
      const row = byCode.get(`${index.exchange}${index.code}`);
      if (!row) return [];
      return [
        {
          instrument: `series:cn.equity_index.${name}`,
          name: index.name,
          price: numberOf(row.最新价),
          change: { absolute: numberOf(row.涨跌额), percent: numberOf(row.涨跌幅) },
          previous_close: numberOf(row.昨收),
          high: numberOf(row.最高),
          low: numberOf(row.最低),
          amount_cny: numberOf(row.成交额),
        },
      ];
    });
  };

  /** Every A-share's quote, Tencent's, without Beijing listings and suspended stocks. */
  const stocks = async (signal?: AbortSignal) =>
    (await table("stock_zh_a_spot_tx", {}, signal)).flatMap((row) => {
      if (!String(row.stock_type ?? "").startsWith("GP-A") || String(row.state ?? "").trim()) return [];
      const code = String(row.code ?? "").slice(-6);
      let instrument: string;
      try {
        instrument = listingOf(code).key;
      } catch {
        return [];
      }
      return [
        {
          instrument,
          name: String(row.name ?? ""),
          price: numberOf(row.zxj),
          change_percent: numberOf(row.zdf),
          // Tencent states turnover in CNY 10,000 and market value in CNY 100 million.
          amount_cny: scaled(numberOf(row.turnover), 10_000),
          turnover_rate_percent: numberOf(row.hsl),
          market_cap_cny: scaled(numberOf(row.zsz), 100_000_000),
          board: String(row.stock_type).endsWith("CYB")
            ? "ChiNext"
            : String(row.stock_type).endsWith("KCB")
              ? "STAR"
              : "main",
        },
      ];
    });

  const industries = async (signal?: AbortSignal) =>
    (await table("stock_board_industry_summary_ths", {}, signal))
      .map((row) => ({
        industry: String(row.板块 ?? ""),
        change_percent: numberOf(row.涨跌幅),
        advancing: numberOf(row.上涨家数),
        declining: numberOf(row.下跌家数),
        // THS states amounts in CNY 100 million; its net inflow is its own estimate from trade sizes.
        amount_cny: scaled(numberOf(row.总成交额), 100_000_000),
        net_inflow_cny_estimated_by_source: scaled(numberOf(row.净流入), 100_000_000),
        leader: String(row.领涨股 ?? "") || null,
        leader_change_percent: numberOf(row["领涨股-涨跌幅"]),
      }))
      .sort((a, b) => (b.change_percent ?? -Infinity) - (a.change_percent ?? -Infinity));

  const fetched = () => beijingTime(now());

  return {
    async view(view: MarketViewName, call?: { signal?: AbortSignal; market?: string }): Promise<MarketView> {
      if (call?.market === "us" || !CHINA_VIEWS.has(view)) {
        throw new DataError("unsupported", `akshare serves China's market views only, not ${view}`, {
          source: SOURCE,
        });
      }
      const signal = call?.signal;
      const today = marketDay(now());
      if (!DATED.has(view) && marketDay(new Date(realNow())) !== today) {
        throw new DataError(
          "unsupported",
          `China's ${view} view is today's quotes; a run as of ${today} cannot see them`,
          {
            source: SOURCE,
          },
        );
      }
      const base = { missing: [], coverage: null, through: today, stale: null, more: false };

      if (view === "indices") {
        return { ...base, rows: await indices(signal), summary: { fetched_at: fetched() } };
      }

      if (view === "equity_summary") {
        const [rows, all, ranked] = await Promise.all([indices(signal), stocks(signal), industries(signal)]);
        const change = (one: { change_percent: number | null }) => one.change_percent ?? 0;
        return {
          ...base,
          rows,
          summary: {
            fetched_at: fetched(),
            breadth: {
              advancing: all.filter((one) => change(one) > 0).length,
              declining: all.filter((one) => change(one) < 0).length,
              unchanged: all.filter((one) => change(one) === 0).length,
              at_limit_up: all.filter((one) => atLimit(one, 1)).length,
              at_limit_down: all.filter((one) => atLimit(one, -1)).length,
              amount_cny: Math.round(all.reduce((sum, one) => sum + (one.amount_cny ?? 0), 0)),
            },
            strongest_industries: ranked.slice(0, 5).map(industryLine),
            weakest_industries: ranked.slice(-5).reverse().map(industryLine),
          },
        };
      }

      if (view === "sectors") {
        const ranked = await industries(signal);
        return {
          ...base,
          rows: ranked,
          summary: { fetched_at: fetched(), classification: "THS industries (同花顺行业)" },
        };
      }

      if (view === "gainers" || view === "losers" || view === "most_active") {
        const all = await stocks(signal);
        const ranked = [...all].sort((a, b) =>
          view === "most_active"
            ? (b.amount_cny ?? 0) - (a.amount_cny ?? 0)
            : view === "gainers"
              ? (b.change_percent ?? -Infinity) - (a.change_percent ?? -Infinity)
              : (a.change_percent ?? Infinity) - (b.change_percent ?? Infinity),
        );
        return {
          ...base,
          rows: ranked.slice(0, RANKED),
          summary: {
            fetched_at: fetched(),
            ranked_by: view === "most_active" ? "turnover (CNY)" : "the day's change",
            of: all.length,
          },
          more: ranked.length > RANKED,
        };
      }

      if (view === "yield_curve") {
        const end = today.replaceAll("-", "");
        const start = daysBefore(today, 14).replaceAll("-", "");
        const rows = (
          await curves(
            `bond_china_yield/${end}`,
            async () =>
              records(await bridge.call("bond_china_yield", { start_date: start, end_date: end }, signal)),
            signal,
          )
        ).filter((row) => row.曲线名称 === "中债国债收益率曲线");
        const days = [...new Set(rows.map((row) => String(row.日期).slice(0, 10)))].sort();
        const latest = rows.find((row) => String(row.日期).startsWith(days.at(-1) ?? "-"));
        const weekAgo = rows.find((row) => String(row.日期).startsWith(days.at(-6) ?? "-"));
        if (!latest)
          throw new DataError("no_data", "ChinaBond's curve has no recent day", { source: SOURCE });
        return {
          ...base,
          through: String(latest.日期).slice(0, 10),
          rows: TENORS.map(([column, maturity]) => ({
            maturity,
            unit: { kind: "percent" },
            latest: { value: numberOf(latest[column]) },
            ...(weekAgo
              ? {
                  five_sessions_earlier: {
                    date: String(weekAgo.日期).slice(0, 10),
                    value: numberOf(weekAgo[column]),
                  },
                }
              : {}),
          })),
          summary: { curve: "ChinaBond government bond yield curve (中债国债收益率曲线)" },
        };
      }

      if (view === "sector_rotation") {
        const end = today.replaceAll("-", "");
        const rows = await curves(
          `index_analysis_daily_sw/${end}`,
          async () =>
            records(
              await bridge.call(
                "index_analysis_daily_sw",
                { symbol: "一级行业", start_date: daysBefore(today, 40).replaceAll("-", ""), end_date: end },
                signal,
              ),
            ),
          signal,
        );
        const dayOf = (row: Row) => String(row.发布日期 ?? "").slice(0, 10);
        const days = [...new Set(rows.map(dayOf))].filter((day) => day <= today).sort();
        const latest = days.at(-1);
        if (!latest) {
          throw new DataError("no_data", `Shenwan has no industry analysis by ${today}`, { source: SOURCE });
        }
        const close = (code: unknown, day: string | undefined) =>
          day ? numberOf(rows.find((row) => row.指数代码 === code && dayOf(row) === day)?.收盘指数) : null;
        const change = (now: number | null, then: number | null) =>
          now !== null && then ? Math.round((now / then - 1) * 10_000) / 100 : null;
        const fiveBefore = days.at(-6);
        const twentyBefore = days.at(-21);
        const industries = rows
          .filter((row) => dayOf(row) === latest)
          .map((row) => {
            const last = numberOf(row.收盘指数);
            return {
              industry: String(row.指数名称 ?? ""),
              index: String(row.指数代码 ?? ""),
              close: last,
              change_1d_percent: numberOf(row.涨跌幅),
              change_5d_percent: change(last, close(row.指数代码, fiveBefore)),
              change_20d_percent: change(last, close(row.指数代码, twentyBefore)),
              pe: numberOf(row.市盈率),
              pb: numberOf(row.市净率),
              dividend_yield_percent: numberOf(row.股息率),
              turnover_share_percent: numberOf(row.成交额占比),
              turnover_rate_percent: numberOf(row.换手率),
            };
          })
          .sort((a, b) => (b.change_5d_percent ?? -999) - (a.change_5d_percent ?? -999));
        return {
          ...base,
          through: latest,
          rows: industries,
          summary: {
            classification: "Shenwan level-1 industries (申万一级行业)",
            ranked_by: "change over 5 sessions",
            five_sessions_from: fiveBefore ?? null,
            twenty_sessions_from: twentyBefore ?? null,
          },
        };
      }

      // macro: each indicator's latest period and the one before.
      const answers = await Promise.allSettled(
        MACRO_VIEW.map((name) =>
          series.observations(`cn.${name}`, { limit: 2 }, { ...(signal ? { signal } : {}) }),
        ),
      );
      const rows: Row[] = [];
      const missing: MarketView["missing"] = [];
      answers.forEach((answer, at) => {
        const key = `cn.${MACRO_VIEW[at]}`;
        if (answer.status === "rejected") {
          missing.push({ key, reason: String((answer.reason as Error)?.message ?? answer.reason) });
          return;
        }
        const [before, latest] =
          answer.value.observations.length > 1
            ? answer.value.observations
            : [undefined, answer.value.observations[0]];
        rows.push({
          series: key,
          name: answer.value.series.name,
          unit: answer.value.series.as_published?.unit ?? null,
          period: latest?.period.label ?? null,
          value: latest?.value ?? null,
          previous: before ? { period: before.period.label, value: before.value ?? null } : null,
          ...(answer.value.coverage?.missing?.length
            ? { stale: answer.value.coverage.missing[0]?.reason }
            : {}),
        });
      });
      return {
        ...base,
        rows,
        missing,
        summary: { series: "China's macro series (macro_series reads more of each)" },
      };
    },
  };
}

/** ChinaBond's tenors, by column. */
const TENORS: readonly [string, string][] = [
  ["3月", "3M"],
  ["6月", "6M"],
  ["1年", "1Y"],
  ["3年", "3Y"],
  ["5年", "5Y"],
  ["7年", "7Y"],
  ["10年", "10Y"],
  ["30年", "30Y"],
];

/** What a reader of China's market views must know (the markets overlay says it). */
export function marketNotes(view: string): string[] {
  const notes = DATED.has(view as MarketViewName)
    ? ["China's market (the default) through akshare."]
    : [
        "China's market (the default) through akshare: the sites' latest quotes, moving during a session; on a day without one, the last session's.",
      ];
  if (view === "sector_rotation") {
    notes.push(
      "Shenwan's (申万宏源研究) daily industry analysis, published after each close: through is its latest session by the as-of day. Changes over 5 and 20 sessions are of the industry index's close; P/E, P/B and dividend yield are Shenwan's for the industry as a whole.",
    );
  }
  if (view === "sectors" || view === "equity_summary") {
    notes.push(
      "An industry's net inflow is THS's own estimate from trade sizes, not exchange data: no conclusion rests on it alone.",
    );
  }
  if (view === "equity_summary") {
    notes.push(
      "Limit counts are by the day's change at the board's limit (10%, 20% for ChiNext and STAR); ST stocks' 5% limit is not told apart.",
    );
  }
  return notes;
}

function industryLine(one: { industry: string; change_percent: number | null }): string {
  return `${one.industry} ${one.change_percent ?? "?"}%`;
}

/** Whether a stock's change is at its board's limit, up (1) or down (-1). */
function atLimit(one: { change_percent: number | null; board: string }, side: 1 | -1): boolean {
  if (one.change_percent === null) return false;
  const limit = one.board === "main" ? 9.9 : 19.9;
  return side * one.change_percent >= limit;
}

function scaled(value: number | null, factor: number): number | null {
  return value === null ? null : Math.round(value * factor);
}

function beijingTime(at: Date): string {
  return `${new Date(at.getTime() + 8 * 3600_000).toISOString().slice(0, 16).replace("T", " ")} Beijing time`;
}

function daysBefore(day: string, days: number): string {
  const at = new Date(`${day}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() - days);
  return at.toISOString().slice(0, 10);
}
