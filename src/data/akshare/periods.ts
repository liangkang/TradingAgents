// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * A-share report periods. Income statements and cash flow statements are filed as cumulative values,
 * from the start of the fiscal year (the calendar year for A-shares) to the report period's end: the
 * third-quarter report holds January to September. A single quarter is the difference of two cumulative
 * values of the same year; Q1 is its own. A quarter whose earlier cumulative value is missing is left
 * empty, never guessed. A derived quarter is known only once its later report is announced, so it takes
 * that report's announcement date.
 */

/** One filed report: its period end, when it was announced, and its lines in filed order. */
export type Reported = {
  period_end: string;
  announced: string | null;
  lines: { line: string; value: number | null }[];
};

/** A period as the provider answers it: its span, when it could be known, and how each value was had. */
export type Period = {
  period_start: string;
  period_end: string;
  announced: string | null;
  lines: { line: string; value: number | null; derived: boolean }[];
};

const QUARTER_ENDS = ["03-31", "06-30", "09-30", "12-31"] as const;

/** The quarter (1 to 4) a period end closes, or undefined when it is not a calendar quarter end. */
export function quarterOf(periodEnd: string): number | undefined {
  const at = QUARTER_ENDS.indexOf(periodEnd.slice(5) as (typeof QUARTER_ENDS)[number]);
  return at < 0 ? undefined : at + 1;
}

/** The quarter end before `periodEnd` in the same year, or undefined for Q1. */
function previousEnd(periodEnd: string): string | undefined {
  const quarter = quarterOf(periodEnd);
  if (!quarter || quarter === 1) return undefined;
  return `${periodEnd.slice(0, 4)}-${QUARTER_ENDS[quarter - 2]}`;
}

/** Each quarter's own three months, newest first, from cumulative reports in any order. */
export function singleQuarters(reports: readonly Reported[]): Period[] {
  const byEnd = new Map(reports.map((report) => [report.period_end, report]));
  return newestFirst(reports.filter((report) => quarterOf(report.period_end))).map((report) => {
    const quarter = quarterOf(report.period_end) as number;
    const year = report.period_end.slice(0, 4);
    const start = `${year}-${String((quarter - 1) * 3 + 1).padStart(2, "0")}-01`;
    const before = previousEnd(report.period_end);
    if (!before) {
      return {
        period_start: start,
        period_end: report.period_end,
        announced: report.announced,
        lines: kept(report),
      };
    }
    const earlier = byEnd.get(before);
    const earlierValue = new Map(earlier?.lines.map(({ line, value }) => [line, value]));
    return {
      period_start: start,
      period_end: report.period_end,
      announced: report.announced,
      lines: report.lines.map(({ line, value }) => {
        const prior = earlierValue.get(line);
        const both = value !== null && prior !== undefined && prior !== null;
        return { line, value: both ? round(value - (prior as number)) : null, derived: true };
      }),
    };
  });
}

/** Cumulative reports as filed, each from the start of its year, newest first. */
export function cumulative(reports: readonly Reported[]): Period[] {
  return newestFirst(reports.filter((report) => quarterOf(report.period_end))).map((report) => ({
    period_start: `${report.period_end.slice(0, 4)}-01-01`,
    period_end: report.period_end,
    announced: report.announced,
    lines: kept(report),
  }));
}

/** Annual reports (December year ends), newest first. */
export function annual(reports: readonly Reported[]): Period[] {
  return cumulative(reports.filter((report) => quarterOf(report.period_end) === 4));
}

/** Balance sheets as filed: a point in time, so the period starts where it ends. */
export function pointInTime(reports: readonly Reported[], annualOnly: boolean): Period[] {
  return newestFirst(
    reports.filter(
      (report) => quarterOf(report.period_end) && (!annualOnly || quarterOf(report.period_end) === 4),
    ),
  ).map((report) => ({
    period_start: report.period_end,
    period_end: report.period_end,
    announced: report.announced,
    lines: kept(report),
  }));
}

/**
 * Only the periods announced by `day` (the as-of date): what could have been known then. A period whose
 * announcement date is not known cannot be shown to have been known, so it is left out.
 */
export function knownBy(periods: readonly Period[], day: string): Period[] {
  return periods.filter((period) => period.announced !== null && period.announced <= day);
}

function kept(report: Reported): Period["lines"] {
  return report.lines.map(({ line, value }) => ({ line, value, derived: false }));
}

function newestFirst<T extends { period_end: string }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => (a.period_end < b.period_end ? 1 : a.period_end > b.period_end ? -1 : 0));
}

/** A difference of two filed values, rid of binary noise (1.1e9 - 1.0e9 is not 99999999.99999). */
function round(value: number): number {
  return Math.round(value * 100) / 100;
}
