// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * THS's official data service (同花顺金融数据, https://fuyao.aicubes.cn, github.com/Hithink-Tech-Org/
 * Financial-API): REST GETs with the user's key in the `X-api-key` header. An answer is `{code, message,
 * request_id, data}`; it succeeded only when HTTP is 200 and `code` is 0, and every other code is mapped
 * here to the way its caller reacts (src/data/errors.ts). Busy (4001, HTTP 429) and server failures (5xxx)
 * are asked again a few times with a growing pause, as the service asks.
 *
 * A key reaches the public endpoints only: fund flow (资金流向), high-frequency moves and chip shapes are
 * THS's client's own ("端内专用") and refused to a key.
 *
 * The key: `TRADINGAGENTS_HITHINK_KEY` (set to `off` or empty to turn THS off), else the service's own
 * `HITHINK_FINANCE_API_KEY`, else the `hithink` field of credentials.json in the configuration directory,
 * read only when the file is the user's own and not open to others. Without any, THS is off and nothing
 * asks it; the data it would give comes from akshare as before.
 */
import { envName } from "../../config/env.js";
import { DataError } from "../errors.js";
import { storedKey } from "../stored-key.js";

export const HITHINK = "hithink";
export const HITHINK_KEY_ENV = envName("HITHINK_KEY");
/** The variable the service's own tools read. */
export const HITHINK_STANDARD_ENV = "HITHINK_FINANCE_API_KEY";
/** The field of credentials.json that keeps the key. */
export const HITHINK_CREDENTIAL = "hithink";
const BASE_DEFAULT = "https://fuyao.aicubes.cn";
const TIMEOUT_MS = 20_000;
/** Asked again this many times when busy or failing, after pauses that double from the first. */
const RETRIES = 2;
const FIRST_PAUSE_MS = 500;

export type HithinkClient = {
  /** An endpoint's `data` (`path` from the base, as `/api/a-share/...`). */
  get(path: string, params: Record<string, string | number>, signal?: AbortSignal): Promise<unknown>;
};

/** The key, from the environment or credentials.json; none when neither has one. */
export function hithinkKey(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const given = env[HITHINK_KEY_ENV]?.trim();
  if (given !== undefined) return given && given !== "off" ? given : undefined;
  const standard = env[HITHINK_STANDARD_ENV]?.trim();
  if (standard) return standard;
  return storedKey(HITHINK_CREDENTIAL, env);
}

/** THS's client when a key is set; none otherwise. */
export function hithinkFromEnv(env: NodeJS.ProcessEnv = process.env): HithinkClient | undefined {
  const key = hithinkKey(env);
  return key ? hithinkClient({ key }) : undefined;
}

export function hithinkClient(options: {
  key: string;
  base?: string;
  fetch?: typeof globalThis.fetch;
  /** Waits between tries; tests pass one that does not. */
  pause?: (ms: number, signal?: AbortSignal) => Promise<void>;
}): HithinkClient {
  const base = options.base ?? BASE_DEFAULT;
  const fetcher = options.fetch ?? globalThis.fetch;
  const pause = options.pause ?? wait;

  async function once(url: string, signal?: AbortSignal): Promise<unknown> {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetcher(url, {
        headers: { "x-api-key": options.key, accept: "application/json" },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new DataError("unavailable", `THS did not answer: ${(error as Error).message}`, {
        source: HITHINK,
        retry: "later",
      });
    }
    if (response.status === 429) {
      throw new DataError("rate_limited", "THS is busy (429)", {
        source: HITHINK,
        status: 429,
        retryAfterMs: 1000,
        retry: "later",
      });
    }
    let body: { code?: unknown; message?: unknown; data?: unknown; request_id?: unknown };
    try {
      body = (await response.json()) as typeof body;
    } catch {
      throw new DataError("unavailable", `THS answered ${response.status} in a form not read here`, {
        source: HITHINK,
        status: response.status,
        retry: "later",
      });
    }
    const code = Number(body?.code);
    if (code === 0 && response.ok) return body.data;
    throw refusal(code, String(body?.message ?? ""), response.status);
  }

  return {
    async get(path, params, signal) {
      const query = new URLSearchParams(
        Object.entries(params).map(([name, value]): [string, string] => [name, String(value)]),
      ).toString();
      const url = `${base}${path}${query ? `?${query}` : ""}`;
      for (let tried = 0; ; tried++) {
        try {
          return await once(url, signal);
        } catch (error) {
          const again =
            error instanceof DataError &&
            (error.kind === "rate_limited" || error.kind === "unavailable") &&
            error.details.retry === "later" &&
            tried < RETRIES &&
            !signal?.aborted;
          if (!again) throw error;
          await pause(FIRST_PAUSE_MS * 2 ** tried, signal);
        }
      }
    },
  };
}

/** A refusal (a code that is not 0) as the error its caller reacts to; the message names no key. */
function refusal(code: number, message: string, status: number): DataError {
  const said = message.slice(0, 200);
  const details = { source: HITHINK, status, code: String(code) };
  if (code === 2001 || code === 2003) {
    return new DataError(
      "rejected",
      `THS refused the key (${code} ${said}): check ${HITHINK_KEY_ENV}, ${HITHINK_STANDARD_ENV} or the ${HITHINK_CREDENTIAL} key in credentials.json`,
      { ...details, retry: "never" },
    );
  }
  if (code === 2004) {
    return new DataError("rejected", `THS's key is not allowed this data (${said})`, {
      ...details,
      retry: "never",
    });
  }
  if (code === 3001 || code === 3004) {
    return new DataError("unsupported", `THS does not serve this (${code} ${said})`, details);
  }
  if (code === 3002) {
    return new DataError("no_data", `THS has not prepared this data yet (${said})`, {
      ...details,
      retry: "later",
    });
  }
  if (code === 4001) {
    return new DataError("rate_limited", `THS is busy (${said})`, {
      ...details,
      retryAfterMs: 1000,
      retry: "later",
    });
  }
  if (code >= 1001 && code <= 1004) {
    // A date out of its range (a year back) or a value it does not take: another source may answer.
    return new DataError("unsupported", `THS did not take the request (${code} ${said})`, details);
  }
  return new DataError("unavailable", `THS failed (${Number.isNaN(code) ? status : code} ${said})`, {
    ...details,
    retry: "later",
  });
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

/** An A-share's code as THS writes it: 600519.SH, 000001.SZ. */
export function thsCode(code: string, venue: string): string {
  return `${code}.${venue === "XSHG" ? "SH" : venue === "XSHE" ? "SZ" : "BJ"}`;
}

/** Beijing's midnight of `day` (yyyy-mm-dd), in ms since the epoch: THS's `date_ms`. */
export function beijingMidnightMs(day: string): number {
  return Date.parse(`${day}T00:00:00+08:00`);
}
