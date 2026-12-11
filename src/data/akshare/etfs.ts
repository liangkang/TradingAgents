// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * China's exchange-traded funds (ETFs, 场内基金) through akshare:
 *
 * - the list, with each one's quote: Sina's table of every ETF (about 1,700, a second or two), kept a
 *   minute; it names them for answers and finds them by name or code, the most traded first;
 * - an ETF's facts: Eastmoney's fund overview (its full name, type, the index it tracks, its benchmark,
 *   size, manager and fees);
 * - its shares outstanding (份额): the exchange's own table, by day for Shanghai's (so their change can be
 *   read), today's only for Shenzhen's.
 *
 * Daily bars come from prices.ts (Sina's, as for stocks), as traded: an ETF's distributions are rare and
 * small, and the sites adjust only stocks.
 */
import { marketDay } from "../../contracts/market.js";
import type { InstrumentMatch, Quote } from "../capabilities.js";
import { DataError } from "../errors.js";
import { type AkshareBridge, records } from "./bridge.js";
import { type Fund, SOURCE, sinaSymbol } from "./listing.js";
import { shared } from "./shared.js";

type Row = Record<string, unknown>;

/** ETFs' names by code, from the last list read (names are the same for every reader). */
const NAMED = new Map<string, string>();

/** An ETF's name, when a list has been read. */
export function etfName(code: string): string | undefined {
  return NAMED.get(code) || undefined;
}

const LIST_MS = 60_000;
const FACTS_MS = 6 * 3600_000;
/** Days back the share changes are read over, in calendar days. */
const SHARE_LOOKBACK = [7, 30, 91] as const;

export function etfs(bridge: AkshareBridge, now: () => Date, realNow: () => number = Date.now) {
  const lists = shared<Map<string, Row>>(LIST_MS, () => realNow());
  const facts = shared<Row[]>(FACTS_MS, () => realNow());

  async function list(signal?: AbortSignal): Promise<Map<string, Row>> {
    const rows = await lists(
      "sina",
      async () =>
        new Map(
          records(await bridge.call("fund_etf_category_sina", { symbol: "ETF基金" }, signal)).map((row) => [
            String(row.代码),
            row,
          ]),
        ),
      signal,
    );
    for (const [symbol, row] of rows) NAMED.set(symbol.slice(2), String(row.名称 ?? ""));
    return rows;
  }

  /** An ETF's name, from the list (read when it is not yet); none when the list cannot be read. */
  async function nameOf(fund: Fund, signal?: AbortSignal): Promise<string | undefined> {
    await list(signal).catch(() => undefined);
    return etfName(fund.code);
  }

  /** The SSE's share table of one day (YYYY-MM-DD); empty on a day it did not publish. */
  const sseShares = (day: string, signal?: AbortSignal) =>
    facts(
      `sse/${day}`,
      async () => records(await bridge.call("etf_scale_sse", { date: day.replaceAll("-", "") }, signal)),
      signal,
    );

  return {
    /** ETFs whose name or code matches `wanted` (upper case, no spaces). */
    async search(wanted: string, signal?: AbortSignal): Promise<InstrumentMatch[]> {
      const rows = await list(signal);
      const found: (InstrumentMatch & { turnover: number })[] = [];
      for (const [symbol, row] of rows) {
        const code = symbol.slice(2);
        const name = String(row.名称 ?? "");
        if (!(code.startsWith(wanted) || name.replace(/\s+/g, "").toUpperCase().includes(wanted))) continue;
        found.push({
          key: `${symbol.startsWith("sh") ? "XSHG" : "XSHE"}:${code}`,
          name,
          type: "etf",
          serves: ["quotes", "priceHistory"],
          turnover: num(row.成交额) ?? 0,
        });
      }
      // The most traded first: of a dozen funds on one index, the big ones are what is meant.
      return found
        .sort((a, b) => b.turnover - a.turnover)
        .slice(0, 20)
        .map(({ turnover: _, ...match }) => match);
    },

    name: nameOf,

    /** Today's quote from Sina's list; a run as of a past day has none (the list is now's). */
    async quote(fund: Fund, signal?: AbortSignal): Promise<Quote> {
      const row = (await list(signal)).get(sinaSymbol(fund));
      if (!row) throw new DataError("no_data", `Sina lists no ETF ${fund.key}`, { source: SOURCE });
      const price = num(row.最新价);
      const traded = (num(row.成交量) ?? 0) > 0;
      return {
        instrument: { name: row.名称 ? String(row.名称) : null },
        quote_kind: traded ? "last" : "last_close",
        price: traded ? price : (num(row.昨收) ?? price),
        price_basis: "as traded (不复权)",
        ...(traded ? {} : { market_state: "no trades today (suspended, or before the open)" }),
        previous_close: num(row.昨收),
        change: traded ? num(row.涨跌额) : null,
        change_percent: traded ? num(row.涨跌幅) : null,
        change_basis: "previous close",
        day: {
          open: num(row.今开),
          high: num(row.最高),
          low: num(row.最低),
          volume: num(row.成交量),
          amount: num(row.成交额),
        },
      };
    },

    /**
     * An ETF's facts and shares: the overview, and the shares outstanding on the as-of day (Shanghai's, by
     * day; Shenzhen's, today's only) with their change over a week, a month and a quarter where known.
     */
    async facts(fund: Fund, signal?: AbortSignal) {
      const asOf = marketDay(now());
      const live = marketDay(new Date(realNow())) === asOf;
      // The overview and the shares come from different sites: one failing leaves the other.
      const [overview, shares] = await Promise.all([
        facts(
          `overview/${fund.code}`,
          async () => records(await bridge.call("fund_overview_em", { symbol: fund.code }, signal)),
          signal,
        ).then(
          (rows) => rows[0] ?? {},
          (error: unknown) => {
            if (error instanceof DataError && error.kind === "unavailable") return undefined;
            throw error;
          },
        ),
        sharesOf(fund, asOf, live, signal),
      ]);
      if (!overview && !("shares" in shares && shares.shares !== null)) {
        throw new DataError(
          "unavailable",
          `Eastmoney's overview of ${fund.key} could not be read, nor its shares`,
          {
            source: SOURCE,
          },
        );
      }
      if (overview && !Object.keys(overview).length) {
        throw new DataError("no_data", `Eastmoney has no overview of ${fund.key}`, { source: SOURCE });
      }
      return {
        code: fund.code,
        name: text(overview?.基金简称) ?? (await nameOf(fund, signal)) ?? null,
        ...(overview
          ? {}
          : {
              overview:
                "Eastmoney's overview could not be read now: the index it tracks, size and fees are not known here",
            }),
        full_name: text(overview?.基金全称),
        type: text(overview?.基金类型),
        tracks: text(overview?.跟踪标的),
        benchmark: text(overview?.业绩比较基准),
        manager: text(overview?.基金管理人),
        custodian: text(overview?.基金托管人),
        fund_managers: text(overview?.基金经理人),
        founded: text(overview?.["成立日期/规模"]),
        net_assets: text(overview?.净资产规模),
        shares_reported: text(overview?.份额规模),
        distributions: text(overview?.成立来分红),
        management_fee: text(overview?.管理费率),
        custody_fee: text(overview?.托管费率),
        as_of: asOf,
        shares,
      };
    },
  };

  async function sharesOf(fund: Fund, asOf: string, live: boolean, signal?: AbortSignal) {
    if (fund.venue === "XSHE") {
      if (!live)
        return { exchange: "SZSE", note: "Shenzhen's share table is today's only; a past run has none" };
      const row = records(await bridge.call("fund_etf_scale_szse", {}, signal)).find(
        (one) => String(one.基金代码) === fund.code,
      );
      return {
        exchange: "SZSE",
        shares: row ? whole(num(row.基金份额)) : null,
        note: "Shenzhen publishes today's shares only: their change is not known here",
      };
    }
    // The as-of day, or the last day before it that the SSE published (a weekend or holiday has none).
    const on = async (day: string) => {
      for (let back = 0; back < 7; back++) {
        const date = daysBefore(day, back);
        const row = (await sseShares(date, signal)).find((one) => String(one.基金代码) === fund.code);
        if (row) return { date, shares: whole(num(row.基金份额)) };
      }
      return undefined;
    };
    const latest = await on(asOf);
    if (!latest)
      return { exchange: "SSE", shares: null, note: "the SSE lists no shares for it near the as-of day" };
    const changes = await Promise.all(
      SHARE_LOOKBACK.map(async (days) => {
        const earlier = await on(daysBefore(latest.date, days));
        const change =
          earlier?.shares && latest.shares !== null
            ? round(((latest.shares - earlier.shares) / earlier.shares) * 100)
            : null;
        return {
          days,
          from: earlier?.date ?? null,
          shares_then: earlier?.shares ?? null,
          change_percent: change,
        };
      }),
    );
    return { exchange: "SSE", date: latest.date, shares: latest.shares, changes };
  }
}

function num(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : Number.parseFloat(String(value ?? ""));
  return Number.isFinite(parsed) ? parsed : null;
}

function text(value: unknown): string | null {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed && trimmed !== "---" ? trimmed : null;
}

/** A count of shares: the SSE's table gives some as 59447287699.99999. */
function whole(value: number | null): number | null {
  return value === null ? null : Math.round(value);
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function daysBefore(day: string, days: number): string {
  const at = new Date(`${day}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() - days);
  return at.toISOString().slice(0, 10);
}
