// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/** Hong Kong reports as filed. Fiscal years and currencies come from report metadata, never from the quote. */
import { marketDay } from "../../contracts/market.js";
import type { Statement } from "../capabilities.js";
import { DataError } from "../errors.js";
import { type AkshareBridge, records } from "./bridge.js";
import { currentOnly, describeHongKong, type HongKongListing } from "./hong-kong.js";
import { SOURCE } from "./listing.js";
import { numberOf } from "./prices.js";
import { shared } from "./shared.js";
import type { StatementKind, StatementPeriodType } from "./statements.js";

const INDICATOR = { income_statement: "利润表", balance_sheet: "资产负债表", cash_flow: "现金流量表" };
export const HK_STATEMENT_NOTES = [
  "Hong Kong reports are as filed, with each report's fiscal start and financial currency (often CNY, not the HKD share price). No single quarters are derived from half-year reports.",
  "Eastmoney supplies no announcement dates or original versions for these Hong Kong reports: current queries only; unsuitable for historical as-of analysis. Values may have been restated.",
];

export function hkFinancials(bridge: AkshareBridge, now: () => Date, realNow: () => number = Date.now) {
  const tables = shared<Record<string, unknown>[]>(10 * 60_000, realNow);
  const table = (
    fn: Parameters<AkshareBridge["call"]>[0],
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ) => tables(`${fn}/${JSON.stringify(args)}`, async () => records(await bridge.call(fn, args)), signal);
  const metadata = (stock: HongKongListing, signal?: AbortSignal) =>
    table("hk_report_meta", { symbol: stock.code }, signal);

  return {
    async statement(
      stock: HongKongListing,
      query: {
        statement: StatementKind;
        periodType: StatementPeriodType;
        limit: number;
        after?: string;
      },
      call?: { signal?: AbortSignal },
    ): Promise<Statement> {
      currentOnly(now, realNow, "Hong Kong financial statements");
      if (query.periodType === "quarterly" && query.statement !== "balance_sheet") {
        throw new DataError(
          "invalid",
          "Hong Kong income and cash flow reports are as filed: use period_type cumulative or annual; half-year values are not quarters",
          {
            source: SOURCE,
            retry: "change_request",
          },
        );
      }
      const [rows, meta] = await Promise.all([
        table(
          "stock_financial_hk_report_em",
          {
            symbol: stock.code,
            indicator: INDICATOR[query.statement],
            period: query.periodType === "annual" ? "年度" : "报告期",
          },
          call?.signal,
        ),
        metadata(stock, call?.signal),
      ]);
      const byEnd = new Map(meta.map((row) => [date(row.REPORT_DATE), row]));
      const groups = new Map<string, Record<string, unknown>[]>();
      for (const row of rows) {
        const end = date(row.报告期);
        if (!end || end > marketDay(now())) continue;
        if (!groups.has(end)) groups.set(end, []);
        groups.get(end)?.push(row);
      }
      const eligible = [...groups.keys()]
        .filter((end) => !query.after || end < query.after)
        .sort()
        .reverse();
      if (!groups.size)
        throw new DataError("no_data", `Eastmoney has no financial statements for ${stock.key}`, {
          source: SOURCE,
        });
      const page = eligible.slice(0, query.limit);
      return {
        instrument: describeHongKong(stock, String(rows[0]?.股票简称 ?? stock.key)),
        periods: page.map((end) => {
          const info = byEnd.get(end);
          const currency = currencyOf(info?.CURRENCY);
          const start = query.statement === "balance_sheet" ? end : date(info?.START_DATE);
          return {
            period_end: end,
            lines: (groups.get(end) ?? []).map((row) => ({
              line: String(row.项目名称 ?? row.项目代码 ?? ""),
              value: numberOf(row.金额),
              unit: currency
                ? String(row.项目名称).includes("每股")
                  ? `${currency}/shares`
                  : currency
                : null,
              period_start: start,
              sources: [
                {
                  accession: `HK:${stock.code}:${end}`,
                  form: String(info?.REPORT_TYPE ?? "periodic report"),
                  accepted_at: "announcement date not supplied",
                  cik: stock.code,
                  predecessor: false,
                },
              ],
              ...(currency
                ? {}
                : {
                    field_states: {
                      value: { reason: "report currency is not supplied; do not assume HKD", retry: "never" },
                    },
                  }),
            })),
          };
        }),
        succession: {
          registrants: [
            {
              cik: stock.code,
              complete: false,
              complete_reason: "Eastmoney's available reports; original filing history is not supplied",
            },
          ],
          stopsAt: [],
        },
        next_cursor: eligible.length > page.length ? (page.at(-1) ?? null) : null,
      };
    },

    async profile(stock: HongKongListing, call?: { signal?: AbortSignal }) {
      currentOnly(now, realNow, "Hong Kong company profiles");
      const [rows, meta] = await Promise.all([
        table("stock_hk_company_profile_em", { symbol: stock.code }, call?.signal),
        metadata(stock, call?.signal).catch((error) => {
          if (call?.signal?.aborted) throw error;
          return [];
        }),
      ]);
      const row = rows[0];
      if (!row)
        throw new DataError("no_data", `Eastmoney has no company profile for ${stock.key}`, {
          source: SOURCE,
        });
      const latest = meta.sort((a, b) => String(b.REPORT_DATE).localeCompare(String(a.REPORT_DATE)))[0];
      return {
        instrument: describeHongKong(stock, String(row.公司名称 ?? stock.key)),
        industry: text(row.所属行业),
        country: text(row.注册地),
        website: text(row.公司网址),
        description: text(row.公司介绍),
        employees: numberOf(row.员工人数),
        financial_currency: currencyOf(latest?.CURRENCY),
      };
    },
  };
}

function date(value: unknown): string | null {
  const day = String(value ?? "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}
function text(value: unknown): string | null {
  return value ? String(value) : null;
}
function currencyOf(value: unknown): string | null {
  const name = String(value ?? "").trim();
  return (
    (
      { 人民币: "CNY", 港元: "HKD", 港币: "HKD", 美元: "USD", 欧元: "EUR", 日元: "JPY" } as Record<
        string,
        string
      >
    )[name] ??
    (name || null)
  );
}
