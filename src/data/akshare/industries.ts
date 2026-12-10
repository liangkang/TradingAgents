// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * An A-share's Shenwan industry (申万行业分类, the 2021 standard: 31 level-1, 134 level-2 and 346 level-3
 * industries) and the stocks classified with it, from Shenwan Hongyuan's own tables through the Python
 * child: every stock's classification history (akshare's `stock_industry_clf_hist_sw`) and the names of
 * the codes (`sw_industry_names`).
 *
 * A run sees the classification in force on its as-of day: the latest entry dated on or before it. A code
 * of the old standard (before 2021) has no name in the 2021 table and is given by its code alone.
 */
import { marketDay } from "../../contracts/market.js";
import { DataError } from "../errors.js";
import { type AkshareBridge, records } from "./bridge.js";
import { listingOf, SOURCE } from "./listing.js";
import type { CodeNames } from "./names.js";
import { shared } from "./shared.js";

/** The tables change a few times a year. */
const KEEP_MS = 12 * 60 * 60_000;
/** Peers listed by name; all are counted. */
const PEERS_SHOWN = 40;

type Entry = { symbol: string; since: string; code: string };
type Names = { level1: string | null; level2: string | null; level3: string | null };

export type Industry = {
  code: string;
  since: string;
  level1: string | null;
  level2: string | null;
  level3: string | null;
};

export function industries(bridge: AkshareBridge, names: CodeNames, now: () => Date) {
  const kept = shared<unknown>(KEEP_MS, () => now().getTime());
  const entries = (signal?: AbortSignal) =>
    kept(
      "classification",
      async () => records(await bridge.call("stock_industry_clf_hist_sw", {}, signal)).flatMap(entryOf),
      signal,
    ) as Promise<Entry[]>;
  const codeNames = (signal?: AbortSignal) =>
    kept(
      "names",
      async () => namesOf(records(await bridge.call("sw_industry_names", {}, signal))),
      signal,
    ) as Promise<Map<string, Names>>;

  /** Each stock's classification on `day`: its latest entry dated on or before it. */
  const inForce = (all: Entry[], day: string) => {
    const current = new Map<string, Entry>();
    for (const one of all) {
      if (one.since > day) continue;
      const before = current.get(one.symbol);
      if (!before || one.since >= before.since) current.set(one.symbol, one);
    }
    return current;
  };

  const named = (entry: Entry, table: Map<string, Names>): Industry => ({
    code: entry.code,
    since: entry.since,
    ...(table.get(entry.code) ?? { level1: null, level2: null, level3: null }),
  });

  return {
    /** The stock's industry on the as-of day, or null when Shenwan has not classified it. */
    async of(symbol: string, call?: { signal?: AbortSignal }): Promise<Industry | null> {
      const listing = listingOf(symbol);
      const day = marketDay(now());
      const [all, table] = await Promise.all([entries(call?.signal), codeNames(call?.signal)]);
      const entry = inForce(
        all.filter((one) => one.symbol === listing.code),
        day,
      ).get(listing.code);
      return entry ? named(entry, table) : null;
    },

    /** The stock's industry, its earlier ones, and the stocks of its level-3 industry on the as-of day. */
    async peers(symbol: string, call?: { signal?: AbortSignal }) {
      const listing = listingOf(symbol);
      const day = marketDay(now());
      const [all, table] = await Promise.all([entries(call?.signal), codeNames(call?.signal)]);
      const current = inForce(all, day);
      const own = current.get(listing.code);
      if (!own) {
        throw new DataError("no_data", `Shenwan has not classified ${listing.key} as of ${day}`, {
          source: SOURCE,
        });
      }
      const same = (digits: number) =>
        [...current.values()].filter((one) => one.code.slice(0, digits) === own.code.slice(0, digits));
      const level3 = same(6).filter((one) => one.symbol !== listing.code);
      return {
        as_of: day,
        industry: named(own, table),
        earlier: all
          .filter((one) => one.symbol === listing.code && one.since <= day && one !== own)
          .sort((a, b) => (a.since < b.since ? 1 : -1))
          .map((one) => named(one, table)),
        level1_count: same(2).length,
        level2_count: same(4).length,
        level3_count: level3.length + 1,
        level3_peers: level3
          .sort((a, b) => (a.symbol < b.symbol ? -1 : 1))
          .slice(0, PEERS_SHOWN)
          .map((one) => ({
            code: one.symbol,
            name: names.peek(one.symbol) ?? null,
            since: one.since,
            // Once today's list is loaded, a code not in it is a stock no longer listed.
            ...(names.peek(listing.code) && !names.peek(one.symbol) ? { listed_today: false } : {}),
          })),
      };
    },
  };
}

function entryOf(row: Record<string, unknown>): Entry[] {
  const symbol = String(row.symbol ?? "").trim();
  const since = String(row.start_date ?? "").slice(0, 10);
  const code = String(row.industry_code ?? "").trim();
  return /^\d{6}$/.test(symbol) && /^\d{4}-\d{2}-\d{2}$/.test(since) && /^\d{6}$/.test(code)
    ? [{ symbol, since, code }]
    : [];
}

/** Shenwan's code table: each code with its level-1, -2 and -3 names (a level's own row leaves the lower blank). */
function namesOf(rows: Record<string, unknown>[]): Map<string, Names> {
  const name = (value: unknown) => {
    const text = typeof value === "string" ? value.trim() : "";
    return text ? text : null;
  };
  return new Map(
    rows.flatMap((row) => {
      const code = String(row.行业代码 ?? "").trim();
      return /^\d{6}$/.test(code)
        ? [
            [
              code,
              {
                level1: name(row.一级行业名称),
                level2: name(row.二级行业名称),
                level3: name(row.三级行业名称),
              },
            ] as const,
          ]
        : [];
    }),
  );
}
