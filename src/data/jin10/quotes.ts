// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * Jin10's live quotes (金十数据) of world markets: gold and the other metals, crude and gas, currencies
 * against the dollar and the yuan, and the world's main stock indices. Read by the global_quotes tool.
 * They are now's: a run as of a past day cannot see them, and Jin10 keeps no daily history to read instead.
 */
import { marketDay } from "../../contracts/market.js";
import { shared } from "../akshare/shared.js";
import { DataError } from "../errors.js";
import { JIN10, type Jin10Client } from "./client.js";

/** What a question about world markets reads when it names nothing. */
export const DEFAULT_CODES = [
  "XAUUSD",
  "XAGUSD",
  "COPPER",
  "USOIL",
  "UKOIL",
  "NGAS",
  "USDCNH",
  "USDJPY",
  "EURUSD",
  "SPX",
  "DJI",
  "HSI",
  "N225",
  "GDAXI",
] as const;
/** The most codes read at once (each is one of Jin10's daily calls). */
export const MOST_CODES = 20;

const QUOTE_MS = 60_000;
const CODES_MS = 24 * 3600_000;

export type GlobalQuote = {
  code: string;
  name: string | null;
  price: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  change: number | null;
  change_percent: number | null;
  /** Beijing time of the quote. */
  time: string | null;
};

export function jin10Quotes(client: Jin10Client, now: () => Date, realNow: () => number = Date.now) {
  const quotes = shared<GlobalQuote>(QUOTE_MS, () => realNow());
  const lists = shared<{ code: string; name: string }[]>(CODES_MS, () => realNow());

  async function codes(signal?: AbortSignal) {
    return lists(
      "codes",
      async () =>
        (((await client.read("quote://codes", signal)) as { code?: string; name?: string }[] | null) ?? [])
          .filter((one) => one.code && one.name)
          .map((one) => ({ code: String(one.code), name: String(one.name) })),
      signal,
    );
  }

  return {
    /** Every code Jin10 quotes, with its name. */
    codes,

    /** The quotes of `asked` (codes or names; the defaults when none), with what could not be read. */
    async quotes(asked: readonly string[] | undefined, signal?: AbortSignal) {
      const today = marketDay(now());
      if (marketDay(new Date(realNow())) !== today) {
        throw new DataError(
          "unsupported",
          `world quotes are now's; a run as of ${today} cannot see them, and Jin10 keeps no daily history`,
          { source: JIN10 },
        );
      }
      const wanted = asked?.length ? asked : DEFAULT_CODES;
      // Names need Jin10's list; codes stand without it.
      const known = asked?.length ? await codes(signal).catch(() => []) : [];
      const resolved = wanted.map((one) => resolve(one, known));
      const answers = await Promise.allSettled(
        resolved.map((code) =>
          code
            ? quotes(code, async () => quoteOf(await client.call("get_quote", { code }, signal)), signal)
            : Promise.reject(new Error("not a code Jin10 quotes")),
        ),
      );
      return {
        quotes: answers.flatMap((answer) => (answer.status === "fulfilled" ? [answer.value] : [])),
        missing: answers.flatMap((answer, i) =>
          answer.status === "rejected"
            ? [`${wanted[i]}: ${String((answer.reason as Error)?.message ?? answer.reason)}`]
            : [],
        ),
      };
    },
  };
}

/** A code as given, or the code of a name Jin10 lists (现货黄金 → XAUUSD); none for a name it does not. */
function resolve(given: string, known: readonly { code: string; name: string }[]): string | undefined {
  const plain = given.trim();
  const upper = plain.toUpperCase();
  if (!known.length) return upper;
  return (
    known.find((one) => one.code.toUpperCase() === upper)?.code ??
    known.find((one) => one.name === plain)?.code ??
    known.find((one) => one.name.includes(plain))?.code
  );
}

function quoteOf(data: unknown): GlobalQuote {
  const row = (data ?? {}) as Record<string, unknown>;
  if (!row.code) throw new DataError("no_data", "Jin10 has no quote for it", { source: JIN10 });
  const time = typeof row.time === "string" ? row.time : null;
  return {
    code: String(row.code),
    name: typeof row.name === "string" ? row.name : null,
    price: num(row.close),
    open: num(row.open),
    high: num(row.high),
    low: num(row.low),
    change: num(row.ups_price),
    change_percent: num(row.ups_percent),
    time: time ? beijing(time) : null,
  };
}

/** "2026-12-11T00:48:07+08:00" as Beijing's "2026-12-11 00:48". */
function beijing(time: string): string {
  const at = new Date(time);
  if (Number.isNaN(at.getTime())) return time;
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(at);
}

function num(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : Number.parseFloat(String(value ?? ""));
  return Number.isFinite(parsed) ? parsed : null;
}
