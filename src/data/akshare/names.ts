// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * A-share codes and names. akshare's list takes about a minute to fetch (it reads all three exchanges),
 * so it is fetched in the background when the provider starts and kept for the day; answers name a stock
 * from it when it is there and never wait for it, while a search waits.
 */
import { marketDay } from "../../contracts/market.js";
import { type AkshareBridge, records } from "./bridge.js";

export type CodeNames = {
  /** The list, waiting for it when it is not loaded yet. */
  get(signal?: AbortSignal): Promise<Map<string, string>>;
  /** A code's name when the list is loaded, without waiting. */
  peek(code: string): string | undefined;
};

/** The code list of `bridge`, loading now. */
export function codeNames(bridge: AkshareBridge, today: () => Date = () => new Date()): CodeNames {
  let loaded: { day: string; names: Promise<Map<string, string>> } | undefined;
  let ready: Map<string, string> | undefined;
  const load = () => {
    const day = marketDay(today());
    if (loaded?.day === day) return loaded.names;
    // Not tied to any one call's signal: the list is shared by every call after it.
    const names = bridge
      .background("stock_info_a_code_name", {})
      .then((data) => new Map(records(data).map((row) => [String(row.code), String(row.name)])));
    loaded = { day, names };
    names.then(
      (map) => {
        ready = map;
      },
      () => {
        // A failed load is asked for again next time.
        if (loaded?.names === names) loaded = undefined;
      },
    );
    return names;
  };
  void load().catch(() => undefined);
  return {
    get: async (signal) => {
      const names = bridge.keep(load());
      if (!signal) return names;
      signal.throwIfAborted();
      return Promise.race([
        names,
        new Promise<never>((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
        ),
      ]);
    },
    peek: (code) => {
      load();
      return ready?.get(code);
    },
  };
}
