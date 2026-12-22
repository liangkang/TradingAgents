// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, test } from "bun:test";
import { reportPdf } from "../../src/cli/report/pdf.js";
import { transcriptMarkdown } from "../../src/cli/transcript-export.js";
import type { Block } from "../../src/cli/transcript-state.js";
import { withoutMaker } from "../../src/cn/report-marks.js";

describe("withoutMaker", () => {
  test("the letterhead names the product only, without links", () => {
    const parts = withoutMaker([
      { text: "TradingAgents", face: "bold", link: "https://github.com/TauricResearch/TradingAgents" },
      { text: " by ", face: "regular" },
      { text: "Tauric Research", face: "regular", link: "https://tauric.ai" },
    ]);
    expect(parts).toEqual([{ text: "TradingAgents", face: "bold" }]);
  });

  test("the foot drops the site and its separator", () => {
    expect(
      withoutMaker([
        { text: "TradingAgents", link: "https://github.com/TauricResearch/TradingAgents" },
        { text: " | " },
        { text: "tauric.ai", link: "https://tauric.ai" },
      ]),
    ).toEqual([{ text: "TradingAgents" }]);
  });
});

describe("exports without the maker", () => {
  test("the PDF names neither Tauric nor its addresses", async () => {
    const pdf = await reportPdf({
      title: "茅台贵吗",
      question: "茅台贵吗？",
      added: [],
      at: "2026-12-10T08:00:00Z",
      model: "openai/gpt-6-luna",
      version: "1.0.2",
      parts: [{ kind: "paragraph", runs: [{ text: "PE 20 倍。" }] }],
      sources: ["[1] price_history 600519, 1y (akshare, as of 2026-12-09)"],
    } as Parameters<typeof reportPdf>[0]);
    expect(Buffer.from(pdf).toString("latin1").toLowerCase()).not.toContain("tauric");
  });

  test("the Markdown header names the model, not the data's maker", () => {
    const header = {
      id: "h",
      kind: "header",
      version: "1.0.2",
      model: "deepseek-flash",
      keyed: true,
    } as Block;
    const text = transcriptMarkdown([header]);
    expect(text).toContain("deepseek-flash");
    expect(text).not.toContain("Tauric");
  });
});

describe("the exported transcript", () => {
  const block = (body: object) => ({ id: "x", gap: 0, ...body }) as Block;
  const question = block({ kind: "question", text: "茅台贵吗" });
  const steps = [
    block({ kind: "thought", durationMs: 1200, text: "先看市盈率" }),
    block({ kind: "message", text: "我先查一下行情。" }),
    block({ kind: "tool", name: "quote", summary: "1400", nested: false }),
  ];

  test("holds each question with its final answer and sources only", () => {
    const source = { id: "e1", n: 1, tool: "quote", label: "600519", source: "akshare" };
    const text = transcriptMarkdown([
      question,
      ...steps,
      block({ kind: "message", text: "不贵 [1]。" }),
      block({ kind: "sources", sources: [source] }),
      block({
        kind: "turnEnd",
        answered: { session: "s", question: "茅台贵吗", answer: "不贵 [1]。", sources: [source], at: "" },
        durationMs: 1,
        inputTokens: 1,
        outputTokens: 1,
      }),
      block({ kind: "notice", level: "warn", text: "/report is not a command" }),
    ]);
    expect(text).toStartWith("## › 茅台贵吗\n\n不贵 [1]。\n\nSources:\n\n- [1] quote 600519");
    expect(text.trimEnd().split("\n")).toHaveLength(7);
  });

  test("a stopped turn keeps what it had written, its open code block closed", () => {
    const text = transcriptMarkdown([
      question,
      ...steps,
      block({ kind: "message", text: "```\na" }),
      block({ kind: "message", text: "b", joined: true }),
      question,
    ]);
    expect(text).toBe("## › 茅台贵吗\n\n我先查一下行情。\n\n```\na\nb\n```\n\n## › 茅台贵吗\n");
  });
});
