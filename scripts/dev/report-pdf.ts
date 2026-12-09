// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * Set a saved session's last answer as a PDF again, as `/export pdf` does in the app:
 *   bun scripts/dev/report-pdf.ts <session id> [output.pdf]
 * Sessions are read from the app's home (TRADINGAGENTS_HOME, or ~/.tauric/tradingagents).
 */
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { reportPdf, uncovered } from "../../src/cli/report/pdf.ts";
import { lastReport } from "../../src/cli/report/report.ts";
import { emptyTranscript, reduceTranscript } from "../../src/cli/transcript-state.ts";
import { resolvePaths } from "../../src/config/paths.ts";
import type { EventEnvelope } from "../../src/contracts/index.ts";
import { VERSION } from "../../src/contracts/index.ts";
import { readLog } from "../../src/store/log.ts";

const [session, output] = process.argv.slice(2);
if (!session) throw new Error("usage: bun scripts/dev/report-pdf.ts <session id> [output.pdf]");
const records = (await readLog(join(resolvePaths().home, "sessions", `${session}.jsonl`))) as {
  kind?: string;
  envelope?: EventEnvelope;
}[];
const envelopes = records.flatMap((record) =>
  record.kind === "event" && record.envelope ? [record.envelope] : [],
);
const state = envelopes.reduce(reduceTranscript, emptyTranscript);
const report = lastReport(state.done, { session, model: "", version: VERSION });
if (!report) throw new Error(`session ${session} has no answer to set`);
const path = resolve(output ?? `tradingagents-${session}.pdf`);
await writeFile(path, await reportPdf(report), { mode: 0o600 });
console.log(`${path}\n${uncovered(report)} characters without a face`);
