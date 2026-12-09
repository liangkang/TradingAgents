import { describe, expect, test } from "bun:test";
import {
  annual,
  cumulative,
  knownBy,
  pointInTime,
  type Reported,
  singleQuarters,
} from "../../src/data/akshare/periods.ts";

const report = (
  period_end: string,
  announced: string | null,
  revenue: number | null,
  profit = 0,
): Reported => ({
  period_end,
  announced,
  lines: [
    { line: "营业总收入", value: revenue },
    { line: "净利润", value: profit },
  ],
});

const year = [
  report("2025-03-31", "2025-04-28", 100, 10),
  report("2025-06-30", "2025-08-20", 250, 22),
  report("2025-09-30", "2025-10-28", 330, 30),
  report("2025-12-31", "2026-03-30", 500, 41),
];

describe("singleQuarters", () => {
  test("each quarter is its cumulative value less the one before it, Q1 as filed", () => {
    const quarters = singleQuarters(year);
    expect(quarters.map((q) => [q.period_start, q.period_end, q.lines[0]?.value])).toEqual([
      ["2025-10-01", "2025-12-31", 170],
      ["2025-07-01", "2025-09-30", 80],
      ["2025-04-01", "2025-06-30", 150],
      ["2025-01-01", "2025-03-31", 100],
    ]);
    expect(quarters.at(-1)?.lines[0]?.derived).toBe(false);
    expect(quarters[0]?.lines[0]?.derived).toBe(true);
  });

  test("a derived quarter is known when its later report is announced", () => {
    expect(singleQuarters(year)[0]?.announced).toBe("2026-03-30");
  });

  test("a quarter whose earlier report is missing is left empty, not guessed", () => {
    const quarters = singleQuarters([year[0], year[2]] as Reported[]);
    expect(quarters[0]?.period_end).toBe("2025-09-30");
    expect(quarters[0]?.lines.map((l) => l.value)).toEqual([null, null]);
  });

  test("a missing value on either side leaves that line empty", () => {
    const quarters = singleQuarters([
      report("2025-03-31", "2025-04-28", null),
      report("2025-06-30", "2025-08-20", 250),
    ]);
    expect(quarters[0]?.lines[0]?.value).toBeNull();
  });

  test("differences carry no binary noise", () => {
    const quarters = singleQuarters([report("2025-03-31", "x", 0.1), report("2025-06-30", "y", 0.3)]);
    expect(quarters[0]?.lines[0]?.value).toBe(0.2);
  });

  test("periods that are not calendar quarter ends are dropped", () => {
    expect(singleQuarters([report("2025-05-31", "x", 1)])).toEqual([]);
  });
});

describe("cumulative, annual and pointInTime", () => {
  test("cumulative periods start on January 1", () => {
    expect(cumulative(year).map((p) => [p.period_start, p.lines[0]?.value])[1]).toEqual(["2025-01-01", 330]);
  });

  test("annual keeps December year ends only", () => {
    expect(annual(year).map((p) => p.period_end)).toEqual(["2025-12-31"]);
  });

  test("a balance sheet is a point in time", () => {
    const [latest] = pointInTime(year, false);
    expect([latest?.period_start, latest?.period_end]).toEqual(["2025-12-31", "2025-12-31"]);
    expect(pointInTime(year, true)).toHaveLength(1);
  });
});

describe("knownBy", () => {
  test("keeps only what was announced by the as-of date", () => {
    expect(knownBy(singleQuarters(year), "2025-10-28").map((p) => p.period_end)).toEqual([
      "2025-09-30",
      "2025-06-30",
      "2025-03-31",
    ]);
  });

  test("a period with no announcement date cannot be shown known, so it is left out", () => {
    expect(knownBy(cumulative([report("2025-03-31", null, 1)]), "2030-01-01")).toEqual([]);
  });
});
