// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/** Hong Kong's primary HKD counters: Tencent's individual quotes and Sina's daily bars and search. */
import { addDays } from "../../contracts/index.js";
import { marketDay } from "../../contracts/market.js";
import type { DailyBars, Instrument, InstrumentMatch, Quote } from "../capabilities.js";
import { DataError } from "../errors.js";
import { parseInstrument } from "../instrument-key.js";
import { type AkshareBridge, records } from "./bridge.js";
import { SOURCE } from "./listing.js";
import { minutesInBeijing, numberOf, PRICE_BASIS } from "./prices.js";
import { requested } from "./request.js";
import { shared } from "./shared.js";

export type HongKongListing = { code: string; key: string };

/** HK keys and aliases; six-digit bare codes remain mainland stocks. Source codes always use five digits. */
export function hongKongListing(key: string): HongKongListing | undefined {
  const parsed = parseInstrument(key);
  if (parsed.kind !== "security") return undefined;
  const id = parsed.id.toUpperCase();
  const match = /^(?:XHKG:)?([0-9]{1,5})(?:\.HK)?$/.exec(id);
  if (!match) {
    if (id.startsWith("XHKG:") || id.endsWith(".HK")) {
      throw new DataError("invalid", `${key} needs a numeric Hong Kong code, such as XHKG:0700`, {
        source: SOURCE,
      });
    }
    return undefined;
  }
  const code = Number(match[1]);
  if (!code || code >= 80000) {
    throw new DataError("invalid", "use the primary HKD counter; RMB and USD counters are not served here", {
      source: SOURCE,
    });
  }
  return { code: String(code).padStart(5, "0"), key: `XHKG:${String(code).padStart(4, "0")}` };
}

export function describeHongKong(stock: HongKongListing, name?: string | null): Instrument {
  return {
    key: stock.key,
    name: name ?? null,
    currency: "HKD",
    venue: "Hong Kong Stock Exchange",
    classification: { instrument_type: "stock" },
  };
}

/** Tencent supplies exchange-local time; never replace it with the time of the request. */
export function tencentTime(value: unknown): string | null {
  const raw = String(value ?? "");
  const compact = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(raw);
  if (compact)
    return `${compact[1]}-${compact[2]}-${compact[3]}T${compact[4]}:${compact[5]}:${compact[6]}+08:00`;
  return /^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)
    ? `${raw.replaceAll("/", "-").replace(" ", "T")}+08:00`
    : null;
}

export function hongKong(bridge: AkshareBridge, now: () => Date, realNow: () => number = Date.now) {
  const quotes = shared<Record<string, string[]>>(60_000, realNow);
  const histories = shared<Record<string, unknown>[]>(5 * 60_000, realNow);
  const suggestions = shared<Record<string, unknown>[]>(24 * 3600_000, realNow);
  const names = new Map<string, string>();

  return {
    async search(query: string, signal?: AbortSignal): Promise<InstrumentMatch[]> {
      const rows = await suggestions(
        query,
        async () => records(await bridge.call("hk_search", { query })),
        signal,
      );
      return rows.flatMap((row) => {
        // Sina also suggests the RMB dual counters; those need their own currency and history.
        if (!/^[0-7][0-9]{4}$/.test(String(row.code)) || Number(row.code) === 0) return [];
        const stock = hongKongListing(`XHKG:${row.code}`) as HongKongListing;
        const name = String(row.name ?? "");
        names.set(stock.code, name);
        return [
          {
            key: stock.key,
            name,
            type: "stock",
            serves: ["quotes", "priceHistory", "statements", "profiles"],
          },
        ];
      });
    },

    async quote(stock: HongKongListing, signal?: AbortSignal): Promise<Quote> {
      currentOnly(now, realNow, "Hong Kong snapshots");
      const symbol = `hk${stock.code}`;
      const table = await quotes(
        symbol,
        async () => (await bridge.call("tx_quotes", { symbols: [symbol] })) as Record<string, string[]>,
        signal,
      );
      const row = table[symbol];
      const price = numberOf(row?.[3]);
      if (!row || row[2] !== stock.code || price === null || price <= 0) {
        throw new DataError("no_data", `Tencent has no quote for ${stock.key}`, { source: SOURCE });
      }
      if (row.at(-3) !== "HKD") {
        throw new DataError("unsupported", `${stock.key} is not quoted in HKD`, { source: SOURCE });
      }
      names.set(stock.code, row[1] ?? stock.key);
      const time = tencentTime(row[30]);
      return {
        instrument: describeHongKong(stock, names.get(stock.code)),
        quote_kind: "last",
        price,
        price_basis: PRICE_BASIS.none,
        price_time: time,
        session_date: time?.slice(0, 10) ?? null,
        stale: time ? time.slice(0, 10) < marketDay(now()) : null,
        market_state: "Tencent snapshot; Hong Kong quotes may be delayed; see price_time",
        previous_close: numberOf(row[4]),
        change: numberOf(row[31]),
        change_percent: numberOf(row[32]),
        change_basis: "previous close",
        day: {
          open: numberOf(row[5]),
          high: numberOf(row[33]),
          low: numberOf(row[34]),
          volume: numberOf(row[6]),
          amount: numberOf(row[37]),
        },
      };
    },

    async daily(
      stock: HongKongListing,
      window: { from: string; to: string },
      signal?: AbortSignal,
    ): Promise<DailyBars> {
      const adjust = requested().adjust ?? "forward";
      const flags = { forward: "qfq", backward: "hfq", none: "" };
      const rows = await histories(
        `${stock.code}/${adjust}`,
        async () =>
          records(
            await bridge.call("stock_hk_hist_sina", {
              symbol: stock.code,
              period: "daily",
              adjust: flags[adjust],
            }),
          ),
        signal,
      );
      const day = marketDay(now());
      // Wait out Hong Kong's closing auction, which can end after 16:00. Never use the A-share calendar.
      const closed = minutesInBeijing(now()) >= 16 * 60 + 10;
      const all = rows
        .map((row) => ({
          date: String(row.date ?? "").slice(0, 10),
          open: numberOf(row.open),
          high: numberOf(row.high),
          low: numberOf(row.low),
          close: numberOf(row.close),
          volume: numberOf(row.volume),
        }))
        .filter((row) => /^\d{4}-\d{2}-\d{2}$/.test(row.date) && row.close !== null)
        .sort((a, b) => a.date.localeCompare(b.date));
      if (!all.length)
        throw new DataError("no_data", `Sina has no daily bars for ${stock.key}`, { source: SOURCE });
      const bars = all
        .filter(
          (row) =>
            row.date >= window.from &&
            row.date <= window.to &&
            (row.date < day || (row.date === day && closed)),
        )
        .map((row) => ({ ...row, revision: row.date < day ? ("final" as const) : ("provisional" as const) }));
      return {
        instrument: describeHongKong(stock, names.get(stock.code)),
        price_basis: PRICE_BASIS[adjust],
        bars,
        coverage: {
          from: bars[0]?.date ?? null,
          through: bars.at(-1)?.date ?? null,
          complete: null,
          missing_sessions: 0,
        },
        earlier_end: all.some((row) => row.date < window.from) ? addDays(window.from, -1) : null,
      };
    },
  };
}

/** Current datasets without publication history cannot answer a historical run. */
export function currentOnly(now: () => Date, realNow: () => number, what: string): void {
  if (marketDay(now()) !== marketDay(new Date(realNow()))) {
    throw new DataError(
      "invalid",
      `${what} are available for today's run only; publication history is not supplied`,
      {
        source: SOURCE,
        retry: "change_request",
      },
    );
  }
}
