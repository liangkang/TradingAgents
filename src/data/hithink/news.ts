// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * THS's news (同花顺) as China news reads it (src/data/akshare/news.ts) when its key is set:
 *
 * - a stock's news timeline (个股分时新闻): articles about the stock from many publishers, newest first,
 *   each with a short excerpt. THS's page cursor is a time (the epoch's seconds), so a run as of a past
 *   moment starts just before it, and older pages go back months;
 * - a stock's abnormal moves explained (异动解读, for cn_flows' moves view): why it rose or fell sharply,
 *   hit its limit or swung, by day, as THS's AI summarises public news and filings.
 *
 * Times are answered in UTC.
 */
import type { HithinkClient } from "./client.js";

export type HithinkArticle = {
  id: string;
  title: string | null;
  publisher: string;
  url: string | null;
  published_at: string | null;
  time_kind: "published";
  annotations: { summary: string | null };
};

export const HITHINK_ID = /^ths:/;
/** A page of a stock's news, as large as THS allows. */
export const NEWS_PAGE_MAX = 100;
/** Abnormal moves are read over this many days to the as-of day, and so many shown. */
const MOVES_DAYS = 30;
const MOVES_SHOWN = 10;
/** THS's AI summaries end with a disclaimer, said once in the tool's notes instead. */
const DISCLAIMER = /\s*[（(]免责声明[:：][^）)]*[）)]\s*$/;

type Row = Record<string, unknown>;

export function hithinkNews(client: HithinkClient) {
  return {
    /**
     * A stock's news published before `offset` (THS's cursor, the epoch's seconds), newest first, and the
     * cursor of the page after; none when there is none.
     */
    async stock(
      thscode: string,
      offset: string,
      size: number,
      signal?: AbortSignal,
    ): Promise<{ items: HithinkArticle[]; next: string | null }> {
      const data = (await client.get(
        "/api/news/stock/timeline-list",
        { thscode, offset, size: Math.min(Math.max(size, 1), NEWS_PAGE_MAX) },
        signal,
      )) as { items?: Row[]; has_more?: boolean; offset?: unknown } | null;
      const items = (data?.items ?? []).flatMap(article);
      const next = typeof data?.offset === "string" && data.offset ? data.offset : null;
      return { items, next: data?.has_more && items.length ? next : null };
    },

    /** A stock's abnormal moves explained, in the days to `asOf`, as known by then, newest first. */
    async moves(thscode: string, asOf: Date, signal?: AbortSignal) {
      const end = beijingDay(asOf.getTime());
      const begin = beijingDay(asOf.getTime() - MOVES_DAYS * 86_400_000);
      const data = (await client.get(
        "/api/news/anomaly/analysis",
        { begin_date: begin, end_date: end, thscode },
        signal,
      )) as { items?: Row[] } | null;
      const known = (data?.items ?? [])
        .filter((row) => !row.domain || row.domain === "A_SHARES")
        .map((row) => {
          const published = numberOf(row.first_publish_time) ?? numberOf(row.create_time);
          const day = /[?&]date=(\d{4}-\d{2}-\d{2})/.exec(String(row.link_url ?? ""))?.[1];
          return {
            date: day ?? (published !== null ? beijingDay(published) : null),
            published_at: published !== null ? iso(published) : null,
            published_ms: published,
            move: text(row.tag_name),
            keywords: Array.isArray(row.key_word_list) ? row.key_word_list.map(String) : [],
            explanation: text(String(row.analysis_content ?? "").replace(DISCLAIMER, "")),
          };
        })
        .filter((one) => one.explanation && one.published_ms !== null && one.published_ms <= asOf.getTime())
        .sort((a, b) => (b.published_ms as number) - (a.published_ms as number));
      return {
        source: "THS" as const,
        from: begin,
        to: end,
        moves_count: known.length,
        moves: known.slice(0, MOVES_SHOWN).map(({ published_ms: _, ...one }) => one),
      };
    },
  };
}

/** One article of a stock's timeline. */
function article(row: Row): HithinkArticle[] {
  const id = text(row.id);
  const title = text(row.title);
  const published = numberOf(row.publish_time_ms);
  if (!id || !title) return [];
  return [
    {
      id: `ths:${id}`,
      title,
      publisher: text(row.source) ?? "同花顺",
      url: text(row.jump_url),
      published_at: published !== null ? iso(published) : null,
      time_kind: "published",
      annotations: { summary: text(String(row.summary ?? "").replace(/[　\s]+/g, " ")) },
    },
  ];
}

/** THS's cursor for the items published before `ms` (strictly). */
export function offsetBefore(ms: number): string {
  return `${Math.floor((ms - 1) / 1000) + 1}.0`;
}

function iso(ms: number): string {
  return new Date(ms).toISOString().replace(".000Z", "Z");
}

/** The Beijing day (yyyy-mm-dd) of a moment. */
function beijingDay(ms: number): string {
  return new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10);
}

function numberOf(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function text(value: unknown): string | null {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed ? trimmed : null;
}
