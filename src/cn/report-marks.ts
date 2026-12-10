// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * Exported reports without the maker's marks: the PDF's letterhead and each page's foot name the product
 * only, with no "by Tauric Research", no tauric.ai, and no links to Tauric's addresses (src/cli/report/pdf.ts).
 */

import { SITE } from "../cli/links.js";
import { MAKER } from "../contracts/index.js";

/** Words that only join the parts dropped here ("TradingAgents by Tauric Research", "TradingAgents | tauric.ai"). */
const JOINERS = new Set(["by", "|", ""]);

/** `parts` without the maker's name and site, the words left joining nothing, and every part's link. */
export function withoutMaker<Part extends { text: string; link?: string }>(parts: readonly Part[]): Part[] {
  const kept = parts
    .filter((part) => part.text !== MAKER && part.text !== SITE.text)
    .map(({ link: _, ...rest }) => rest as Part);
  while (kept.length > 1 && JOINERS.has(kept.at(-1)?.text.trim() ?? "")) kept.pop();
  return kept;
}
