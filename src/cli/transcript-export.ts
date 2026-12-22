// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * The conversation as Markdown: every question with its final answer and the sources it cites. How the agent
 * got there (its thinking, calls and agents, what commands showed, what a turn took) is left out. `/export`
 * writes it to a file.
 */

import { APP_TITLE, message, printable, sourceLine } from "../contracts/index.js";
import { fenceAfter } from "./lex.js";
import type { Answered, Block } from "./transcript-state.js";

/** Model or source text kept literal in Markdown: its markup characters escaped. */
function literal(text: string): string {
  return text
    .replace(/[\\`*_[\]()#+!>|~<]/g, (char) => `\\${char}`)
    .replace(/^(\s*)(\d+)\./gm, "$1$2\\.")
    .replace(/^(\s*)-/gm, "$1\\-");
}

/** A value on one line, for a list item: line breaks and runs of spaces as one space, kept literal. */
function flat(text: string): string {
  return literal(printable(text).replace(/\s+/g, " ").trim());
}

/**
 * The last answer in `done` as Markdown: its text with citations numbered as the transcript shows them, then
 * the sources it cited; undefined when no turn has ended with an answer.
 */
export function lastAnswerMarkdown(done: readonly Block[]): string | undefined {
  const last = done.findLast((block) => block.kind === "turnEnd" && block.answered.answer.trim() !== "");
  if (last?.kind !== "turnEnd") return undefined;
  return answerMarkdown(last.answered);
}

function answerMarkdown({ answer, sources }: Answered): string {
  const listed = sources.map((source) => `- ${printable(sourceLine(source))}`);
  return [closed(answer), ...(listed.length ? [message("answer.sources"), listed.join("\n")] : [])].join(
    "\n\n",
  );
}

/** An answer's text; a code block it left open (it was stopped) is closed, so it cannot swallow what follows. */
function closed(answer: string): string {
  const text = printable(answer).trim();
  const open = text.split("\n").reduce(fenceAfter, undefined);
  return open ? `${text}\n${open}` : text;
}

/**
 * The finished blocks as one Markdown document. A turn that ended with an answer gives that answer alone, not
 * what was written between its calls; one that was stopped or failed gives what it had written.
 */
export function transcriptMarkdown(done: readonly Block[]): string {
  const parts: string[] = [];
  /** What the turn under way has written. */
  let written = "";
  const flush = () => {
    if (written.trim()) parts.push(closed(written));
    written = "";
  };
  for (const block of done) {
    if (block.kind === "header") parts.push(`# ${APP_TITLE} ${flat(block.version)}\n\n${flat(block.model)}`);
    else if (block.kind === "question") {
      flush();
      parts.push(`## › ${literal(printable(block.text)).split("\n").join("\n   ")}`);
    } else if (block.kind === "message") {
      // A part that continues the one before it (a code block cut in two) has no gap.
      written += `${written ? (block.joined ? "\n" : "\n\n") : ""}${block.text}`;
    } else if (block.kind === "turnEnd" && block.answered.answer.trim()) {
      written = "";
      parts.push(answerMarkdown(block.answered));
    }
  }
  flush();
  return `${parts.join("\n\n")}\n`;
}
