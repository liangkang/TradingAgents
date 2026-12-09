// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * A proxy for the model's requests only (`TRADINGAGENTS_MODEL_PROXY`, such as http://127.0.0.1:8118): from
 * China, OpenAI and the other overseas model providers need one, while China's market sites are best
 * reached directly. With it set, the terminal needs no global HTTPS_PROXY: the model's client goes through
 * this proxy, and everything else (akshare, the update check) goes as the environment says.
 *
 * Bun's fetch takes a proxy per request; the model's client is given a fetch that adds it.
 */
import { envName } from "../config/env.js";

/** The environment variable naming the model's proxy. */
export const MODEL_PROXY_ENV = envName("MODEL_PROXY");

/** The model client's fetch: `base` (or the global fetch) through the model's proxy, when one is set. */
export function modelFetch(
  base: typeof globalThis.fetch | undefined,
  env: NodeJS.ProcessEnv = process.env,
): { fetch?: typeof globalThis.fetch } {
  const proxy = env[MODEL_PROXY_ENV]?.trim();
  if (!proxy) return base ? { fetch: base } : {};
  const inner = base ?? globalThis.fetch;
  const proxied = (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
    inner(input, { ...init, proxy } as RequestInit);
  return { fetch: proxied as typeof globalThis.fetch };
}
