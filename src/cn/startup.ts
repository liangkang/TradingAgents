// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * China market data at startup: akshare's Python starts with the app, in the background, so it is
 * ready by the first question, and ends with it (docs/adr/0001). The China fork's settings live here,
 * not in upstream's config, so src/cli/main.tsx only wires them (docs/cn-market.md).
 */
import { envName } from "../config/env.js";
import { type AkshareBridge, startAkshare } from "../data/akshare/bridge.js";

/** The Python that runs akshare; `python3` when unset. */
export const PYTHON_ENV = envName("PYTHON");
/** `keep`: akshare goes through the proxy the app has. Otherwise it reaches China's sites directly. */
export const AKSHARE_PROXY_ENV = envName("AKSHARE_PROXY");

const PROXY_VARIABLES = ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy"];

/**
 * The environment akshare runs in: the app's, less its proxy. A proxy set for overseas sites (model
 * APIs, Tauric, Yahoo) slows China's sites or gets empty answers from them; only akshare's process
 * goes direct, the app keeps its proxy.
 */
export function akshareEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  if (env[AKSHARE_PROXY_ENV]?.trim().toLowerCase() === "keep") return env;
  const direct = { ...env };
  for (const name of PROXY_VARIABLES) delete direct[name];
  return direct;
}

/** Start akshare's process now; it is closed when the app exits. */
export function startChinaData(env: NodeJS.ProcessEnv = process.env): AkshareBridge {
  const bridge = startAkshare(env[PYTHON_ENV] || "python3", { env: akshareEnvironment(env) });
  process.on("exit", () => bridge.close());
  return bridge;
}

/** Say once, when it is known, that China market data is off and how to turn it on. */
export function reportChinaData(bridge: AkshareBridge, report: (text: string) => void): void {
  void bridge.ready().then((state) => {
    if (state.kind === "missing" || state.kind === "failed") {
      report(
        `China market data is off: ${state.reason}. Install it with \`pip install akshare pypdf\`, or set ${PYTHON_ENV} to a Python that has it.`,
      );
    }
  });
}
