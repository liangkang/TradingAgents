// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * A-share financial statements through akshare, from Sina's copy of the periodic reports: every report
 * period since listing, consolidated, lines under their Chinese names (docs/adr/0003), in CNY.
 *
 * Income and cash flow statements are filed cumulative from January; three period types are served:
 *
 * - `quarterly`: each quarter's own three months (periods.ts), Q2 to Q4 by difference, each value naming
 *   both reports it comes from. Per-share lines are not differenced (the share count moves), and the
 *   cash balances of a cash flow statement are balances, not flows: the end balance is the report's, the
 *   start balance the previous report's end balance.
 * - `cumulative`: the reports as filed (a third-quarter report is January to September). Only akshare
 *   serves it, for A-shares (the statements tool's China overlay offers it).
 * - `annual`: the annual reports.
 *
 * A balance sheet is a point in time: quarterly and cumulative are the same, every report.
 *
 * The SEC-shaped fields carry the report (docs/adr/0004): `cik` is the stock code, `form` the report's
 * name (年报, 三季报...), `accepted_at` its announcement date, `accession` code and period end, as Sina
 * gives no announcement id.
 */
import { marketDay } from "../../contracts/market.js";
import type { Statement } from "../capabilities.js";
import { DataError } from "../errors.js";
import { type AkshareBridge, records } from "./bridge.js";
import { type Listing, listingOf, SOURCE, sinaSymbol } from "./listing.js";
import type { CodeNames } from "./names.js";
import {
  annual,
  cumulative,
  knownBy,
  type Period,
  pointInTime,
  quarterOf,
  type Reported,
  singleQuarters,
} from "./periods.js";
import { describe, numberOf } from "./prices.js";
import { shared } from "./shared.js";

export type StatementKind = "income_statement" | "balance_sheet" | "cash_flow";
/** `cumulative` is the China fork's own: upstream's statements know quarterly and annual. */
export type StatementPeriodType = "quarterly" | "annual" | "cumulative";

const INDICATOR: Record<StatementKind, string> = {
  income_statement: "利润表",
  balance_sheet: "资产负债表",
  cash_flow: "现金流量表",
};

/** Sina's columns that say about the report, not a line of it. */
const META = new Set(["报告日", "数据源", "是否审计", "公告日期", "币种", "类型", "更新日期"]);

const FORMS = ["一季报", "半年报", "三季报", "年报"] as const;

/** A whole statement table is kept this long: a quarterly answer reads it twice (for its labels). */
const KEEP_MS = 10 * 60_000;

type Filed = Reported & { currency: string; audited: boolean };

export function statements(bridge: AkshareBridge, names: CodeNames, now: () => Date) {
  const tables = shared<Filed[]>(KEEP_MS, () => now().getTime());

  /** Every report of one statement, newest first, kept a while. */
  const reportsOf = (listing: Listing, kind: StatementKind, signal?: AbortSignal) =>
    tables(
      `${listing.key}/${kind}`,
      async () =>
        records(
          await bridge.call("stock_financial_report_sina", {
            symbol: sinaSymbol(listing),
            indicator: INDICATOR[kind],
          }),
        ).flatMap(filed),
      signal,
    );

  return {
    /** The periodic reports of a stock and when each was announced, newest first (from its balance sheets). */
    async reports(
      symbol: string,
      signal?: AbortSignal,
    ): Promise<{ period_end: string; announced: string | null }[]> {
      const listing = listingOf(symbol);
      return (await reportsOf(listing, "balance_sheet", signal))
        .map(({ period_end, announced }) => ({ period_end, announced }))
        .sort((a, b) => (a.period_end < b.period_end ? 1 : a.period_end > b.period_end ? -1 : 0));
    },

    async statement(
      symbol: string,
      query: { statement: StatementKind; periodType: string; limit: number; after?: string },
      call?: { signal?: AbortSignal },
    ) {
      const listing = listingOf(symbol);
      const periodType = query.periodType as StatementPeriodType;
      if (!["quarterly", "annual", "cumulative"].includes(periodType)) {
        throw new DataError("invalid", `unknown period type ${query.periodType}`, {
          source: SOURCE,
          retry: "never",
        });
      }
      const reports = await reportsOf(listing, query.statement, call?.signal);
      if (!reports.length) {
        throw new DataError("no_data", `no ${query.statement.replaceAll("_", " ")} for ${listing.key}`, {
          source: SOURCE,
        });
      }
      const today = marketDay(now());
      const all = knownBy(periodsOf(reports, query.statement, periodType), today);
      const older = query.after ? all.filter((period) => period.period_end < (query.after as string)) : all;
      const page = older.slice(0, query.limit);
      const byEnd = new Map(reports.map((report) => [report.period_end, report]));
      // Lines with no value in any period of the page are another kind of company's (a bank's, an
      // insurer's): left out.
      const valued = new Set(
        page.flatMap((period) => period.lines.filter((l) => l.value !== null).map((l) => l.line)),
      );
      const data: Statement = {
        instrument: describe(listing, names),
        periods: page.map((period) => ({
          period_end: period.period_end,
          lines: period.lines
            .filter((line) => valued.has(line.line))
            .map((line) => {
              const report = byEnd.get(period.period_end);
              const earlier = line.derived ? byEnd.get(previousEnd(period.period_end) ?? "") : undefined;
              const perShare = isPerShare(line.line);
              return {
                line: line.line,
                value: line.value,
                unit: perShare ? `${report?.currency ?? "CNY"}/shares` : (report?.currency ?? "CNY"),
                period_start: period.period_start,
                ...(line.derived && line.value === null && perShare
                  ? {
                      field_states: {
                        value: {
                          reason:
                            "a quarter's per-share value is not the difference of cumulative ones (the share count moves); ask for period_type cumulative",
                          retry: "never",
                        },
                      },
                    }
                  : {}),
                sources: [report, earlier]
                  .filter((one): one is Filed => one !== undefined)
                  .map((one) => source(listing, one)),
              };
            }),
        })),
        succession: { registrants: [{ cik: listing.code, complete: true }], stopsAt: [] },
        next_cursor: older.length > page.length ? (page.at(-1)?.period_end ?? null) : null,
      };
      return data;
    },
  };
}

/** The periods of one statement and period type, newest first. */
function periodsOf(reports: Filed[], kind: StatementKind, periodType: StatementPeriodType): Period[] {
  if (kind === "balance_sheet") return pointInTime(reports, periodType === "annual");
  if (periodType === "annual") return annual(reports);
  if (periodType === "cumulative") return cumulative(reports);
  const quarters = singleQuarters(reports);
  const byEnd = new Map(reports.map((report) => [report.period_end, report]));
  // Per-share lines and cash balances are not flows: they are not differenced.
  return quarters.map((period) => {
    const report = byEnd.get(period.period_end);
    const before = byEnd.get(previousEnd(period.period_end) ?? "");
    if (!report || !before) return period;
    const filedValue = new Map(report.lines.map(({ line, value }) => [line, value]));
    const earlierValue = new Map(before.lines.map(({ line, value }) => [line, value]));
    return {
      ...period,
      lines: period.lines.map((line) => {
        if (isPerShare(line.line)) return { ...line, value: null };
        if (isEndBalance(line.line))
          return { ...line, value: filedValue.get(line.line) ?? null, derived: false };
        if (isStartBalance(line.line)) {
          return { ...line, value: earlierValue.get(line.line.replace("期初", "期末")) ?? null };
        }
        return line;
      }),
    };
  });
}

/** One row of Sina's table as a report, or none when it is not a quarter's consolidated report. */
function filed(row: Record<string, unknown>): Filed[] {
  const end = dateOf(row.报告日);
  if (!end || !quarterOf(end)) return [];
  if (row.类型 !== undefined && row.类型 !== null && !String(row.类型).startsWith("合并")) return [];
  return [
    {
      period_end: end,
      announced: dateOf(row.公告日期),
      currency: typeof row.币种 === "string" && row.币种 ? row.币种 : "CNY",
      audited: row.是否审计 === "是",
      lines: Object.entries(row)
        .filter(([column]) => !META.has(column))
        .map(([line, value]) => ({ line, value: numberOf(value) })),
    },
  ];
}

function source(listing: Listing, report: Filed) {
  const form = FORMS[(quarterOf(report.period_end) as number) - 1] as string;
  return {
    accession: `${listing.code}:${report.period_end}`,
    form: report.audited ? `${form}（已审计）` : form,
    accepted_at: report.announced ?? "announcement date not known",
    cik: listing.code,
    predecessor: false,
  };
}

/** What a reader of an A-share statement from akshare must know (the statements overlay says it). */
export function statementNotes(kind: StatementKind, periodType: StatementPeriodType): string[] {
  const notes = [
    "Announcement dates are Sina's: a period that a later report repeated or restated carries that later report's date.",
  ];
  if (kind === "balance_sheet") return notes;
  if (periodType === "quarterly") {
    notes.unshift(
      "Quarterly values are each quarter's own three months: A-share reports are cumulative from January, so Q2 to Q4 are the report's value less the previous report's (Q4 = annual report less third-quarter report); each period names both reports. Per-share lines are not differenced.",
    );
  }
  if (periodType === "cumulative") {
    notes.unshift(
      "Cumulative values as filed: each period runs from January 1 to its end (a third-quarter report is January to September).",
    );
  }
  return notes;
}

/** The quarter end before `periodEnd` in the same year; none for Q1. */
function previousEnd(periodEnd: string): string | undefined {
  const quarter = quarterOf(periodEnd);
  if (!quarter || quarter === 1) return undefined;
  return `${periodEnd.slice(0, 4)}-${["03-31", "06-30", "09-30"][quarter - 2]}`;
}

function isPerShare(line: string): boolean {
  return line.includes("每股");
}

function isEndBalance(line: string): boolean {
  return line.includes("期末") && line.includes("余额");
}

function isStartBalance(line: string): boolean {
  return line.includes("期初") && line.includes("余额");
}

/** `20260930` or `2026-09-30` as `2026-09-30`. */
function dateOf(value: unknown): string | null {
  const digits = String(value ?? "")
    .replaceAll("-", "")
    .slice(0, 8);
  return /^\d{8}$/.test(digits) ? `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}` : null;
}
