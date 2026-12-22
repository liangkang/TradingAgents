// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * The China overlay on upstream's data tools (docs/cn-market.md): the tools stay as upstream wrote them,
 * and are changed here as they are made.
 *
 * - Descriptions: upstream's words that say "US-listed" or "SEC" are replaced where A-shares are served
 *   too (`DESCRIPTION_PATCHES`; a test checks every one still finds its text).
 * - statements: one more period type, `cumulative` (A-shares' reports as filed), and the notes an
 *   A-share statement needs.
 * - corporate_actions: how an A-share's plans read (per share before tax, bonus shares as splits, pending
 *   plans), in the answer's notes.
 * - macro_series: China's series keys in the description, and how their known_from is had in the notes.
 * - markets: China's views by default, `market: "us"` for the US ones, with notes on what they are.
 * - price_history: `adjust` for an A-share's prices (前复权 forward by default, 后复权 backward, or none).
 * - news: what China's news is (the latest only, unrated), in the description and the answer's notes; a
 *   query may be two characters (a Chinese word), for Jin10's search.
 * - profile: an A-share's facts upstream's profile has no field for (its board, listing date, H shares,
 *   indices), shown after the profile's own.
 * - ownership: an A-share's ten largest shareholders, with their stakes and changes, for view institutional.
 * - prediction_markets: a topic in English only (Polymarket's markets are written in English, and a Chinese
 *   topic finds none), said in the description and refused with how to write it.
 * - filings: an A-share's announcements from cninfo, listed with their titles; forms are cninfo's
 *   categories for an A-share, SEC forms otherwise.
 */
import { z } from "zod";
import { message } from "../contracts/index.js";
import { actionNotes, CASH_UNIT } from "../data/akshare/actions.js";
import { type Announced, CNINFO_CATEGORIES, filingNotes } from "../data/akshare/filings.js";
import { HK_STATEMENT_NOTES } from "../data/akshare/hk-financials.js";
import type { TopHolder } from "../data/akshare/holders.js";
import { hongKongListing } from "../data/akshare/hong-kong.js";
import { chinaInstrument } from "../data/akshare/listing.js";
import { CHINA_SERIES_KEYS, macroNotes } from "../data/akshare/macro.js";
import { CHINA_VIEWS, marketNotes } from "../data/akshare/markets.js";
import { newsNotes } from "../data/akshare/news.js";
import type { Adjust } from "../data/akshare/prices.js";
import { CHINA_FACTS } from "../data/akshare/profiles.js";
import type { ChinaExtras } from "../data/akshare/provider.js";
import { withRequest } from "../data/akshare/request.js";
import { type StatementKind, statementNotes } from "../data/akshare/statements.js";
import {
  type Capabilities,
  type Capability,
  type MarketViewName,
  PROFILE_FIELDS,
} from "../data/capabilities.js";
import { DataError } from "../data/errors.js";
import { referenceTo } from "../tools/references.js";
import type { Tool } from "../tools/tool.js";
import {
  amount,
  fieldNotes,
  instrumentLine,
  provenanceOf,
  roomIn,
  shownOf,
  successionNotes,
} from "../tools/tool-text.js";
import { chinaTools } from "./china-tools.js";

/** Per tool: upstream's words, and what they become. */
export const DESCRIPTION_PATCHES: Readonly<Record<string, readonly (readonly [string, string])[]>> = {
  find_instrument: [
    [
      "A US stock's ticker works in those tools as it is.",
      "China A-shares use six-digit codes; Hong Kong stocks can be found by Chinese or English name or code (腾讯, 00700). Hong Kong keys such as XHKG:0700 work in quote, price_history, profile and statements. A US stock's ticker works in those tools as it is.",
    ],
  ],
  quote: [
    [
      "a US-listed security (price, day ",
      "an A-share, a Hong Kong stock (XHKG:0700 or 0700.HK; HKD, possibly delayed, with the source time), or a US-listed security (price, day ",
    ],
  ],
  statements: [
    [
      "One financial statement of a US-listed company from its SEC filings, newest period first, each value with the filing it comes from.",
      "One financial statement of a company, newest period first, each value with the report it comes from: China A-shares (the default market) from their periodic reports, with line names in Chinese as filed and values in CNY; Hong Kong stocks (XHKG:0700 or 0700.HK), current queries only, in each report's financial currency. For Hong Kong income and cash flow, use annual or cumulative (as filed, often half-year); quarterly is not derived. US-listed companies come from their SEC filings. For an A-share, cumulative gives the reports as filed (a third-quarter report, 三季报, is January to September); quarterly gives each quarter's own three months.",
    ],
  ],
  prediction_markets: [
    [
      "Today only: the source keeps no history.",
      "Today only: the source keeps no history. Its markets are written in English: write the topic in English (美联储降息 is Fed rate cut; for China, such as China tariffs, Taiwan, yuan or China GDP).",
    ],
  ],
  filings: [
    [
      "SEC filings of one US-listed company, newest first: form, dates, accession and which sections can be read with filing_section.",
      "Filings of one company, newest first. China A-shares (the default market): announcements from cninfo (巨潮资讯), each with its title, date and link; forms are cninfo's categories (年报, 业绩预告, 权益分派...). US-listed companies: SEC filings with form, dates, accession and which sections can be read with filing_section.",
    ],
  ],
  news: [
    [
      "Page with `after`.",
      "Page with `after`. China (the default market: an A-share symbol, or no symbol and no query): for a stock, only its latest articles (about ten), each with an excerpt, no older pages; for the market, flash news (快讯) from CLS, Wallstreetcn and Jin10 (金十数据, when set), each item whole, paged back with `after`. A query in Chinese words (美联储, 原油, 黄金) searches Jin10's flash news and articles, when it is set (a query in English goes to the other sources); its articles are read in full with article. Not classified (topic, event type, tone and impact filters are not applied); other China articles are not read in full with article.",
    ],
  ],
  profile: [
    [
      "What a US-listed company is and its current key figures:",
      "What a company is (China A-shares, the default market; Hong Kong stocks, such as XHKG:0700; or a US-listed company) and its current key figures:",
    ],
  ],
  corporate_actions: [
    [
      "A US-listed security's reported splits (with their ratio) and cash distributions (amount per share, ex-date), newest first:",
      "A security's reported splits (with their ratio) and cash distributions (amount per share, ex-date), newest first, for China A-shares (the default market: dividends, bonus and capitalization shares, and plans not yet paid) and US-listed securities:",
    ],
  ],
  estimates: [
    [
      "What analysts expect of a US-listed company: the consensus rating, price targets, the ratings' distribution and EPS estimates;",
      "What analysts expect of a company. China A-shares (the default market): THS's consensus EPS and net profit for the coming years and each institution's latest forecast (no price targets or ratings), and its calendar: the next periodic report's scheduled date and the latest dividend plan. US-listed companies: the consensus rating, price targets, the ratings' distribution and EPS estimates;",
    ],
  ],
  ownership: [
    [
      "Who trades and holds a US-listed company's shares. view insider (the default):",
      "Who trades and holds a company's shares. China A-shares (the default market): view institutional gives the ten largest shareholders (十大股东) in a quarter's report (the latest by default), each with its stake in the company and its change since the previous report; insider trades are not served for A-shares. US-listed companies: view insider (the default):",
    ],
  ],
  macro_series: [
    [
      'Name it ("CPI", "unemployment rate", "10-year Treasury yield") or give its key from an earlier answer.',
      `Name it ("CPI", "unemployment rate", "10-year Treasury yield") or give its key from an earlier answer. A name that does not say the economy is China's (the default market); China's series by key: ${CHINA_SERIES_KEYS.join(", ")}.`,
    ],
  ],
  price_history: [
    [
      "(a US-listed security, a futures contract, a crypto pair or a price series), oldest first; security prices are adjusted for splits and dividends.",
      "(an A-share, the default market, a Hong Kong stock such as XHKG:0700, or a US-listed security, a futures contract, a crypto pair or a price series), oldest first; security prices are adjusted for splits and dividends (A-share and Hong Kong prices by `adjust`).",
    ],
  ],
  markets: [
    [
      "Today's market, one view per call:",
      `Today's market, one view per call. ${[...CHINA_VIEWS].join(", ")} are China's (the default market: A-share indices and breadth, THS industries, A-share movers, the ChinaBond government curve, Shenwan industries' rotation with their valuation, China's latest indicators) unless market is us; the other views are global or US.`,
    ],
  ],
  filing_section: [
    [
      "The text of one section of an SEC filing (accession and section as filings lists them), part by part.",
      "The text of one section of a filing, part by part: a US-listed company's SEC filing (accession and section as filings lists them), or an A-share's announcement from cninfo (its accession as filings lists it; section full for the whole announcement, or for a periodic report mdna for 管理层讨论与分析, business, risk_factors for the risks it says it faces, financial_statements for 财务报告).",
    ],
  ],
};

/**
 * Upstream's data tools with the China overlay, and the China tools after them; `data` is what upstream's
 * read, `extras` what the China tools read (none without akshare: they say China market data is off).
 */
export function chinaDataTools(
  tools: [Capability, Tool][],
  data: Capabilities,
  extras?: ChinaExtras,
): [Capability, Tool][] {
  return [...tools.map(([capability, tool]) => overlaid(capability, tool, data)), ...chinaTools(extras)];
}

function overlaid(capability: Capability, tool: Tool, data: Capabilities): [Capability, Tool] {
  const described = describedAgain(tool);
  if (tool.name === "statements") return [capability, statementsAgain(described)];
  if (tool.name === "filings") return [capability, filingsAgain(described, data)];
  if (tool.name === "filing_section") return [capability, filingSectionAgain(described)];
  if (tool.name === "profile") return [capability, profileAgain(described, data)];
  if (tool.name === "ownership") return [capability, ownershipAgain(described, data)];
  if (tool.name === "price_history") return [capability, priceHistoryAgain(described)];
  if (tool.name === "markets") return [capability, marketsAgain(described, data)];
  if (tool.name === "prediction_markets") return [capability, predictionMarketsAgain(described)];
  if (tool.name === "macro_series") return [capability, noted(described, () => macroNotes())];
  if (tool.name === "corporate_actions")
    return [capability, noted(actionsAgain(described), () => actionNotes())];
  if (tool.name === "news") {
    return [
      capability,
      noted(newsAgain(described), (given) => {
        const asked = given as Record<string, unknown>;
        const filters = ["topic", "event_type", "sentiment", "impact"].flatMap((name) =>
          asked[name] ? [`${name} ${String(asked[name])}`] : [],
        );
        return newsNotes(asked.symbol as string | undefined, filters, asked.query as string | undefined);
      }),
    ];
  }
  return [capability, described];
}

function describedAgain(tool: Tool): Tool {
  const patches = DESCRIPTION_PATCHES[tool.name];
  if (!patches) return tool;
  // A patch whose text upstream changed is left out here; the overlay's test fails for it.
  const description = patches.reduce((text, [from, to]) => text.replace(from, to), tool.description);
  return { ...tool, description };
}

/**
 * The filing_section tool reading an A-share's announcements too: their accession is cninfo's id (digits),
 * and `full` reads the whole of one. A US filing keeps upstream's accession and sections.
 */
function filingSectionAgain(tool: Tool): Tool {
  if (tool.kind === "control" || !(tool.input instanceof z.ZodObject)) return tool;
  const shape = tool.input.shape as Record<string, z.ZodType>;
  const sec = shape.accession;
  const sections = shape.section as z.ZodEnum | undefined;
  if (!sec || !sections) return tool;
  const input = z
    .object({
      ...shape,
      accession: z
        .union([sec, z.string().regex(/^\d{5,15}$/)])
        .describe(
          "The accession filings lists: an SEC accession (0000320193-26-000026), or for an A-share cninfo's id",
        ),
      section: z
        .enum(["full", ...(sections.options as string[])] as [string, ...string[]])
        .describe(
          "A section filings lists; for an A-share announcement, full (the whole) or a periodic report's mdna, business, risk_factors or financial_statements",
        ),
    })
    .strict();
  const run = tool.run;
  return {
    ...tool,
    input,
    async run(given, context) {
      const { symbol, accession, section } = given as { symbol: string; accession: string; section: string };
      const china = chinaInstrument(symbol) !== undefined;
      if (!china && (section === "full" || !/^\d{10}-\d{2}-\d{6}$/.test(accession))) {
        throw new DataError(
          "invalid",
          "full and cninfo ids are for A-shares; an SEC filing is read by its accession and a section",
          {
            source: "filing_section",
            retry: "change_request",
          },
        );
      }
      return run(given, context);
    },
  } as Tool;
}

/** What upstream's corporate_actions says of every cash amount: true of its sources, not of A-share plans. */
export const ADJUSTED_CASH = "cash amounts are per share after later splits";

/** The corporate_actions tool, saying of an A-share's cash that it is as paid, not adjusted for later splits. */
function actionsAgain(tool: Tool): Tool {
  const render = tool.render;
  if (!render) return tool;
  return {
    ...tool,
    render(payload, at) {
      const lines = render(payload, at);
      const { actions } = payload as { actions: { unit: string | null }[] };
      if (!actions.some((action) => action.unit === CASH_UNIT)) return lines;
      return lines.map((line, index) =>
        index === 0
          ? line.replace(ADJUSTED_CASH, "cash amounts are as paid, not adjusted for later splits")
          : line,
      );
    },
  } as Tool;
}

/** The news tool taking two-character queries: a search in Chinese is often one word (黄金, 原油). */
function newsAgain(tool: Tool): Tool {
  if (tool.kind === "control" || !(tool.input instanceof z.ZodObject)) return tool;
  const input = tool.input.extend({
    query: z
      .string()
      .trim()
      .min(2)
      .max(300)
      .optional()
      .describe(
        "What the articles should be about, in words (in Chinese, one word will do: 黄金, 原油, 美联储)",
      ),
  });
  return { ...tool, input } as Tool;
}

/**
 * The prediction_markets tool asking for its topic in English: Polymarket's search reads English titles, so
 * a topic in Chinese finds nothing, and the empty answer would read as no market on it.
 */
function predictionMarketsAgain(tool: Tool): Tool {
  if (tool.kind === "control" || !(tool.input instanceof z.ZodObject)) return tool;
  const topic = (tool.input.shape as Record<string, z.ZodType>).topic;
  if (!topic) return tool;
  const input = tool.input.extend({
    topic: topic.describe('A short topic in English, such as "Fed rate cut December" or "China tariffs"'),
  });
  const run = tool.run;
  return {
    ...tool,
    input,
    async run(given, context) {
      const { topic: asked } = given as { topic: string };
      if (/[\u3400-\u9fff\uf900-\ufaff]/.test(asked)) {
        throw new DataError(
          "invalid",
          `Polymarket's markets are written in English, and a topic in Chinese ("${asked}") finds none: write it in English, such as "Fed rate cut" for 美联储降息, "China tariffs" for 中美关税, "Taiwan" for 台海`,
          { source: "prediction_markets", retry: "change_request" },
        );
      }
      return run(given, context);
    },
  } as Tool;
}

/** The price_history tool with `adjust` for an A-share's prices, passed to akshare with the request. */
function priceHistoryAgain(tool: Tool): Tool {
  if (tool.kind === "control" || !(tool.input instanceof z.ZodObject)) return tool;
  const input = tool.input.extend({
    adjust: z
      .enum(["forward", "backward", "none"])
      .optional()
      .describe(
        "A-shares and Hong Kong stocks: forward (前复权, the default), backward (后复权), or none (as traded)",
      ),
  });
  const run = tool.run;
  return {
    ...tool,
    input,
    async run(given, context) {
      const { symbol, adjust } = given as { symbol: string; adjust?: Adjust };
      if (!adjust) return run(given, context);
      if (!hongKongListing(symbol) && !chinaInstrument(symbol)) {
        throw new DataError(
          "invalid",
          "adjust is for A-shares and Hong Kong stocks; other securities are adjusted by their source",
          {
            source: "price_history",
            retry: "change_request",
          },
        );
      }
      return withRequest({ adjust }, () => run(given, context));
    },
  } as Tool;
}

/**
 * The markets tool with a `market` to ask for: China's views by default, the US ones with `us`. The market
 * goes with the call, where akshare reads it (any other source passes it by).
 */
function marketsAgain(tool: Tool, data: Capabilities): Tool {
  if (tool.kind === "control" || !(tool.input instanceof z.ZodObject)) return tool;
  const input = tool.input.extend({
    market: z
      .enum(["china", "us"])
      .default("china")
      .describe(`For ${[...CHINA_VIEWS].join(", ")}: China's (the default) or the US's`),
  });
  return {
    ...tool,
    input,
    async run(given, context) {
      const { view, market } = given as { view: MarketViewName; market: "china" | "us" };
      const sourced = await data.markets.view(view, { signal: context.signal, market } as {
        signal: AbortSignal;
      });
      const answer = sourced.data;
      const provenance = provenanceOf(sourced, { as_of: answer.through });
      return {
        payload: {
          view,
          through: answer.through ?? null,
          stale: answer.stale === true,
          summary: answer.summary,
          coverage: answer.coverage,
          missing: answer.missing,
          rows: answer.rows,
          more: answer.more,
        },
        provenance:
          sourced.source === "akshare"
            ? { ...provenance, notes: [...(provenance.notes ?? []), ...marketNotes(view)] }
            : provenance,
        summary: message("tool.market", answer.rows.length ? { count: answer.rows.length } : {}),
      };
    },
  } as Tool;
}

/** A tool whose akshare answers carry `notes` on what they are. */
function noted(tool: Tool, notes: (given: unknown) => string[]): Tool {
  if (tool.kind === "control") return tool;
  const run = tool.run;
  return {
    ...tool,
    async run(given, context) {
      const answer = await run(given, context);
      if (!("provenance" in answer) || answer.provenance.source !== "akshare") return answer;
      return {
        ...answer,
        provenance: { ...answer.provenance, notes: [...(answer.provenance.notes ?? []), ...notes(given)] },
      };
    },
  } as Tool;
}

/** The statements tool with `cumulative` for A-shares and akshare's notes on what it answers. */
function statementsAgain(tool: Tool): Tool {
  if (tool.kind === "control" || !(tool.input instanceof z.ZodObject)) return tool;
  const input = tool.input.extend({
    period_type: z
      .enum(["quarterly", "annual", "cumulative"])
      .default("quarterly")
      .describe(
        "cumulative: A-share and Hong Kong reports as filed, from their fiscal start to the period end",
      ),
  });
  const run = tool.run;
  return {
    ...tool,
    input,
    async run(given, context) {
      const { symbol, statement, period_type } = given as {
        symbol: string;
        statement: StatementKind;
        period_type: "quarterly" | "annual" | "cumulative";
      };
      const hk = hongKongListing(symbol);
      if (period_type === "cumulative" && !hk && !chinaInstrument(symbol)) {
        throw new DataError(
          "invalid",
          "period_type cumulative is for A-shares and Hong Kong stocks; use quarterly or annual",
          {
            source: "statements",
            retry: "never",
          },
        );
      }
      const answer = await run(given, context);
      if (answer.provenance.source !== "akshare") return answer;
      if (hk) {
        const payload = answer.payload as { periods?: { end: string; label: string }[] };
        return {
          ...answer,
          payload: {
            ...payload,
            periods: payload.periods?.map((period) => ({
              ...period,
              label:
                period_type === "annual"
                  ? `fiscal year ending ${period.end}`
                  : `report ending ${period.end}, as filed`,
            })),
          },
          provenance: {
            ...answer.provenance,
            notes: [...(answer.provenance.notes ?? []), ...HK_STATEMENT_NOTES],
          },
        };
      }
      const payload = answer.payload as { periods?: { end: string; label: string }[] };
      return {
        ...answer,
        // A-share fiscal years are calendar years: periods are named by the calendar.
        payload: {
          ...payload,
          periods: payload.periods?.map((period) => ({
            ...period,
            label: chinaLabel(period.end, statement === "balance_sheet" ? "point" : period_type),
          })),
        },
        provenance: {
          ...answer.provenance,
          notes: [...(answer.provenance.notes ?? []), ...statementNotes(statement, period_type)],
        },
      };
    },
  } as Tool;
}

/**
 * The profile tool, with an A-share's facts read here: upstream's shows only the fields it names, and an
 * A-share's board, listing date, other share classes and indices have none. Any other company is upstream's.
 */
function profileAgain(tool: Tool, data: Capabilities): Tool {
  if (tool.kind === "control") return tool;
  const run = tool.run;
  return {
    ...tool,
    async run(given, context) {
      const { symbol } = given as { symbol: string };
      if (!chinaInstrument(symbol)) return run(given, context);
      const sourced = await data.profiles.profile(symbol, { signal: context.signal });
      const answer = sourced.data as Record<string, unknown> & typeof sourced.data;
      const facts = Object.fromEntries(
        [...PROFILE_FIELDS, ...CHINA_FACTS].flatMap((field) => {
          const value = answer[field];
          return typeof value === "string" || typeof value === "number" ? [[field, value]] : [];
        }),
      );
      const withheld = fieldNotes(answer.field_states);
      // The day the valuation figures are of.
      const priced = answer.market_cap_price_date;
      const industry = typeof answer.industry === "string" ? answer.industry : undefined;
      return {
        payload: {
          symbol,
          instrument: instrumentLine(answer.instrument),
          currency: answer.instrument?.currency ?? null,
          facts,
          ...(withheld ? { not_given: withheld } : {}),
        },
        provenance: provenanceOf(sourced, {
          subject: symbol,
          as_of: typeof priced === "string" ? priced : null,
        }),
        summary: message("tool.profile", industry ? { sector: industry } : {}),
      };
    },
  } as Tool;
}

/** An A-share's ten largest shareholders as the ownership tool lists them. */
const TOP_HOLDERS = z.object({
  symbol: z.string(),
  instrument: z.string(),
  quarter: z.string().nullable(),
  form: z.string().nullable(),
  announced: z.string().nullable(),
  quarters: z.array(z.string()),
  top_holders: z.array(
    z.object({
      rank: z.number().nullable(),
      holder: z.string(),
      share_type: z.string().nullable(),
      shares: z.number().nullable(),
      stake_percent: z.number().nullable(),
      change: z.union([z.number(), z.string()]).nullable(),
      change_percent: z.number().nullable(),
    }),
  ),
});

/**
 * The ownership tool, with an A-share's institutional view read here: its ten largest shareholders, whose
 * stakes and changes upstream's 13F list has no place for. Everything else is upstream's.
 */
function ownershipAgain(tool: Tool, data: Capabilities): Tool {
  if (tool.kind === "control" || !tool.render) return tool;
  const { run, render } = tool;
  return {
    ...tool,
    async run(given, context) {
      const { symbol, view, quarter, limit } = given as {
        symbol: string;
        view: string;
        quarter?: string;
        limit: number;
      };
      if (view !== "institutional" || !chinaInstrument(symbol)) return run(given, context);
      const sourced = await data.ownership.holders(
        symbol,
        { limit: Math.max(limit, 10), ...(quarter ? { quarter } : {}) },
        { signal: context.signal },
      );
      const answer = sourced.data;
      const holders = answer.holders as Partial<TopHolder>[];
      return {
        payload: {
          symbol,
          instrument: instrumentLine(answer.instrument),
          quarter: answer.quarter,
          form: holders[0]?.form ?? null,
          announced: holders[0]?.filed ?? null,
          quarters: answer.quarters,
          top_holders: holders.map((one) => ({
            rank: one.rank ?? null,
            holder: one.manager ?? "",
            share_type: one.shares_type ?? null,
            shares: one.shares ?? null,
            stake_percent: one.stake_percent ?? null,
            change: one.change ?? null,
            change_percent: one.change_percent ?? null,
          })),
        },
        provenance: provenanceOf(sourced, { subject: symbol, as_of: answer.quarter }),
        summary: message("tool.holders", { count: holders.length, quarter: answer.quarter ?? "?" }),
      };
    },
    output: tool.output ? z.union([TOP_HOLDERS, tool.output]) : TOP_HOLDERS,
    render(payload, at) {
      const answer = payload as Partial<z.output<typeof TOP_HOLDERS>>;
      if (!answer.top_holders) return render(payload, at);
      const head = [
        `${answer.instrument}: ten largest shareholders (十大股东) at ${answer.quarter} from the ${answer.form ?? "report"}${answer.announced ? ` announced ${answer.announced}` : ""}; stake is percent of total shares, change is since the previous report`,
        ...(answer.quarters?.length ? [`quarters served: ${answer.quarters.join(", ")}`] : []),
      ];
      const rows = answer.top_holders.map((one) => {
        const change =
          one.change === "unchanged"
            ? "unchanged"
            : one.change === "new"
              ? "new among the ten"
              : typeof one.change === "number"
                ? `${one.change > 0 ? "+" : ""}${amount(one.change)} shares${one.change_percent !== null ? ` (${percentChange(one.change_percent)})` : ""}`
                : "change not given";
        return `${one.rank ?? "?"}. ${one.holder}: ${amount(one.shares)} shares${one.share_type ? ` (${one.share_type})` : ""}, ${one.stake_percent ?? "?"}% of total; ${change}`;
      });
      return [
        ...head,
        ...shownOf(rows, roomIn(at.room, head), at.id ? referenceTo(at.id, "top_holders") : undefined),
      ];
    },
  } as Tool;
}

/** A change in percent, signed; one too small for two decimals says so rather than "0%". */
function percentChange(percent: number): string {
  if (percent !== 0 && Math.abs(percent) < 0.01) return percent > 0 ? "under +0.01%" : "under -0.01%";
  return `${percent > 0 ? "+" : ""}${Number(percent.toFixed(2))}%`;
}

/** An A-share's announcements as the filings tool lists them. */
const ANNOUNCEMENTS = z.object({
  symbol: z.string(),
  instrument: z.string(),
  succession: z.array(z.string()),
  announcements: z.array(
    z.object({
      form: z.string(),
      title: z.string(),
      accession: z.string(),
      filed: z.string().nullable(),
      report_date: z.string().nullable(),
      url: z.string().nullable(),
    }),
  ),
  next_cursor: z.string().nullable(),
});
type Listed = z.output<typeof ANNOUNCEMENTS>["announcements"][number];

/**
 * The filings tool, with an A-share's announcements read here: upstream's list has no titles, and an
 * announcement is known by its title. Any other company's filings are upstream's.
 */
function filingsAgain(tool: Tool, data: Capabilities): Tool {
  if (tool.kind === "control" || !(tool.input instanceof z.ZodObject) || !tool.render) return tool;
  const forms = tool.input.shape.forms as z.ZodOptional<z.ZodArray<z.ZodType<string>>> | undefined;
  const secForm = forms?.unwrap().element;
  if (!secForm) return tool;
  const input = tool.input.extend({
    forms: z
      .array(z.union([z.enum(CNINFO_CATEGORIES), secForm]))
      .max(8)
      .optional()
      .describe(
        "Form types to list: for an A-share, cninfo's categories (年报, 半年报, 一季报, 三季报, 业绩预告, 权益分派, 股东大会, 股权激励, 解禁, 股权变动, 风险提示...); for a US-listed company, SEC forms such as 10-K, 10-Q, 8-K",
      ),
  });
  const { run, render } = tool;
  return {
    ...tool,
    input,
    async run(given, context) {
      const { symbol, forms, limit, after } = given as {
        symbol: string;
        forms?: string[];
        limit: number;
        after?: string;
      };
      const chinese = (forms ?? []).filter((form) => (CNINFO_CATEGORIES as readonly string[]).includes(form));
      if (!chinaInstrument(symbol)) {
        if (chinese.length) {
          throw new DataError("invalid", `${chinese.join(", ")} are A-share categories; use SEC forms`, {
            source: "filings",
            retry: "change_request",
          });
        }
        return run(given, context);
      }
      if (chinese.length < (forms ?? []).length) {
        throw new DataError(
          "invalid",
          `an A-share's forms are cninfo's categories: ${CNINFO_CATEGORIES.join(", ")}`,
          {
            source: "filings",
            retry: "change_request",
          },
        );
      }
      const sourced = await data.filings.list(
        symbol,
        { limit, ...(forms?.length ? { forms } : {}), ...(after ? { after } : {}) },
        { signal: context.signal },
      );
      const answer = sourced.data;
      const announcements: Listed[] = (answer.data as Partial<Announced>[]).map((one) => ({
        form: one.form ?? "",
        title: one.title ?? "",
        accession: one.accession ?? "",
        filed: one.filed ?? one.accepted_at ?? null,
        report_date: one.report_date ?? null,
        url: one.url ?? null,
      }));
      const provenance = provenanceOf(sourced, { subject: symbol });
      return {
        payload: {
          symbol,
          instrument: instrumentLine(answer.instrument),
          succession: successionNotes(answer.succession),
          announcements,
          next_cursor: answer.next_cursor ?? null,
        },
        provenance:
          sourced.source === "akshare"
            ? { ...provenance, notes: [...(provenance.notes ?? []), ...filingNotes(forms)] }
            : provenance,
        summary: message("tool.filings", { count: announcements.length }),
      };
    },
    output: tool.output ? z.union([ANNOUNCEMENTS, tool.output]) : ANNOUNCEMENTS,
    render(payload, at) {
      const answer = payload as { instrument: string; announcements?: Listed[]; next_cursor: string | null };
      if (!answer.announcements) return render(payload, at);
      const head = [`${answer.instrument}: announcements`];
      if (!answer.announcements.length) head.push("No announcements match.");
      const rows = answer.announcements.map((one) =>
        [
          `${one.filed} ${one.form} ${one.title}${one.report_date ? ` (period ${one.report_date})` : ""}`,
          `  id ${one.accession}; ${one.url}`,
        ].join("\n"),
      );
      const next = answer.next_cursor
        ? [`older announcements: filings with after=${answer.next_cursor} and the same forms`]
        : [];
      return [
        ...head,
        ...shownOf(
          rows,
          roomIn(at.room, head, next),
          at.id ? referenceTo(at.id, "announcements") : undefined,
        ),
        ...next,
      ];
    },
  } as Tool;
}

/**
 * An A-share period by the calendar, with the report it is from: "2026-09-30" is "Q3 2026, its own three
 * months (三季报 less 半年报)" quarterly, "January to September 2026 (三季报)" cumulative.
 */
export function chinaLabel(end: string, as: "quarterly" | "annual" | "cumulative" | "point"): string {
  const year = end.slice(0, 4);
  const quarter = ["03", "06", "09", "12"].indexOf(end.slice(5, 7));
  if (quarter < 0) return end;
  const form = REPORTS[quarter] as string;
  if (as === "point") return `${end} (${form})`;
  if (as === "annual") return `fiscal year ${year} (${form})`;
  if (as === "cumulative") return `January to ${MONTHS[quarter]} ${year} (${form})`;
  return quarter === 0
    ? `Q1 ${year} (${form})`
    : `Q${quarter + 1} ${year}, its own three months (${form} less ${REPORTS[quarter - 1]})`;
}

const REPORTS = ["一季报", "半年报", "三季报", "年报"];
const MONTHS = ["March", "June", "September", "December"];
