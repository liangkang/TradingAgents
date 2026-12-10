// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * economic_calendar: the data releases and events of a range of days, every region's (the macro agent's,
 * src/cn/agents.ts). Data from Wallstreetcn's calendar (src/data/akshare/econ-calendar.ts). A forecast is
 * the source's consensus, not a released value, and is said to be.
 */
import { z } from "zod";
import { CALENDAR_MAX_DAYS } from "../data/akshare/econ-calendar.js";
import type { ChinaExtras } from "../data/akshare/provider.js";
import { referenceTo } from "../tools/references.js";
import { defineTool } from "../tools/tool.js";
import { isoDate, oneLine, provenanceOf, roomIn, shownOf } from "../tools/tool-text.js";
import { ANSWER, type Answer, needed } from "./tool-parts.js";

const SUBJECT = "economic calendar";

export const CALENDAR_NOTES = [
  "Economic calendar from Wallstreetcn (华尔街见闻); times are Beijing time, a day alone when the source has set no time. Importance is the source's, 1 to 4 (4 the most). An event's preview (前瞻) is the source's editors' note, written before it: an opinion, not data.",
  "actual is the released value. forecast is the consensus the source shows now (an expectation, not data); a past run sees it as it stands today. A run as of a past day sees no actual released after its as-of time.",
];

export function calendarTool(extras: ChinaExtras | undefined) {
  return defineTool({
    name: "economic_calendar",
    description:
      "The economic calendar (财经日历) for a range of days, every region's: data releases (CPI, PMI, payrolls, " +
      "GDP, rate decisions) with their actual, forecast and previous values, and events (central bank meetings, " +
      "speeches, auctions, policy dates), each with its Beijing time and importance (1 to 4). Use it for what is " +
      "due soon and what the market expects, and for how a release came out against its forecast. By default " +
      "the as-of day and the week after it.",
    kind: "data",
    parallelSafe: true,
    input: z.object({
      start: isoDate.optional().describe("the first day (Beijing), the as-of day by default"),
      end: isoDate
        .optional()
        .describe(
          `the last day (Beijing), a week after the start by default; ${CALENDAR_MAX_DAYS} days at most`,
        ),
      min_importance: z
        .number()
        .int()
        .min(1)
        .max(4)
        .default(2)
        .describe("the least importance shown, 1 to 4; 3 keeps the market-moving ones"),
      regions: z
        .array(z.string().trim().min(1).max(20))
        .max(10)
        .optional()
        .describe(
          "only these regions, in Chinese as the source names them: 中国, 美国, 欧元区, 日本, 英国, 德国...",
        ),
    }),
    output: ANSWER,
    async run({ start, end, min_importance, regions }, { signal }) {
      const data = await needed(extras).calendar.events(
        {
          minImportance: min_importance,
          ...(start ? { start } : {}),
          ...(end ? { end } : {}),
          ...(regions?.length ? { regions } : {}),
        },
        { signal },
      );
      return {
        payload: { symbol: SUBJECT, view: "events", data: data as unknown as Record<string, unknown> },
        provenance: provenanceOf({ source: "akshare", after: [], notes: CALENDAR_NOTES }, {}),
        summary: `economic calendar ${data.start} to ${data.end}: ${data.events_count} events`,
      };
    },
    render(answer, { id, room }) {
      const lines = calendarLines(answer);
      const head = lines.slice(0, 1);
      return [
        ...head,
        ...shownOf(lines.slice(1), roomIn(room, head), id ? referenceTo(id, "data") : undefined),
      ];
    },
  });
}

/** How much of an important event's preview a line shows; the whole is in the data. */
const PREVIEW_CHARS = 120;

function clipped(text: string, chars: number): string {
  return text.length > chars ? `${text.slice(0, chars)}…` : text;
}

function calendarLines(answer: Answer): string[] {
  const data = answer.data as Record<string, unknown>;
  const events = (data.events ?? []) as Record<string, unknown>[];
  const regions = Object.entries((data.regions_count ?? {}) as Record<string, number>)
    .map(([name, count]) => `${name} ${count}`)
    .join(", ");
  const head = `Economic calendar ${data.start} to ${data.end} (Beijing), importance ${data.min_importance}+: ${data.events_count} events${regions ? ` (${regions})` : ""}${data.not_shown ? `; the ${data.not_shown} least important not shown` : ""}`;
  return [
    head,
    ...events.map((one) => {
      const values =
        one.kind === "data"
          ? [
              one.actual !== null ? `actual ${one.actual}` : "not yet released",
              one.forecast !== null ? `forecast ${one.forecast}` : "",
              one.previous !== null
                ? `previous ${one.previous}${one.previous_first !== null ? ` (revised from ${one.previous_first})` : ""}`
                : "",
            ].filter(Boolean)
          : [];
      const preview =
        typeof one.preview === "string" && (one.importance as number) >= 3
          ? ` — ${clipped(oneLine(one.preview), PREVIEW_CHARS)}`
          : "";
      return `${one.beijing_time} ${one.region ?? "?"} [${one.importance ?? "?"}] ${oneLine(String(one.event))}${values.length ? `: ${values.join(", ")}` : ""}${preview}`;
    }),
  ];
}
