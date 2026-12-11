// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/** What the China fork's own data tools (src/cn/china-tools.ts, src/cn/flows-tool.ts) share. */
import { z } from "zod";
import { chinaInstrument, type Fund } from "../data/akshare/listing.js";
import type { ChinaExtras } from "../data/akshare/provider.js";
import { DataError } from "../data/errors.js";

/** Every China tool's answer: the view asked for and its data. */
export const ANSWER = z.object({
  symbol: z.string(),
  view: z.string(),
  data: z.record(z.string(), z.unknown()),
});
export type Answer = z.output<typeof ANSWER>;

/** The China extras, or the reason there are none. */
export function needed(extras: ChinaExtras | undefined): ChinaExtras {
  if (extras) return extras;
  throw new DataError(
    "not_configured",
    "China market data is off (akshare is not running): start the app with Python and akshare (scripts/dev/cn.sh)",
    { source: "akshare" },
  );
}

/** An A-share's key, or a refusal for anything else. */
export function aShare(given: string): string {
  const found = chinaInstrument(given);
  if (found?.kind !== "listing") {
    throw new DataError("invalid", `${given} is not an A-share: these views are China's A-shares only`, {
      source: "akshare",
      retry: "change_request",
    });
  }
  return found.key;
}

/** An ETF's key and venue, or a refusal for anything else. */
export function etfOf(given: string): Fund {
  const found = chinaInstrument(given);
  if (found?.kind !== "fund") {
    throw new DataError(
      "invalid",
      `${given} is not a China ETF: the etf view is for ETFs (codes 51, 56, 58 in Shanghai, 159 in Shenzhen)`,
      { source: "akshare", retry: "change_request" },
    );
  }
  return found;
}
