// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * What analysts expect of an A-share, and its calendar, through akshare (the estimates tool's two parts).
 *
 * - analyst: THS's consensus (同花顺一致预期) of EPS and net profit for the coming fiscal years (each
 *   year's count of institutions, low, mean and high, and the industry's mean), and the latest forecasts
 *   by institution. The consensus is today's: a run as of a past day sees only the institutions'
 *   forecasts dated by then.
 * - calendar: the next periodic report's scheduled date (预约披露, cninfo) and the latest dividend plan.
 *
 * A-share analysts publish no price targets or rating distribution here; the parts say what they hold.
 */
import { marketDay } from "../../contracts/market.js";
import { DataError } from "../errors.js";
import type { corporateActions } from "./actions.js";
import { type AkshareBridge, records } from "./bridge.js";
import { listingOf, SOURCE } from "./listing.js";
import { numberOf } from "./prices.js";
import { shared } from "./shared.js";

const KEEP_MS = 30 * 60_000;

/** Institutions' forecasts shown, newest first. */
const FORECASTS_SHOWN = 10;

/** How cninfo's schedule names a period, by its end. */
const CNINFO_PERIOD: Readonly<Record<string, string>> = {
  "03-31": "一季",
  "06-30": "半年报",
  "09-30": "三季",
  "12-31": "年报",
};

/** The report a period end is. */
const REPORTS: Readonly<Record<string, string>> = {
  "03-31": "一季报 (first quarter)",
  "06-30": "半年报 (first half)",
  "09-30": "三季报 (first three quarters)",
  "12-31": "年报 (annual)",
};

export function estimates(
  bridge: AkshareBridge,
  actions: ReturnType<typeof corporateActions>,
  now: () => Date,
  realNow: () => number = Date.now,
) {
  const tables = shared<Record<string, unknown>[]>(KEEP_MS, () => now().getTime());
  const table = (
    fn: Parameters<AkshareBridge["call"]>[0],
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ) =>
    tables(`${fn}/${JSON.stringify(args)}`, async () => records(await bridge.call(fn, args, signal)), signal);

  return {
    async analyst(symbol: string, call?: { signal?: AbortSignal }): Promise<Record<string, unknown>> {
      const listing = listingOf(symbol);
      const today = marketDay(now());
      const live = marketDay(new Date(realNow())) === today;
      const forecast = (indicator: string) =>
        table("stock_profit_forecast_ths", { symbol: listing.code, indicator }, call?.signal);
      const [eps, profit, institutions] = await Promise.all([
        live ? forecast("预测年报每股收益") : Promise.resolve([]),
        live ? forecast("预测年报净利润") : Promise.resolve([]),
        forecast("业绩预测详表-机构"),
      ]);
      const consensus = (rows: Record<string, unknown>[], scale: number) =>
        rows.map((row) => ({
          fiscal_year: String(row.年度 ?? ""),
          institutions: numberOf(row.预测机构数),
          low: scaled(numberOf(row.最小值), scale),
          mean: scaled(numberOf(row.均值), scale),
          high: scaled(numberOf(row.最大值), scale),
          industry_mean: scaled(numberOf(row.行业平均数), scale),
        }));
      const dated = institutions
        .map((row) => ({ row, date: String(row.报告日期 ?? "").slice(0, 10) }))
        .filter(({ date }) => /^\d{4}-\d{2}-\d{2}$/.test(date) && date <= today)
        .sort((a, b) => (a.date < b.date ? 1 : -1))
        .slice(0, FORECASTS_SHOWN)
        .map(({ row, date }) => ({
          institution: String(row.机构名称 ?? ""),
          analyst: String(row.研究员 ?? "") || null,
          date,
          eps: Object.fromEntries(
            Object.entries(row).flatMap(([column, value]) => {
              const year = /^预测年报每股收益(\d{4})预测$/.exec(column)?.[1];
              return year ? [[year, numberOf(value)]] : [];
            }),
          ),
          net_profit_cny: Object.fromEntries(
            Object.entries(row).flatMap(([column, value]) => {
              const year = /^预测年报净利润(\d{4})预测$/.exec(column)?.[1];
              return year ? [[year, yuan(value)]] : [];
            }),
          ),
        }));
      if (!eps.length && !profit.length && !dated.length) {
        throw new DataError("no_data", `THS has no analysts' forecasts of ${listing.key}`, {
          source: SOURCE,
        });
      }
      return {
        source_consensus: "THS (同花顺) consensus of A-share institutions' forecasts",
        ...(live
          ? {
              eps_consensus_cny: consensus(eps, 1),
              net_profit_consensus_cny: consensus(profit, 100_000_000),
            }
          : { consensus: `not served for a run as of ${today}: THS's consensus is today's` }),
        latest_forecasts: dated,
        not_served: "A-share price targets and rating distributions are not served",
      };
    },

    async calendar(symbol: string, call?: { signal?: AbortSignal }): Promise<Record<string, unknown>> {
      const listing = listingOf(symbol);
      const today = marketDay(now());
      // The next report: the first period end whose schedule says a date on or after today.
      const ends = periodEndsAround(today);
      let next: Record<string, unknown> | undefined;
      for (const end of ends) {
        let rows: Record<string, unknown>[];
        try {
          rows = await table(
            "stock_report_disclosure",
            { market: "沪深京", period: `${end.slice(0, 4)}${CNINFO_PERIOD[end.slice(5)]}` },
            call?.signal,
          );
        } catch (error) {
          // A schedule not published yet answers with an error.
          if (call?.signal?.aborted) throw error;
          continue;
        }
        const row = rows.find((one) => String(one.股票代码) === listing.code);
        if (!row) continue;
        const scheduled = [row.三次变更, row.二次变更, row.初次变更, row.首次预约]
          .map((value) => String(value ?? "").slice(0, 10))
          .find((value) => /^\d{4}-\d{2}-\d{2}$/.test(value));
        const actual = String(row.实际披露 ?? "").slice(0, 10);
        if (/^\d{4}-\d{2}-\d{2}$/.test(actual) && actual <= today) continue;
        if (!scheduled) continue;
        next = {
          period_end: end,
          report: REPORTS[end.slice(5)],
          scheduled_date: scheduled,
          ...(/^\d{4}/.test(String(row.初次变更 ?? "")) ? { rescheduled: true } : {}),
        };
        break;
      }
      const { actions: plans } = await actions.list(symbol, call);
      // The newest: a plan not carried out yet ("pending") before any ex-date.
      const dividend = plans
        .filter((one) => one.action_type === "dividend")
        .sort((a, b) => b.ex_date.localeCompare(a.ex_date))[0];
      return {
        next_report:
          next ??
          `no schedule published yet for the next report (the ${REPORTS[(ends.at(-1) as string).slice(5)]} for ${ends.at(-1)})`,
        latest_dividend: dividend
          ? {
              ex_date: dividend.ex_date,
              cny_per_share_before_tax: dividend.value,
              plan: dividend.field_states?.plan?.reason ?? null,
            }
          : null,
      };
    },
  };
}

/** The period ends whose report may come next after `day`: the last one ended, and the one after. */
export function periodEndsAround(day: string): string[] {
  const year = Number(day.slice(0, 4));
  const ends = [-1, 0, 1].flatMap((offset) =>
    ["03-31", "06-30", "09-30", "12-31"].map((end) => `${year + offset}-${end}`),
  );
  const past = ends.filter((end) => end < day);
  const future = ends.filter((end) => end >= day);
  return [...past.slice(-1), ...future.slice(0, 1)];
}

function scaled(value: number | null, scale: number): number | null {
  return value === null ? null : Math.round(value * scale * 100) / 100;
}

/** "846.79亿" or "3,200万" in yuan. */
function yuan(value: unknown): number | null {
  const text = String(value ?? "").trim();
  const number = numberOf(text.replace(/[亿万]$/, ""));
  if (number === null) return null;
  return Math.round(number * (text.endsWith("亿") ? 1e8 : text.endsWith("万") ? 1e4 : 1));
}
