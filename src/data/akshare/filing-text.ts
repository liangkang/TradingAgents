// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * An A-share announcement's text, from cninfo's PDF (read page by page in the Python child, with pypdf),
 * for filing_section: the whole (`full`), or for a periodic report the part an SEC section stands for:
 *
 * - mdna: 管理层讨论与分析 (or the older 经营情况讨论与分析, 董事会报告);
 * - business: 公司业务概要 where a report has it, else the management discussion's opening parts (the
 *   industry and the business), up to its third;
 * - risk_factors: the risks the company says it faces (可能面对的风险, 面临的风险...), to the next heading
 *   of their level;
 * - financial_statements: 财务报告, or a quarterly report's 财务报表.
 *
 * The text is cleaned of what each page repeats (the report's name, page numbers) and of the breaks a PDF
 * puts at the end of each printed line; tables stay as the PDF lays them out, a row to a line where it can.
 */
import type { FilingSectionName } from "../capabilities.js";
import { DataError } from "../errors.js";
import { type AkshareBridge, records } from "./bridge.js";
import { SOURCE } from "./listing.js";
import { shared } from "./shared.js";

/** A section an A-share announcement is read by: an SEC section's counterpart, or the whole. */
export type AnnouncementSection = FilingSectionName | "full";

/** A text read is kept this long: an agent reads a report part by part. */
const KEEP_MS = 6 * 3600_000;

export function announcementText(bridge: AkshareBridge, now: () => Date) {
  const texts = shared<string>(KEEP_MS, () => now().getTime());
  return {
    /** The announcement's whole text, cleaned. */
    text(day: string, id: string, signal?: AbortSignal): Promise<string> {
      return texts(
        id,
        async () =>
          cleaned(
            records(await bridge.call("cninfo_pdf_pages", { day, announcement_id: id }, signal)).map((row) =>
              String(row.text ?? ""),
            ),
          ),
        signal,
      );
    },
  };
}

/**
 * Whether a PDF's text reads as text: a PDF whose fonts carry no map to characters gives other characters
 * than it shows (an H-share notice set in such fonts reads as noise). Most of a Chinese announcement is
 * Chinese characters, ASCII and the CJK punctuation.
 */
export function readable(text: string): boolean {
  const letters = [...text.replace(/\s+/g, "")];
  if (!letters.length) return false;
  const usual = letters.filter((char) =>
    /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef\x21-\x7e“”‘’—…·•√□■◆●％]/.test(char),
  );
  return usual.length / letters.length >= 0.8;
}

/** Pages' text as one: lines every page repeats and page numbers dropped, printed lines joined. */
export function cleaned(pages: readonly string[]): string {
  const split = pages.map((page) =>
    page
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+/g, " ").trim())
      .filter(Boolean),
  );
  // A line on a third of the pages or more (and on two at least) is a running head or foot.
  const counts = new Map<string, number>();
  for (const lines of split) for (const line of new Set(lines)) counts.set(line, (counts.get(line) ?? 0) + 1);
  const running = new Set(
    [...counts].filter(([, count]) => count >= 2 && count >= pages.length / 3).map(([line]) => line),
  );
  const lines = split
    .flat()
    .filter((line) => !running.has(line) && !/^(第\s*)?\d+\s*(\/\s*\d+|页)?\s*(共\s*\d+\s*页)?$/.test(line));
  const joined: string[] = [];
  for (const line of lines) {
    const last = joined.at(-1);
    if (last !== undefined && continues(last, line)) joined[joined.length - 1] = `${last}${line}`;
    else joined.push(line);
  }
  return joined.join("\n");
}

/** Whether `next` carries on `line`'s sentence: a full printed line of prose, cut mid-sentence. */
function continues(line: string, next: string): boolean {
  if (line.length < 28 || HEADING.test(next)) return false;
  if (/[。！？；：:」”）)]$/.test(line)) return false;
  // Rows of figures are a table's: each stays a line.
  const digits = (text: string) => (text.match(/[\d,.%-]/g) ?? []).length / text.length;
  return digits(line) < 0.3 && digits(next) < 0.3;
}

/** A heading's start: 第三节, 一、, （一）, (1), 1、 */
const HEADING =
  /^(第[一二三四五六七八九十]+[节章]|[一二三四五六七八九十]+、|[（(][一二三四五六七八九十\d]+[)）]|\d+[、.．]\s*\S)/;
/** A part (第三节 管理层讨论与分析) as a line of the body, not of the contents (which runs on with dots). */
const PART = /^第[一二三四五六七八九十]+节\s*(\S.*)$/;

/** The text of `section` in an announcement's whole text, or none when it has no such part. */
export function sectionText(text: string, section: AnnouncementSection): string | undefined {
  if (section === "full") return text;
  const lines = text.split("\n");
  const parts = partsOf(lines);
  const part = (title: RegExp) => parts.find((one) => title.test(one.title));
  const slice = (from: number, to: number) => lines.slice(from, to).join("\n").trim() || undefined;
  switch (section) {
    case "mdna": {
      const found = part(/管理层讨论与分析|经营情况讨论与分析|董事会报告/);
      return found ? slice(found.from, found.to) : undefined;
    }
    case "business": {
      const summary = part(/公司业务概要/);
      if (summary) return slice(summary.from, summary.to);
      const discussion = part(/管理层讨论与分析|经营情况讨论与分析/);
      if (!discussion) return undefined;
      const third = lines.findIndex(
        (line, i) => i > discussion.from && i < discussion.to && /^三、/.test(line),
      );
      return slice(discussion.from, third > 0 ? third : discussion.to);
    }
    case "risk_factors": {
      // The last mention as a heading: the first ones are the contents' and the notice's pointers to it.
      const at = lines.findLastIndex(
        (line) =>
          line.length <= 40 &&
          /(可能面[对临]的.{0,4}风险|面临的.{0,6}风险|风险因素)/.test(line) &&
          !/\.{4,}|…{2,}/.test(line),
      );
      if (at < 0) return undefined;
      const level = levelOf(lines[at] as string);
      const end = lines.findIndex(
        (line, i) => i > at && (PART.test(line) || (level !== undefined && levelOf(line) === level)),
      );
      return slice(at, end > 0 ? end : lines.length);
    }
    case "financial_statements": {
      const report = part(/财务报告/);
      if (report) return slice(report.from, report.to);
      const at = lines.findLastIndex((line) => /^[一二三四五六七八九十]+、\s*(季度)?财务报表/.test(line));
      return at >= 0 ? slice(at, lines.length) : undefined;
    }
    default:
      return undefined;
  }
}

/** A heading's level: 一、 is one kind, （一） another, (1) a third; none for a line that is not one. */
function levelOf(line: string): string | undefined {
  if (/^[一二三四五六七八九十]+、/.test(line)) return "一、";
  if (/^[（(][一二三四五六七八九十]+[)）]/.test(line)) return "（一）";
  if (/^[（(]\d+[)）]/.test(line)) return "(1)";
  if (/^\d+[、.．]/.test(line)) return "1、";
  return undefined;
}

/** A report's parts (第一节...) in the body, each from its heading to the next part's. */
function partsOf(lines: readonly string[]): { title: string; from: number; to: number }[] {
  const heads = lines.flatMap((line, i) => {
    const title = PART.exec(line)?.[1];
    // The contents list each part with dots and its page: not a heading of the body.
    return title && !/\.{4,}|…{2,}|\s\d+$/.test(line) ? [{ title, from: i }] : [];
  });
  // A part named twice: the body's is the last.
  const body = heads.filter((one, i) => !heads.slice(i + 1).some((later) => later.title === one.title));
  return body.map((one, i) => ({ ...one, to: body[i + 1]?.from ?? lines.length }));
}

/** The refusal for a section an announcement does not have. */
export function noSection(section: AnnouncementSection, title: string): DataError {
  return new DataError(
    "invalid",
    `${title} has no ${section} part that can be found; read section full (the whole announcement) instead`,
    { source: SOURCE, retry: "change_request" },
  );
}
