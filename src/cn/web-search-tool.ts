// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * web_search: pages from anywhere on the web for a question in words (DeepSeek's search,
 * src/data/websearch/deepseek.ts), for what statements, filings and news do not say: a company's
 * customers, suppliers, orders, products, lawsuits, a policy's details. A search lists each page's title,
 * site, day, link and summary with an id; `read` with an id gives that page's text. Given to the equity,
 * risk and macro agents (src/cn/agents.ts).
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
const PAST_NOTE =
  "A run as of a past day: only pages published before it are kept, and of those, pages whose text names a later day (an answer added since, an update) and pages without a date are left out; a page may still have been edited since it was published.";

export function webSearchTool(extras: ChinaExtras | undefined) {
  return defineTool({
    name: "web_search",
    description:
      "Web search (DeepSeek's): pages from anywhere on the web for a question in words, Chinese or English, " +
      "for what statements, filings and news do not say, such as a company's customers, suppliers, orders, " +
      "products and capacity, lawsuits, or a policy's details (德明利 客户, 宁德时代 海外工厂 进展). Each result " +
      "has its title, site, day, link, a summary and an id; give `read` with an id for that page's whole text. " +
      "Pages are unchecked: weigh them by their site. In a run as of a past day, only pages published before it.",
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
    async run({ query, count, read }, { signal }) {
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
      const found = await web.search(asked, count, signal);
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
            searches_left: web.left(),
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
