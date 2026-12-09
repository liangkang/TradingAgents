// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * A turn's events as Agent Client Protocol session updates: the main agent's answer and thinking as they
 * stream, its tool calls as tool calls, its plan as a plan, and each agent it briefs as the run_agent call
 * that started it, whose content lists the agent's own calls as they run. The answer's citations are
 * numbered as it streams, by the rule the engine numbers its sources by, and the sources follow it.
 */
import { alignRows } from "../cli/preview-rows.js";
import {
  AGENT_TOOL,
  citedIds,
  type EventEnvelope,
  message,
  numberCitations,
  type Preview,
  type Source,
  sourceLine,
  type ToolKind,
  type Usage,
} from "../contracts/index.js";

/** One update, as `session/update` carries it. */
export type SessionUpdate = { sessionUpdate: string } & Record<string, unknown>;

/** A tool kind as the protocol names it: a data read fetches, anything else is the client's to show. */
const KINDS: Record<ToolKind, string> = { data: "fetch", compute: "other", agent: "think", control: "other" };

/** A plan step's status as the protocol names it; a skipped step is done with. */
const PLAN_STATUS = { pending: "pending", active: "in_progress", done: "completed", skipped: "completed" };

/** The longest stretch held back as a citation that may not be finished yet. */
const HELD_MAX = 200;

/**
 * Where text that is still streaming has to stop being sent: at a bracket that may still become a
 * citation ([e7, e1...), and before a trailing space, which numbering drops with a bracket left empty.
 */
function safeEnd(text: string): number {
  const open = text.lastIndexOf("[");
  if (open !== -1 && !text.includes("]", open) && text.length - open < HELD_MAX) {
    const inside = text.slice(open + 1);
    if (/^[\se0-9,;\-–—]*$/.test(inside))
      return open > 0 && /\s/.test(text[open - 1] ?? "") ? open - 1 : open;
  }
  return text.length > 0 && /\s/.test(text.at(-1) ?? "") ? text.length - 1 : text.length;
}

/**
 * What one agent run shows inside the run_agent call that started it: its calls, each a line with what it
 * found once it has, then its report.
 */
type Briefed = {
  call: string;
  label: string;
  called: Map<string, string>;
  lines: Map<string, string>;
  report?: string;
};

export class TurnUpdates {
  /** The answer's text not sent yet: the end of it may be a citation still being written. */
  private held = "";
  private streamed = false;
  /** The ids the answer cited so far, numbered by first appearance. */
  private readonly cited: { id: string; n: number }[] = [];
  /** Each sub-agent run by its id, with the run_agent call it shows in. */
  private readonly runs = new Map<string, Briefed>();
  /** The main agent's run_agent calls, whose content is their agents' work: each with its title and brief. */
  private readonly briefings = new Map<string, { title?: string; brief?: string }>();
  private sources: Source[] = [];

  constructor(
    /** The ids of the results the session recorded: any turn's, so an answer can cite an earlier one. */
    private readonly recorded: Set<string>,
    /** The model's context window, when known, for the client's measure of how full it is. */
    private readonly window: number | undefined,
  ) {}

  add(envelope: EventEnvelope): SessionUpdate[] {
    const { event } = envelope;
    if (event.type === "tool.completed" && event.evidence) this.recorded.add(event.evidence);
    if (event.type === "turn.completed") {
      this.sources = event.sources ?? [];
      // An answer written without streaming (nothing came as text) is sent whole.
      if (!this.streamed && event.answer.trim())
        return this.text(numberCitations(event.answer, this.sources));
      return [];
    }
    if (envelope.parent) return this.briefed(envelope);
    switch (event.type) {
      case "model.text.delta":
        return this.answer(event.text);
      case "model.reasoning.delta":
        return event.text ? [chunk("agent_thought_chunk", event.text)] : [];
      case "tool.called":
        if (event.name === AGENT_TOOL) this.briefings.set(event.call, briefing(event.args));
        return [
          ...this.release(),
          {
            sessionUpdate: "tool_call",
            toolCallId: event.call,
            title:
              event.name === AGENT_TOOL
                ? (this.briefings.get(event.call)?.title ?? event.label)
                : `${event.name} ${event.label}`.trim(),
            kind: event.kind ? KINDS[event.kind] : "other",
            status: "in_progress",
            rawInput: event.args,
          },
        ];
      case "tool.completed":
        return [
          {
            sessionUpdate: "tool_call_update",
            toolCallId: event.call,
            status: "completed",
            content: [
              textContent(
                this.briefings.has(event.call)
                  ? this.work(event.call) || event.summary
                  : resultText(event.summary, event.preview),
              ),
            ],
            rawOutput: {
              summary: event.summary,
              ...(event.source ? { source: event.source } : {}),
              ...(event.asOf ? { asOf: event.asOf } : {}),
              ...(event.evidence ? { evidence: event.evidence } : {}),
            },
          },
        ];
      case "tool.failed":
        return [
          {
            sessionUpdate: "tool_call_update",
            toolCallId: event.call,
            status: "failed",
            content: [textContent(event.error.message)],
          },
        ];
      case "plan.updated":
        return [
          {
            sessionUpdate: "plan",
            entries: event.steps.map((step) => ({
              content: step.text,
              priority: "medium",
              status: PLAN_STATUS[step.status],
            })),
          },
        ];
      case "model.step.completed":
        return this.window
          ? [{ sessionUpdate: "usage_update", used: contextUsed(event.usage), size: this.window }]
          : [];
      case "notice":
        return event.level === "info"
          ? []
          : [...this.release(true), chunk("agent_message_chunk", `\n\n> ${event.text}\n\n`)];
      default:
        return [];
    }
  }

  /** What is left once the turn has ended: the answer's last text, then its sources. */
  finish(): SessionUpdate[] {
    const rest = this.release(true);
    if (!this.sources.length) return rest;
    const listed = `\n\n${message("answer.sources")}\n${this.sources.map((source) => `- ${sourceLine(source)}`).join("\n")}\n`;
    return [...rest, chunk("agent_message_chunk", listed)];
  }

  private answer(text: string): SessionUpdate[] {
    if (!text) return [];
    this.held += text;
    return this.release();
  }

  /** The answer's text that can be sent: all of it with `all`, else what no citation still being written holds. */
  private release(all = false): SessionUpdate[] {
    const end = all ? this.held.length : safeEnd(this.held);
    if (end <= 0) return [];
    const ready = this.held.slice(0, end);
    this.held = this.held.slice(end);
    return this.text(ready);
  }

  private text(text: string): SessionUpdate[] {
    const recorded = (id: string) => this.recorded.has(id);
    for (const id of citedIds(text, recorded))
      if (recorded(id) && !this.cited.some((cited) => cited.id === id))
        this.cited.push({ id, n: this.cited.length + 1 });
    const numbered = numberCitations(text, this.cited);
    if (!numbered) return [];
    this.streamed = true;
    return [chunk("agent_message_chunk", numbered)];
  }

  /** An event of an agent the main agent briefed: its work, shown in the run_agent call that started it. */
  private briefed(envelope: EventEnvelope): SessionUpdate[] {
    const { event, run, parent } = envelope;
    if (!run) return [];
    if (event.type === "agent.started") {
      // An agent briefed by a briefed agent shows in the call its own briefing agent shows in.
      const outer = this.runs.get(parent ?? "");
      const call = outer?.call ?? event.call;
      if (!call) return [];
      const label = event.label ?? event.agent;
      this.runs.set(run, { call, label, called: new Map(), lines: new Map() });
      if (outer) return [];
      const title = this.briefings.get(call)?.title;
      return [
        { sessionUpdate: "tool_call_update", toolCallId: call, title: title ? `${label}: ${title}` : label },
      ];
    }
    const briefed = this.runs.get(run);
    if (!briefed) return [];
    const { called, lines } = briefed;
    if (event.type === "tool.called") {
      const what = `${event.name} ${event.label}`.trim();
      called.set(event.call, what);
      lines.set(event.call, `- ${what}`);
    } else if (event.type === "tool.completed")
      lines.set(event.call, `- ${called.get(event.call) ?? ""}: ${event.summary}`);
    else if (event.type === "tool.failed")
      lines.set(event.call, `- ${called.get(event.call) ?? ""}: ${event.error.message}`);
    else if (event.type === "agent.completed") briefed.report = event.report;
    else if (event.type === "agent.capped" && event.report) briefed.report = event.report;
    else if (event.type === "agent.failed") briefed.report = event.error.message;
    else return [];
    return [
      {
        sessionUpdate: "tool_call_update",
        toolCallId: briefed.call,
        content: [textContent(this.work(briefed.call))],
      },
    ];
  }

  /**
   * What `call` shows: the brief the agent was given, then the work of every agent run in it, under each
   * agent's name when there are several.
   */
  private work(call: string): string {
    const shown = [...this.runs.values()].filter((briefed) => briefed.call === call);
    const one = (briefed: Briefed) =>
      [[...briefed.lines.values()].join("\n"), briefed.report?.trim() ?? ""].filter(Boolean).join("\n\n");
    const done =
      shown.length === 1 && shown[0]
        ? one(shown[0])
        : shown.map((briefed) => `${briefed.label}:\n${one(briefed)}`).join("\n\n");
    const brief = this.briefings.get(call)?.brief;
    return [brief ? `Brief: ${brief}` : "", done].filter(Boolean).join("\n\n");
  }
}

/** A run_agent call's title and brief, when its arguments give them. */
function briefing(args: unknown): { title?: string; brief?: string } {
  const given = typeof args === "object" && args !== null ? (args as Record<string, unknown>) : {};
  const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
  const title = text(given.title);
  const brief = text(given.brief);
  return { ...(title ? { title } : {}), ...(brief ? { brief } : {}) };
}

/** A finished call's content: what it found, and the rows of it it shows. */
function resultText(summary: string, preview: Preview | undefined): string {
  const parts = [preview?.replacesSummary ? "" : summary];
  if (preview) {
    const rows = alignRows(preview.rows, new Set(preview.right ?? []));
    if (preview.more) rows.push(`+${preview.more} more`);
    parts.push(`\`\`\`text\n${rows.join("\n")}\n\`\`\``);
  }
  return parts.filter(Boolean).join("\n\n");
}

function chunk(kind: "agent_message_chunk" | "agent_thought_chunk", text: string): SessionUpdate {
  return { sessionUpdate: kind, content: { type: "text", text } };
}

function textContent(text: string) {
  return { type: "content", content: { type: "text", text } };
}

/** How much of the window a step's request and reply took. */
function contextUsed(usage: Usage): number {
  return usage.inputTokens + usage.outputTokens;
}

/** A turn's usage as the protocol counts it. */
export function promptUsage(usage: Usage) {
  return {
    totalTokens: usage.inputTokens + usage.outputTokens,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    ...(usage.reasoningTokens !== undefined ? { thoughtTokens: usage.reasoningTokens } : {}),
    ...(usage.cacheReadTokens !== undefined ? { cachedReadTokens: usage.cacheReadTokens } : {}),
    ...(usage.cacheWriteTokens !== undefined ? { cachedWriteTokens: usage.cacheWriteTokens } : {}),
  };
}
