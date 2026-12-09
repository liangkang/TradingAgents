// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * Upstream's routes (src/data/routes.ts, left as it is) with akshare first wherever it serves China:
 * A-shares, China indices, macro series and market views. akshare answers `unsupported` for anything
 * else at once, so other markets lose nothing. The router reads the routes from here (docs/cn-market.md).
 */
import type { Capability } from "./capabilities.js";
import { ROUTES as UPSTREAM, type ProviderName as UpstreamProvider } from "./routes.js";

export type ProviderName = UpstreamProvider | "akshare";

/** The capabilities akshare serves, so stands first in. */
const CHINA_FIRST: ReadonlySet<Capability> = new Set<Capability>([
  "quotes",
  "priceHistory",
  "statements",
  "filings",
  "news",
  "profiles",
  "ownership",
  "corporateActions",
  "macroSeries",
  "instruments",
  "markets",
]);

export const ROUTES = Object.fromEntries(
  (Object.keys(UPSTREAM) as Capability[]).map((capability) => [
    capability,
    CHINA_FIRST.has(capability) ? ["akshare", ...UPSTREAM[capability]] : UPSTREAM[capability],
  ]),
) as { readonly [Name in Capability]: readonly ProviderName[] };
