// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * A-share announcements through akshare, from cninfo (巨潮资讯), the exchanges' designated disclosure
 * site: every announcement a company made, newest first, by cninfo's categories (年报, 业绩预告,
 * 权益分派...). The SEC-shaped fields carry the announcement (docs/adr/0004): `form` is the category asked
 * for, or for a periodic report the report's name; `accession` is cninfo's announcement id; `cik` the
 * stock code. cninfo dates an announcement by day only.
 *
 * cninfo is searched by date range, whole: one call reads every announcement in the range. A list reads a
 * year back from its cursor (or from today), ten years when categories are asked for (they are few), and
 * pages older from where it stopped.
 *
 * An announcement's text (filing_section) is read from cninfo's PDF (src/data/akshare/filing-text.ts): the
 * whole, or a periodic report's part an SEC section stands for. Its PDF is filed under its day, which this
 * module knows from the lists it has read; one not listed yet is looked for in the company's last year and
 * its periodic reports of ten years.
 */
import { marketDay } from "../../contracts/market.js";
import type { Filings } from "../capabilities.js";
import { DataError } from "../errors.js";
import { type AkshareBridge, records } from "./bridge.js";
import {
  type AnnouncementSection,
  announcementText,
  noSection,
  readable,
  sectionText,
} from "./filing-text.js";
import { type Listing, listingOf, SOURCE } from "./listing.js";
import type { CodeNames } from "./names.js";
import { describe } from "./prices.js";
import { shared } from "./shared.js";

/** cninfo's announcement categories, as its search names them. */
export const CNINFO_CATEGORIES = [
  "年报",
  "半年报",
  "一季报",
  "三季报",
  "业绩预告",
  "权益分派",
  "董事会",
  "监事会",
  "股东大会",
  "日常经营",
  "公司治理",
  "中介报告",
  "首发",
  "增发",
  "股权激励",
  "配股",
  "解禁",
  "公司债",
  "可转债",
  "其他融资",
  "股权变动",
  "补充更正",
  "澄清致歉",
  "风险提示",
  "特别处理和退市",
  "退市整理期",
] as const;
export type CninfoCategory = (typeof CNINFO_CATEGORIES)[number];

/** What an announcement not asked for by category is called, unless it is a periodic report. */
export const ANNOUNCEMENT = "临时公告";

/** Days read back at once: a year of everything, ten of the categories asked for. */
const SPAN_DAYS = { all: 366, categories: 3653 };

/** cninfo starts in the 1990s: a list does not page older than this. */
const EARLIEST = "1990-01-01";

/** A search's answer is kept this long: paging through it reads it again. */
const KEEP_MS = 10 * 60_000;

type Announcement = { id: string; day: string; title: string; url: string | null };

type FilingList = Awaited<ReturnType<Filings["list"]>>["data"];
/** An announcement as listed: a filing, with its title (the filings overlay shows it). */
export type Announced = FilingList["data"][number] & { title: string };

/** The periodic reports' categories, searched for an announcement not yet listed. */
const PERIODIC: readonly CninfoCategory[] = ["年报", "半年报", "一季报", "三季报"];

export function filings(bridge: AkshareBridge, names: CodeNames, now: () => Date) {
  const searches = shared<Announcement[]>(KEEP_MS, () => now().getTime());
  const reader = announcementText(bridge, now);
  /** Every announcement listed so far, by id: its day files its PDF. */
  const known = new Map<string, Announcement>();

  /** Every announcement of one category (or all) in a range of days, newest first. */
  const search = (listing: Listing, category: string, from: string, to: string, signal?: AbortSignal) =>
    searches(
      `${listing.key}/${category}/${from}/${to}`,
      async () =>
        newestFirst(
          records(
            await bridge.call("stock_zh_a_disclosure_report_cninfo", {
              symbol: listing.code,
              market: "沪深京",
              category,
              start_date: from.replaceAll("-", ""),
              end_date: to.replaceAll("-", ""),
            }),
          ).flatMap(announcement),
        ).map((one) => {
          known.set(one.id, one);
          return one;
        }),
      signal,
    );

  /** An announcement by its id: listed already, or found in the last year or the periodic reports. */
  async function find(listing: Listing, id: string, signal?: AbortSignal): Promise<Announcement> {
    const today = marketDay(now());
    const tries = [
      () => search(listing, "", daysBefore(today, SPAN_DAYS.all), today, signal),
      ...PERIODIC.map(
        (category) => () => search(listing, category, daysBefore(today, SPAN_DAYS.categories), today, signal),
      ),
    ];
    for (const read of tries) {
      const hit = known.get(id);
      if (hit) return hit;
      await read();
    }
    const hit = known.get(id);
    if (hit) return hit;
    throw new DataError(
      "invalid",
      `${id} is not an announcement of ${listing.key} found here: list it with filings (its forms, and after to page back), then read it by the accession listed`,
      { source: SOURCE, retry: "change_request" },
    );
  }

  return {
    async list(
      symbol: string,
      query: { limit: number; forms?: string[]; after?: string },
      call?: { signal?: AbortSignal },
    ): Promise<FilingList & { data: Announced[] }> {
      const listing = listingOf(symbol);
      const categories = categoriesOf(query.forms);
      const cursor = query.after ? cursorOf(query.after) : undefined;
      const today = marketDay(now());
      const to = cursor && cursor.day < today ? cursor.day : today;
      const from = laterOf(EARLIEST, daysBefore(to, categories ? SPAN_DAYS.categories : SPAN_DAYS.all));
      const found = categories
        ? await Promise.all(
            categories.map(async (category) =>
              (await search(listing, category, from, to, call?.signal)).map((one) => ({
                ...one,
                form: category as string,
              })),
            ),
          )
        : [
            (await search(listing, "", from, to, call?.signal)).map((one) => ({
              ...one,
              form: periodicReport(one.title)?.form ?? ANNOUNCEMENT,
            })),
          ];
      // An announcement in two categories asked for is listed once, under the first.
      const seen = new Set<string>();
      const all = newestFirst(found.flat()).filter((one) => {
        if (seen.has(one.id)) return false;
        seen.add(one.id);
        return !cursor || before(one, cursor);
      });
      const page = all.slice(0, query.limit);
      const last = page.at(-1);
      // More in this range: from the last one shown. None: from where the range starts, unless that is
      // where cninfo starts.
      const next =
        all.length > page.length && last
          ? `${last.day}:${last.id}`
          : from > EARLIEST
            ? `${daysBefore(from, 1)}:`
            : null;
      return {
        instrument: describe(listing, names),
        succession: { registrants: [{ cik: listing.code, complete: true }], stopsAt: [] },
        data: page.map((one) => ({
          title: one.title,
          form: one.form,
          accession: one.id,
          cik: listing.code,
          predecessor: false,
          filed: one.day,
          accepted_at: one.day,
          report_date: periodicReport(one.title)?.end ?? null,
          url: one.url,
          sections: [],
        })),
        next_cursor: next,
      };
    },

    /**
     * An announcement's text: the whole (`full`), or a periodic report's part. Read whole as one page; the
     * filing_section tool shows it part by part.
     */
    async section(
      target: { symbol: string; accession: string; section: string },
      _query: { after?: string },
      call?: { signal?: AbortSignal },
    ) {
      const listing = listingOf(target.symbol);
      if (!/^\d{5,15}$/.test(target.accession)) {
        throw new DataError(
          "invalid",
          `${target.accession} is not a cninfo announcement id: give the accession filings lists for ${listing.key}`,
          { source: SOURCE, retry: "change_request" },
        );
      }
      const section = target.section as AnnouncementSection;
      if (section === "market_risk") {
        throw new DataError(
          "invalid",
          "an A-share report has no market risk part of its own: read risk_factors, or section full",
          { source: SOURCE, retry: "change_request" },
        );
      }
      const one = await find(listing, target.accession, call?.signal);
      if (one.day > marketDay(now())) {
        throw new DataError("invalid", `${one.title} was published on ${one.day}, after the as-of day`, {
          source: SOURCE,
          retry: "never",
        });
      }
      const whole = await reader.text(one.day, one.id, call?.signal);
      if (!whole.trim() || !readable(whole)) {
        throw new DataError(
          "unsupported",
          `${one.title}: its PDF's text cannot be read here (${whole.trim() ? "its fonts carry no map to characters" : "it is scanned images"}); its link opens it`,
          { source: SOURCE },
        );
      }
      const content = sectionText(whole, section);
      if (!content) throw noSection(section, one.title);
      return {
        form: periodicReport(one.title)?.form ?? ANNOUNCEMENT,
        accession: one.id,
        accepted_at: one.day,
        section,
        state: "available",
        content,
        chars: content.length,
        next_cursor: null,
      };
    },
  };
}

/** What a reader of an A-share filings list must know (the filings overlay says it). */
export function filingNotes(forms: readonly string[] | undefined): string[] {
  const notes = [
    "Announcements from cninfo (巨潮资讯), dated by the day cninfo lists them. filing_section reads one's text by its accession: section full for the whole, or for a periodic report mdna (管理层讨论与分析), business, risk_factors or financial_statements.",
  ];
  if (!forms?.length) {
    notes.push(
      `form is the periodic report's name (年报, 半年报, 一季报, 三季报) for a report or its summary, otherwise ${ANNOUNCEMENT}; ask by forms (cninfo's categories) to have each announcement's category.`,
    );
  }
  return notes;
}

/** The categories asked for, or undefined for every announcement; a name cninfo does not have is refused. */
function categoriesOf(forms: string[] | undefined): CninfoCategory[] | undefined {
  if (!forms?.length) return undefined;
  const unknown = forms.filter((form) => !(CNINFO_CATEGORIES as readonly string[]).includes(form));
  if (unknown.length) {
    throw new DataError(
      "invalid",
      `${unknown.join(", ")}: not a cninfo category; A-share forms are ${CNINFO_CATEGORIES.join(", ")}`,
      { source: SOURCE, retry: "change_request" },
    );
  }
  return [...new Set(forms)] as CninfoCategory[];
}

/** One row of cninfo's answer, or none when it has no date or id. */
function announcement(row: Record<string, unknown>): Announcement[] {
  const url = typeof row.公告链接 === "string" && row.公告链接 ? row.公告链接 : null;
  const id = url ? /announcementId=(\d+)/.exec(url)?.[1] : undefined;
  const day = /^\d{4}-\d{2}-\d{2}/.exec(String(row.公告时间 ?? ""))?.[0];
  if (!id || !day) return [];
  return [{ id, day, title: String(row.公告标题 ?? "").trim(), url }];
}

/**
 * The periodic report a title announces (or summarizes), with its period end: "贵州茅台2026年第三季度报告"
 * is the 三季报 for 2026-09-30. Notices about a report (its briefing, a correction) are not the report.
 */
export function periodicReport(title: string): { form: string; end: string } | undefined {
  const report =
    /(\d{4})\s*年\s*(年度|半年度|第一季度|第三季度|一季度|三季度)报告(全文|摘要)?(（[^）]*）|\([^)]*\))?$/.exec(
      title.replace(/\s+/g, ""),
    );
  if (!report) return undefined;
  const year = report[1] as string;
  const kind = report[2] as string;
  if (kind === "年度") return { form: "年报", end: `${year}-12-31` };
  if (kind === "半年度") return { form: "半年报", end: `${year}-06-30` };
  if (kind.includes("一")) return { form: "一季报", end: `${year}-03-31` };
  return { form: "三季报", end: `${year}-09-30` };
}

/** A cursor: the last day and id shown (`2026-08-15:1225475868`), or a day to list from (`2025-12-31:`). */
function cursorOf(after: string): { day: string; id: string } {
  const cursor = /^(\d{4}-\d{2}-\d{2}):(\d*)$/.exec(after);
  if (!cursor) {
    throw new DataError("invalid", `${after} is not a cursor this list gave`, {
      source: SOURCE,
      retry: "change_request",
    });
  }
  return { day: cursor[1] as string, id: cursor[2] as string };
}

/** Whether an announcement comes after the cursor in the list (it is older). */
function before(one: Announcement, cursor: { day: string; id: string }): boolean {
  if (one.day !== cursor.day) return one.day < cursor.day;
  // A day cursor lists that whole day.
  return cursor.id === "" || BigInt(one.id) < BigInt(cursor.id);
}

function newestFirst<T extends Announcement>(items: T[]): T[] {
  return [...items].sort((a, b) =>
    a.day !== b.day ? (a.day < b.day ? 1 : -1) : a.id === b.id ? 0 : BigInt(a.id) < BigInt(b.id) ? 1 : -1,
  );
}

function daysBefore(day: string, days: number): string {
  const at = new Date(`${day}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() - days);
  return at.toISOString().slice(0, 10);
}

function laterOf(a: string, b: string): string {
  return a > b ? a : b;
}
