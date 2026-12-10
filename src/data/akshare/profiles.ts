// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * An A-share company's profile through akshare: what it is from cninfo's company page (its industry by
 * the CSRC classification, its board, other share classes, the indices it is in, its main business), and
 * its size and valuation as of the latest close from Eastmoney's daily valuation table (market cap, P/E
 * TTM, P/B, P/S, shares), with its Shenwan industry (industries.ts). Facts upstream's profile has no field for (`CHINA_FACTS`) are answered beside
 * the profile's fields; the profile overlay shows them.
 *
 * Valuation is the latest trading day's on or before the as-of day. The valuation table is Eastmoney's
 * whole history, kept a while: valuation history reads it too.
 */
import { marketDay } from "../../contracts/market.js";
import { DataError } from "../errors.js";
import { type AkshareBridge, records } from "./bridge.js";
import type { industries } from "./industries.js";
import { type Listing, listingOf, SOURCE } from "./listing.js";
import type { CodeNames } from "./names.js";
import { describe, numberOf } from "./prices.js";
import { shared } from "./shared.js";

/** One trading day's valuation, as Eastmoney computes it at the close. */
export type Valuation = {
  date: string;
  close: number | null;
  market_cap: number | null;
  float_market_cap: number | null;
  shares: number | null;
  float_shares: number | null;
  pe_ttm: number | null;
  pe_static: number | null;
  pb: number | null;
  peg: number | null;
  pcf: number | null;
  ps: number | null;
};

/** The A-share facts upstream's profile has no field for, in the order the profile shows them. */
export const CHINA_FACTS = [
  "sw_industry",
  "legal_name",
  "english_name",
  "former_names",
  "board",
  "listed",
  "founded",
  "h_share",
  "b_share",
  "indices",
] as const;

/** Tables kept this long: the profile's company facts change rarely, valuation once a day. */
const KEEP_MS = 10 * 60_000;

export function profiles(
  bridge: AkshareBridge,
  names: CodeNames,
  now: () => Date,
  sectors?: ReturnType<typeof industries>,
) {
  const companies = shared<Record<string, unknown>>(KEEP_MS, () => now().getTime());
  const valuations = shared<Valuation[]>(KEEP_MS, () => now().getTime());

  const companyOf = (listing: Listing, signal?: AbortSignal) =>
    companies(
      listing.key,
      async () => {
        const row = records(await bridge.call("stock_profile_cninfo", { symbol: listing.code }, signal))[0];
        if (!row)
          throw new DataError("no_data", `cninfo has no profile of ${listing.key}`, { source: SOURCE });
        return row;
      },
      signal,
    );

  /** Every trading day's valuation since Eastmoney's table starts, oldest first. */
  const valuationsOf = (listing: Listing, signal?: AbortSignal) =>
    valuations(
      listing.key,
      async () =>
        records(await bridge.call("stock_value_em", { symbol: listing.code }, signal))
          .flatMap(valuation)
          .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)),
      signal,
    );

  return {
    valuationsOf,

    async profile(symbol: string, call?: { signal?: AbortSignal }) {
      const listing = listingOf(symbol);
      const today = marketDay(now());
      const [company, history, sector] = await Promise.all([
        companyOf(listing, call?.signal),
        valuationsOf(listing, call?.signal).catch((error: unknown) => {
          // The company's facts stand without its valuation.
          if (call?.signal?.aborted) throw error;
          return [] as Valuation[];
        }),
        // The company's facts stand without its Shenwan industry too.
        sectors?.of(listing.key, call).catch((error: unknown) => {
          if (call?.signal?.aborted) throw error;
          return null;
        }) ?? null,
      ]);
      const latest = history.filter((day) => day.date <= today).at(-1);
      const text = (column: string) => {
        const value = String(company[column] ?? "").trim();
        return value ? value : null;
      };
      const share = (code: string, name: string) =>
        text(code) ? [text(code), text(name)].filter(Boolean).join(" ") : null;
      const industry = text("所属行业");
      return {
        instrument: describe(listing, names),
        industry: industry ? `${industry}（证监会行业分类）` : null,
        sw_industry: sector
          ? `${[sector.level1, sector.level2, sector.level3].filter(Boolean).join(" > ") || sector.code}（申万行业分类，${sector.since} 起）`
          : null,
        country: "China",
        financial_currency: "CNY",
        ...(latest
          ? {
              market_cap: latest.market_cap,
              market_cap_basis:
                "Eastmoney's 总市值: the company's total shares, every class (H shares too), at the A-share close",
              market_cap_price_date: latest.date,
              pe_ratio: latest.pe_ttm,
              peg_ratio: latest.peg,
              price_to_book: latest.pb,
              price_to_sales: latest.ps,
              shares_outstanding: latest.shares,
              float_shares: latest.float_shares,
            }
          : {}),
        website: text("官方网站"),
        description: text("主营业务"),
        legal_name: text("公司名称"),
        english_name: text("英文名称"),
        former_names: text("曾用简称"),
        board: text("所属市场"),
        listed: text("上市日期"),
        founded: text("成立日期"),
        h_share: share("H股代码", "H股简称"),
        b_share: share("B股代码", "B股简称"),
        indices: text("入选指数"),
        ...(latest
          ? { dataset_status: { refreshed_at: latest.date } }
          : {
              field_states: {
                market_cap: { reason: "Eastmoney's valuation table did not answer", retry: "later" as const },
              },
            }),
      };
    },
  };
}

/** One row of Eastmoney's valuation table. */
function valuation(row: Record<string, unknown>): Valuation[] {
  const date = /^\d{4}-\d{2}-\d{2}/.exec(String(row.数据日期 ?? ""))?.[0];
  if (!date) return [];
  return [
    {
      date,
      close: numberOf(row.当日收盘价),
      market_cap: whole(numberOf(row.总市值)),
      float_market_cap: whole(numberOf(row.流通市值)),
      shares: numberOf(row.总股本),
      float_shares: numberOf(row.流通股本),
      pe_ttm: ratio(numberOf(row["PE(TTM)"])),
      pe_static: ratio(numberOf(row["PE(静)"])),
      pb: ratio(numberOf(row.市净率)),
      peg: ratio(numberOf(row.PEG值)),
      pcf: ratio(numberOf(row.市现率)),
      ps: ratio(numberOf(row.市销率)),
    },
  ];
}

/** A market cap to the yuan: Eastmoney's carries binary noise in its decimals. */
function whole(value: number | null): number | null {
  return value === null ? null : Math.round(value);
}

/** A valuation ratio to two decimals, as it is quoted. */
function ratio(value: number | null): number | null {
  return value === null ? null : Math.round(value * 100) / 100;
}
