// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * Jin10's MCP service (金十数据, https://mcp.jin10.com/mcp): flash news, articles, quotes and the week's
 * calendar, asked as a standard MCP client over HTTP with the user's Bearer token. The session opens once
 * (`initialize`, then `notifications/initialized`) and each read is a `tools/call` or `resources/read`;
 * answers come as JSON or as server-sent events, and their data is read from `structuredContent`.
 *
 * Jin10 allows each user 1,500 calls a day of each tool (Beijing days). Its refusal past that is a quota
 * error until Beijing's next midnight; the calls made are counted here too, to say how many remain.
 *
 * The token: `TRADINGAGENTS_JIN10_TOKEN`, else the `jin10` field of credentials.json in the configuration
 * directory (`~/.tauric/tradingagents/`), beside the other keys; read only when the file is the user's own
 * and not open to others, as the app reads its keys. Without either, Jin10 is off and nothing asks it.
 */
import { readFileSync, statSync } from "node:fs";
import { envName } from "../../config/env.js";
import { resolvePaths } from "../../config/paths.js";
import { marketDay } from "../../contracts/market.js";
import { DataError } from "../errors.js";

export const JIN10 = "jin10";
export const JIN10_TOKEN_ENV = envName("JIN10_TOKEN");
/** The field of credentials.json that keeps the token. */
export const JIN10_CREDENTIAL = "jin10";
const URL_DEFAULT = "https://mcp.jin10.com/mcp";
const PROTOCOL = "2025-11-25";
/** Each tool's calls a day (Beijing), as Jin10 allows. */
export const DAILY_CALLS = 1500;
const TIMEOUT_MS = 20_000;

export type Jin10Client = {
  /** A tool's `structuredContent.data`. */
  call(tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
  /** A resource's JSON, its `data`. */
  read(uri: string, signal?: AbortSignal): Promise<unknown>;
  /** Calls left today of a tool, as counted here. */
  left(tool: string): number;
};

/** The token, from the environment or credentials.json; none when neither has one. */
export function jin10Token(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const given = env[JIN10_TOKEN_ENV]?.trim();
  if (given !== undefined) return given && given !== "off" ? given : undefined;
  try {
    const path = resolvePaths(env).credentials;
    const stat = statSync(path);
    // Not the user's own, or open to others: not used, as the app's keys are not (src/store/private-file.ts).
    if (process.platform !== "win32" && (stat.uid !== process.getuid?.() || stat.mode & 0o077))
      return undefined;
    const stored = (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>)[JIN10_CREDENTIAL];
    return typeof stored === "string" && stored.trim() ? stored.trim() : undefined;
  } catch {
    return undefined;
  }
}

/** Jin10's client when a token is set; none otherwise. */
export function jin10FromEnv(env: NodeJS.ProcessEnv = process.env): Jin10Client | undefined {
  const token = jin10Token(env);
  return token ? jin10Client({ token }) : undefined;
}

export function jin10Client(options: {
  token: string;
  url?: string;
  fetch?: typeof globalThis.fetch;
  now?: () => Date;
}): Jin10Client {
  const url = options.url ?? URL_DEFAULT;
  const fetcher = options.fetch ?? globalThis.fetch;
  const now = options.now ?? (() => new Date());
  let session: string | undefined;
  let opened: Promise<void> | undefined;
  let id = 0;
  const used = new Map<string, number>();

  async function post(body: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetcher(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${options.token}`,
          "mcp-protocol-version": PROTOCOL,
          ...(session ? { "mcp-session-id": session } : {}),
        },
        body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (error) {
      throw new DataError("unavailable", `Jin10 did not answer: ${(error as Error).message}`, {
        source: JIN10,
        retry: "later",
      });
    }
    if (response.status === 401 || response.status === 403) {
      throw new DataError(
        "rejected",
        `Jin10 refused the token (${response.status}): check ${JIN10_TOKEN_ENV} or the ${JIN10_CREDENTIAL} key in credentials.json`,
        { source: JIN10, status: response.status, retry: "never" },
      );
    }
    if (!response.ok) {
      throw new DataError("unavailable", `Jin10 answered ${response.status}`, {
        source: JIN10,
        status: response.status,
        retry: "later",
      });
    }
    session = response.headers.get("mcp-session-id") ?? session;
    const text = await response.text();
    if (!text.trim()) return undefined;
    try {
      return JSON.parse(eventData(text));
    } catch {
      throw new DataError("unavailable", "Jin10 answered in a form not read here", { source: JIN10 });
    }
  }

  function open(signal?: AbortSignal): Promise<void> {
    opened ??= (async () => {
      const answer = (await post(
        {
          jsonrpc: "2.0",
          id: ++id,
          method: "initialize",
          params: {
            protocolVersion: PROTOCOL,
            capabilities: {},
            clientInfo: { name: "tradingagents", version: "1" },
          },
        },
        signal,
      )) as { error?: { message?: string } } | undefined;
      if (answer?.error) throw protocolError(answer.error);
      await post({ jsonrpc: "2.0", method: "notifications/initialized" }, signal);
    })();
    opened.catch(() => {
      opened = undefined;
    });
    return opened;
  }

  async function request(method: string, params: Record<string, unknown>, signal?: AbortSignal) {
    await open(signal);
    const answer = (await post({ jsonrpc: "2.0", id: ++id, method, params }, signal)) as
      | { result?: Record<string, unknown>; error?: { message?: string } }
      | undefined;
    if (answer?.error) throw protocolError(answer.error);
    return answer?.result ?? {};
  }

  return {
    async call(tool, args, signal) {
      const day = `${marketDay(now())}/${tool}`;
      used.set(day, (used.get(day) ?? 0) + 1);
      const result = await request("tools/call", { name: tool, arguments: args }, signal);
      const said = textOf(result);
      if (result.isError) {
        if (/上限|limit/i.test(said)) {
          throw new DataError("quota", `Jin10's ${tool} calls for today are spent (${DAILY_CALLS} a day)`, {
            source: JIN10,
            resetsAt: nextBeijingMidnight(now()),
            retry: "later",
          });
        }
        throw new DataError("unavailable", `Jin10's ${tool} failed: ${said.slice(0, 200)}`, {
          source: JIN10,
        });
      }
      const structured = result.structuredContent as { data?: unknown; status?: number; message?: string };
      if (!structured || !("data" in structured)) {
        throw new DataError("unavailable", `Jin10's ${tool} answered without data`, { source: JIN10 });
      }
      return structured.data;
    },
    async read(uri, signal) {
      const result = await request("resources/read", { uri }, signal);
      const first = (result.contents as { text?: string }[] | undefined)?.[0]?.text;
      try {
        return (JSON.parse(first ?? "") as { data?: unknown }).data;
      } catch {
        throw new DataError("unavailable", `Jin10's ${uri} answered in a form not read here`, {
          source: JIN10,
        });
      }
    },
    left(tool) {
      return Math.max(0, DAILY_CALLS - (used.get(`${marketDay(now())}/${tool}`) ?? 0));
    },
  };
}

/** A JSON-RPC answer from a body of server-sent events, or the body itself when it is JSON. */
export function eventData(body: string): string {
  const trimmed = body.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return trimmed;
  return trimmed
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("");
}

function textOf(result: Record<string, unknown>): string {
  const content = result.content as { type?: string; text?: string }[] | undefined;
  return (content ?? []).map((one) => one.text ?? "").join(" ");
}

function protocolError(error: { message?: string }): DataError {
  return new DataError("unavailable", `Jin10 refused the request: ${error.message ?? "no reason given"}`, {
    source: JIN10,
  });
}

/** Beijing's next midnight, in UTC. */
function nextBeijingMidnight(at: Date): string {
  const day = marketDay(at);
  return new Date(Date.parse(`${day}T00:00:00+08:00`) + 86_400_000).toISOString();
}
