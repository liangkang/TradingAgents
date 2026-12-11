// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * A-share and China index prices through akshare. Each kind of answer has more than one site behind it,
 * tried in order, because any one of them changes or limits requests without notice:
 *
 * - daily bars: Eastmoney, then Sina, then Tencent (an index: Eastmoney, then its whole history from
 *   Tencent, then Sina);
 * - a quote: Eastmoney's order book, then Tencent's snapshot of the whole market (kept a minute, since it
 *   takes about 20 seconds), then the last daily bar as the last close;
 * - an ETF: Sina's list of every ETF for its quote, Sina's then Tencent's daily bars, as traded.
 *
 * The same bars asked for again within minutes are not fetched again (shared.ts), and an index's whole
 * history is kept a while, whatever window is asked of it.
 *
 * Volumes are shares: Eastmoney counts lots of 100 and is converted. Prices of a quote are as traded;
 * daily bars are forward-adjusted unless asked otherwise, and say so.
 */
import { addDays } from "../../contracts/index.js";
import { MARKET_ZONE, marketDay } from "../../contracts/market.js";
import type { DailyBar, DailyBars, Instrument, Quote } from "../capabilities.js";
import { DataError } from "../errors.js";
import { type AkshareBridge, records } from "./bridge.js";
import { isTradingDay } from "./calendar.js";
import { etfName, type etfs } from "./etfs.js";
import { type Fund, type IndexSeries, type Listing, priced, SOURCE, sinaSymbol } from "./listing.js";
import type { CodeNames } from "./names.js";
import { requested } from "./request.js";
import { type Shared, shared } from "./shared.js";

/** How daily prices are adjusted for dividends and splits (GLOSSARY.md: Price basis). */
export type Adjust = "forward" | "backward" | "none";

export const PRICE_BASIS: Record<Adjust, string> = {
  forward: "forward_adjusted (前复权)",
  backward: "backward_adjusted (后复权)",
  none: "as traded (不复权)",
};

const AKSHARE_ADJUST: Record<Adjust, string> = { forward: "qfq", backward: "hfq", none: "" };

/** A-share sessions run 09:30 to 15:00 Beijing time (with a call auction from 09:15). */
const OPEN_MINUTES = 9 * 60 + 15;
const CLOSE_MINUTES = 15 * 60;

/** How long fetched bars stand: a window's, and an index's whole history. */
const BARS_MS = 5 * 60_000;
const HISTORY_MS = 10 * 60_000;

type Kept = { window: Shared<Bar[]>; history: Shared<Bar[]> };

/** How long Tencent's whole-market snapshot stands for a quote. */
const SNAPSHOT_MS = 60_000;

type Bar = Omit<DailyBar, "revision">;

export type Prices = {
  daily(
    key: string,
    window: { from: string; to: string; adjust?: Adjust },
    signal?: AbortSignal,
  ): Promise<DailyBars>;
  quote(key: string, signal?: AbortSignal): Promise<Quote>;
};

export function prices(
  bridge: AkshareBridge,
  names: CodeNames,
  now: () => Date,
  funds?: ReturnType<typeof etfs>,
): Prices {
  const snapshot = tencentSnapshot(bridge);
  const clockMs = () => now().getTime();
  const kept: Kept = { window: shared(BARS_MS, clockMs), history: shared(HISTORY_MS, clockMs) };

  const daily: Prices["daily"] = async (key, window, signal) => {
    const instrument = priced(key);
    // An index has no adjustment, and the sites adjust no ETF: both as traded.
    const adjust =
      instrument.kind === "listing" ? (window.adjust ?? requested().adjust ?? "forward") : "none";
    const [rows] = await Promise.all([
      dailyRows(bridge, kept, instrument, window, adjust, signal),
      // An ETF's name is on Sina's list, read alongside.
      instrument.kind === "fund" ? funds?.name(instrument, signal) : undefined,
    ]);
    const clock = now();
    const today = marketDay(clock);
    const closed = minutesInBeijing(clock) >= CLOSE_MINUTES;
    const bars: DailyBar[] = rows
      .filter((bar) => bar.date >= window.from && bar.date <= window.to)
      // The session under way is not a daily bar yet.
      .filter((bar) => bar.date < today || (bar.date === today && closed))
      .map((bar) => ({ ...bar, revision: bar.date < today ? "final" : "provisional" }));
    if (!bars.length && !rows.length) {
      throw new DataError("no_data", `akshare has no daily bars for ${instrument.key}`, { source: SOURCE });
    }
    return {
      instrument: describe(instrument, names),
      price_basis: PRICE_BASIS[adjust],
      bars,
      coverage: {
        from: bars[0]?.date ?? null,
        through: bars.at(-1)?.date ?? null,
        // A suspended session has no bar on any of these sites, so whether sessions are missing is not known.
        complete: null,
        missing_sessions: 0,
      },
      earlier_end: rows.some((bar) => bar.date < window.from) ? addDays(window.from, -1) : null,
    };
  };

  const indexQuotes = shared<Map<string, Record<string, unknown>>>(SNAPSHOT_MS, clockMs);

  const quote: Prices["quote"] = async (key, signal) => {
    const instrument = priced(key);
    const clock = now();
    if (instrument.kind === "index") {
      const rows = await indexQuotes(
        "sina",
        async () =>
          new Map(
            records(await bridge.call("index_zh_spot_sina", {}, signal)).map((row) => [
              String(row.代码),
              row,
            ]),
          ),
        signal,
      );
      return {
        ...readAt(fromIndexRow(instrument, rows), clock),
        instrument: describe(instrument, names),
        market_state: marketState(clock),
      };
    }
    const listing = instrument;
    const described = describe(listing, names);
    const lastOf = async () =>
      lastClose(
        listing,
        await daily(
          key,
          { from: addDays(marketDay(clock), -20), to: marketDay(clock), adjust: "none" },
          signal,
        ),
      );
    if (listing.kind === "fund") {
      const quoted = await firstAnswer(
        [...(funds ? [() => (funds as ReturnType<typeof etfs>).quote(listing, signal)] : []), lastOf],
        signal,
      );
      return {
        ...readAt(quoted, clock),
        instrument: {
          ...describe(listing, names),
          ...(quoted.instrument?.name ? { name: quoted.instrument.name } : {}),
        },
        market_state:
          quoted.quote_kind === "last" ? marketState(clock) : (quoted.market_state ?? marketState(clock)),
      };
    }
    const attempts: (() => Promise<Quote>)[] = [
      async () => fromOrderBook(await bridge.call("stock_bid_ask_em", { symbol: listing.code }, signal)),
      async () => fromSnapshot(listing, await snapshot(signal)),
      lastOf,
    ];
    const quoted = await firstAnswer(attempts, signal);
    return {
      ...readAt(quoted, clock),
      instrument: { ...described, ...(quoted.instrument?.name ? { name: quoted.instrument.name } : {}) },
      market_state:
        quoted.quote_kind === "last" ? marketState(clock) : (quoted.market_state ?? marketState(clock)),
    };
  };

  return { daily, quote };
}

/** The instrument as answers describe it: key, Chinese name when known, currency, venue. */
export function describe(instrument: Listing | IndexSeries | Fund, names: CodeNames): Instrument {
  if (instrument.kind === "index") {
    return {
      key: instrument.key,
      name: instrument.name,
      currency: "CNY",
      classification: { instrument_type: "index" },
    };
  }
  return {
    key: instrument.key,
    name: (instrument.kind === "fund" ? etfName(instrument.code) : names.peek(instrument.code)) ?? null,
    currency: "CNY",
    venue: instrument.venue === "XSHG" ? "Shanghai Stock Exchange" : "Shenzhen Stock Exchange",
    classification: { instrument_type: instrument.kind === "fund" ? "etf" : "stock" },
  };
}

/** Daily bars from the first site that answers. */
async function dailyRows(
  bridge: AkshareBridge,
  kept: Kept,
  instrument: Listing | IndexSeries | Fund,
  window: { from: string; to: string },
  adjust: Adjust,
  signal?: AbortSignal,
): Promise<Bar[]> {
  const start_date = window.from.replaceAll("-", "");
  const end_date = window.to.replaceAll("-", "");
  const symbol = sinaSymbol(instrument);
  if (instrument.kind === "index") {
    return firstAnswer(
      [
        () =>
          kept.window(
            `${instrument.key}|${start_date}|${end_date}`,
            async () =>
              records(await bridge.call("index_zh_daily_em", { symbol, start_date, end_date })).map(
                lotsToShares(englishBar),
              ),
            signal,
          ),
        // The whole history, filtered by the caller, so kept for any window.
        () =>
          kept.history(
            instrument.key,
            () =>
              firstAnswer([
                async () => records(await bridge.call("index_zh_daily_tx", { symbol })).map(englishBar),
                async () => records(await bridge.call("index_zh_daily_sina", { symbol })).map(englishBar),
              ]),
            signal,
          ),
      ],
      signal,
    );
  }
  const flag = AKSHARE_ADJUST[adjust];
  if (instrument.kind === "fund") {
    // Eastmoney's ETF bars are behind push2his, which refuses this client: Sina's, then Tencent's.
    return kept.window(
      `${instrument.key}|${start_date}|${end_date}`,
      () =>
        firstAnswer([
          async () =>
            records(
              await bridge.call("stock_zh_a_hist_sina", { symbol, start_date, end_date, adjust: "" }),
            ).map(englishBar),
          async () =>
            records(
              await bridge.call("stock_zh_a_hist_tx", { symbol, start_date, end_date, adjust: "" }),
            ).map(englishBar),
        ]),
      signal,
    );
  }
  return kept.window(
    `${instrument.key}|${start_date}|${end_date}|${adjust}`,
    () =>
      firstAnswer([
        async () =>
          records(
            await bridge.call("stock_zh_a_hist_em", {
              symbol: instrument.code,
              period: "daily",
              start_date,
              end_date,
              adjust: flag,
            }),
          ).map(eastmoneyBar),
        async () =>
          records(
            await bridge.call("stock_zh_a_hist_sina", { symbol, start_date, end_date, adjust: flag }),
          ).map(englishBar),
        async () =>
          records(
            await bridge.call("stock_zh_a_hist_tx", { symbol, start_date, end_date, adjust: flag }),
          ).map(englishBar),
      ]),
    signal,
  );
}

/** Sina's and Tencent's columns: volume in shares. */
function englishBar(row: Record<string, unknown>): Bar {
  return {
    date: String(row.date).slice(0, 10),
    open: numberOf(row.open),
    high: numberOf(row.high),
    low: numberOf(row.low),
    close: numberOf(row.close),
    volume: numberOf(row.volume),
  };
}

/** A bar read by `read` whose volume is in lots of 100 shares (Eastmoney's), in shares. */
function lotsToShares(read: (row: Record<string, unknown>) => Bar) {
  return (row: Record<string, unknown>): Bar => {
    const bar = read(row);
    return { ...bar, volume: typeof bar.volume === "number" ? bar.volume * 100 : null };
  };
}

/** Eastmoney's columns: volume in lots of 100 shares. */
function eastmoneyBar(row: Record<string, unknown>): Bar {
  const lots = numberOf(row.成交量);
  return {
    date: String(row.日期).slice(0, 10),
    open: numberOf(row.开盘),
    high: numberOf(row.最高),
    low: numberOf(row.最低),
    close: numberOf(row.收盘),
    volume: lots === null ? null : lots * 100,
  };
}

/**
 * A live quote with when it was read: the sites give no trade time. A price traded today is today's
 * session's (on a trading day); a last close keeps the session its source names.
 */
function readAt(quote: Quote, clock: Date): Quote {
  const today = marketDay(clock);
  const traded = quote.quote_kind === "last" && isTradingDay(today) !== false;
  return {
    ...quote,
    ...(traded && !quote.session_date ? { session_date: today } : {}),
    ...(quote.price_time
      ? {}
      : {
          field_states: {
            ...quote.field_states,
            price_time: {
              reason: `the source gives no trade time; read at ${beijingClock(clock)} Beijing time`,
            },
          },
        }),
  };
}

/** An index's row of Sina's index quotes as a quote. */
function fromIndexRow(index: IndexSeries, rows: Map<string, Record<string, unknown>>): Quote {
  const row = rows.get(`${index.exchange}${index.code}`);
  if (!row)
    throw new DataError("unavailable", `Sina's index quotes have no ${index.name}`, { source: SOURCE });
  return {
    quote_kind: "last",
    price: numberOf(row.最新价),
    price_basis: "index points",
    previous_close: numberOf(row.昨收),
    change: numberOf(row.涨跌额),
    change_percent: numberOf(row.涨跌幅),
    change_basis: "previous close",
    day: {
      open: numberOf(row.今开),
      high: numberOf(row.最高),
      low: numberOf(row.最低),
      amount: numberOf(row.成交额),
    },
  };
}

/** Eastmoney's order book (item, value pairs) as a quote. */
function fromOrderBook(data: unknown): Quote {
  const item = new Map(records(data).map((row) => [String(row.item), numberOf(row.value)]));
  const price = item.get("最新") ?? null;
  const previous = item.get("昨收") ?? null;
  const lots = item.get("总手") ?? null;
  if (price === null && previous === null) {
    throw new DataError("unavailable", "Eastmoney's order book had no prices", { source: SOURCE });
  }
  // No volume today: the price is the last close (suspended, or before the open).
  const traded = (lots ?? 0) > 0;
  return {
    quote_kind: traded ? "last" : "last_close",
    price: traded ? price : (previous ?? price),
    price_basis: PRICE_BASIS.none,
    ...(traded ? {} : { market_state: "no trades today (suspended, or before the open)" }),
    previous_close: previous,
    change: traded ? (item.get("涨跌") ?? null) : null,
    change_percent: traded ? (item.get("涨幅") ?? null) : null,
    change_basis: "previous close",
    day: {
      open: item.get("今开") ?? null,
      high: item.get("最高") ?? null,
      low: item.get("最低") ?? null,
      volume: lots === null ? null : lots * 100,
      limit_up: item.get("涨停") ?? null,
      limit_down: item.get("跌停") ?? null,
      amount: item.get("金额") ?? null,
    },
  };
}

/** One listing's row of Tencent's snapshot as a quote: price, change, name and market cap (in 亿 yuan). */
function fromSnapshot(listing: Listing, rows: Map<string, Record<string, unknown>>): Quote {
  const row = rows.get(sinaSymbol(listing));
  if (!row)
    throw new DataError("unavailable", `Tencent's snapshot has no ${listing.key}`, { source: SOURCE });
  const price = numberOf(row.zxj);
  const change = numberOf(row.zd);
  const suspended = String(row.state ?? "") === "S";
  const cap = numberOf(row.zsz);
  return {
    instrument: { name: row.name ? String(row.name) : null },
    quote_kind: suspended ? "last_close" : "last",
    price,
    price_basis: PRICE_BASIS.none,
    ...(suspended ? { market_state: "suspended" } : {}),
    previous_close: price !== null && change !== null ? round(price - change) : null,
    change: suspended ? null : change,
    change_percent: suspended ? null : numberOf(row.zdf),
    change_basis: "previous close",
    market_cap: cap === null ? null : Math.round(cap * 1e8),
  };
}

/** The last daily bar as the last close, when no site gives a quote. */
function lastClose(listing: Listing | Fund, bars: DailyBars): Quote {
  const last = bars.bars.at(-1);
  if (!last)
    throw new DataError("no_data", `akshare has no recent price for ${listing.key}`, { source: SOURCE });
  const before = bars.bars.at(-2);
  return {
    quote_kind: "last_close",
    price: last.close ?? null,
    price_basis: PRICE_BASIS.none,
    session_date: last.date,
    market_state: "last close from daily bars (no live quote was available)",
    previous_close: before?.close ?? null,
    change_basis: "previous close",
    day: {
      open: last.open ?? null,
      high: last.high ?? null,
      low: last.low ?? null,
      volume: last.volume ?? null,
    },
  };
}

/** Tencent's snapshot of every A-share by Sina-style symbol, taken at most once a minute. */
function tencentSnapshot(
  bridge: AkshareBridge,
): (signal?: AbortSignal) => Promise<Map<string, Record<string, unknown>>> {
  let taken: { at: number; rows: Promise<Map<string, Record<string, unknown>>> } | undefined;
  return (signal) => {
    if (!taken || Date.now() - taken.at > SNAPSHOT_MS) {
      const rows = bridge
        .background("stock_zh_a_spot_tx", {})
        .then((data) => new Map(records(data).map((row) => [String(row.code), row])));
      const entry = { at: Date.now(), rows };
      taken = entry;
      rows.catch(() => {
        if (taken === entry) taken = undefined;
      });
    }
    const waiting = bridge.keep(taken.rows);
    if (!signal) return waiting;
    return Promise.race([
      waiting,
      new Promise<never>((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
      ),
    ]);
  };
}

/** The first answer of `attempts`; one that fails with the source's own trouble passes to the next. */
export async function firstAnswer<T>(
  attempts: readonly (() => Promise<T>)[],
  signal?: AbortSignal,
): Promise<T> {
  let last: unknown;
  for (const attempt of attempts) {
    try {
      return await attempt();
    } catch (error) {
      if (signal?.aborted || !(error instanceof DataError) || error.kind !== "unavailable") throw error;
      last = error;
    }
  }
  throw last;
}

function marketState(clock: Date): string {
  const minutes = minutesInBeijing(clock);
  const trading = isTradingDay(marketDay(clock));
  if (trading === false) return "closed (not a trading day)";
  // Without the calendar, a weekday's hours say regular even on a holiday.
  const weekday =
    trading ??
    !["Sat", "Sun"].includes(
      new Intl.DateTimeFormat("en-US", { timeZone: MARKET_ZONE, weekday: "short" }).format(clock),
    );
  return weekday && minutes >= OPEN_MINUTES && minutes < CLOSE_MINUTES ? "regular" : "closed";
}

/** A value as a number, or null when it is not one. */
export function numberOf(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "" && value.trim() !== "-") {
    const parsed = Number(value.replaceAll(",", ""));
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** "2026-12-09 14:32" in Beijing. */
function beijingClock(instant: Date): string {
  return new Date(instant.getTime() + 8 * 3600_000).toISOString().slice(0, 16).replace("T", " ");
}

/** Minutes past midnight in Beijing. */
export function minutesInBeijing(instant: Date): number {
  const [hours, minutes] = new Intl.DateTimeFormat("en-GB", {
    timeZone: MARKET_ZONE,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })
    .format(instant)
    .split(":")
    .map(Number);
  return (hours ?? 0) * 60 + (minutes ?? 0);
}
