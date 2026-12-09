// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, test } from "bun:test";
import { shared } from "../../src/data/akshare/shared.ts";

describe("shared work", () => {
  test("callers asking at once share one run, and its answer is kept a while", async () => {
    let clock = 0;
    let runs = 0;
    const work = shared<number>(1000, () => clock);
    const run = async () => ++runs;
    expect(await Promise.all([work("a", run), work("a", run)])).toEqual([1, 1]);
    clock = 999;
    expect(await work("a", run)).toBe(1);
    clock = 1000;
    expect(await work("a", run)).toBe(2);
    expect(await work("b", run)).toBe(3);
  });

  test("a failure is not kept", async () => {
    let runs = 0;
    const work = shared<number>(1000, () => 0);
    await expect(work("a", async () => Promise.reject(new Error(String(++runs))))).rejects.toThrow("1");
    expect(await work("a", async () => ++runs)).toBe(2);
  });

  test("one caller giving up does not fail the others", async () => {
    const work = shared<string>(1000, () => 0);
    let finish: (value: string) => void = () => {};
    const run = () => new Promise<string>((resolve) => (finish = resolve));
    const leaving = new AbortController();
    const first = work("a", run, leaving.signal);
    const second = work("a", run);
    leaving.abort();
    await expect(first).rejects.toMatchObject({ kind: "unavailable" });
    finish("bars");
    expect(await second).toBe("bars");
  });
});
