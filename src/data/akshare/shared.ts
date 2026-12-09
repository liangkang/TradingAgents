// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * Work shared by the callers that ask for the same thing. A question's agents often ask for the same
 * bars or statement at once, or one after another; asking the site each time is slow and trips its
 * limits. Callers asking at once share one request, and its answer is kept a while. A failure is not
 * kept. The request runs on no caller's signal, so one caller giving up does not fail the others; each
 * can still give up on its own.
 */
import { DataError } from "../errors.js";
import { SOURCE } from "./listing.js";

export type Shared<T> = (key: string, run: () => Promise<T>, signal?: AbortSignal) => Promise<T>;

export function shared<T>(keepMs: number, now: () => number = Date.now): Shared<T> {
  const kept = new Map<string, { at: number; work: Promise<T> }>();
  return (key, run, signal) => {
    const at = now();
    const hit = kept.get(key);
    if (hit && at - hit.at < keepMs) return abortable(hit.work, signal);
    for (const [old, entry] of kept) if (at - entry.at >= keepMs) kept.delete(old);
    const work = run();
    kept.set(key, { at, work });
    work.catch(() => {
      if (kept.get(key)?.work === work) kept.delete(key);
    });
    return abortable(work, signal);
  };
}

/** `work`, or a cancellation as soon as `signal` aborts. */
export function abortable<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  const cancelled = () => new DataError("unavailable", "the request was cancelled", { source: SOURCE });
  if (signal.aborted) return Promise.reject(cancelled());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(cancelled());
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}
