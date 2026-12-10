// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * global_quotes: live quotes of world markets from Jin10 (金十数据): gold and the other metals, crude and
 * gas, currencies, and the main stock indices abroad (the macro agent's, src/cn/agents.ts). Data from
 * src/data/jin10/quotes.ts; it needs Jin10's token, and serves today's runs only.
 */
import { z } from "zod";
import type { ChinaExtras } from "../data/akshare/provider.js";
import { DataError } from "../data/errors.js";
import { JIN10_TOKEN_ENV } from "../data/jin10/client.js";
import { DEFAULT_CODES, MOST_CODES } from "../data/jin10/quotes.js";
import { referenceTo } from "../tools/references.js";
import { defineTool } from "../tools/tool.js";
import { oneLine, provenanceOf, roomIn, shownOf } from "../tools/tool-text.js";
import { ANSWER, type Answer, needed } from "./tool-parts.js";

const SUBJECT = "world markets";

const NOTES = [
  "Live quotes from Jin10 (金十数据), as of each one's time (Beijing). Spot metals and FX trade around the clock; an index's quote outside its session is its last. change and change_percent are against the previous close as Jin10 counts it. Not exchange data.",
];

export function globalQuotesTool(extras: ChinaExtras | undefined) {
  return defineTool({
    name: "global_quotes",
    description:
      "Live quotes of world markets from Jin10: by default spot gold (XAUUSD), silver, copper, WTI and Brent " +
      "crude, natural gas, USD/CNH, USD/JPY, EUR/USD, the S&P 500, the Dow, the Hang Seng, the Nikkei and the " +
      "DAX, each with its price, day's range and change. Give codes (XAUUSD, USOIL, USDCNH, HSI...) or Chinese " +
      "names (现货黄金, 布伦特原油) for others; `list` shows every code. Today's runs only: there is no history.",
    kind: "data",
    parallelSafe: true,
    input: z.object({
      codes: z
        .array(z.string().trim().min(1).max(30))
        .max(MOST_CODES)
        .optional()
        .describe(`Jin10 codes or Chinese names; the defaults when none (${DEFAULT_CODES.join(", ")})`),
      list: z.boolean().default(false).describe("list every code Jin10 quotes, with its name, instead"),
    }),
    output: ANSWER,
    async run({ codes, list }, { signal }) {
      const world = needed(extras).world;
      if (!world) {
        throw new DataError(
          "not_configured",
          `Jin10 is off: set ${JIN10_TOKEN_ENV}, or put the token as "jin10" in ~/.tauric/tradingagents/credentials.json`,
          { source: "jin10" },
        );
      }
      if (list) {
        const all = await world.codes(signal);
        return {
          payload: { symbol: SUBJECT, view: "codes", data: { codes: all } },
          provenance: provenanceOf({ source: "jin10", after: [], notes: [] }, {}),
          summary: `${all.length} codes Jin10 quotes`,
        };
      }
      const data = await world.quotes(codes, signal);
      return {
        payload: { symbol: SUBJECT, view: "quotes", data: data as unknown as Record<string, unknown> },
        provenance: provenanceOf({ source: "jin10", after: [], notes: NOTES }, {}),
        summary: `${data.quotes.length} world quotes${data.missing.length ? `, ${data.missing.length} not read` : ""}`,
      };
    },
    render(answer, { id, room }) {
      const lines = quoteLines(answer);
      const head = lines.slice(0, 1);
      return [
        ...head,
        ...shownOf(lines.slice(1), roomIn(room, head), id ? referenceTo(id, "data") : undefined),
      ];
    },
  });
}

function quoteLines(answer: Answer): string[] {
  const data = answer.data as Record<string, unknown>;
  if (answer.view === "codes") {
    const codes = (data.codes ?? []) as { code: string; name: string }[];
    return [`${codes.length} codes Jin10 quotes`, ...codes.map((one) => `${one.code} ${oneLine(one.name)}`)];
  }
  const quotes = (data.quotes ?? []) as Record<string, unknown>[];
  const missing = (data.missing ?? []) as string[];
  return [
    `World markets (Jin10): ${quotes.length} quotes${missing.length ? `; not read: ${missing.join("; ")}` : ""}`,
    ...quotes.map(
      (one) =>
        `${one.code} ${oneLine(String(one.name ?? ""))}: ${one.price ?? "?"} (${signed(one.change)}, ${signed(one.change_percent)}%), range ${one.low ?? "?"}–${one.high ?? "?"}, at ${one.time ?? "?"}`,
    ),
  ];
}

function signed(value: unknown): string {
  return typeof value === "number" ? `${value > 0 ? "+" : ""}${value}` : "?";
}
