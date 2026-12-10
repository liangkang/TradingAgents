// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * The economic calendar (财经日历) from Wallstreetcn (华尔街见闻), through the Python child: each region's
 * data releases and events (central bank meetings, speeches, auctions) with their Beijing time, importance
 * (1 to 4), and for a release its actual, forecast and previous values. Read by the economic_calendar tool.
 *
 * A run as of a past day sees no actual value released after its as-of time: the calendar today has it,
 * the run's day did not. The forecast is the consensus Wallstreetcn shows now, which may have moved since.
 */
import { marketDay } from "../../contracts/market.js";
import { DataError } from "../errors.js";
import { type AkshareBridge, records } from "./bridge.js";
import { SOURCE } from "./listing.js";
import { shared } from "./shared.js";

/** A range's calendar is kept this long: actual values come in as the day goes. */
const KEEP_MS = 10 * 60_000;
/** The longest range asked at once, in days. */
export const CALENDAR_MAX_DAYS = 31;
/** Events shown, the most important first within the range's order. */
const SHOWN = 60;
const DAY_MS = 86_400_000;

export type CalendarQuery = {
  /** The first and last Beijing days, YYYY-MM-DD; the as-of day and the week after it by default. */
  start?: string;
  end?: string;
  /** The least importance shown, 1 to 4 (4 the most). */
  minImportance?: number;
  /** Only these regions, as Wallstreetcn names them (中国, 美国, 欧元区...). */
  regions?: readonly string[];
};

export type CalendarEvent = {
  time: string;
  /** Beijing time; a day alone when the source has set no time for it. */
  beijing_time: string;
  region: string | null;
  event: string;
  importance: number | null;
  /** A release (data) or an event (a meeting, a speech). */
  kind: "data" | "event";
  actual: string | null;
  forecast: string | null;
  previous: string | null;
  /** The previous value as first published, when it has since been revised. */
  previous_first: string | null;
  link: string | null;
  /** The source's preview (前瞻): what is expected and why it matters, written before it. */
  preview: string | null;
};

export function economicCalendar(bridge: AkshareBridge, now: () => Date) {
  const kept = shared<Record<string, unknown>[]>(KEEP_MS, () => now().getTime());

  return {
    async events(query: CalendarQuery, call?: { signal?: AbortSignal }) {
      const asOf = now();
      const start = query.start ?? marketDay(asOf);
      const end = query.end ?? dayAfter(start, 7);
      const days = (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / DAY_MS + 1;
      if (!(days >= 1)) {
        throw new DataError("invalid", `the calendar's end ${end} is before its start ${start}`, {
          source: SOURCE,
          retry: "change_request",
        });
      }
      if (days > CALENDAR_MAX_DAYS) {
        throw new DataError("invalid", `the calendar is read ${CALENDAR_MAX_DAYS} days at most at once`, {
          source: SOURCE,
          retry: "change_request",
        });
      }
      const from = beijingMidnight(start);
      const until = beijingMidnight(dayAfter(end, 1));
      const rows = await kept(
        `${from}/${until}`,
        async () => records(await bridge.call("wscn_calendar", { start: from, end: until }, call?.signal)),
        call?.signal,
      );
      const least = query.minImportance ?? 1;
      const regions = query.regions?.length ? new Set(query.regions) : undefined;
      const all = rows
        .flatMap((row) => eventOf(row, asOf))
        .filter((one) => (one.importance ?? 0) >= least && (!regions || regions.has(one.region ?? "")))
        .sort((a, b) =>
          a.time < b.time ? -1 : a.time > b.time ? 1 : (b.importance ?? 0) - (a.importance ?? 0),
        );
      const shown = all.length > SHOWN ? mostImportant(all, SHOWN) : all;
      return {
        as_of: asOf.toISOString(),
        start,
        end,
        min_importance: least,
        ...(regions ? { regions: [...regions] } : {}),
        events_count: all.length,
        regions_count: countBy(all.map((one) => one.region ?? "?")),
        events: shown,
        ...(all.length > shown.length ? { not_shown: all.length - shown.length } : {}),
      };
    },
  };
}

/** One row of the calendar as an event, with an actual value released after `asOf` withheld. */
function eventOf(row: Record<string, unknown>, asOf: Date): CalendarEvent[] {
  const seconds = Number(row.time);
  const event = text(row.title);
  if (!Number.isFinite(seconds) || !event) return [];
  const at = new Date(seconds * 1000);
  const unit = text(row.unit) ?? "";
  const value = (field: unknown) => {
    const given = text(field);
    return given ? `${given}${unit}` : null;
  };
  const revised = value(row.revised);
  const importance = Number(row.importance);
  return [
    {
      time: at.toISOString().replace(".000Z", "Z"),
      beijing_time: timeSet(at) ? beijingTime(at) : beijingTime(at).slice(0, 10),
      region: text(row.country),
      event,
      importance: Number.isFinite(importance) ? importance : null,
      kind: row.kind === "FD" ? "data" : "event",
      actual: at.getTime() <= asOf.getTime() ? value(row.actual) : null,
      forecast: value(row.forecast),
      previous: revised ?? value(row.previous),
      previous_first: revised ? value(row.previous) : null,
      link: text(row.uri),
      preview: text(row.preview)?.replace(/^前瞻\s*[|｜]\s*/, "") ?? null,
    },
  ];
}

/**
 * Whether the source set a time for an event: one dated to a day alone is listed at 12:02 Beijing time,
 * a time no release is set at.
 */
function timeSet(at: Date): boolean {
  return beijingTime(at).slice(11) !== "12:02";
}

/** `count` of `events`, the most important kept, in their order. */
function mostImportant(events: CalendarEvent[], count: number): CalendarEvent[] {
  const kept = new Set([...events].sort((a, b) => (b.importance ?? 0) - (a.importance ?? 0)).slice(0, count));
  return events.filter((one) => kept.has(one));
}

function countBy(values: string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const value of values) counts[value] = (counts[value] ?? 0) + 1;
  return Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1]));
}

/** Seconds since the epoch at 00:00 Beijing time of `day` (YYYY-MM-DD). */
function beijingMidnight(day: string): number {
  return Date.parse(`${day}T00:00:00+08:00`) / 1000;
}

function dayAfter(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** "2026-12-10 21:30" in Beijing time. */
export function beijingTime(at: Date): string {
  return new Date(at.getTime() + 8 * 3_600_000).toISOString().slice(0, 16).replace("T", " ");
}

function text(value: unknown): string | null {
  const trimmed = typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
  return trimmed ? trimmed : null;
}
