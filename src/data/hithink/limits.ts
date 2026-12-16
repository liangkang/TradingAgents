// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * A session's limit pools from THS (涨停/跌停/炸板股票池 and 涨停强度与晋级统计), for cn_flows'
 * limit_pools view when THS's key is set (src/data/akshare/flows.ts falls back to Eastmoney otherwise).
 * THS keeps a year of sessions, where Eastmoney keeps a few weeks, so a past day's run reads its own day;
 * each limit-up comes with THS's reason for it (涨停原因, its editors' themes joined by "+"), and the
 * statistics give the share of each streak that went on to the next (晋级率).
 */
import { DataError } from "../errors.js";
import { beijingMidnightMs, HITHINK, type HithinkClient } from "./client.js";

/** A pool's page, as large as THS allows; pages read at most. */
const PAGE = 200;
const PAGES = 5;
/** Limit-up stocks shown, limit-down stocks shown, themes shown. */
const LIMIT_UPS_SHOWN = 15;
const LIMIT_DOWNS_SHOWN = 8;
const THEMES_SHOWN = 8;

type Row = Record<string, unknown>;

export function hithinkLimits(client: HithinkClient) {
  /** Every row of a pool on a day. */
  async function pool(name: string, day: string, signal?: AbortSignal): Promise<Row[]> {
    const rows: Row[] = [];
    for (let page = 1; page <= PAGES; page++) {
      const data = (await client.get(
        `/api/a-share/special-data/${name}`,
        { date_ms: beijingMidnightMs(day), page, size: PAGE },
        signal,
      )) as { item?: Row[]; pagination?: { pages?: number } } | null;
      rows.push(...(data?.item ?? []));
      if (page >= Number(data?.pagination?.pages ?? 0)) break;
    }
    return rows;
  }

  return {
    /** The pools of `day` (a session), as cn_flows shows them; `during_session` is the caller's to add. */
    async pools(day: string, signal?: AbortSignal) {
      const [up, down, broken, stats] = await Promise.all([
        pool("limit-up-pool", day, signal),
        pool("limit-down-pool", day, signal),
        pool("limit-break-pool", day, signal),
        client
          .get("/api/a-share/special-data/limit-up-statistics", { date: day }, signal)
          .then((data) => data as Row | null)
          // The statistics add to the pools; the pools stand without them.
          .catch((error) => {
            if (signal?.aborted) throw error;
            return null;
          }),
      ]);
      if (!up.length && !down.length && !broken.length) {
        throw new DataError(
          "no_data",
          `THS has no limit pools for ${day}: a session's pools fill once it opens`,
          { source: HITHINK },
        );
      }
      const themes = new Map<string, number>();
      for (const row of up) {
        for (const theme of String(row.limit_up_reason ?? "").split("+")) {
          const name = theme.trim();
          if (name) themes.set(name, (themes.get(name) ?? 0) + 1);
        }
      }
      const ups = up
        .map((row) => ({
          code: String(row.ticker ?? ""),
          name: String(row.name ?? ""),
          streak: numberOf(row.continue_day_cnt),
          seal_cny: whole(numberOf(row.seal_money)),
          first_sealed: text(row.limit_up_time),
          broke_times: numberOf(row.open_times) ?? 0,
          reason: text(row.limit_up_reason),
        }))
        .sort((a, b) => (b.streak ?? 0) - (a.streak ?? 0) || (b.seal_cny ?? 0) - (a.seal_cny ?? 0));
      const sealRate = numberOf(stats?.seal_rate);
      const statsOfDay = stats && String(stats.trade_date ?? "") === day ? stats : null;
      return {
        source: "THS" as const,
        date: day,
        limit_up: up.length,
        limit_down: down.length,
        broken_limit_up: broken.length,
        // Of the stocks that touched the limit, the share still sealed (封板率).
        sealed_percent:
          statsOfDay && sealRate !== null
            ? Math.round(sealRate * 1000) / 10
            : up.length + broken.length
              ? Math.round((up.length / (up.length + broken.length)) * 1000) / 10
              : null,
        highest_streak: ups[0]?.streak ?? null,
        top_themes: [...themes]
          .sort((a, b) => b[1] - a[1])
          .slice(0, THEMES_SHOWN)
          .map(([name, count]) => ({ name, count })),
        promotions: statsOfDay ? promotions(statsOfDay) : [],
        limit_ups: ups.slice(0, LIMIT_UPS_SHOWN),
        limit_downs: down.slice(0, LIMIT_DOWNS_SHOWN).map((row) => ({
          code: String(row.ticker ?? ""),
          name: String(row.name ?? ""),
          first_limited: text(row.first_limit_time),
          last_limited: text(row.last_limit_time),
          turnover_percent: rounded(numberOf(row.turnover_ratio_pct)),
        })),
      };
    },
  };
}

const LEVELS: Readonly<Record<string, string>> = {
  two: "1→2",
  three: "2→3",
  four: "3→4",
  five_plus: "4→5+",
};

/** The share of each streak that went on to the next today (晋级率), by step. */
function promotions(stats: Row): { step: string; stocks: number | null; percent: number | null }[] {
  const boards = (stats.page_boards ?? []) as Row[];
  return boards.flatMap((board) => {
    const step = LEVELS[String(board.board_level)];
    if (!step) return [];
    const rate = numberOf(board.promotion_rate);
    return [
      {
        step,
        stocks: numberOf(board.stock_count),
        percent: rate === null ? null : Math.round(rate * 1000) / 10,
      },
    ];
  });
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

function whole(value: number | null): number | null {
  return value === null ? null : Math.round(value);
}

function rounded(value: number | null): number | null {
  return value === null ? null : Math.round(value * 100) / 100;
}
