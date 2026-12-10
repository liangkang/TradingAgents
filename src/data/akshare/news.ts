// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * China news through akshare: an A-share's latest articles from Eastmoney's news search (by the stock's
 * name, which finds articles about the company; by its code, which also finds data tables that list it,
 * only until the name list is loaded), only the latest (about ten), each with a short excerpt; and the
 * market's flash news (快讯): CLS's telegraph (财联社电报, the latest twenty) with Wallstreetcn's A-share
 * flash news (华尔街见闻, paged back by time for months), newest first, each item whole. They are not
 * classified by topic, event, tone or impact: a filter on those is not applied (the news overlay says so),
 * since refusing it would cost a skill that asks for "high impact" news its step. A question about another
 * market, or in words (`query`), is another source's.
 *
 * Times are Beijing time at the source, answered in UTC. An item published after the as-of time is not
 * shown. A stock's news as of a time before its oldest article cannot be answered here (the site keeps no
 * history); the market's is, from Wallstreetcn's, as far back as it keeps.
 */
import type { News } from "../capabilities.js";
import { DataError } from "../errors.js";
import type { AkshareBridge } from "./bridge.js";
import { records } from "./bridge.js";
import { listingOf, SOURCE } from "./listing.js";
import type { CodeNames } from "./names.js";
import { shared } from "./shared.js";

type Articles = Awaited<ReturnType<News["articles"]>>["data"];
type Article = Articles["articles"][number];

/** The latest articles are kept this long: a question's agents read the same news. */
const KEEP_MS = 3 * 60_000;

/** Ids of the articles served here: Eastmoney's by its page, CLS's by time and text, Wallstreetcn's by its id. */
const ID = /^(em|cls|wscn):/;

/** Wallstreetcn's flash news of A-shares, read a page at a time back from a moment. */
const WSCN_CHANNEL = "a-stock-channel";
const WSCN_PAGE = 50;
/** A cursor this module gives: the market's items published before a moment (seconds since the epoch). */
const CURSOR = /^before:(\d+)$/;

export function news(bridge: AkshareBridge, names: CodeNames, now: () => Date) {
  const latest = shared<Article[]>(KEEP_MS, () => now().getTime());

  /**
   * The market's flash news up to the as-of time (or before a cursor's moment): CLS's latest and a page of
   * Wallstreetcn's, merged newest first. One source failing leaves the other's; both failing is the
   * failure. Nothing at all before the moment means Wallstreetcn keeps no older items.
   */
  async function market(
    query: Parameters<News["articles"]>[0],
    after: string | undefined,
    signal?: AbortSignal,
  ): Promise<Articles> {
    const cursor = after ? CURSOR.exec(after) : undefined;
    if (after && !cursor) {
      throw new DataError("invalid", `${after} is not a cursor this news gave`, {
        source: SOURCE,
        retry: "never",
      });
    }
    const asOf = now().toISOString();
    const until = query.until && query.until < asOf ? query.until : asOf;
    // Items strictly before this moment, in seconds: the cursor's, or just after the as-of time.
    const before = cursor ? Number(cursor[1]) : Math.floor(Date.parse(until) / 1000) + 1;
    const [telegraph, flash] = await Promise.allSettled([
      latest(
        "cls",
        async () =>
          records(await bridge.call("stock_news_global_cls", { symbol: "全部" }, signal)).flatMap(cls),
        signal,
      ),
      latest(
        `wscn/${before}`,
        async () =>
          records(
            await bridge.call(
              "wscn_lives",
              { channel: WSCN_CHANNEL, cursor: before, limit: WSCN_PAGE },
              signal,
            ),
          ).flatMap(wallstreetcn),
        signal,
      ),
    ]);
    if (telegraph.status === "rejected" && flash.status === "rejected") throw flash.reason;
    const page = flash.status === "fulfilled" ? flash.value : [];
    const beforeIso = new Date(before * 1000).toISOString();
    const shown = newestFirst([...(telegraph.status === "fulfilled" ? telegraph.value : []), ...page])
      .filter((one) => one.published_at && one.published_at < beforeIso && one.published_at <= until)
      .filter((one) => !query.since || (one.published_at as string) >= (query.since as string));
    if (!shown.length && !after && !query.since) {
      throw new DataError("unsupported", `akshare's China news reaches no further back than ${until}`, {
        source: SOURCE,
      });
    }
    const listed = shown.slice(0, query.limit);
    const last = listed.at(-1)?.published_at;
    // More when this page held more, or Wallstreetcn's page was full (it has older ones).
    const more = last && (shown.length > listed.length || page.length >= WSCN_PAGE);
    return {
      articles: listed,
      next_cursor: more ? `before:${Math.floor(Date.parse(last) / 1000)}` : null,
    };
  }

  return {
    async articles(
      query: Parameters<News["articles"]>[0],
      call?: { signal?: AbortSignal },
    ): Promise<Articles> {
      // A listing that is not China's, or a search in words, is another source's.
      const listing = query.symbol ? listingOf(query.symbol) : undefined;
      if (!listing && query.query) {
        throw new DataError("unsupported", "akshare's news is not searched by words", { source: SOURCE });
      }
      if (!listing) return market(query, query.after, call?.signal);
      if (query.after) {
        throw new DataError(
          "invalid",
          "a stock's China news is served as one page, the latest; there are no older pages",
          {
            source: SOURCE,
            retry: "never",
          },
        );
      }
      const keyword = names.peek(listing.code)?.replace(/\s+/g, "") ?? listing.code;
      const all = await latest(
        `em/${keyword}`,
        async () =>
          records(await bridge.call("stock_news_em", { symbol: keyword }, call?.signal)).flatMap(eastmoney),
        call?.signal,
      );
      const asOf = now().toISOString();
      const oldest = all.reduce<string | undefined>(
        (first, one) => (one.published_at && (!first || one.published_at < first) ? one.published_at : first),
        undefined,
      );
      const until = query.until && query.until < asOf ? query.until : asOf;
      if (oldest && until < oldest) {
        throw new DataError(
          "unsupported",
          `akshare's China news is only the latest (from ${oldest}); none as of ${until}`,
          { source: SOURCE },
        );
      }
      const shown = newestFirst(all)
        .filter((one) => !one.published_at || one.published_at <= until)
        .filter((one) => !query.since || !one.published_at || one.published_at >= (query.since as string))
        .slice(0, query.limit);
      return { articles: shown, next_cursor: null };
    },

    /** An article served here is read in the list: its excerpt is all the source gives. */
    async article(id: string): Promise<never> {
      if (!ID.test(id)) {
        throw new DataError("unsupported", `${id} is not an article akshare served`, { source: SOURCE });
      }
      throw new DataError(
        "invalid",
        "a China article is read in the news list: its excerpt there is all the source gives, and its link opens the whole",
        { source: SOURCE, retry: "never" },
      );
    },
  };
}

/** What a reader of China news must know (the news overlay says it), with the filters not applied. */
export function newsNotes(symbol: string | undefined, filters: readonly string[] = []): string[] {
  return [
    ...(filters.length
      ? [`China news is not classified: ${filters.join(", ")} not applied; these are simply the latest.`]
      : []),
    symbol
      ? "China news from Eastmoney's news search for the stock's name: only its latest articles, each with an excerpt; some mention the stock only in passing."
      : "The China market's flash news (快讯): CLS's telegraph (财联社电报, its latest twenty) and Wallstreetcn's A-share flash news (华尔街见闻), newest first, each item whole; page back with `after` (Wallstreetcn's keep a few months). The same event may come from both.",
    symbol ? "Not rated for tone or impact; no older pages." : "Not rated for tone or impact.",
  ];
}

/** One article of Eastmoney's news search. */
function eastmoney(row: Record<string, unknown>): Article[] {
  const url = text(row.新闻链接);
  const page = url ? /\/(\d+)\.html/.exec(url)?.[1] : undefined;
  const title = text(row.新闻标题);
  if (!page || !title) return [];
  return [
    {
      id: `em:${page}`,
      title,
      publisher: text(row.文章来源),
      url,
      published_at: utcOf(text(row.发布时间)),
      time_kind: "published",
      annotations: { summary: text(row.新闻内容) },
    },
  ];
}

/** One telegraph of CLS: many have no title, only their text. */
function cls(row: Record<string, unknown>): Article[] {
  const body = text(row.内容);
  const day = text(row.发布日期)?.slice(0, 10);
  const time = text(row.发布时间);
  if (!body || !day || !time) return [];
  const title = text(row.标题) ?? headline(body);
  return [
    {
      id: `cls:${day.replaceAll("-", "")}${time.replaceAll(":", "")}:${digest(body)}`,
      title,
      publisher: "财联社",
      url: null,
      published_at: utcOf(`${day} ${time}`),
      time_kind: "published",
      annotations: { summary: body },
    },
  ];
}

/** One flash item of Wallstreetcn's: many have no title, only their text. Its time is the epoch's seconds. */
function wallstreetcn(row: Record<string, unknown>): Article[] {
  const body = text(row.text);
  const seconds = Number(row.time);
  if (!body || !row.id || !Number.isFinite(seconds)) return [];
  return [
    {
      id: `wscn:${row.id}`,
      title: text(row.title) ?? headline(body),
      publisher: "华尔街见闻",
      url: text(row.uri),
      published_at: new Date(seconds * 1000).toISOString().replace(".000Z", "Z"),
      time_kind: "published",
      annotations: { summary: body },
    },
  ];
}

/** A telegraph's first sentence, without CLS's dateline ("财联社12月9日电，"). */
function headline(body: string): string {
  const plain = body.replace(/^【[^】]*】/, "").replace(/^财联社\d+月\d+日电[，,]\s*/, "");
  const first = /^[^。！？]*[。！？]?/.exec(plain)?.[0] ?? plain;
  return first.length > 80 ? `${first.slice(0, 80)}…` : first;
}

/** Beijing time "2026-12-08 16:41:00" in UTC: "2026-12-08T08:41:00Z". */
export function utcOf(beijing: string | null): string | null {
  const at = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)/.exec(beijing ?? "");
  if (!at) return null;
  const time = (at[2] as string).length === 5 ? `${at[2]}:00` : (at[2] as string);
  const instant = new Date(`${at[1]}T${time}+08:00`);
  return Number.isNaN(instant.getTime()) ? null : instant.toISOString().replace(".000Z", "Z");
}

function newestFirst(articles: Article[]): Article[] {
  return [...articles].sort((a, b) => ((a.published_at ?? "") < (b.published_at ?? "") ? 1 : -1));
}

function text(value: unknown): string | null {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed ? trimmed : null;
}

/** A short, stable digest of a text (FNV-1a), to tell apart telegraphs of the same second. */
function digest(value: string): string {
  let hash = 0x811c9dc5;
  for (const char of value) {
    hash ^= char.codePointAt(0) as number;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}
