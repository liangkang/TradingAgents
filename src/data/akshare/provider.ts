// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * akshare as a data provider: A-share and Hong Kong stocks, ETFs and China indices, through the Python bridge
 * (docs/adr/0001). It answers only China's instruments and says `unsupported` at once for anything else,
 * so it can stand first in every route without costing other markets a request. Its data stays on this
 * computer: it does not sync.
 */
import type { DataProvider, InstrumentMatch } from "../capabilities.js";
import { DataError } from "../errors.js";
import { type HithinkClient, hithinkFromEnv } from "../hithink/client.js";
import { hithinkHot } from "../hithink/hot.js";
import { hithinkLimits } from "../hithink/limits.js";
import { hithinkNews } from "../hithink/news.js";
import { hithinkTigers } from "../hithink/tigers.js";
import { type Jin10Client, jin10FromEnv } from "../jin10/client.js";
import { jin10News } from "../jin10/news.js";
import { jin10Quotes } from "../jin10/quotes.js";
import { type WebSearch, webSearchFromEnv } from "../websearch/deepseek.js";
import { corporateActions } from "./actions.js";
import { ahShares } from "./ah-shares.js";
import type { AkshareBridge } from "./bridge.js";
import { tradingCalendar } from "./calendar.js";
import { economicCalendar } from "./econ-calendar.js";
import { estimates } from "./estimates.js";
import { etfs } from "./etfs.js";
import { events } from "./events.js";
import { filings } from "./filings.js";
import { flows } from "./flows.js";
import { fundamentals } from "./fundamentals.js";
import { hkFinancials } from "./hk-financials.js";
import { topHolders } from "./holders.js";
import { hongKong, hongKongListing } from "./hong-kong.js";
import { industries } from "./industries.js";
import { chinaInstrument, INDICES, listingOf, priced, SOURCE } from "./listing.js";
import { macro } from "./macro.js";
import { markets } from "./markets.js";
import { type CodeNames, codeNames } from "./names.js";
import { news } from "./news.js";
import { type Adjust, prices } from "./prices.js";
import { profiles } from "./profiles.js";
import { statements } from "./statements.js";

export type { Adjust };

/**
 * `jin10`: Jin10's client (its flash news, searches and world quotes join China's), by default from its
 * token in the environment or the configuration directory (src/data/jin10/client.ts); null for none.
 * `web`: web search for the web_search tool, by default DeepSeek's with its key from the same places
 * (src/data/websearch/deepseek.ts); null for none.
 * `hithink`: THS's official data client (a stock's news back months, a year of limit pools and
 * dragon-tiger lists, abnormal moves explained), by default from its key in the environment or the configuration directory
 * (src/data/hithink/client.ts); null for none. Without it those come from akshare as before (moves and the
 * whole dragon-tiger list: none).
 */
export function akshareProvider(
  bridge: AkshareBridge,
  options: {
    now?: () => Date;
    jin10?: Jin10Client | null;
    web?: WebSearch | null;
    hithink?: HithinkClient | null;
  } = {},
) {
  const now = options.now ?? (() => new Date());
  const jin10 = options.jin10 === undefined ? jin10FromEnv() : (options.jin10 ?? undefined);
  const web = options.web === undefined ? webSearchFromEnv() : (options.web ?? undefined);
  const hithink = options.hithink === undefined ? hithinkFromEnv() : (options.hithink ?? undefined);
  const ths = hithink
    ? {
        limits: hithinkLimits(hithink),
        news: hithinkNews(hithink),
        tigers: hithinkTigers(hithink),
        hot: hithinkHot(hithink),
      }
    : undefined;
  const names = codeNames(bridge, now);
  tradingCalendar(bridge, now);
  const funds = etfs(bridge, now);
  const hk = hongKong(bridge, now);
  const hkReports = hkFinancials(bridge, now);
  const price = prices(bridge, names, now, funds);
  const quote = (key: string, signal?: AbortSignal) => {
    const stock = hongKongListing(key);
    return stock ? hk.quote(stock, signal) : price.quote(key, signal);
  };
  const daily: typeof price.daily = (key, window, signal) => {
    const stock = hongKongListing(key);
    return stock ? hk.daily(stock, window, signal) : price.daily(key, window, signal);
  };
  const statement = statements(bridge, names, now);
  const filing = filings(bridge, names, now);
  const article = news(bridge, names, now, jin10 ? jin10News(jin10) : undefined, ths?.news);
  const sectors = industries(bridge, names, now);
  const company = profiles(bridge, names, now, sectors);
  const actions = corporateActions(bridge, names, now);
  const series = macro(bridge, now);
  const views = markets(bridge, series, now);
  const expected = estimates(bridge, actions, now);
  const holders = topHolders(bridge, names, (symbol, signal) => statement.reports(symbol, signal), now);

  const provider = {
    name: SOURCE,
    capabilities: {
      quotes: {
        quote: (key, call?) => quote(key, call?.signal),
        many: async (keys, call?) => {
          // Not one of them China's: another source's batch, at once. In a mixed batch, each other
          // market's instrument is `unsupported` on its own, and the router asks the next source for it.
          if (!keys.some(isChina)) {
            throw new DataError("unsupported", "akshare serves mainland China and Hong Kong instruments", {
              source: SOURCE,
            });
          }
          const answers = await Promise.allSettled(keys.map(async (key) => quote(key, call?.signal)));
          return {
            quotes: answers.flatMap((answer, i) =>
              answer.status === "fulfilled" ? [{ instrument: keys[i] as string, quote: answer.value }] : [],
            ),
            errors: answers.flatMap((answer, i) =>
              answer.status === "rejected"
                ? [
                    {
                      instrument: keys[i] as string,
                      message: String((answer.reason as Error)?.message ?? answer.reason),
                      ...(answer.reason instanceof DataError ? { kind: answer.reason.kind } : {}),
                    },
                  ]
                : [],
            ),
          };
        },
      },
      priceHistory: {
        daily: (key, window, call?) => daily(key, window, call?.signal),
        // Both from akshare, or neither: a comparison never mixes sources.
        dailyPair: async ([first, second], window, call?) => {
          if (!hongKongListing(first)) priced(first);
          if (!hongKongListing(second)) priced(second);
          return [await daily(first, window, call?.signal), await daily(second, window, call?.signal)];
        },
      },
      statements: {
        statement: (symbol, query, call?) => {
          const stock = hongKongListing(symbol);
          return stock ? hkReports.statement(stock, query, call) : statement.statement(symbol, query, call);
        },
      },
      filings: {
        list: (symbol, query, call?) => filing.list(symbol, query, call),
        section: (target, query, call?) => filing.section(target, query, call),
      },
      profiles: {
        profile: (symbol, call?) => {
          const stock = hongKongListing(symbol);
          if (stock) return hkReports.profile(stock, call);
          if (chinaInstrumentOrNone(symbol)?.kind === "fund") {
            throw new DataError(
              "invalid",
              `${symbol} is an ETF: cn_fundamentals with view etf gives the index it tracks, its size, fees and shares`,
              { source: SOURCE, retry: "change_request" },
            );
          }
          return company.profile(symbol, call);
        },
        analyst: (symbol, call?) => expected.analyst(symbol, call),
        calendar: (symbol, call?) => expected.calendar(symbol, call),
      },
      ownership: {
        holders: (symbol, query, call?) => holders.holders(symbol, query, call),
        transactions: (symbol) => holders.transactions(symbol),
      },
      corporateActions: {
        list: (symbol, call?) => actions.list(symbol, call),
      },
      news: {
        articles: (query, call?) => article.articles(query, call),
        article: (id, call?) => article.article(id, call),
      },
      macroSeries: {
        search: (query) => series.search(query),
        observations: (key, query, call?) => series.observations(key, query, call),
      },
      markets: {
        view: (view, call?) => views.view(view, call),
      },
      instruments: {
        search: async (query, kind, call?) => {
          const canSearchHK = !kind || kind === "stock" || kind === "security";
          const explicitHK = /^(?:XHKG:[0-9]{1,5}|[0-9]{1,5}\.HK)$/i.test(query.trim());
          const hkStock =
            explicitHK || /^[0-9]{1,5}$/.test(query.trim()) ? hongKongListing(query.trim()) : undefined;
          const [mainland, hongkong] = await Promise.allSettled([
            explicitHK ? Promise.resolve([]) : search(query, kind, names, funds, call?.signal),
            canSearchHK ? hk.search(hkStock?.code ?? query, call?.signal) : Promise.resolve([]),
          ]);
          if (call?.signal?.aborted) call.signal.throwIfAborted();
          const matches = [mainland, hongkong].flatMap((answer) =>
            answer.status === "fulfilled" ? answer.value : [],
          );
          if (!matches.length) {
            for (const result of [mainland, hongkong]) if (result.status === "rejected") throw result.reason;
          }
          // Nothing of China's: another source may know it.
          if (!matches.length) {
            throw new DataError("unsupported", `akshare knows no China instrument matching ${query}`, {
              source: SOURCE,
            });
          }
          return matches;
        },
      },
    },
  } satisfies DataProvider;
  EXTRAS.set(provider, {
    fundamentals: fundamentals(bridge, company, (symbol, signal) => statement.reports(symbol, signal), now),
    events: events(bridge, now),
    flows: flows(bridge, now, undefined, names, ths),
    calendar: economicCalendar(bridge, now),
    industries: sectors,
    etfs: funds,
    ah: ahShares(bridge, now),
    ...(jin10 ? { world: jin10Quotes(jin10, now) } : {}),
    ...(web ? { web } : {}),
  });
  return provider;
}

/** What akshare serves of China that no capability carries: the China tools read it (src/cn/china-tools.ts). */
export type ChinaExtras = {
  fundamentals: ReturnType<typeof fundamentals>;
  events: ReturnType<typeof events>;
  flows: ReturnType<typeof flows>;
  calendar: ReturnType<typeof economicCalendar>;
  industries: ReturnType<typeof industries>;
  etfs: ReturnType<typeof etfs>;
  ah: ReturnType<typeof ahShares>;
  /** Jin10's world quotes, when its token is set. */
  world?: ReturnType<typeof jin10Quotes>;
  /** Web search, when DeepSeek's key is set. */
  web?: WebSearch;
};

const EXTRAS = new WeakMap<object, ChinaExtras>();

/** The China extras of an akshare provider; none for any other provider, or none at all. */
export function chinaExtrasOf(provider: unknown): ChinaExtras | undefined {
  return provider && typeof provider === "object" ? EXTRAS.get(provider) : undefined;
}

/** The China instrument a key names, or none (a malformed key included). */
function chinaInstrumentOrNone(key: string) {
  try {
    return chinaInstrument(key);
  } catch {
    return undefined;
  }
}

/** Whether a key names one of China's instruments (a malformed China code counts: it is ours to refuse). */
function isChina(key: string): boolean {
  try {
    return hongKongListing(key) !== undefined || chinaInstrument(key) !== undefined;
  } catch {
    return true;
  }
}

const STOCK_SERVES: InstrumentMatch["serves"] = [
  "quotes",
  "priceHistory",
  "statements",
  "filings",
  "news",
  "profiles",
  "ownership",
  "corporateActions",
];

/**
 * China instruments whose name or code matches `query`: indices by name, then A-share stocks. Only a query
 * in Chinese or digits reads the stock list; any other is another source's.
 */
async function search(
  query: string,
  kind: string | undefined,
  names: CodeNames,
  funds: ReturnType<typeof etfs>,
  signal?: AbortSignal,
): Promise<InstrumentMatch[]> {
  const wanted = query.trim().replace(/\s+/g, "").toUpperCase();
  if (!wanted) return [];
  const indices: InstrumentMatch[] =
    kind && kind !== "index"
      ? []
      : Object.entries(INDICES)
          .filter(
            ([series, index]) => index.name.toUpperCase().includes(wanted) || series.toUpperCase() === wanted,
          )
          .map(([series, index]) => ({
            key: `series:cn.equity_index.${series}`,
            name: index.name,
            type: "index",
            serves: ["quotes", "priceHistory"],
          }));
  if (kind && kind !== "stock" && kind !== "security") return indices;
  if (!/[一-鿿]/.test(wanted) && !/^\d{1,6}$/.test(wanted)) return indices;
  // An ETF asked for by name (沪深300ETF, 黄金ETF) or code (510300, 159915): Sina's list of every ETF.
  if (/ETF|基金/.test(wanted) || /^(5[168]|159)\d{0,4}$/.test(wanted)) {
    const found = await funds.search(wanted, signal).catch(() => []);
    const rank = (match: InstrumentMatch) => {
      const name = (match.name ?? "").toUpperCase();
      return match.key.endsWith(wanted) || name === wanted ? 0 : name.startsWith(wanted) ? 1 : 2;
    };
    if (found.length) return [...indices, ...found.sort((a, b) => rank(a) - rank(b))];
  }
  // An index named exactly ("沪深300") needs no stock list.
  if (indices.some((index) => index.name === wanted)) return indices;
  let table: Map<string, string>;
  try {
    table = await names.get(signal);
  } catch (error) {
    // The indices found stand without the stock list; with none, the list's failure is the answer.
    if (indices.length && !signal?.aborted) return indices;
    throw error;
  }
  const stocks: InstrumentMatch[] = [];
  for (const [code, name] of table) {
    const plain = name.replace(/\s+/g, "").toUpperCase();
    if (!(code.startsWith(wanted) || plain.includes(wanted))) continue;
    let key: string;
    try {
      key = listingOf(code).key;
    } catch {
      // Beijing listings and other codes that are not A-share stocks here.
      continue;
    }
    stocks.push({ key, name, type: "stock", serves: STOCK_SERVES });
  }
  // Exact matches first, then names that start with the query, then the rest.
  const rank = (match: InstrumentMatch) => {
    const name = (match.name ?? "").replace(/\s+/g, "").toUpperCase();
    const code = match.key.slice(-6);
    return code === wanted || name === wanted ? 0 : name.startsWith(wanted) ? 1 : 2;
  };
  return [...indices, ...stocks.sort((a, b) => rank(a) - rank(b)).slice(0, 20)];
}
