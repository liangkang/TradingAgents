// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * An A-share's ten largest shareholders (十大股东) through akshare, from Eastmoney's copy of the periodic
 * reports: each holder's shares, its stake in the company and its change since the previous report. They
 * are the A-share counterpart of institutional holders, and answer that view of ownership; 香港中央结算有限公司
 * (HKSCC) among them holds for Stock Connect's northbound investors.
 *
 * Eastmoney's table gives no announcement date, so a quarter is served only once its report was announced
 * by the as-of day, as the statements' table dates it (the holders are in the same report).
 */
import { marketDay } from "../../contracts/market.js";
import type { Ownership } from "../capabilities.js";
import { DataError } from "../errors.js";
import { type AkshareBridge, records } from "./bridge.js";
import { listingOf, SOURCE, sinaSymbol } from "./listing.js";
import type { CodeNames } from "./names.js";
import { quarterOf } from "./periods.js";
import { describe, numberOf } from "./prices.js";
import { shared } from "./shared.js";

type HolderList = Awaited<ReturnType<Ownership["holders"]>>["data"];

/** One of the ten: a holder as upstream's list has it, with its rank, stake and change. */
export type TopHolder = HolderList["holders"][number] & {
  rank: number | null;
  /** Percent of the company's total shares. */
  stake_percent: number | null;
  /** Shares more (or fewer) than in the previous report; "unchanged" or "new" as Eastmoney words it. */
  change: number | "unchanged" | "new" | null;
  change_percent: number | null;
};

/** The periodic reports of a stock and when each was announced. */
export type Reports = (
  symbol: string,
  signal?: AbortSignal,
) => Promise<{ period_end: string; announced: string | null }[]>;

const FORMS = ["一季报", "半年报", "三季报", "年报"] as const;

/** Quarters a list names as served. */
const QUARTERS_SHOWN = 8;

const KEEP_MS = 10 * 60_000;

export function topHolders(bridge: AkshareBridge, names: CodeNames, reports: Reports, now: () => Date) {
  const tables = shared<TopHolder[]>(KEEP_MS, () => now().getTime());

  return {
    async holders(
      symbol: string,
      query: { limit: number; quarter?: string; after?: string },
      call?: { signal?: AbortSignal },
    ): Promise<HolderList & { holders: TopHolder[] }> {
      const listing = listingOf(symbol);
      if (query.after) {
        throw new DataError("invalid", "the ten largest shareholders are one page; there is no more", {
          source: SOURCE,
          retry: "never",
        });
      }
      const today = marketDay(now());
      const known = (await reports(symbol, call?.signal)).filter(
        (report) => report.announced !== null && report.announced <= today && quarterOf(report.period_end),
      );
      const holdersIn = (report: (typeof known)[number]) =>
        tables(
          `${listing.key}/${report.period_end}`,
          async () =>
            records(
              await bridge.call(
                "stock_gdfx_top_10_em",
                { symbol: sinaSymbol(listing), date: report.period_end.replaceAll("-", "") },
                call?.signal,
              ),
            ).map(
              (row): TopHolder => ({
                manager: String(row.股东名称 ?? "").trim(),
                filed: report.announced,
                form: FORMS[(quarterOf(report.period_end) as number) - 1] as string,
                value: null,
                value_unit: null,
                shares: numberOf(row.持股数),
                shares_type: String(row.股份类型 ?? "").trim() || null,
                put_call: null,
                discretion: null,
                accession: `${listing.code}:${report.period_end}`,
                rank: numberOf(row.名次),
                stake_percent: numberOf(row.占总股本持股比例),
                change: changeOf(row.增减),
                change_percent: numberOf(row.变动比率),
              }),
            ),
          call?.signal,
        );
      // The latest report's holders may not be in Eastmoney's table yet: then the one before.
      const candidates = query.quarter
        ? known.filter((one) => one.period_end === query.quarter)
        : known.slice(0, 2);
      if (!candidates.length) {
        throw new DataError(
          query.quarter ? "invalid" : "no_data",
          query.quarter
            ? `${listing.key} has no report for the quarter ending ${query.quarter} announced by ${today}; quarters: ${known
                .slice(0, QUARTERS_SHOWN)
                .map((one) => one.period_end)
                .join(", ")}`
            : `${listing.key} has no periodic report announced by ${today}`,
          { source: SOURCE, retry: query.quarter ? "change_request" : "later" },
        );
      }
      let found: { report: (typeof known)[number]; holders: TopHolder[] } | undefined;
      for (const [at, report] of candidates.entries()) {
        try {
          const holders = await holdersIn(report);
          if (holders.length) {
            found = { report, holders };
            break;
          }
        } catch (error) {
          if (at === candidates.length - 1 || call?.signal?.aborted) throw error;
        }
      }
      if (!found) {
        throw new DataError(
          "no_data",
          `Eastmoney lists no shareholders of ${listing.key} for ${candidates
            .map((one) => one.period_end)
            .join(" or ")}`,
          { source: SOURCE },
        );
      }
      const { report, holders } = found;
      return {
        instrument: describe(listing, names),
        quarter: report.period_end,
        complete: holders.length > 0,
        quarters: known.slice(0, QUARTERS_SHOWN).map((one) => one.period_end),
        caveats: [],
        holders: holders.slice(0, query.limit),
        next_cursor: null,
      };
    },

    /** Insider trades of A-shares (董监高增减持) are not served yet. */
    async transactions(symbol: string): Promise<never> {
      const listing = listingOf(symbol);
      throw new DataError(
        "invalid",
        `insider trades of ${listing.key} are not served; ownership with view institutional lists its ten largest shareholders`,
        { source: SOURCE, retry: "change_request" },
      );
    },
  };
}

/** Eastmoney's change: a share count, or 不变 (unchanged), or 新进 (new among the ten). */
function changeOf(value: unknown): TopHolder["change"] {
  const text = String(value ?? "").trim();
  if (text === "不变") return "unchanged";
  if (text === "新进") return "new";
  return numberOf(text);
}
