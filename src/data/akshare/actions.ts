// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * An A-share's dividends and bonus shares through akshare, from Eastmoney's table of distribution plans
 * (分红送配). A-share plans are stated per ten shares: 10派25.20 is CNY 2.52 a share before tax, 10转8 is
 * eight more shares for each ten held. Cash is answered per share before tax, as paid then (not adjusted
 * for later bonus shares); bonus and capitalization shares (送股, 转增) are answered as splits, the shares
 * after over the shares before (10转8 is 1.8).
 *
 * A plan not carried out yet (board or shareholders approved) has no ex-date: it is answered as `pending`
 * in place of one, with its stage. A plan announced after the as-of day is not shown.
 */
import { marketDay } from "../../contracts/market.js";
import type { CorporateActions } from "../capabilities.js";
import { type AkshareBridge, records } from "./bridge.js";
import { listingOf } from "./listing.js";
import type { CodeNames } from "./names.js";
import { describe, numberOf } from "./prices.js";
import { shared } from "./shared.js";

type ActionList = Awaited<ReturnType<CorporateActions["list"]>>["data"];
type Action = ActionList["actions"][number];

/** What a plan not yet carried out has in place of an ex-date. */
export const PENDING = "pending";

/** The unit of an A-share's cash: its basis is said with it, since other sources adjust for later splits. */
export const CASH_UNIT = "CNY (before tax, as paid)";

/** The stage of a plan that is carried out. */
const DONE = "实施分配";

const KEEP_MS = 10 * 60_000;

export function corporateActions(bridge: AkshareBridge, names: CodeNames, now: () => Date) {
  const tables = shared<Record<string, unknown>[]>(KEEP_MS, () => now().getTime());

  return {
    async list(symbol: string, call?: { signal?: AbortSignal }): Promise<ActionList> {
      const listing = listingOf(symbol);
      const rows = await tables(
        listing.key,
        async () =>
          records(await bridge.call("stock_fhps_detail_em", { symbol: listing.code }, call?.signal)),
        call?.signal,
      );
      const today = marketDay(now());
      return {
        instrument: describe(listing, names),
        actions: rows.filter((row) => (dayOf(row.预案公告日) ?? "") <= today).flatMap(actionsOf),
        through: null,
        stale: null,
      };
    },
  };
}

/** What a reader of an A-share's corporate actions must know (the overlay says it). */
export function actionNotes(): string[] {
  return [
    "A-share plans from Eastmoney (分红送配): cash is CNY per share before tax (含税), as paid then; bonus and capitalization shares (送股, 转增) are shown as splits, shares after for each 1 (10转8 is 1.8).",
    `A plan not carried out yet has "${PENDING}" in place of its ex-date, with its stage; it may still change or be dropped.`,
  ];
}

/** One plan's cash and share actions. */
function actionsOf(row: Record<string, unknown>): Action[] {
  const stage = String(row.方案进度 ?? "").trim();
  const exDate = dayOf(row.除权除息日);
  const done = stage === DONE && exDate !== null;
  const period = dayOf(row.报告期);
  const plan = String(row["现金分红-现金分红比例描述"] ?? "").trim();
  const cashPerTen = numberOf(row["现金分红-现金分红比例"]);
  const sharesPerTen = numberOf(row["送转股份-送转总比例"]);
  const announced = dayOf(row.预案公告日);
  const about = [
    plan,
    period ? `for the period ending ${period}` : "",
    done ? "" : `stage ${stage || "not stated"}${announced ? `, announced ${announced}` : ""}`,
  ]
    .filter(Boolean)
    .join(", ");
  const states = { plan: { reason: about } };
  const actions: Action[] = [];
  if (cashPerTen !== null && cashPerTen > 0) {
    actions.push({
      ex_date: done ? (exDate as string) : PENDING,
      action_type: "dividend",
      value: Math.round(cashPerTen * 10_000) / 100_000,
      unit: CASH_UNIT,
      revised: false,
      field_states: states,
    });
  }
  if (sharesPerTen !== null && sharesPerTen > 0) {
    actions.push({
      ex_date: done ? (exDate as string) : PENDING,
      action_type: "split",
      value: Math.round((1 + sharesPerTen / 10) * 10_000) / 10_000,
      unit: "ratio",
      revised: false,
      field_states: states,
    });
  }
  return actions;
}

function dayOf(value: unknown): string | null {
  return /^\d{4}-\d{2}-\d{2}/.exec(String(value ?? ""))?.[0] ?? null;
}
