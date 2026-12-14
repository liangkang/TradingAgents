// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * web_search: pages from anywhere on the web for a question in words (DeepSeek's search,
 * src/data/websearch/deepseek.ts), for what statements, filings and news do not say: a company's
 * customers, suppliers, orders, products, lawsuits, a policy's details. A search lists each page's title,
 * site, day, link and summary with an id; `read` with an id gives that page's text. Given to the equity
 * and risk agents (src/cn/agents.ts).
 *
 * It is the last resort, so the data tools stay the first: its description says so and names them; a
 * query about what they serve (a price, a statement's line, valuation, holders, flows, macro data) is
 * refused with the tool to use, unless it also asks what search is for (客户, 订单...); and one agent's
 * work makes at most `SEARCHES_PER_AGENT` searches (reading a page found is not one).
 */
import { z } from "zod";
import type { ChinaExtras } from "../data/akshare/provider.js";
import { DataError } from "../data/errors.js";
import { DEEPSEEK_KEY_ENV, WEB_SEARCH, WEB_SEARCH_ENV, type WebPage } from "../data/websearch/deepseek.js";
import { referenceTo } from "../tools/references.js";
import { defineTool } from "../tools/tool.js";
import { oneLine, provenanceOf, roomIn, shownOf } from "../tools/tool-text.js";
import { ANSWER, type Answer, needed } from "./tool-parts.js";

/** Characters of a page's summary a search shows. */
const SUMMARY_CHARS = 220;

const NOTES = [
  "Web pages found by DeepSeek's search, most relevant first, as they read today: not checked by anyone. Weigh each by its site, and prefer the company's filings and its own answers (互动易, e互动) for facts; a forum post or a self-media article (自媒体) is someone's claim.",
];
/** Searches one agent's work makes: each is paid, and the data tools come first. */
export const SEARCHES_PER_AGENT = 5;

/** What the data tools serve, by the words a query asks it with, and the tools to use instead. */
const SERVED: readonly { words: RegExp; tools: string }[] = [
  {
    words: /A\s*\/\s*H|AH股|A股溢价|H股折价|港股比价/i,
    tools: "cn_fundamentals (view ah_premium; supply the A-share symbol)",
  },
  {
    words: /股价|行情|收盘价|开盘价|涨跌幅|涨幅|跌幅|K线|成交量|成交额|换手率/i,
    tools: "quote and price_history",
  },
  {
    words: /市盈率|市净率|市销率|股息率|(^|[^A-Za-z])(PE|PB|PS)([^A-Za-z]|$)/,
    tools: "cn_fundamentals (view valuation)",
  },
  {
    words:
      /营收|营业收入|净利润|毛利率|净利率|每股收益|EPS|ROE|利润表|资产负债表|现金流量表|财务数据|财务指标/i,
    tools: "statements",
  },
  { words: /年报|半年报|季报|一季报|三季报|业绩预告|业绩快报/, tools: "filings and filing_section" },
  { words: /分红|派息|送转|除权|除息/, tools: "corporate_actions" },
  { words: /十大股东|股东户数|持股比例|机构持仓/, tools: "ownership" },
  {
    words: /龙虎榜|资金流向|主力资金|北向资金|融资融券|大宗交易|涨停|跌停|人气榜|人气排名|热度排名/,
    tools: "cn_flows",
  },
  { words: /CPI|PPI|PMI|GDP|社融|M2|LPR|国债收益率|SHIBOR/i, tools: "macro_series" },
];
/** What search is for: a query asking one of these is let through though it names served data. */
const SEARCH_FOR =
  /客户|供应商|供应链|订单|合同|中标|产能|产线|产品|技术|专利|研发|诉讼|仲裁|处罚|监管|立案|调查|合作|竞争|对手|份额|政策|管理层|高管|董事长|实控人|传闻|澄清|业务|项目|投资|并购|收购|重组|海外|出口/;

/** The data tools that serve what `query` asks, when it asks nothing search is for; none otherwise. */
export function servedElsewhere(query: string): { word: string; tools: string } | undefined {
  if (SEARCH_FOR.test(query)) return undefined;
  for (const served of SERVED) {
    const match = served.words.exec(query);
    if (match) return { word: (match[2] ?? match[0]).trim(), tools: served.tools };
  }
  return undefined;
}

const PAST_NOTE =
  "A run as of a past day: only pages published before it are kept, and of those, pages whose text names a later day (an answer added since, an update) and pages without a date are left out; a page may still have been edited since it was published.";

export function webSearchTool(extras: ChinaExtras | undefined) {
  /** Queries searched, by the agent run that asked them (src/engine/delegation.ts gives each its own). */
  const byRun = new Map<string, Set<string>>();
  return defineTool({
    name: "web_search",
    description:
      "Web search (DeepSeek's), the last resort: use it only for what the other tools do not have, after " +
      "trying them, such as a company's customers, suppliers, orders, products and capacity, lawsuits and " +
      "penalties, or a policy's details (德明利 客户, 宁德时代 海外工厂 进展). Not for prices, statements' " +
      "figures, valuation, reports, dividends, holders, flows, macro data or news: quote, price_history, " +
      "statements, cn_fundamentals, filings, corporate_actions, ownership, cn_flows, macro_series and news " +
      `serve them, and such a search is refused. At most ${SEARCHES_PER_AGENT} searches in one agent's work. ` +
      "Each result has its title, site, day, link, a summary and an id; give `read` with an id for that " +
      "page's whole text. Pages are unchecked: weigh them by their site. In a run as of a past day, only " +
      "pages published before it.",
    kind: "data",
    parallelSafe: true,
    input: z.object({
      query: z
        .string()
        .trim()
        .min(2)
        .max(200)
        .optional()
        .describe("What to search for, in words: a company's name and what is asked (德明利 客户)"),
      count: z.number().int().min(1).max(20).default(8).describe("results to list"),
      read: z
        .string()
        .trim()
        .regex(/^web:[0-9a-f]{8}$/)
        .optional()
        .describe("instead of a search: a result's id from an earlier search, for its page's whole text"),
    }),
    output: ANSWER,
    async run({ query, count, read }, { signal, evidence }) {
      const web = needed(extras).web;
      if (!web) {
        throw new DataError(
          "not_configured",
          `Web search is off: it uses DeepSeek's key (${DEEPSEEK_KEY_ENV}, or "deepseek" in ~/.tauric/tradingagents/credentials.json), and ${WEB_SEARCH_ENV}=off turns it off`,
          { source: WEB_SEARCH },
        );
      }
      if ((query === undefined) === (read === undefined)) {
        throw new DataError("invalid", "give either query (to search) or read (a result's id), not both", {
          source: WEB_SEARCH,
          retry: "change_request",
        });
      }
      if (read !== undefined) {
        const page = web.page(read);
        if (!page) {
          throw new DataError(
            "invalid",
            `${read} is not among the pages searched in this run: search again and read an id it lists`,
            { source: WEB_SEARCH, retry: "change_request" },
          );
        }
        return {
          payload: { symbol: page.title, view: "page", data: { ...page, chars: page.content.length } },
          provenance: provenanceOf({ source: WEB_SEARCH, after: [], notes: NOTES }, { subject: page.url }),
          summary: `the text of ${page.site ?? "a page"}: ${page.title}`,
        };
      }
      const asked = query as string;
      const served = servedElsewhere(asked);
      if (served) {
        throw new DataError(
          "invalid",
          `web_search is the last resort: ${served.word} is what ${served.tools} serve${served.tools.includes(" and ") ? "" : "s"}; use ${served.tools.includes(" and ") ? "them" : "it"}. Search the web for what the tools do not have, such as a company's customers, suppliers or orders.`,
          { source: WEB_SEARCH, retry: "change_request" },
        );
      }
      const searched = evidence ? (byRun.get(evidence.run) ?? new Set<string>()) : undefined;
      if (searched && !searched.has(asked) && searched.size >= SEARCHES_PER_AGENT) {
        throw new DataError(
          "quota",
          `this agent has made its ${SEARCHES_PER_AGENT} web searches: use what they found (read a page by its id) and the other tools`,
          { source: WEB_SEARCH, retry: "never" },
        );
      }
      const found = await web.search(asked, count, signal);
      if (searched && evidence) {
        searched.add(asked);
        byRun.delete(evidence.run);
        byRun.set(evidence.run, searched);
        // Runs long finished are forgotten: the newest hundred are kept.
        while (byRun.size > 100) byRun.delete(byRun.keys().next().value as string);
      }
      const pages = found.pages.map(({ content: _, ...page }) => ({
        ...page,
        summary:
          page.summary.length > SUMMARY_CHARS ? `${page.summary.slice(0, SUMMARY_CHARS)}…` : page.summary,
      }));
      return {
        payload: {
          symbol: asked,
          view: "results",
          data: {
            query: asked,
            pages,
            after_as_of: found.after_as_of,
            undated: found.undated,
            searches_left: searched ? Math.min(web.left(), SEARCHES_PER_AGENT - searched.size) : web.left(),
          },
        },
        provenance: provenanceOf(
          { source: WEB_SEARCH, after: [], notes: found.live ? NOTES : [...NOTES, PAST_NOTE] },
          { subject: asked },
        ),
        summary: `${pages.length} web pages for ${asked}`,
      };
    },
    render(answer, { id, room }) {
      const lines = answerLines(answer);
      const head = lines.slice(0, 1);
      return [
        ...head,
        ...shownOf(lines.slice(1), roomIn(room, head), id ? referenceTo(id, "data") : undefined),
      ];
    },
  });
}

function answerLines(answer: Answer): string[] {
  const data = answer.data as Record<string, unknown>;
  if (answer.view === "page") {
    const page = data as unknown as WebPage;
    return [
      `${oneLine(page.title)}: ${page.site ?? "?"}, ${page.day ?? "undated"}; ${page.url}`,
      ...page.content.split(/\n+/).filter((line) => line.trim()),
    ];
  }
  const pages = (data.pages ?? []) as Omit<WebPage, "content">[];
  const left = [
    ...(Number(data.after_as_of)
      ? [`${data.after_as_of} published after the run's day or naming a later one`]
      : []),
    ...(Number(data.undated) ? [`${data.undated} without a date`] : []),
  ];
  return [
    `Web pages for "${data.query}", most relevant first${left.length ? ` (left out: ${left.join(", ")})` : ""}; read one with read and its id:`,
    ...(pages.length
      ? pages.map(
          (page) =>
            `- ${page.id} ${oneLine(page.title)} (${page.site ?? "?"}, ${page.day ?? "undated"}; ${page.url}): ${oneLine(page.summary)}`,
        )
      : ["No pages found."]),
  ];
}
