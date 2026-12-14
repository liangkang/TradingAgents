// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/** A/H comparisons: cninfo identifies the H share; Tencent supplies both unadjusted quotes and HKD/CNY. */

import { DataError } from "../errors.js";
import { type AkshareBridge, records } from "./bridge.js";
import { currentOnly, hongKongListing, tencentTime } from "./hong-kong.js";
import { listingOf, SOURCE } from "./listing.js";
import { numberOf } from "./prices.js";
import { shared } from "./shared.js";

export const AH_NOTES = [
  "A/H premium = (A price in CNY / (H price in HKD × CNY per HKD) - 1) × 100. Positive means the A share costs more. Quotes are as traded, without adjustment.",
  "Tencent snapshots may be delayed and the two markets do not close together: these are the latest prices, not simultaneous executions. Each price and the FX rate retains its source time; different dates are refused. No fees or taxes are included.",
  "The A/H relationship is cninfo's current company record. Today only; this is not a historical listing map or a guarantee that the share classes can be exchanged.",
];

export function ahShares(bridge: AkshareBridge, now: () => Date, realNow: () => number = Date.now) {
  const companies = shared<Record<string, unknown>[]>(24 * 3600_000, realNow);
  const quotes = shared<Record<string, string[]>>(60_000, realNow);
  return {
    async premium(symbol: string, call?: { signal?: AbortSignal }) {
      const a = listingOf(symbol);
      currentOnly(now, realNow, "A/H comparisons");
      const rows = await companies(
        a.code,
        async () => records(await bridge.call("stock_profile_cninfo", { symbol: a.code })),
        call?.signal,
      );
      const row = rows[0];
      const hCode = String(row?.H股代码 ?? "").trim();
      if (!/^[0-7][0-9]{4}$/.test(hCode) || !Number(hCode)) {
        throw new DataError("no_data", `cninfo lists no primary H share for ${a.key}`, { source: SOURCE });
      }
      const h = hongKongListing(`XHKG:${hCode}`);
      const aSymbol = `${a.venue === "XSHG" ? "sh" : "sz"}${a.code}`;
      const hSymbol = `hk${hCode}`;
      const table = await quotes(
        a.code,
        async () =>
          (await bridge.call("tx_quotes", {
            symbols: [aSymbol, hSymbol, "whHKDCNY"],
          })) as Record<string, string[]>,
        call?.signal,
      );
      const aRow = table[aSymbol],
        hRow = table[hSymbol],
        fxRow = table.whHKDCNY;
      const aPrice = numberOf(aRow?.[3]),
        hPrice = numberOf(hRow?.[3]),
        fx = numberOf(fxRow?.[3]);
      const aTime = tencentTime(aRow?.[30]),
        hTime = tencentTime(hRow?.[30]),
        fxTime = tencentTime(fxRow?.[5]);
      if (
        aRow?.[2] !== a.code ||
        hRow?.[2] !== hCode ||
        hRow.at(-3) !== "HKD" ||
        fxRow?.[2] !== "HKDCNY" ||
        !aPrice ||
        aPrice <= 0 ||
        !hPrice ||
        hPrice <= 0 ||
        !fx ||
        fx <= 0 ||
        !aTime ||
        !hTime ||
        !fxTime
      ) {
        throw new DataError(
          "unavailable",
          "Tencent did not supply both A/H prices and a positive HKD/CNY rate with timestamps",
          { source: SOURCE },
        );
      }
      if (aTime.slice(0, 10) !== hTime.slice(0, 10) || aTime.slice(0, 10) !== fxTime.slice(0, 10)) {
        throw new DataError(
          "no_data",
          `A/H quote dates and FX date differ (${aTime}, ${hTime}, ${fxTime}); no comparable premium`,
          { source: SOURCE },
        );
      }
      const hCny = hPrice * fx;
      return {
        date: aTime.slice(0, 10),
        name: String(row?.A股简称 ?? row?.公司名称 ?? a.key),
        a: { key: a.key, price: aPrice, currency: "CNY", time: aTime },
        h: { key: h?.key, price: hPrice, currency: "HKD", time: hTime, price_cny: rounded(hCny) },
        fx: { pair: "HKDCNY", cny_per_hkd: fx, time: fxTime },
        a_premium_percent: rounded((aPrice / hCny - 1) * 100),
      };
    },
  };
}

function rounded(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}
