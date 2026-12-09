// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * A Chinese face for PDF reports. Upstream's faces (Latin, embedded) have no Chinese, so a report in
 * Chinese printed as empty boxes. A face that has it is 10 to 30 MB, too much to carry in the app, so the
 * one the system has is used: PDFKit embeds only the characters a report uses. src/cli/report/pdf.ts sets
 * a character its own faces lack in this face, when this face has it (docs/cn-market.md).
 *
 * The face is `TRADINGAGENTS_PDF_FONT` when set (a .ttf, .otf or .ttc; for a .ttc, `path#PostScriptName`),
 * else the first of the known system faces found. Without one, the report is as upstream makes it.
 */
/// <reference path="./fontkit.d.ts" />
import { existsSync } from "node:fs";
import { openSync } from "fontkit";
import { envName } from "../config/env.js";

/** A font file and, in a collection, the face's PostScript name. */
type Source = { path: string; face?: string };
type Pair = { regular: Source; bold: Source };

export const PDF_FONT_ENV = envName("PDF_FONT");

/** Simplified Chinese faces systems ship, the most legible first. */
const SYSTEM_FACES: Pair[] = [
  // macOS
  pair("/System/Library/Fonts/Hiragino Sans GB.ttc", "HiraginoSansGB-W3", "HiraginoSansGB-W6"),
  pair("/System/Library/Fonts/Supplemental/Songti.ttc", "STSongti-SC-Regular", "STSongti-SC-Bold"),
  // Linux: Noto Sans CJK where Debian, Arch and Fedora put it.
  ...["/usr/share/fonts/opentype/noto", "/usr/share/fonts/noto-cjk", "/usr/share/fonts/google-noto-cjk"].map(
    (dir) => ({
      regular: { path: `${dir}/NotoSansCJK-Regular.ttc`, face: "NotoSansCJKsc-Regular" },
      bold: { path: `${dir}/NotoSansCJK-Bold.ttc`, face: "NotoSansCJKsc-Bold" },
    }),
  ),
  // Windows
  {
    regular: { path: "C:\\Windows\\Fonts\\msyh.ttc", face: "MicrosoftYaHei" },
    bold: { path: "C:\\Windows\\Fonts\\msyhbd.ttc", face: "MicrosoftYaHei-Bold" },
  },
];

function pair(path: string, regular: string, bold: string): Pair {
  return { regular: { path, face: regular }, bold: { path, face: bold } };
}

export type ChineseFace = {
  /** For PDFKit's registerFont: the file and, in a collection, the face. */
  regular: Source;
  bold: Source;
  /** Whether the face has a glyph for `point`. */
  has(point: number): boolean;
};

let found: ChineseFace | null | undefined;

/** The Chinese face of this system, found once; null when there is none. */
export function chineseFace(env: NodeJS.ProcessEnv = process.env): ChineseFace | null {
  if (found !== undefined) return found;
  found = null;
  const chosen = env[PDF_FONT_ENV]?.trim();
  const candidates: Pair[] = chosen ? [{ regular: sourceOf(chosen), bold: sourceOf(chosen) }] : SYSTEM_FACES;
  for (const candidate of candidates) {
    const font = opened(candidate.regular);
    if (!font) continue;
    // A bold face that is missing or does not open: the regular one stands in.
    const bold =
      existsSync(candidate.bold.path) && opened(candidate.bold) ? candidate.bold : candidate.regular;
    found = { regular: candidate.regular, bold, has: (point) => font.hasGlyphForCodePoint(point) };
    break;
  }
  return found;
}

/** `path#PostScriptName` or `path`. */
function sourceOf(text: string): Source {
  const at = text.lastIndexOf("#");
  return at > 0 ? { path: text.slice(0, at), face: text.slice(at + 1) } : { path: text };
}

function opened(source: Source) {
  if (!existsSync(source.path)) return undefined;
  try {
    const font = openSync(source.path, source.face);
    // A collection without the face named: fontkit gives the collection back.
    if ("fonts" in font) return undefined;
    // A face that has no Chinese is not the one wanted.
    return font.hasGlyphForCodePoint(0x4e2d) ? font : undefined;
  } catch {
    return undefined;
  }
}

/** Forget the face found (tests). */
export function forgetChineseFace(): void {
  found = undefined;
}
