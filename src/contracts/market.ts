// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * The default market's clock (docs/adr/0002): China, so dates are Beijing's. Before 08:00 there, UTC is
 * still on the day before. A file of the China fork's own (docs/cn-market.md).
 */

/** The default market's time zone. */
export const MARKET_ZONE = "Asia/Shanghai";

/** The date `instant` falls on in Beijing, as YYYY-MM-DD. */
export function marketDay(instant: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: MARKET_ZONE }).format(instant);
}
