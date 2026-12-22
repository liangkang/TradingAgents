// SPDX-License-Identifier: Apache-2.0
/**
 * A client of one MCP server over stdio (https://modelcontextprotocol.io), as an editor names it for a
 * session: started in the session's folder, one JSON-RPC message a line. It uses the server's tools, and
 * offers the session's folder as the only root. The server's environment is the few variables a program
 * needs and those the editor gave: never this app's own, which may hold keys.
 */
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { basename } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { APP_NAME, errorText, VERSION } from "../contracts/index.js";

const PROTOCOL = "2025-11-25";
/** Starting may download the server first (npx, uvx). */
const START_MS = 60_000;
const CALL_MS = 120_000;
/** How long a server has to leave once its input ends, and again once it is told to. */
const LEAVE_MS = 1_000;
/** Pages of tools read at most, so a server that always names another page ends. */
const PAGES = 50;

const INHERITED =
  process.platform === "win32"
    ? [
        "APPDATA",
        "HOMEDRIVE",
        "HOMEPATH",
        "LOCALAPPDATA",
        "PATH",
        "PATHEXT",
        "PROCESSOR_ARCHITECTURE",
        "SYSTEMDRIVE",
        "SYSTEMROOT",
        "TEMP",
        "USERNAME",
        "USERPROFILE",
      ]
    : ["HOME", "LANG", "LOGNAME", "PATH", "SHELL", "TERM", "TMPDIR", "USER"];

export type McpServer = { name: string; command: string; args: string[]; env: Record<string, string> };

export type McpTool = {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: { title?: string; readOnlyHint?: boolean };
};

export type McpResult = { content?: unknown; structuredContent?: unknown; isError?: boolean };

export type McpClient = {
  tools: McpTool[];
  call(tool: string, args: Record<string, unknown>, signal: AbortSignal): Promise<McpResult>;
  close(): Promise<void>;
};

type Waiting = { resolve(value: unknown): void; reject(error: Error): void };

/** Start `server` in `cwd` and read its tools; a server that cannot be used is stopped, and the error says why. */
export async function connectMcp(server: McpServer, cwd: string, startMs = START_MS): Promise<McpClient> {
  const inherited = INHERITED.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : []));
  const child: ChildProcessWithoutNullStreams = spawn(server.command, server.args, {
    cwd,
    env: { ...Object.fromEntries(inherited), ...server.env },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  const waiting = new Map<number, Waiting>();
  let nextId = 0;
  let said = "";
  let ended: string | undefined;
  const end = (reason: string) => {
    ended ??= reason;
    for (const one of waiting.values()) one.reject(new Error(ended));
    waiting.clear();
  };
  const left = new Promise<void>((resolve) => {
    child.once("error", (error) => {
      end(`it could not be started: ${errorText(error)}`);
      if (child.pid === undefined) resolve();
    });
    // `close` comes once its output is read, so what it said last is in the reason.
    child.once("close", (code, signal) => {
      const last = said.trim().split("\n").at(-1)?.slice(0, 300);
      end(`it has stopped (${signal ?? code})${last ? `: ${last}` : ""}`);
      resolve();
    });
  });
  // Writing to a server that has gone fails here; `close` says so to whoever waits.
  child.stdin.on("error", () => {});
  child.stderr.setEncoding("utf8").on("data", (text: string) => {
    said = (said + text).slice(-2_000);
  });

  const send = (message: object) => {
    if (ended === undefined) child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  };
  createInterface({ input: child.stdout }).on("line", (line) => {
    let message: { id?: number; method?: string; result?: unknown; error?: { message?: unknown } } | null;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof message !== "object" || message === null || message.id === undefined) return;
    const { id, method } = message;
    if (method === "ping") return send({ id, result: {} });
    if (method === "roots/list")
      return send({ id, result: { roots: [{ uri: pathToFileURL(cwd).href, name: basename(cwd) || cwd }] } });
    if (method !== undefined)
      return send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
    const one = waiting.get(id);
    waiting.delete(id);
    if (message.error) one?.reject(new Error(String(message.error.message ?? "it answered with an error")));
    else one?.resolve(message.result ?? {});
  });

  const request = async <T>(method: string, params: object, limitMs: number, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    if (ended !== undefined) throw new Error(ended);
    const id = ++nextId;
    let stop = () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return (await new Promise<unknown>((resolve, reject) => {
        const give = (reason: string) => {
          // `initialize` is the one request a client may not cancel.
          if (method !== "initialize")
            send({ method: "notifications/cancelled", params: { requestId: id, reason } });
          reject(new Error(reason));
        };
        waiting.set(id, { resolve, reject });
        timer = setTimeout(() => give(`it did not answer in ${limitMs / 1000}s`), limitMs);
        stop = () => give("the call was cancelled");
        signal?.addEventListener("abort", stop, { once: true });
        send({ id, method, params });
      })) as T;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      waiting.delete(id);
    }
  };

  const close = async () => {
    child.stdin.end();
    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      if (await within(left, LEAVE_MS)) return;
      child.kill(signal);
    }
    await within(left, LEAVE_MS);
  };

  try {
    const { capabilities } = await request<{ capabilities?: { tools?: unknown } }>(
      "initialize",
      {
        protocolVersion: PROTOCOL,
        capabilities: { roots: {} },
        clientInfo: { name: APP_NAME, version: VERSION },
      },
      startMs,
    );
    send({ method: "notifications/initialized" });
    const tools: McpTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; capabilities?.tools && page < PAGES; page++) {
      const answer = await request<{ tools?: McpTool[]; nextCursor?: string }>(
        "tools/list",
        cursor ? { cursor } : {},
        startMs,
      );
      tools.push(...(answer.tools ?? []));
      cursor = answer.nextCursor;
      if (!cursor) break;
    }
    return {
      tools,
      call: (name, args, signal) => request("tools/call", { name, arguments: args }, CALL_MS, signal),
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

/** Whether `work` was done within `ms`. */
async function within(work: Promise<void>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  const done = await Promise.race([work.then(() => true), late]);
  clearTimeout(timer);
  return done;
}
