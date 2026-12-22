// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * THS's dragon-tiger data (龙虎榜), a year of sessions, for cn_flows when THS's key is set:
 *
 * - a session's whole list (dragon_tiger_list view): the stocks bought and sold most by the listed seats,
 *   those institutions' seats traded, and what the hot-money traders (游资) THS names did;
 * - how the branches on a stock's list have traded before (dragon_tiger view): each one's earlier listings.
 *
 * A stock may be listed for one session and for a span of three or ten at once; one row is kept for each
 * stock, the shortest span, so nothing is counted twice. THS's 经典战绩 (one famous win of a branch) is
 * left out: a chosen success says nothing of how a branch usually does.
 */
import { DataError } from "../errors.js";
import { HITHINK, type HithinkClient } from "./client.js";

const PATH = "/api/a-share/special-data/";
/** Stocks shown at each end of the list; traders shown, and each one's stocks. */
const NET_SHOWN = 8;
const ORG_SHOWN = 6;
const TRADERS_SHOWN = 12;
const TRADER_STOCKS = 3;
/** Branches whose record is read for a stock, as THS pages them, and the pages read to pass an as-of day. */
const BRANCHES = 6;
const RECORD_PAGE = 30;
const RECORD_PAGES = 3;
/** Listings that make a record; reading stops once there are so many. */
const RECORD_ENOUGH = 15;
const RECENT_SHOWN = 3;
/** Seats that are many traders' at once: a record of theirs is nobody's. */
const SHARED_SEAT = /专用/;

type Row = Record<string, unknown>;

export type BranchRecord = {
  branch: string;
  /** The listings read, from `from` to the day before the stock's own. */
  listings: number;
  from: string;
  net_bought: number;
  net_total_cny: number;
  recent: { date: string; name: string; change_percent: number | null; net_cny: number | null }[];
};

export function hithinkTigers(client: HithinkClient) {
  const list = async (board: "all" | "org" | "hot_money", day: string, signal?: AbortSignal) => {
    const data = (await client.get(
      `${PATH}dragon-tiger-list`,
      { board_type: board, date: day },
      signal,
    )) as Row | null;
    return { stocks: (data?.stock_items ?? []) as Row[], traders: (data?.hot_money_items ?? []) as Row[] };
  };

  /** A branch's listings before `day`, summed; null when none was reached. */
  async function record(id: string, name: string, day: string, signal?: AbortSignal) {
    const rows: Row[] = [];
    for (let page = 1; page <= RECORD_PAGES; page++) {
      const data = (await client.get(
        `${PATH}dragon-tiger-department-history`,
        { department_id: id, page, size: RECORD_PAGE },
        signal,
      )) as { item?: Row[]; pagination?: { has_next?: boolean } } | null;
      rows.push(...(data?.item ?? []).filter((row) => String(row.trade_date ?? "9999") < day));
      if (rows.length >= RECORD_ENOUGH || !data?.pagination?.has_next) break;
    }
    // rank_type 0 is the session's own list, 1 the longer span's.
    const kept = shortest(
      rows,
      (row) => `${row.trade_date}/${row.thscode ?? row.name}`,
      (row) => numberOf(row.rank_type) ?? 0,
    );
    const oldest = kept.at(-1);
    if (!oldest) return null;
    const nets = kept.map((row) => numberOf(row.net_buy_amount) ?? 0);
    return {
      branch: name,
      listings: kept.length,
      from: String(oldest.trade_date),
      net_bought: nets.filter((net) => net > 0).length,
      net_total_cny: Math.round(nets.reduce((sum, net) => sum + net, 0)),
      recent: kept.slice(0, RECENT_SHOWN).map((row) => ({
        date: String(row.trade_date),
        name: String(row.name || row.thscode || "?"),
        change_percent: percent(row.change_ratio),
        net_cny: whole(row.net_buy_amount),
      })),
    } satisfies BranchRecord;
  }

  return {
    /** The whole list of `day` (a session). THS has it some time after the close; before that, `no_data`. */
    async market(day: string, signal?: AbortSignal) {
      // Institutions and hot money add to the list; it stands without them, and says which is missing.
      const missing: string[] = [];
      const extra = (what: string, board: "org" | "hot_money") =>
        list(board, day, signal).catch((error) => {
          if (signal?.aborted) throw error;
          missing.push(what);
          return { stocks: [], traders: [] };
        });
      const [all, org, hot] = await Promise.all([
        list("all", day, signal),
        extra("institutions", "org"),
        extra("hot money", "hot_money"),
      ]);
      if (!all.stocks.length) {
        throw new DataError(
          "no_data",
          `THS has no dragon-tiger list for ${day} yet: it comes after the close`,
          {
            source: HITHINK,
          },
        );
      }
      const stocks = byStock(all.stocks);
      const shown = (row: Row) => ({
        code: String(row.ticker ?? ""),
        name: String(row.name ?? ""),
        change_percent: percent(row.change),
        span_sessions: numberOf(row.range_days),
        net_cny: whole(row.net_value),
        net_percent_of_turnover: percent(row.net_rate),
        reason: text(row.limit_reason),
      });
      const institutions = byStock(org.stocks).map((row) => ({
        code: String(row.ticker ?? ""),
        name: String(row.name ?? ""),
        change_percent: percent(row.change),
        span_sessions: numberOf(row.range_days),
        net_cny: whole(row.org_net_value),
        buying_seats: numberOf(row.org_buy_num),
        selling_seats: numberOf(row.org_sell_num),
      }));
      return {
        source: "THS" as const,
        date: day,
        stocks: stocks.length,
        net_bought: stocks.filter((row) => (numberOf(row.net_value) ?? 0) > 0).length,
        top_bought: ends(stocks, (row) => numberOf(row.net_value), 1, NET_SHOWN).map(shown),
        top_sold: ends(stocks, (row) => numberOf(row.net_value), -1, NET_SHOWN).map(shown),
        institutions_stocks: institutions.length,
        institutions_bought: ends(institutions, (one) => one.net_cny, 1, ORG_SHOWN),
        institutions_sold: ends(institutions, (one) => one.net_cny, -1, ORG_SHOWN),
        traders: [...hot.traders]
          .sort((a, b) => Math.abs(numberOf(b.buying) ?? 0) - Math.abs(numberOf(a.buying) ?? 0))
          .slice(0, TRADERS_SHOWN)
          .map((trader) => {
            const held = byStock((trader.rows ?? []) as Row[]);
            const net = (row: Row) => numberOf(row.hot_money_item_net_value) ?? 0;
            return {
              name: String(trader.name ?? ""),
              net_cny: whole(trader.buying),
              stocks: held.length,
              largest: held
                .sort((a, b) => Math.abs(net(b)) - Math.abs(net(a)))
                .slice(0, TRADER_STOCKS)
                .map((row) => ({
                  code: String(row.ticker ?? ""),
                  name: String(row.name ?? ""),
                  net_cny: whole(row.hot_money_item_net_value),
                })),
            };
          }),
        missing,
      };
    },

    /** How the branches on a stock's list of `day` traded before it, the buyers' first. */
    async branches(thscode: string, day: string, signal?: AbortSignal): Promise<BranchRecord[]> {
      const data = (await client.get(
        `${PATH}dragon-tiger-stock-institution`,
        { thscode, date: day },
        signal,
      )) as { item?: Row[] } | null;
      const spans = [...(data?.item ?? [])].sort(
        (a, b) => (numberOf(a.range_days) ?? 0) - (numberOf(b.range_days) ?? 0),
      );
      const branches = new Map<string, string>();
      for (const side of ["buy_departments", "sell_departments"]) {
        for (const span of spans) {
          for (const one of (span[side] ?? []) as Row[]) {
            const [id, name] = [text(one.department_id), text(one.name)];
            if (id && name && !SHARED_SEAT.test(name) && !branches.has(id)) branches.set(id, name);
          }
        }
      }
      const records = await Promise.all(
        [...branches].slice(0, BRANCHES).map(([id, name]) =>
          record(id, name, day, signal).catch((error) => {
            if (signal?.aborted) throw error;
            return null;
          }),
        ),
      );
      return records.filter((one) => one !== null);
    },
  };
}

/** One row for each stock: the one of the shortest span. */
function byStock(rows: Row[]): Row[] {
  return shortest(
    rows,
    (row) => String(row.thscode ?? row.ticker),
    (row) => numberOf(row.range_days) ?? 1,
  );
}

function shortest(rows: Row[], key: (row: Row) => string, span: (row: Row) => number): Row[] {
  const kept = new Map<string, Row>();
  for (const row of rows) {
    const held = kept.get(key(row));
    if (!held || span(row) < span(held)) kept.set(key(row), row);
  }
  return [...kept.values()];
}

/** The rows furthest above zero (`sign` 1) or below it (-1), furthest first. */
function ends<T>(rows: T[], value: (row: T) => number | null, sign: 1 | -1, most: number): T[] {
  const at = (row: T) => (value(row) ?? 0) * sign;
  return rows
    .filter((row) => at(row) > 0)
    .sort((a, b) => at(b) - at(a))
    .slice(0, most);
}

function numberOf(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function text(value: unknown): string | null {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed ? trimmed : null;
}

function whole(value: unknown): number | null {
  const number = numberOf(value);
  return number === null ? null : Math.round(number);
}

/** THS's fraction (0.0999) as a percent (9.99). */
function percent(value: unknown): number | null {
  const number = numberOf(value);
  return number === null ? null : Math.round(number * 10_000) / 100;
}
