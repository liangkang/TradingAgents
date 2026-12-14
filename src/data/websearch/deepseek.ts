// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * Web search through DeepSeek's search tool (`POST https://api.deepseek.com/v1/tools/search`): pages from
 * anywhere on the web for a query in words, Chinese or English, ranked by relevance, each with its title,
 * site, publishing time, link, summary and text.
 *
 * - The key: `DEEPSEEK_API_KEY`, else the `deepseek` field of credentials.json, the same key the app uses
 *   for DeepSeek's models. `TRADINGAGENTS_WEB_SEARCH=off` turns search off even with a key.
 * - The search takes no dates (2026-12-14: a date range is ignored), so a run as of a past day keeps the
 *   pages published before it whose text names no later day (an answer added since, an update), and drops
 *   the ones it cannot date; it asks for twice as many to have enough.
 * - A page's text is kept a while by its id (`web:<hash of its link>`), for reading after the search.
 * - Searches are paid by the key's owner: one process makes at most `MOST_SEARCHES`; a repeated search
 *   within minutes is answered from the last one.
 */
import { envName } from "../../config/env.js";
import { marketDay } from "../../contracts/market.js";
import { shared } from "../akshare/shared.js";
import { bounded } from "../bounded.js";
import { DataError } from "../errors.js";
import { storedKey } from "../stored-key.js";

export const WEB_SEARCH = "deepseek";
/** `off` turns web search off. */
export const WEB_SEARCH_ENV = envName("WEB_SEARCH");
export const DEEPSEEK_KEY_ENV = "DEEPSEEK_API_KEY";
const URL_DEFAULT = "https://api.deepseek.com/v1/tools/search";
const TIMEOUT_MS = 60_000;
/** An answer longer than this is the source misbehaving: 50 results with their text are about 400 KB. */
const MOST_BYTES = 4_000_000;
/** Searches one process makes: each is paid. */
export const MOST_SEARCHES = 100;
/** Results one search asks for, at most (the source gives up to 50). */
const MOST_ASKED = 50;
const SEARCH_KEEP_MS = 10 * 60_000;
/** Pages kept for reading by id. */
const MOST_PAGES = 1_000;

export type WebPage = {
  id: string;
  title: string;
  site: string | null;
  /** The source's rating of the site (seen 3 and 4, higher the more authoritative). */
  authority: number | null;
  /** When it was published (ISO), as the source dates it; null when it does not. */
  published: string | null;
  /** That time's day in Beijing. */
  day: string | null;
  url: string;
  summary: string;
  content: string;
};

export type WebResults = {
  pages: WebPage[];
  /** Left out of a past run: pages published after its time, or whose text names a later day. */
  after_as_of: number;
  /** Left out of a past run: pages without a date. */
  undated: number;
  /** Whether the run is today's. */
  live: boolean;
};

export type WebSearch = {
  search(query: string, count: number, signal?: AbortSignal): Promise<WebResults>;
  /** A page found by an earlier search, by its id. */
  page(id: string): WebPage | undefined;
  /** Searches this process may still make. */
  left(): number;
};

/** DeepSeek's key for search; none when search is off or no key is set. */
export function webSearchKey(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env[WEB_SEARCH_ENV]?.trim().toLowerCase() === "off") return undefined;
  const given = env[DEEPSEEK_KEY_ENV]?.trim();
  return given || storedKey("deepseek", env);
}

/** Web search when a key is set; none otherwise. */
export function webSearchFromEnv(env: NodeJS.ProcessEnv = process.env): WebSearch | undefined {
  const key = webSearchKey(env);
  return key ? webSearch({ key }) : undefined;
}

export function webSearch(options: {
  key: string;
  url?: string;
  fetch?: typeof globalThis.fetch;
  /** The run's clock: its as-of time. */
  now?: () => Date;
  /** The wall clock. */
  realNow?: () => number;
}): WebSearch {
  const fetcher = options.fetch ?? globalThis.fetch;
  const now = options.now ?? (() => new Date());
  const realNow = options.realNow ?? Date.now;
  const searches = shared<WebPage[]>(SEARCH_KEEP_MS, realNow);
  const pages = new Map<string, WebPage>();
  let made = 0;

  async function ask(query: string, count: number, signal?: AbortSignal): Promise<WebPage[]> {
    if (made >= MOST_SEARCHES) {
      throw new DataError(
        "quota",
        `this run has made its ${MOST_SEARCHES} web searches (each is paid); use what they found`,
        { source: WEB_SEARCH, retry: "never" },
      );
    }
    made++;
    let response: Response;
    try {
      response = await fetcher(options.url ?? URL_DEFAULT, {
        method: "POST",
        headers: { Authorization: `Bearer ${options.key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ query, count, need_content: true }),
        signal: AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(signal ? [signal] : [])]),
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new DataError("unavailable", "DeepSeek's search could not be reached", { source: WEB_SEARCH });
    }
    if (response.status === 401 || response.status === 403) {
      throw new DataError(
        "rejected",
        `DeepSeek refused the key (${response.status}): check ${DEEPSEEK_KEY_ENV} or the deepseek key in credentials.json`,
        { source: WEB_SEARCH, status: response.status, retry: "never" },
      );
    }
    if (response.status === 402) {
      throw new DataError(
        "quota",
        "DeepSeek's balance has run out (402): top it up at platform.deepseek.com",
        {
          source: WEB_SEARCH,
          status: 402,
          retry: "never",
        },
      );
    }
    if (response.status === 429) {
      throw new DataError("rate_limited", "DeepSeek's search is limiting requests", {
        source: WEB_SEARCH,
        status: 429,
        retry: "later",
      });
    }
    if (!response.ok) {
      throw new DataError("unavailable", `DeepSeek's search answered ${response.status}`, {
        source: WEB_SEARCH,
        status: response.status,
      });
    }
    const body = (await bounded(
      response,
      MOST_BYTES,
      () => new DataError("unavailable", "DeepSeek's search answered too much", { source: WEB_SEARCH }),
    )
      .json()
      .catch((error: unknown) => {
        if (error instanceof DataError) throw error;
        return undefined;
      })) as { results?: unknown } | undefined;
    if (!body || !Array.isArray(body.results)) {
      throw new DataError("unavailable", "DeepSeek's search answered in a form not read here", {
        source: WEB_SEARCH,
      });
    }
    return body.results.flatMap((raw) => {
      const page = pageOf(raw);
      return page ? [page] : [];
    });
  }

  return {
    async search(query, count, signal) {
      const at = now();
      const live = marketDay(at) === marketDay(new Date(realNow()));
      const asked = Math.min(MOST_ASKED, live ? count : count * 2);
      const found = await searches(`${asked}/${query}`, () => ask(query, asked, signal), signal);
      let afterAsOf = 0;
      let undated = 0;
      const kept = found.filter((page) => {
        if (page.published === null) {
          if (live) return true;
          undated++;
          return false;
        }
        // A page dated before the run's day can carry what came after it: an answer added to a question
        // (互动易), an update. Its text naming a later day leaves it out too.
        if (Date.parse(page.published) > at.getTime() || (!live && namesLaterDay(page, marketDay(at)))) {
          afterAsOf++;
          return false;
        }
        return true;
      });
      for (const page of kept) {
        pages.delete(page.id);
        pages.set(page.id, page);
      }
      while (pages.size > MOST_PAGES) pages.delete(pages.keys().next().value as string);
      return { pages: kept.slice(0, count), after_as_of: afterAsOf, undated, live };
    },
    page: (id) => pages.get(id),
    left: () => Math.max(0, MOST_SEARCHES - made),
  };
}

function pageOf(raw: unknown): WebPage | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const row = raw as Record<string, unknown>;
  const url = text(row.url);
  const title = text(row.title);
  if (!url || !/^https?:\/\//.test(url) || !title) return undefined;
  const at = text(row.date);
  const published = at && !Number.isNaN(Date.parse(at)) ? new Date(at).toISOString() : null;
  return {
    id: `web:${hash(url.replace(/#.*$/, ""))}`,
    title,
    site: text(row.site_name),
    authority: typeof row.authority === "number" ? row.authority : null,
    published,
    day: published ? marketDay(new Date(published)) : null,
    url,
    summary: text(row.snippet) ?? text(row.summary) ?? "",
    content: text(row.content) ?? text(row.summary) ?? "",
  };
}

/** Whether a page's title, summary or text names a day after `day` (YYYY-MM-DD, 2026年10月9日, 2026/10/09). */
export function namesLaterDay(page: Pick<WebPage, "title" | "summary" | "content">, day: string): boolean {
  for (const match of `${page.title}\n${page.summary}\n${page.content}`.matchAll(
    /(20\d{2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})/g,
  )) {
    const [year, month, date] = [match[1], match[2], match[3]].map(Number) as [number, number, number];
    if (month < 1 || month > 12 || date < 1 || date > 31) continue;
    const named = `${year}-${String(month).padStart(2, "0")}-${String(date).padStart(2, "0")}`;
    if (named > day) return true;
  }
  return false;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** FNV-1a, 32 bits, as 8 hex digits: a short id for a link. */
function hash(value: string): string {
  let h = 0x811c9dc5;
  for (const char of value) {
    h ^= char.codePointAt(0) as number;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}
