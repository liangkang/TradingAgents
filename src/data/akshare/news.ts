// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * China news through akshare: an A-share's articles from THS's news timeline of the stock (同花顺, when its
 * key is set: src/data/hithink/), paged back by time for months, each with a short excerpt; else (or when
 * THS fails) its latest articles from Eastmoney's news search (by the stock's name, which finds articles
 * about the company; by its code, which also finds data tables that list it, only until the name list is
 * loaded), only the latest (about ten), each with a short excerpt; and the
 * market's flash news (快讯): CLS's telegraph (财联社电报, the latest twenty) with Wallstreetcn's A-share
 * flash news (华尔街见闻, paged back by time for months), and Jin10's (金十数据, when its token is set:
 * src/data/jin10/), newest first, each item whole. A search in words is Jin10's, when it is set. They are not
 * classified by topic, event, tone or impact: a filter on those is not applied (the news overlay says so),
 * since refusing it would cost a skill that asks for "high impact" news its step. A question about another
 * market, or in words (`query`) other than Chinese with Jin10, is another source's.
 *
 * Times are Beijing time at the source, answered in UTC. An item published after the as-of time is not
 * shown. A stock's news as of a past time is THS's, from that time back; without THS it cannot be answered
 * before Eastmoney's oldest article (the site keeps no history). The market's is, from Wallstreetcn's, as
 * far back as it keeps.
 */
import type { News } from "../capabilities.js";
import { DataError } from "../errors.js";
import { thsCode } from "../hithink/client.js";
import { type HithinkArticle, type hithinkNews, offsetBefore } from "../hithink/news.js";
import { JIN10_ID, type jin10News } from "../jin10/news.js";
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
const ID = /^(em|cls|wscn|jin10|ths):/;
/** A cursor of a stock's THS news: its items published before THS's cursor (the epoch's seconds). */
const THS_CURSOR = /^ths:(\d+(?:\.\d+)?)$/;

/** Wallstreetcn's flash news of A-shares, read a page at a time back from a moment. */
const WSCN_CHANNEL = "a-stock-channel";
const WSCN_PAGE = 50;
/** A cursor this module gives: the market's items published before a moment (seconds since the epoch). */
const CURSOR = /^before:(\d+)$/;
/** A cursor of a search in words: the items after the first so many. */
const SEARCH_CURSOR = /^skip:(\d+)$/;

export function news(
  bridge: AkshareBridge,
  names: CodeNames,
  now: () => Date,
  jin10?: ReturnType<typeof jin10News>,
  ths?: ReturnType<typeof hithinkNews>,
) {
  const latest = shared<Article[]>(KEEP_MS, () => now().getTime());
  const thsPages = shared<{ items: HithinkArticle[]; next: string | null }>(KEEP_MS, () => now().getTime());

  /**
   * A stock's THS news up to the as-of time (or before a cursor's moment), a page, and the cursor of the
   * next; none when THS has nothing of it then, for Eastmoney's to stand in.
   */
  async function stockFromThs(
    listing: { code: string; venue: string },
    query: Parameters<News["articles"]>[0],
    cursor: string | undefined,
    signal?: AbortSignal,
  ): Promise<Articles | undefined> {
    const source = ths as ReturnType<typeof hithinkNews>;
    const asOf = now().toISOString();
    const until = query.until && query.until < asOf ? query.until : asOf;
    // From the minute after the as-of time, so a question's agents share the page; later items are left out.
    const offset = cursor ?? offsetBefore(Math.ceil((Date.parse(until) + 1) / 60_000) * 60_000);
    const code = thsCode(listing.code, listing.venue);
    const page = await thsPages(
      `${code}/${offset}/${query.limit}`,
      () => source.stock(code, offset, query.limit),
      signal,
    );
    const since = query.since;
    const shown = page.items
      .filter((one) => !one.published_at || one.published_at <= until)
      .filter((one) => !since || !one.published_at || one.published_at >= since);
    if (!shown.length && !cursor && !page.items.length) return undefined;
    const pastSince = since && page.items.some((one) => one.published_at && one.published_at < since);
    return {
      articles: shown,
      next_cursor: page.next && !pastSince ? `ths:${page.next}` : null,
    };
  }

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
    const [telegraph, flash, jin10Flash] = await Promise.allSettled([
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
      jin10 ? jin10Page(before, signal) : Promise.resolve({ items: [] as Article[], more: false }),
    ]);
    if (
      telegraph.status === "rejected" &&
      flash.status === "rejected" &&
      (!jin10 || jin10Flash.status === "rejected")
    ) {
      throw flash.reason;
    }
    const page = flash.status === "fulfilled" ? flash.value : [];
    const fromJin10 = jin10Flash.status === "fulfilled" ? jin10Flash.value : { items: [], more: false };
    const beforeIso = new Date(before * 1000).toISOString();
    const shown = newestFirst([
      ...(telegraph.status === "fulfilled" ? telegraph.value : []),
      ...page,
      ...fromJin10.items,
    ])
      .filter((one) => one.published_at && one.published_at < beforeIso && one.published_at <= until)
      .filter((one) => !query.since || (one.published_at as string) >= (query.since as string));
    if (!shown.length && !after && !query.since) {
      throw new DataError("unsupported", `akshare's China news reaches no further back than ${until}`, {
        source: SOURCE,
      });
    }
    const listed = shown.slice(0, query.limit);
    const last = listed.at(-1)?.published_at;
    // More when this page held more, or Wallstreetcn's page was full, or Jin10 has older ones.
    const more = last && (shown.length > listed.length || page.length >= WSCN_PAGE || fromJin10.more);
    return {
      articles: listed,
      next_cursor: more ? `before:${Math.floor(Date.parse(last) / 1000)}` : null,
    };
  }

  /** Jin10's flash page before a moment (seconds), kept like the others'. */
  const pages = shared<{ items: Article[]; more: boolean }>(KEEP_MS, () => now().getTime());
  function jin10Page(before: number, signal?: AbortSignal) {
    return pages(
      `jin10/${before}`,
      () => (jin10 as ReturnType<typeof jin10News>).flash(before, signal),
      signal,
    );
  }

  /** Jin10's flash news and articles matching words, up to the as-of time, a page at a time. */
  async function search(query: Parameters<News["articles"]>[0], signal?: AbortSignal): Promise<Articles> {
    const source = jin10 as ReturnType<typeof jin10News>;
    const words = (query.query as string).trim();
    const skip = query.after ? SEARCH_CURSOR.exec(query.after) : undefined;
    if (query.after && !skip) {
      throw new DataError("invalid", `${query.after} is not a cursor this search gave`, {
        source: SOURCE,
        retry: "never",
      });
    }
    const found = await latest(`jin10q/${words}`, () => source.search(words, signal), signal);
    const asOf = now().toISOString();
    const until = query.until && query.until < asOf ? query.until : asOf;
    const shown = found
      .filter((one) => one.published_at && one.published_at <= until)
      .filter((one) => !query.since || (one.published_at as string) >= (query.since as string));
    if (!found.length) {
      throw new DataError("unsupported", `Jin10 found nothing for "${words}"`, { source: SOURCE });
    }
    if (!shown.length && !query.since) {
      throw new DataError("unsupported", `Jin10's search reaches no further back than ${until}`, {
        source: SOURCE,
      });
    }
    const from = skip ? Number(skip[1]) : 0;
    const listed = shown.slice(from, from + query.limit);
    const next = from + listed.length;
    return { articles: listed, next_cursor: next < shown.length ? `skip:${next}` : null };
  }

  return {
    async articles(
      query: Parameters<News["articles"]>[0],
      call?: { signal?: AbortSignal },
    ): Promise<Articles> {
      // A listing that is not China's, or a search in words, is another source's.
      const listing = query.symbol ? listingOf(query.symbol) : undefined;
      if (!listing && query.query) {
        // Words in Chinese are Jin10's to search; others (an English search of US news) another source's.
        if (jin10 && /[一-鿿]/.test(query.query)) return search(query, call?.signal);
        throw new DataError("unsupported", "akshare's news is searched by Chinese words only, with Jin10", {
          source: SOURCE,
        });
      }
      if (!listing) return market(query, query.after, call?.signal);
      const thsCursor = query.after ? THS_CURSOR.exec(query.after)?.[1] : undefined;
      if (ths && (!query.after || thsCursor)) {
        try {
          const page = await stockFromThs(listing, query, thsCursor, call?.signal);
          if (page) return page;
        } catch (error) {
          // A page after THS's own cursor is THS's alone; the first page falls back to Eastmoney's.
          if (call?.signal?.aborted || thsCursor) throw error;
        }
      }
      if (query.after) {
        throw new DataError(
          "invalid",
          "a stock's China news from Eastmoney is served as one page, the latest; there are no older pages",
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

    /** An article served here is read in the list (its excerpt is all the source gives), but Jin10's. */
    async article(id: string, call?: { signal?: AbortSignal }) {
      if (jin10 && /^jin10:news:/.test(id)) return jin10.article(id, call?.signal);
      if (!ID.test(id) || (!jin10 && JIN10_ID.test(id))) {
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
export function newsNotes(
  symbol: string | undefined,
  filters: readonly string[] = [],
  words?: string,
): string[] {
  if (!symbol && words) {
    return [
      ...(filters.length ? [`Not classified: ${filters.join(", ")} not applied.`] : []),
      "A search in words from Jin10 (金十数据): its articles that match (newest first), then its flash news that match (up to 150, about the last day, newest first). A flash item is whole in the list; an article (id jin10:news:…) is read whole with article. Not rated for tone or impact.",
    ];
  }
  return [
    ...(filters.length
      ? [`China news is not classified: ${filters.join(", ")} not applied; these are simply the latest.`]
      : []),
    symbol
      ? "A stock's China news: ids ths:… are from THS's news timeline of the stock (同花顺, when its key is set), many publishers, newest first, each with an excerpt; page back with `after` (months). Ids em:… are from Eastmoney's news search for the stock's name: only its latest articles, no older pages. Some mention the stock only in passing."
      : "The China market's flash news (快讯): CLS's telegraph (财联社电报, its latest twenty), Wallstreetcn's A-share flash news (华尔街见闻) and, when its token is set, Jin10's (金十数据, global markets and macro, about two days back), newest first, each item whole; page back with `after` (Wallstreetcn's keep a few months). The same event may come from more than one.",
    "Not rated for tone or impact.",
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
