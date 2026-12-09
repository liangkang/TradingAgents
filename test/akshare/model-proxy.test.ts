// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, test } from "bun:test";
import { MODEL_PROXY_ENV, modelFetch } from "../../src/cn/model-proxy.ts";

describe("the model's proxy", () => {
  test("set: each model request goes through it, the rest of the request as given", async () => {
    const seen: RequestInit[] = [];
    const base = (async (_: unknown, init?: RequestInit) => {
      seen.push(init ?? {});
      return new Response("ok");
    }) as unknown as typeof fetch;
    const { fetch: proxied } = modelFetch(base, { [MODEL_PROXY_ENV]: " http://127.0.0.1:8118 " });
    await proxied?.("https://api.openai.com/v1/responses", { method: "POST", body: "{}" });
    expect(seen[0]).toMatchObject({ method: "POST", body: "{}", proxy: "http://127.0.0.1:8118" });
  });

  test("unset: the setup's own fetch, or none", () => {
    const base = (async () => new Response("ok")) as unknown as typeof fetch;
    expect(modelFetch(base, {}).fetch).toBe(base);
    expect(modelFetch(undefined, {})).toEqual({});
  });
});
