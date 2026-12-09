// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * A-share fundamentals upstream's tools have no place for (the cn_fundamentals tool), through akshare:
 *
 * - segments: revenue, cost, gross profit and margin by industry, product and region (主营构成, Eastmoney),
 *   for a report period, beside the same period a year earlier. Reports give it twice a year (half-year
 *   and annual); a period is served once its report was announced by the as-of day.
 * - earnings_notices: earnings previews (业绩预告) and flash reports (业绩快报), Eastmoney's, for the
 *   periods around the as-of day, each announced by then: what a company said of a period before its
 *   report.
 * - valuation: P/E (TTM and static), P/B and P/S today against their own history (percentiles over three
 *   and five years and since 2018, Eastmoney's daily table), and the industry's static P/E (cninfo, by the
 *   industry classification cninfo's profile names the company under).
 */
import { marketDay } from "../../contracts/market.js";
import { DataError } from "../errors.js";
import { type AkshareBridge, records } from "./bridge.js";
import type { Reports } from "./holders.js";
import { listingOf, SOURCE, xueqiuSymbol } from "./listing.js";
import { numberOf } from "./prices.js";
import type { profiles, Valuation } from "./profiles.js";
import { shared } from "./shared.js";

const KEEP_MS = 30 * 60_000;

/** Segments shown per classification. */
const SEGMENTS_SHOWN = 12;

export type Segment = {
  name: string;
  revenue_cny: number | null;
  revenue_share: number | null;
  cost_cny: number | null;
  gross_profit_cny: number | null;
  gross_margin: number | null;
  revenue_a_year_earlier_cny: number | null;
};

export function fundamentals(
  bridge: AkshareBridge,
  company: ReturnType<typeof profiles>,
  reports: Reports,
  now: () => Date,
) {
  const tables = shared<Record<string, unknown>[]>(KEEP_MS, () => now().getTime());
  const table = (
    fn: Parameters<AkshareBridge["call"]>[0],
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ) =>
    tables(`${fn}/${JSON.stringify(args)}`, async () => records(await bridge.call(fn, args, signal)), signal);

  return {
    async segments(symbol: string, query: { period?: string }, call?: { signal?: AbortSignal }) {
      const listing = listingOf(symbol);
      const today = marketDay(now());
      const [rows, filed] = await Promise.all([
        table("stock_zygc_em", { symbol: xueqiuSymbol(listing) }, call?.signal),
        reports(symbol, call?.signal),
      ]);
      const announced = new Map(filed.map((report) => [report.period_end, report.announced]));
      const periods = [
        ...new Set(rows.map((row) => dayOf(row.报告日期)).filter((day): day is string => !!day)),
      ]
        .filter((end) => {
          const on = announced.get(end);
          return on !== undefined && on !== null && on <= today;
        })
        .sort()
        .reverse();
      const period = query.period ?? periods[0];
      if (!period || !periods.includes(period)) {
        throw new DataError(
          query.period ? "invalid" : "no_data",
          query.period
            ? `no segments of ${listing.key} for ${query.period} announced by ${today}; periods: ${periods.slice(0, 8).join(", ")}`
            : `Eastmoney has no segments of ${listing.key} announced by ${today}`,
          { source: SOURCE, retry: query.period ? "change_request" : "later" },
        );
      }
      const yearEarlier = `${Number(period.slice(0, 4)) - 1}${period.slice(4)}`;
      const earlier = new Map(
        rows
          .filter((row) => dayOf(row.报告日期) === yearEarlier)
          .map((row) => [`${row.分类类型}/${row.主营构成}`, numberOf(row.主营收入)]),
      );
      const byKind = new Map<string, Segment[]>();
      for (const row of rows.filter((one) => dayOf(one.报告日期) === period)) {
        const kind = String(row.分类类型 ?? "").trim() || "其他";
        const list = byKind.get(kind) ?? [];
        list.push({
          name: String(row.主营构成 ?? "").trim(),
          revenue_cny: whole(numberOf(row.主营收入)),
          revenue_share: fraction(numberOf(row.收入比例)),
          cost_cny: whole(numberOf(row.主营成本)),
          gross_profit_cny: whole(numberOf(row.主营利润)),
          gross_margin: fraction(numberOf(row.毛利率)),
          revenue_a_year_earlier_cny: whole(earlier.get(`${kind}/${row.主营构成}`) ?? null),
        });
        byKind.set(kind, list);
      }
      return {
        period,
        announced: announced.get(period) ?? null,
        periods: periods.slice(0, 8),
        classifications: Object.fromEntries(
          [...byKind].map(([kind, list]) => [
            kind,
            [...list].sort((a, b) => (b.revenue_cny ?? 0) - (a.revenue_cny ?? 0)).slice(0, SEGMENTS_SHOWN),
          ]),
        ),
      };
    },

    async earningsNotices(symbol: string, call?: { signal?: AbortSignal }) {
      const listing = listingOf(symbol);
      const today = marketDay(now());
      const periods = noticePeriods(today);
      const read = async (fn: "stock_yjyg_em" | "stock_yjkb_em", period: string) => {
        try {
          const rows = await table(fn, { date: period.replaceAll("-", "") }, call?.signal);
          return rows.filter(
            (row) => String(row.股票代码) === listing.code && (dayOf(row.公告日期) ?? "") <= today,
          );
        } catch (error) {
          // A period nobody has announced for yet answers with an error.
          if (call?.signal?.aborted) throw error;
          return [];
        }
      };
      const previews = (await Promise.all(periods.map((period) => read("stock_yjyg_em", period)))).flatMap(
        (rows, at) =>
          rows.map((row) => ({
            period_end: periods[at] as string,
            announced: dayOf(row.公告日期),
            measure: String(row.预测指标 ?? ""),
            kind: String(row.预告类型 ?? "") || null,
            statement: String(row.业绩变动 ?? ""),
            forecast_cny: whole(numberOf(row.预测数值)),
            change_percent: numberOf(row.业绩变动幅度),
            a_year_earlier_cny: whole(numberOf(row.上年同期值)),
            reason: String(row.业绩变动原因 ?? "").trim() || null,
          })),
      );
      const flashes = (await Promise.all(periods.map((period) => read("stock_yjkb_em", period)))).flatMap(
        (rows, at) =>
          rows.map((row) => ({
            period_end: periods[at] as string,
            announced: dayOf(row.公告日期),
            revenue_cny: whole(numberOf(row["营业收入-营业收入"])),
            revenue_growth_percent: numberOf(row["营业收入-同比增长"]),
            net_profit_cny: whole(numberOf(row["净利润-净利润"])),
            net_profit_growth_percent: numberOf(row["净利润-同比增长"]),
            eps: numberOf(row.每股收益),
            roe_percent: numberOf(row.净资产收益率),
          })),
      );
      return { periods, previews, flash_reports: flashes };
    },

    async valuation(symbol: string, call?: { signal?: AbortSignal }) {
      const listing = listingOf(symbol);
      const today = marketDay(now());
      const [history, profile] = await Promise.all([
        company.valuationsOf(listing, call?.signal),
        company.profile(symbol, call),
      ]);
      const known = history.filter((day) => day.date <= today);
      const latest = known.at(-1);
      if (!latest) {
        throw new DataError("no_data", `Eastmoney has no valuation of ${listing.key} by ${today}`, {
          source: SOURCE,
        });
      }
      const since = (years: number) => `${Number(latest.date.slice(0, 4)) - years}${latest.date.slice(4)}`;
      const measures: [string, keyof Valuation][] = [
        ["pe_ttm", "pe_ttm"],
        ["pe_static", "pe_static"],
        ["pb", "pb"],
        ["ps", "ps"],
      ];
      const ranks = Object.fromEntries(
        measures.map(([name, field]) => [
          name,
          {
            latest: latest[field] as number | null,
            three_years: standing(
              known.filter((day) => day.date > since(3)),
              field,
              latest,
            ),
            five_years: standing(
              known.filter((day) => day.date > since(5)),
              field,
              latest,
            ),
            since_start: { ...standing(known, field, latest), from: known[0]?.date ?? null },
          },
        ]),
      );
      const industryName = String(profile.industry ?? "").replace(/（证监会行业分类）$/, "");
      const industry = industryName ? await industryPe(industryName, today, call?.signal) : undefined;
      return {
        date: latest.date,
        measures: ranks,
        industry: industry ?? (industryName ? `cninfo has no P/E for ${industryName} by ${today}` : null),
      };
    },
  };

  /** The industry's static P/E on the latest day cninfo has, up to a week back. */
  async function industryPe(name: string, today: string, signal?: AbortSignal) {
    for (let back = 0; back < 7; back++) {
      const day = addDays(today, -back);
      let rows: Record<string, unknown>[];
      try {
        rows = await table(
          "stock_industry_pe_ratio_cninfo",
          { symbol: "证监会行业分类", date: day.replaceAll("-", "") },
          signal,
        );
      } catch (error) {
        if (signal?.aborted) throw error;
        continue;
      }
      const row = rows.find((one) => String(one.行业名称 ?? "").trim() === name);
      if (!row) continue;
      return {
        name,
        date: dayOf(row.变动日期) ?? day,
        companies: numberOf(row.公司数量),
        companies_counted: numberOf(row.纳入计算公司数量),
        pe_static_weighted: numberOf(row["静态市盈率-加权平均"]),
        pe_static_median: numberOf(row["静态市盈率-中位数"]),
        classification: String(row.行业分类 ?? "") || null,
      };
    }
    return undefined;
  }
}

/** Where `latest` stands in `days` for one measure: its percentile, and the range. */
function standing(days: readonly Valuation[], field: keyof Valuation, latest: Valuation) {
  const values = days.map((day) => day[field]).filter((value): value is number => typeof value === "number");
  const now = latest[field];
  if (!values.length || typeof now !== "number")
    return { percentile: null, low: null, median: null, high: null };
  const sorted = [...values].sort((a, b) => a - b);
  const below = sorted.filter((value) => value < now).length;
  const equal = sorted.filter((value) => value === now).length;
  return {
    // The share of days at or below today's value, ties counted half.
    percentile: Math.round(((below + equal / 2) / sorted.length) * 1000) / 10,
    low: sorted[0] as number,
    median: sorted[Math.floor(sorted.length / 2)] as number,
    high: sorted.at(-1) as number,
    days: sorted.length,
  };
}

/** The periods earnings notices may be about around `day`: the two ended last, and the one running. */
export function noticePeriods(day: string): string[] {
  const year = Number(day.slice(0, 4));
  const ends = [-1, 0, 1].flatMap((offset) =>
    ["03-31", "06-30", "09-30", "12-31"].map((end) => `${year + offset}-${end}`),
  );
  const past = ends.filter((end) => end < day);
  const running = ends.find((end) => end >= day) as string;
  return [running, ...past.slice(-2).reverse()];
}

function dayOf(value: unknown): string | null {
  return /^\d{4}-\d{2}-\d{2}/.exec(String(value ?? ""))?.[0] ?? null;
}

function whole(value: number | null): number | null {
  return value === null ? null : Math.round(value);
}

function fraction(value: number | null): number | null {
  return value === null ? null : Math.round(value * 10_000) / 10_000;
}

function addDays(day: string, days: number): string {
  const at = new Date(`${day}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}
