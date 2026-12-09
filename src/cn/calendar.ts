// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * The calendar line of a turn, in Beijing dates: the China fork's stand-in for src/engine/calendar.ts,
 * which stays as upstream wrote it (docs/cn-market.md). Dates are written out with their weekdays, so the
 * model reads them instead of working them out. Once the trading calendar is loaded, the line says whether
 * today is an A-share trading day and which was the last one before it.
 *
 * The lines go to the main agent and every sub-agent, so they also say which market a question that names
 * none is about (GLOSSARY.md: Default market).
 */
import { withWeekday } from "../contracts/index.js";
import { marketDay } from "../contracts/market.js";
import { isTradingDay, tradingDayBefore } from "../data/akshare/calendar.js";

const DAYS_BEFORE = 7;

function before(today: string): string {
  const start = Date.parse(`${today}T00:00:00Z`);
  return Array.from({ length: DAYS_BEFORE }, (_, i) =>
    withWeekday(new Date(start - (i + 1) * 86_400_000).toISOString().slice(0, 10)),
  ).join(", ");
}

/** The default market, as every agent is told it. */
export const DEFAULT_MARKET =
  "Default market: China's A-shares. A question that names no market or exchange is about China (大盘 means the SSE Composite and the CSI 300); A-shares are six-digit codes such as 600519 (or XSHG:600519), China's indices are series:cn.equity_index.<name>, and China's macro series are cn.<name>. A US-listed company, US data or another market is used when the user names it.";

/** The calendar lines for a turn run at `now`, and the default market. */
export function calendarContext(now: Date): string {
  const today = marketDay(now);
  return `Calendar (Beijing time): today is ${withWeekday(today)}${trading(today)}. The ${DAYS_BEFORE} days before: ${before(today)}.\n${DEFAULT_MARKET}`;
}

/** ", an A-share trading day; the one before was ...", or nothing when the calendar does not say. */
function trading(today: string): string {
  const open = isTradingDay(today);
  if (open === undefined) return "";
  const previous = tradingDayBefore(today);
  const last = previous ? `; the trading day before was ${withWeekday(previous)}` : "";
  return open ? `, an A-share trading day${last}` : `, not an A-share trading day${last}`;
}
