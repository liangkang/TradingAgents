// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * China's macro series through akshare: prices, activity, money and credit, rates, yields and the
 * exchange rate, each a key `cn.<name>` (`cn.cpi_yoy`). The catalog (`SERIES`) is the fork's own; each
 * series reads one column of an akshare table that holds its whole history.
 *
 * The sources give no release dates. A value's `known_from` is its period's end plus the series' usual
 * release lag, chosen late (CPI is out about the 10th of the next month; it is taken as known from the
 * 20th), so a run as of a past day does not see a value before it was out; `macroNotes` says so. A run
 * as of today sees all the source has: what it has is out, and its `known_from` is at the latest today.
 *
 * A source that stopped updating is said to (`coverage.missing`): its latest period is not presented as
 * the latest there is.
 *
 * Search serves China (the default market): a name about another economy ("US CPI", "Fed funds") is
 * another source's, as is a name that matches no series here.
 */
import { marketDay } from "../../contracts/market.js";
import type { MacroSeries, SeriesMeta, SeriesObservation } from "../capabilities.js";
import { DataError } from "../errors.js";
import { type AkshareBridge, records } from "./bridge.js";
import type { AllowedFunction } from "./bridge-script.js";
import { SOURCE } from "./listing.js";
import { numberOf } from "./prices.js";
import { shared } from "./shared.js";

type Observations = Awaited<ReturnType<MacroSeries["observations"]>>["data"];
type Frequency = "day" | "month" | "quarter";

/** How a table dates its rows. */
type Dating =
  | "month" // 2026年11月份
  | "yyyymm" // 202604
  | "ytd_quarter" // 2026年第1-3季度: January to the quarter's end
  | "day"; // 2026-12-09

type Spec = {
  name: string;
  /** Words a search finds it by, lowercase; the name's words find it too. */
  aliases: readonly string[];
  fn: AllowedFunction;
  /** Arguments; `window` adds start and end dates for a table read by range. */
  args?: Record<string, unknown>;
  window?: { start: string; end: string; days: number };
  dating: Dating;
  dateColumn: string;
  column: string;
  /** A factor the source's value is multiplied by (CNY per 100 USD to CNY per USD). */
  scale?: number;
  unit: { kind: string; label: string };
  frequency: Frequency;
  /** Days between releases, when not the frequency's (the LPR is dated by day, set monthly). */
  everyDays?: number;
  /** How its frequency reads, when not by `frequency`. */
  frequencyLabel?: string;
  /** Days after the period's end the value is taken as known. */
  lagDays: number;
};

const MONTHLY_LAG = 20;

const SERIES: Readonly<Record<string, Spec>> = {
  cpi_yoy: {
    name: "China CPI, year over year",
    aliases: ["cpi", "inflation", "consumer prices", "居民消费价格", "通胀"],
    fn: "macro_china_cpi",
    dating: "month",
    dateColumn: "月份",
    column: "全国-同比增长",
    unit: { kind: "percent", label: "percent, year over year" },
    frequency: "month",
    lagDays: MONTHLY_LAG,
  },
  cpi_mom: {
    name: "China CPI, month over month",
    aliases: ["cpi", "inflation", "居民消费价格", "环比"],
    fn: "macro_china_cpi",
    dating: "month",
    dateColumn: "月份",
    column: "全国-环比增长",
    unit: { kind: "percent", label: "percent, month over month" },
    frequency: "month",
    lagDays: MONTHLY_LAG,
  },
  ppi_yoy: {
    name: "China PPI, year over year",
    aliases: ["ppi", "producer prices", "工业生产者出厂价格"],
    fn: "macro_china_ppi",
    dating: "month",
    dateColumn: "月份",
    column: "当月同比增长",
    unit: { kind: "percent", label: "percent, year over year" },
    frequency: "month",
    lagDays: MONTHLY_LAG,
  },
  pmi_manufacturing: {
    name: "China official manufacturing PMI",
    aliases: ["pmi", "manufacturing pmi", "采购经理指数", "制造业pmi"],
    fn: "macro_china_pmi",
    dating: "month",
    dateColumn: "月份",
    column: "制造业-指数",
    unit: { kind: "index_points", label: "index (50 = no change)" },
    frequency: "month",
    lagDays: 1,
  },
  pmi_non_manufacturing: {
    name: "China official non-manufacturing PMI",
    aliases: ["pmi", "non-manufacturing pmi", "services pmi", "非制造业pmi"],
    fn: "macro_china_pmi",
    dating: "month",
    dateColumn: "月份",
    column: "非制造业-指数",
    unit: { kind: "index_points", label: "index (50 = no change)" },
    frequency: "month",
    lagDays: 1,
  },
  m2_yoy: {
    name: "China M2 money supply, year over year",
    aliases: ["m2", "money supply", "广义货币", "货币供应"],
    fn: "macro_china_money_supply_em",
    dating: "month",
    dateColumn: "月份",
    column: "货币和准货币(M2)-同比增长",
    unit: { kind: "percent", label: "percent, year over year" },
    frequency: "month",
    lagDays: MONTHLY_LAG,
  },
  m1_yoy: {
    name: "China M1 money supply, year over year",
    aliases: ["m1", "money supply", "狭义货币", "货币供应"],
    fn: "macro_china_money_supply_em",
    dating: "month",
    dateColumn: "月份",
    column: "货币(M1)-同比增长",
    unit: { kind: "percent", label: "percent, year over year" },
    frequency: "month",
    lagDays: MONTHLY_LAG,
  },
  new_loans: {
    name: "China new RMB loans, monthly",
    aliases: ["new loans", "credit", "新增人民币贷款", "信贷"],
    fn: "macro_china_new_financial_credit",
    dating: "month",
    dateColumn: "月份",
    column: "当月",
    unit: { kind: "level", label: "CNY 100 million, the month's increase" },
    frequency: "month",
    lagDays: MONTHLY_LAG,
  },
  social_financing: {
    name: "China total social financing, monthly increase",
    aliases: ["social financing", "tsf", "credit", "社会融资规模", "社融"],
    fn: "macro_china_social_financing",
    dating: "yyyymm",
    dateColumn: "月份",
    column: "社会融资规模增量",
    unit: { kind: "level", label: "CNY 100 million, the month's increase" },
    frequency: "month",
    lagDays: MONTHLY_LAG,
  },
  retail_sales_yoy: {
    name: "China retail sales of consumer goods, year over year",
    aliases: ["retail sales", "consumption", "社会消费品零售总额", "社零"],
    fn: "macro_china_consumer_goods_retail",
    dating: "month",
    dateColumn: "月份",
    column: "同比增长",
    unit: { kind: "percent", label: "percent, year over year" },
    frequency: "month",
    lagDays: MONTHLY_LAG,
  },
  gdp_ytd_yoy: {
    name: "China real GDP growth, year to date, year over year",
    aliases: ["gdp", "growth", "economic growth", "国内生产总值", "经济增长"],
    fn: "macro_china_gdp",
    dating: "ytd_quarter",
    dateColumn: "季度",
    column: "国内生产总值-同比增长",
    unit: { kind: "percent", label: "percent, year to date over the same months a year earlier" },
    frequency: "quarter",
    lagDays: 25,
  },
  lpr_1y: {
    name: "China 1-year loan prime rate (LPR)",
    aliases: ["lpr", "loan prime rate", "policy rate", "interest rate", "贷款市场报价利率"],
    fn: "interest_rate_lpr_em",
    dating: "day",
    dateColumn: "日期",
    column: "1年期LPR",
    unit: { kind: "percent", label: "percent a year" },
    frequency: "day",
    everyDays: 31,
    frequencyLabel: "monthly, dated by the day it is set (the 20th)",
    lagDays: 0,
  },
  lpr_5y: {
    name: "China 5-year-plus loan prime rate (LPR)",
    aliases: ["lpr", "mortgage rate", "贷款市场报价利率"],
    fn: "interest_rate_lpr_em",
    dating: "day",
    dateColumn: "日期",
    column: "5年期以上LPR",
    unit: { kind: "percent", label: "percent a year" },
    frequency: "day",
    everyDays: 31,
    frequencyLabel: "monthly, dated by the day it is set (the 20th)",
    lagDays: 0,
  },
  shibor_overnight: {
    name: "Shibor overnight",
    aliases: ["shibor", "interbank rate", "money market rate", "上海银行间同业拆放利率"],
    fn: "interest_rate_shibor_js",
    dating: "day",
    dateColumn: "日期",
    column: "O/N-定价",
    unit: { kind: "percent", label: "percent a year" },
    frequency: "day",
    lagDays: 0,
  },
  shibor_3m: {
    name: "Shibor 3-month",
    aliases: ["shibor", "interbank rate", "上海银行间同业拆放利率"],
    fn: "interest_rate_shibor_js",
    dating: "day",
    dateColumn: "日期",
    column: "3M-定价",
    unit: { kind: "percent", label: "percent a year" },
    frequency: "day",
    lagDays: 0,
  },
  cgb_2y: yieldSeries("2", "2-year"),
  cgb_10y: yieldSeries("10", "10-year"),
  cgb_30y: yieldSeries("30", "30-year"),
  cgb_10y_2y: {
    ...yieldSeries("10年-2", "10-year less 2-year"),
    name: "China government bond yield spread, 10-year less 2-year",
    aliases: ["yield curve", "term spread", "期限利差"],
    unit: { kind: "percentage_points", label: "percentage points" },
  },
  usdcny: {
    name: "USD/CNY central parity rate",
    aliases: ["usdcny", "usd/cny", "exchange rate", "renminbi", "yuan", "人民币汇率", "中间价", "美元"],
    fn: "fx_boc_rate_sina",
    args: { symbol: "美元" },
    window: { start: "start_date", end: "end_date", days: 400 },
    dating: "day",
    dateColumn: "日期",
    column: "央行中间价",
    scale: 0.01,
    unit: { kind: "level", label: "CNY per USD" },
    frequency: "day",
    lagDays: 0,
  },
};

/** China's macro series keys, as the macro tool's description lists them. */
export const CHINA_SERIES_KEYS = Object.keys(SERIES).map((name) => `cn.${name}`);

/** Words that put a search in another economy. */
const ELSEWHERE =
  /\b(us|u\.s\.|usa|united states|america|american|fed|fomc|treasury|treasuries|euro|eurozone|ecb|japan|boj|uk|britain|germany|india)\b|美国|美联储|欧元区|欧洲|日本|英国/i;

/** A table read whole is kept this long: macro tables change at most daily. */
const KEEP_MS = 30 * 60_000;

/** How much later than its expected release a period may be before the source is called stale. */
const GRACE_DAYS: Readonly<Record<Frequency, number>> = { day: 5, month: 20, quarter: 30 };

function yieldSeries(column: string, tenor: string): Spec {
  return {
    name: `China government bond yield, ${tenor}`,
    aliases: ["government bond yield", "bond yield", "cgb", "国债收益率", tenor],
    fn: "bond_zh_us_yield_em",
    window: { start: "start_date", end: "", days: 400 },
    dating: "day",
    dateColumn: "日期",
    column: `中国国债收益率${column}年`,
    unit: { kind: "percent", label: "percent a year" },
    frequency: "day",
    lagDays: 0,
  };
}

type Point = { start: string; end: string; label: string; value: number };

/**
 * China's macro series. `now` is the run's as-of clock; `realNow` the computer's, which tells a run as
 * of today (it sees everything published) from one as of a past day (it sees what the lags allow).
 */
export function macro(bridge: AkshareBridge, now: () => Date, realNow: () => number = Date.now) {
  const tables = shared<Record<string, unknown>[]>(KEEP_MS, () => now().getTime());

  const pointsOf = async (spec: Spec, endDay: string, signal?: AbortSignal): Promise<Point[]> => {
    const args: Record<string, unknown> = { ...spec.args };
    let key: string = spec.fn;
    if (spec.window) {
      const from = daysBefore(endDay, spec.window.days);
      args[spec.window.start] = compact(from);
      if (spec.window.end) args[spec.window.end] = compact(endDay);
      key = `${spec.fn}/${JSON.stringify(args)}`;
    }
    const rows = await tables(key, async () => records(await bridge.call(spec.fn, args, signal)), signal);
    return rows
      .flatMap((row) => {
        const period = periodOf(spec.dating, row[spec.dateColumn]);
        const raw = numberOf(row[spec.column]);
        if (!period || raw === null) return [];
        const value = spec.scale ? Math.round(raw * spec.scale * 1e6) / 1e6 : raw;
        return [{ ...period, value }];
      })
      .sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  };

  return {
    async search(query: string): Promise<SeriesMeta[]> {
      if (ELSEWHERE.test(query)) {
        throw new DataError(
          "unsupported",
          `akshare's macro series are China's; "${query}" is another economy's`,
          {
            source: SOURCE,
          },
        );
      }
      const wanted = query
        .trim()
        .toLowerCase()
        .replace(/^china\s+|^中国/, "");
      const found = Object.entries(SERIES).filter(
        ([name, spec]) =>
          `cn.${name}` === wanted ||
          spec.name.toLowerCase() === query.trim().toLowerCase() ||
          spec.aliases.some((alias) => alias === wanted || (wanted.length >= 3 && alias.includes(wanted))) ||
          spec.name.toLowerCase().includes(wanted),
      );
      if (!found.length) {
        throw new DataError("unsupported", `akshare has no China series matching "${query}"`, {
          source: SOURCE,
        });
      }
      return found.map(([name, spec]) => meta(name, spec));
    },

    async observations(key: string, query: { limit: number; end?: string }, call?: { signal?: AbortSignal }) {
      const name = /^(?:series:)?cn\.([a-z0-9_]+)$/.exec(key)?.[1];
      const spec = name ? SERIES[name] : undefined;
      if (!name || !spec) {
        if (name) {
          throw new DataError(
            "invalid",
            `${key} is not a China series here; known: ${CHINA_SERIES_KEYS.join(", ")}`,
            {
              source: SOURCE,
              retry: "change_request",
            },
          );
        }
        throw new DataError("unsupported", `${key} is not one of akshare's China series`, { source: SOURCE });
      }
      const today = marketDay(now());
      const live = marketDay(new Date(realNow())) === today;
      const endDay = query.end && query.end < today ? query.end : today;
      const points = await pointsOf(spec, endDay, call?.signal);
      const knownOn = (point: Point) => {
        const estimated = knownFrom(point, spec);
        return live && estimated > today ? today : estimated;
      };
      // Known by the as-of day, and (when paging back) starting by `end`.
      const known = points.filter(
        (point) => point.end <= today && knownOn(point) <= today && (!query.end || point.start <= query.end),
      );
      const shown = known.slice(-query.limit);
      const earlier = known.length > shown.length ? known[known.length - shown.length - 1] : undefined;
      const latest = points.at(-1);
      const stale = !query.end && latest && expectedNext(latest, spec) < today;
      const answer: Observations = {
        series: meta(name, spec),
        coverage: {
          missing: stale
            ? [
                {
                  period: { label: `after ${latest.label}` },
                  reason: `akshare's source (${spec.fn}) has published nothing newer; later official figures may be out`,
                },
              ]
            : [],
          continue_end: earlier ? earlier.start : null,
        },
        observations: shown.map(
          (point): SeriesObservation => ({
            value: point.value,
            known_from: knownOn(point),
            period: { kind: spec.frequency, start: point.start, label: point.label },
          }),
        ),
      };
      return answer;
    },
  };
}

/** What a reader of China's macro series must know (the macro overlay says it). */
export function macroNotes(): string[] {
  return [
    "China's macro series through akshare. The sources give no release dates: known_from is the period's end plus the series' usual release lag, taken late, or today for a value out sooner; it is not the actual release day.",
  ];
}

function meta(name: string, spec: Spec): SeriesMeta {
  return {
    key: `cn.${name}`,
    name: spec.name,
    frequency: spec.frequency === "day" ? "daily" : spec.frequency === "month" ? "monthly" : "quarterly",
    unit: { kind: spec.unit.kind },
    as_published: {
      unit: spec.unit.label,
      frequency:
        spec.frequencyLabel ??
        (spec.frequency === "day" ? "daily" : spec.frequency === "month" ? "monthly" : "quarterly"),
      seasonal_adjustment: "not seasonally adjusted",
    },
  };
}

/** A row's period, by how its table dates rows. */
export function periodOf(dating: Dating, value: unknown): Omit<Point, "value"> | undefined {
  const text = String(value ?? "").trim();
  if (dating === "day") {
    const day = /^\d{4}-\d{2}-\d{2}/.exec(text)?.[0];
    return day ? { start: day, end: day, label: day } : undefined;
  }
  if (dating === "month" || dating === "yyyymm") {
    const month = dating === "month" ? /^(\d{4})年(\d{1,2})月/.exec(text) : /^(\d{4})(\d{2})$/.exec(text);
    if (!month) return undefined;
    const label = `${month[1]}-${(month[2] as string).padStart(2, "0")}`;
    return { start: `${label}-01`, end: monthEnd(label), label };
  }
  const quarter = /^(\d{4})年第(\d)(?:-(\d))?季度/.exec(text);
  if (!quarter) return undefined;
  const year = quarter[1] as string;
  const last = Number(quarter[3] ?? quarter[2]);
  const start = `${year}-${String((last - 1) * 3 + 1).padStart(2, "0")}-01`;
  const end = monthEnd(`${year}-${String(last * 3).padStart(2, "0")}`);
  return { start, end, label: last === 1 ? `${year} Q1` : `${year} Q1-Q${last} (year to date)` };
}

function knownFrom(point: Point, spec: Spec): string {
  return daysAfter(point.end, spec.lagDays);
}

/** When the period after `latest` should be out, with some grace: later than that, the source is stale. */
function expectedNext(latest: Point, spec: Spec): string {
  const period = spec.everyDays ?? (spec.frequency === "day" ? 7 : spec.frequency === "month" ? 31 : 92);
  return daysAfter(latest.end, period + spec.lagDays + GRACE_DAYS[spec.frequency]);
}

function monthEnd(month: string): string {
  const [year, number] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10);
}

function daysAfter(day: string, days: number): string {
  const at = new Date(`${day}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

function daysBefore(day: string, days: number): string {
  return daysAfter(day, -days);
}

function compact(day: string): string {
  return day.replaceAll("-", "");
}
