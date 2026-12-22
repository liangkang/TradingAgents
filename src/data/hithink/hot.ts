// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * What THS's app users look at (同花顺热股榜), by calendar day over a year, and its concept indices now, for
 * cn_flows when THS's key is set (src/data/akshare/flows.ts):
 *
 * - a past day's most watched stocks (hot_rank view; Eastmoney's market list is today's only);
 * - a stock's rank by day, beside Eastmoney's (popularity view): other readers, so a second reading;
 * - the concept indices' changes today, when THS's web page of concept boards does not answer.
 */
import { DataError } from "../errors.js";
import { HITHINK, type HithinkClient } from "./client.js";

const PATH = "/api/a-share/special-data/";
/** The days of lists compared, the as-of day's with them. */
const LIST_DAYS = 5;
/** A stock's rank is compared over this many days. */
const TREND_DAYS = 30;

type Row = Record<string, unknown>;

export function hithinkHot(client: HithinkClient) {
  async function list(day: string, signal?: AbortSignal) {
    const data = (await client.get(`${PATH}hot-stock-list-history`, { date: day }, signal)) as {
      item?: Row[];
    } | null;
    return (data?.item ?? []).flatMap((row) => {
      const rank = numberOf(row.rank);
      const code = String(row.ticker ?? "");
      return rank === null || !code ? [] : [{ rank, code, name: String(row.name ?? "") }];
    });
  }

  return {
    /** The most watched stocks of `day` (about 30), each with its rank the day before and its days listed. */
    async day(day: string, signal?: AbortSignal) {
      const days = Array.from({ length: LIST_DAYS }, (_, back) => addDays(day, -back));
      const [today, ...before] = await Promise.all(
        days.map((one, back) =>
          back === 0
            ? list(one, signal)
            : // An earlier day only compares: without it, its comparisons are left out.
              list(one, signal).catch((error) => {
                if (signal?.aborted) throw error;
                return [];
              }),
        ),
      );
      if (!today?.length) {
        throw new DataError("no_data", `THS has no list of watched stocks for ${day}`, { source: HITHINK });
      }
      const known = before.filter((one) => one.length);
      const yesterday = before[0]?.length ? new Map(before[0].map((one) => [one.code, one.rank])) : undefined;
      const now = new Set(today.map((one) => one.code));
      return {
        source: "THS" as const,
        as_of: day,
        compared_days: known.length + 1,
        top: [...today]
          .sort((a, b) => a.rank - b.rank)
          .map((one) => ({
            ...one,
            // Null when it was not listed the day before (or that day is not known).
            rank_yesterday: yesterday?.get(one.code) ?? null,
            days_listed: 1 + known.filter((held) => held.some((was) => was.code === one.code)).length,
          })),
        yesterday_known: yesterday !== undefined,
        left_since_yesterday: (before[0] ?? [])
          .filter((one) => !now.has(one.code))
          .map((one) => ({ code: one.code, name: one.name, rank_yesterday: one.rank })),
      };
    },

    /** A stock's rank on the latest day to `day`, and how many places it rose over a week and a month. */
    async rank(thscode: string, day: string, signal?: AbortSignal) {
      const data = (await client.get(
        `${PATH}hot-stock-rank-trend`,
        { thscode, start_date: addDays(day, -TREND_DAYS), end_date: day },
        signal,
      )) as { item?: Row[] } | null;
      const ranks = (data?.item ?? [])
        .flatMap((row) => {
          const rank = numberOf(row.rank);
          const date = String(row.date ?? "");
          return rank === null || !date || date > day ? [] : [{ date, rank }];
        })
        .sort((a, b) => a.date.localeCompare(b.date));
      const latest = ranks.at(-1);
      if (!latest) return null;
      const up = (days: number) => {
        const then = ranks.findLast((one) => one.date <= addDays(latest.date, -days));
        return then ? then.rank - latest.rank : null;
      };
      return {
        date: latest.date,
        rank: latest.rank,
        places_up_7_days: up(7),
        places_up_30_days: up(TREND_DAYS),
        best_of_30_days: Math.min(...ranks.map((one) => one.rank)),
      };
    },

    /** Every concept index's change now, strongest first. */
    async concepts(signal?: AbortSignal) {
      const catalog = (await client.get(
        "/api/a-share-index/catalog/ths-index-list",
        { tag: "cn_concept" },
        signal,
      )) as { item?: Row[] } | null;
      const names = new Map((catalog?.item ?? []).map((row) => [String(row.thscode), String(row.name)]));
      if (!names.size)
        throw new DataError("no_data", "THS lists no concept indices now", { source: HITHINK });
      const prices = (await client.get(
        "/api/a-share-index/prices/snapshot",
        { thscodes: [...names.keys()].join(",") },
        signal,
      )) as { item?: Row[] } | null;
      return (prices?.item ?? [])
        .flatMap((row) => {
          const name = names.get(String(row.thscode));
          const change = numberOf(row.price_change_ratio_pct);
          if (!name || change === null) return [];
          const turnover = numberOf(row.turnover);
          return [
            {
              name,
              change_percent: Math.round(change * 100) / 100,
              turnover_cny: turnover === null ? null : Math.round(turnover),
            },
          ];
        })
        .sort((a, b) => b.change_percent - a.change_percent);
    },
  };
}

function numberOf(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function addDays(day: string, days: number): string {
  const at = new Date(`${day}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}
