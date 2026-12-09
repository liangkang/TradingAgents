// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, test } from "bun:test";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { exportFiles, exportPath } from "../../src/cli/commands.js";

const folders = new Set([resolve("/tmp/reports"), homedir()]);
const isFolder = (path: string) => folders.has(path);

describe("exportPath", () => {
  test("nothing typed is the working directory", () => {
    expect(exportPath("", "a.pdf", isFolder)).toBe(resolve("a.pdf"));
    expect(exportPath("  ", "a.pdf", isFolder)).toBe(resolve("a.pdf"));
  });

  test("a folder that exists gets the name in it", () => {
    expect(exportPath("/tmp/reports", "a.pdf", isFolder)).toBe(join("/tmp/reports", "a.pdf"));
    expect(exportPath("~", "a.pdf", isFolder)).toBe(join(homedir(), "a.pdf"));
  });

  test("a path ending in a separator is a folder, existing or not", () => {
    expect(exportPath("/tmp/new/", "a.pdf", isFolder)).toBe(join("/tmp/new", "a.pdf"));
    expect(exportPath("~/out/", "a.md", isFolder)).toBe(join(homedir(), "out", "a.md"));
  });

  test("anything else is the file, with its own spaces", () => {
    expect(exportPath("/tmp/my report.pdf", "a.pdf", isFolder)).toBe("/tmp/my report.pdf");
    expect(exportPath("notes.md", "a.md", isFolder)).toBe(resolve("notes.md"));
  });
});

describe("exportFiles", () => {
  test("one kind: the session's name where nothing is typed", () => {
    expect(exportFiles("pdf", "", "s1", isFolder)).toEqual([
      { kind: "pdf", path: resolve("tradingagents-s1.pdf") },
    ]);
  });

  test("both: one name, the two extensions, in a folder or as typed", () => {
    expect(exportFiles("both", "/tmp/reports", "s1", isFolder)).toEqual([
      { kind: "pdf", path: join("/tmp/reports", "tradingagents-s1.pdf") },
      { kind: "md", path: join("/tmp/reports", "tradingagents-s1.md") },
    ]);
    expect(exportFiles("both", "/tmp/x.md", "s1", isFolder)).toEqual([
      { kind: "pdf", path: "/tmp/x.pdf" },
      { kind: "md", path: "/tmp/x.md" },
    ]);
  });
});
