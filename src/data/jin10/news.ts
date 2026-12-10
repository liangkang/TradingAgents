// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * Jin10's news (金十数据) as China news reads it (src/data/akshare/news.ts):
 *
 * - flash news (快讯) back from a moment: Jin10's page cursor is a time, so a run as of a past moment reads
 *   the items just before it, as far back as Jin10 keeps them (about two days);
 * - a search in words: its articles (a page) and then its flash news (up to 150, about the last day)
 *   that match, each newest first;
 * - an article read whole, by its id.
 *
 * Times are Beijing's at the source, answered in UTC.
 */
import { DataError } from "../errors.js";
import { JIN10, type Jin10Client } from "./client.js";

export type Jin10Article = {
  id: string;
  title: string | null;
  publisher: string;
  url: string | null;
  published_at: string | null;
  time_kind: "published";
  annotations: { summary: string | null };
};

export type Jin10ArticleDetail = Jin10Article & {
  available_at: string | null;
  topics: string[];
  instruments: string[];
  events: never[];
  figures: never[];
  quotations: never[];
};

const PUBLISHER = "金十数据";
/** An article's text is cut here: enough to read its argument, not a whole report. */
const ARTICLE_CHARS = 6000;
export const JIN10_ID = /^jin10:(flash|news):/;

export function jin10News(client: Jin10Client) {
  return {
    /** Flash news published before `beforeSeconds` (the epoch's seconds): a page of 20, newest first. */
    async flash(
      beforeSeconds: number,
      signal?: AbortSignal,
    ): Promise<{ items: Jin10Article[]; more: boolean }> {
      const data = (await client.call(
        "list_flash",
        { cursor: String(beforeSeconds * 1000) },
        signal,
      )) as Page;
      return { items: (data?.items ?? []).flatMap(flashItem), more: Boolean(data?.has_more) };
    },

    /**
     * Articles that match `keyword`, then flash news that match, each newest first: the flash items are
     * many (up to 150) and would bury the few articles.
     */
    async search(keyword: string, signal?: AbortSignal): Promise<Jin10Article[]> {
      const [flash, articles] = await Promise.allSettled([
        client.call("search_flash", { keyword }, signal),
        client.call("search_news", { keyword }, signal),
      ]);
      if (flash.status === "rejected" && articles.status === "rejected") throw flash.reason;
      return [
        ...newestFirst(
          articles.status === "fulfilled" ? ((articles.value as Page)?.items ?? []).flatMap(newsItem) : [],
        ),
        ...newestFirst(
          flash.status === "fulfilled" ? ((flash.value as Page)?.items ?? []).flatMap(flashItem) : [],
        ),
      ];
    },

    /** An article by its id (`jin10:news:<n>`), its text whole up to a few thousand characters. */
    async article(id: string, signal?: AbortSignal): Promise<Jin10ArticleDetail> {
      const number = /^jin10:news:(\d+)$/.exec(id)?.[1];
      if (!number) {
        throw new DataError(
          "invalid",
          "a Jin10 flash item is read in the news list: it is whole there; only Jin10's articles (jin10:news:…) are read here",
          { source: JIN10, retry: "never" },
        );
      }
      const data = (await client.call("get_news", { id: number }, signal)) as Record<string, unknown> | null;
      if (!data?.title && !data?.content) {
        throw new DataError("no_data", `Jin10 has no article ${number}`, { source: JIN10 });
      }
      const body = plain(text(data.content) ?? "");
      const intro = text(data.introduction);
      const summary = [intro, body.length > ARTICLE_CHARS ? `${body.slice(0, ARTICLE_CHARS)}…` : body]
        .filter(Boolean)
        .join("\n\n");
      const published = utcOfOffset(text(data.time));
      return {
        id,
        title: text(data.title),
        publisher: PUBLISHER,
        url: text(data.url),
        published_at: published,
        time_kind: "published",
        annotations: { summary: summary || null },
        available_at: published,
        topics: [],
        instruments: [],
        events: [],
        figures: [],
        quotations: [],
      };
    },
  };
}

type Page = { items?: Record<string, unknown>[]; has_more?: boolean; next_cursor?: string } | null;

/** One flash item: its text whole; many open with a 【title】. Its id is the number in its link. */
function flashItem(row: Record<string, unknown>): Jin10Article[] {
  const body = plain(text(row.content) ?? "");
  const url = text(row.url);
  const published = utcOfOffset(text(row.time));
  const key = url ? /detail\/(\d+)/.exec(url)?.[1] : undefined;
  if (!body || !published) return [];
  return [
    {
      id: `jin10:flash:${key ?? published}`,
      title: headline(body),
      publisher: PUBLISHER,
      url,
      published_at: published,
      time_kind: "published",
      annotations: { summary: body },
    },
  ];
}

/** One article in a list: its title and introduction; article reads it whole. */
function newsItem(row: Record<string, unknown>): Jin10Article[] {
  const id = text(row.id);
  const title = text(row.title);
  if (!id || !title) return [];
  return [
    {
      id: `jin10:news:${id}`,
      title,
      publisher: PUBLISHER,
      url: text(row.url),
      published_at: utcOfOffset(text(row.time)),
      time_kind: "published",
      annotations: { summary: text(row.introduction) },
    },
  ];
}

function newestFirst(items: Jin10Article[]): Jin10Article[] {
  return [...items].sort((a, b) => ((a.published_at ?? "") < (b.published_at ?? "") ? 1 : -1));
}

/** A flash item's 【title】, or its first sentence. */
function headline(body: string): string {
  const titled = /^【([^】]+)】/.exec(body)?.[1];
  if (titled) return titled;
  const first = /^[^。！？]*[。！？]?/.exec(body)?.[0] ?? body;
  return first.length > 80 ? `${first.slice(0, 80)}…` : first;
}

/** "2026-12-11T00:33:13+08:00" in UTC: "2026-12-10T16:33:13Z". */
export function utcOfOffset(time: string | null): string | null {
  if (!time) return null;
  const instant = new Date(time.includes("T") ? time : `${time.replace(" ", "T")}+08:00`);
  return Number.isNaN(instant.getTime()) ? null : instant.toISOString().replace(".000Z", "Z");
}

/** Text without markup: Jin10's items may carry HTML tags and entities. */
function plain(value: string): string {
  return value
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .trim();
}

function text(value: unknown): string | null {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed ? trimmed : null;
}
