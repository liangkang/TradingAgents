// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/** The part of fontkit (PDFKit's font reader, which ships no types) that src/cn/pdf-fonts.ts uses. */
declare module "fontkit" {
  export type Font = { postscriptName: string | null; hasGlyphForCodePoint(point: number): boolean };
  /** A font file; for a collection (.ttc), the face named `postscriptName`. */
  export function openSync(path: string, postscriptName?: string): Font | { fonts: Font[] };
}
