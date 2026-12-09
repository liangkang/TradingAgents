// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * The A-share trading calendar through akshare, from Sina: every trading day since 1990 and through the
 * end of the year the exchanges have published. It is loaded when the provider starts and again each day;
 * until it is, and for a day past what it covers, whether a day trades is not known (`undefined`), and
 * callers fall back to the weekday.
 *
 * What is loaded is kept for the process, not per provider: trading days are facts of the market, and the
 * turn's calendar line (src/cn/calendar.ts) reads them without a provider at hand.
 */
import { marketDay } from "../../contracts/market.js";
import { type AkshareBridge, records } from "./bridge.js";

let loaded: { days: ReadonlySet<string>; first: string; last: string } | undefined;

/** Load the calendar in the background, once a day; failures are tried again on the next call. */
export function tradingCalendar(bridge: AkshareBridge, now: () => Date) {
  let asked: { day: string; work: Promise<void> } | undefined;
  const load = () => {
    const day = marketDay(now());
    if (asked?.day === day) return asked.work;
    const work = bridge.background("calendar_trade_date_hist_sina", {}).then((data) => {
      const days = records(data)
        .map((row) => String(row.trade_date ?? "").slice(0, 10))
        .filter((one) => /^\d{4}-\d{2}-\d{2}$/.test(one))
        .sort();
      if (days.length)
        loaded = { days: new Set(days), first: days[0] as string, last: days.at(-1) as string };
    });
    asked = { day, work };
    work.catch(() => {
      if (asked?.work === work) asked = undefined;
    });
    return work;
  };
  void load().catch(() => undefined);
  return { load };
}

/** Whether `day` (YYYY-MM-DD) is an A-share trading day; undefined when the calendar does not say. */
export function isTradingDay(day: string): boolean | undefined {
  if (!loaded || day < loaded.first || day > loaded.last) return undefined;
  return loaded.days.has(day);
}

/** The trading day before `day`, when the calendar covers it. */
export function tradingDayBefore(day: string): string | undefined {
  if (!loaded || day <= loaded.first || day > addDays(loaded.last, 1)) return undefined;
  for (let at = addDays(day, -1); at >= loaded.first; at = addDays(at, -1)) {
    if (loaded.days.has(at)) return at;
  }
  return undefined;
}

/** For tests: forget what was loaded, or load these days. */
export function setTradingDays(days: readonly string[] | undefined): void {
  const sorted = days ? [...days].sort() : [];
  loaded = sorted.length
    ? { days: new Set(sorted), first: sorted[0] as string, last: sorted.at(-1) as string }
    : undefined;
}

function addDays(day: string, days: number): string {
  const at = new Date(`${day}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}
