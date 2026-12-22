// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * A-share listings and index series as the akshare provider reads them. A listing's key is
 * `XSHG:600519` or `XSHE:000001`; `600519.SS` (or `.SH`), `000001.SZ` and a bare six-digit code are
 * aliases of it. A bare code belongs to a venue by its first digits: 60 and 68 to Shanghai, 00 and 30 to
 * Shenzhen. Exchange-traded funds (ETFs) are their own kind (`Fund`): codes 51, 56 and 58 in Shanghai, 159 in
 * Shenzhen. B shares, other funds and Beijing listings are neither here, and are not guessed at.
 * Indices are series (`series:cn.equity_index.csi300`), never listings, so `000001` is always Ping An
 * Bank and the SSE Composite is only its series key.
 */
import { DataError } from "../errors.js";
import { parseInstrument } from "../instrument-key.js";

export const SOURCE = "akshare";

export type Venue = "XSHG" | "XSHE";

/** An A-share stock: its venue, six-digit code, and the key answers name it by. */
export type Listing = { kind: "listing"; venue: Venue; code: string; key: string };

/** An exchange-traded fund (ETF, 场内基金) on a China exchange: its venue, code and key. */
export type Fund = { kind: "fund"; venue: Venue; code: string; key: string };

/** A China equity index: its series key, code, and the prefix Sina spells it with. */
export type IndexSeries = { kind: "index"; key: string; code: string; exchange: "sh" | "sz"; name: string };

/** China equity indices by series name: the market's benchmarks, as the default market reads "the market". */
export const INDICES: Readonly<Record<string, Omit<IndexSeries, "kind" | "key">>> = {
  sse_composite: { code: "000001", exchange: "sh", name: "上证指数" },
  szse_component: { code: "399001", exchange: "sz", name: "深证成指" },
  chinext: { code: "399006", exchange: "sz", name: "创业板指" },
  csi300: { code: "000300", exchange: "sh", name: "沪深300" },
  csi500: { code: "000905", exchange: "sh", name: "中证500" },
  csi1000: { code: "000852", exchange: "sh", name: "中证1000" },
  sse50: { code: "000016", exchange: "sh", name: "上证50" },
  star50: { code: "000688", exchange: "sh", name: "科创50" },
};

const INDEX_PREFIX = "cn.equity_index.";

/** The first digits of each venue's A-share stock codes. */
const VENUE_OF_PREFIX: ReadonlyArray<[RegExp, Venue]> = [
  [/^6[08]/, "XSHG"],
  [/^(00|30)/, "XSHE"],
];

/** The first digits of each venue's ETF codes. */
const FUND_OF_PREFIX: ReadonlyArray<[RegExp, Venue]> = [
  [/^5[168]/, "XSHG"],
  [/^159/, "XSHE"],
];

const ALIAS_SUFFIX: Readonly<Record<string, Venue>> = { SS: "XSHG", SH: "XSHG", SZ: "XSHE" };

/**
 * The A-share listing or China index a key names, or undefined when it names neither (another source's
 * instrument). A key on an A-share venue that is not an A-share stock is refused as invalid, with what
 * to ask for instead.
 */
export function chinaInstrument(key: string): Listing | IndexSeries | Fund | undefined {
  const { kind, id } = parseInstrument(key);
  if (kind === "series") return indexOf(id);
  if (kind !== "security") return undefined;
  const qualified = /^(XSHG|XSHE):(\d{6})$/.exec(id);
  if (qualified) return listingAt(qualified[1] as Venue, qualified[2] as string, key);
  const suffixed = /^(\d{6})\.(SS|SH|SZ)$/.exec(id);
  if (suffixed) return listingAt(ALIAS_SUFFIX[suffixed[2] as string] as Venue, suffixed[1] as string, key);
  if (/^\d{6}$/.test(id)) {
    const venue = venueOf(id);
    if (venue) return listing(venue, id);
    const fundVenue = fundVenueOf(id);
    if (fundVenue) return fund(fundVenue, id);
    throw notAStock(key, id);
  }
  return undefined;
}

/** The listing a key names; any other instrument is another source's (`unsupported`). */
export function listingOf(key: string): Listing {
  const found = chinaInstrument(key);
  if (found?.kind === "listing") return found;
  throw new DataError("unsupported", `akshare serves A-share stocks only, not ${key}`, { source: SOURCE });
}

/** The listing, ETF or index a key names; any other instrument is another source's (`unsupported`). */
export function priced(key: string): Listing | IndexSeries | Fund {
  const found = chinaInstrument(key);
  if (found) return found;
  throw new DataError("unsupported", `akshare serves A-shares and China indices only, not ${key}`, {
    source: SOURCE,
  });
}

/** How Sina and Tencent spell a listing, ETF or index: `sh600519`, `sz159915`, `sh000300`. */
export function sinaSymbol(instrument: Listing | IndexSeries | Fund): string {
  if (instrument.kind === "index") return `${instrument.exchange}${instrument.code}`;
  return `${instrument.venue === "XSHG" ? "sh" : "sz"}${instrument.code}`;
}

/** How Xueqiu spells a listing: `SH600519`, `SZ000001`. */
export function xueqiuSymbol(listing: Listing): string {
  return `${listing.venue === "XSHG" ? "SH" : "SZ"}${listing.code}`;
}

function venueOf(code: string): Venue | undefined {
  return VENUE_OF_PREFIX.find(([prefix]) => prefix.test(code))?.[1];
}

function fundVenueOf(code: string): Venue | undefined {
  return FUND_OF_PREFIX.find(([prefix]) => prefix.test(code))?.[1];
}

function listingAt(venue: Venue, code: string, key: string): Listing | Fund {
  if (venueOf(code) === venue) return listing(venue, code);
  if (fundVenueOf(code) === venue) return fund(venue, code);
  throw notAStock(key, code);
}

function fund(venue: Venue, code: string): Fund {
  return { kind: "fund", venue, code, key: `${venue}:${code}` };
}

function listing(venue: Venue, code: string): Listing {
  return { kind: "listing", venue, code, key: `${venue}:${code}` };
}

function indexOf(id: string): IndexSeries | undefined {
  if (!id.startsWith(INDEX_PREFIX)) return undefined;
  const given = id.slice(INDEX_PREFIX.length);
  // Its exchange code names it too: cn.equity_index.399006 is chinext.
  const name = Object.hasOwn(INDICES, given)
    ? given
    : Object.keys(INDICES).find((known) => INDICES[known]?.code === given);
  const index = name === undefined ? undefined : INDICES[name];
  if (!index) {
    throw new DataError(
      "invalid",
      `${id} is not a China index here; known: ${Object.keys(INDICES)
        .map((known) => `series:${INDEX_PREFIX}${known}`)
        .join(", ")}`,
      { source: SOURCE, retry: "change_request" },
    );
  }
  return { kind: "index", key: `series:${INDEX_PREFIX}${name}`, ...index };
}

/** A code on an A-share venue that is neither an A-share stock nor an ETF: a B share, an index code, a Beijing listing. */
function notAStock(key: string, code: string): DataError {
  const index = Object.entries(INDICES).find(([, known]) => known.code === code);
  const hint = index ? `; the index ${index[1].name} is series:${INDEX_PREFIX}${index[0]}` : "";
  return new DataError(
    "invalid",
    `${key} is not a Shanghai or Shenzhen A-share stock (codes starting 60, 68, 00 or 30) or ETF (51, 56, 58, 159)${hint}`,
    { source: SOURCE, retry: "change_request" },
  );
}
