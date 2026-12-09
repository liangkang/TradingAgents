// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * The akshare bridge: one long-lived Python process, started when the app starts, that runs akshare
 * functions on request over stdin and stdout (docs/adr/0001). Without Python or akshare it says so and
 * every call is `not_configured`, so the router goes on to the next source. A process that dies is
 * started again once, on the next call; a second death leaves it unavailable for the run. The process
 * holds the event loop only while calls are in flight, so an idle bridge never keeps the app running.
 */
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { errorText } from "../../contracts/index.js";
import { MARKET_ZONE } from "../../contracts/market.js";
import { DataError } from "../errors.js";
import {
  ALLOWED_FUNCTIONS,
  type AllowedFunction,
  BRIDGE_SCRIPT,
  EASTMONEY_PUSH2,
  SLOW_FUNCTIONS,
  WORKERS,
} from "./bridge-script.js";
import { SOURCE } from "./listing.js";

/** A table as the bridge returns a DataFrame. */
export type Table = { columns: string[]; rows: unknown[][] };

/** Where the bridge stands: starting, ready (with akshare's version), or why it cannot serve. */
export type BridgeState =
  | { kind: "starting" }
  | { kind: "ready"; version: string | null }
  | { kind: "missing"; reason: string }
  | { kind: "failed"; reason: string };

export type AkshareBridge = {
  /** Run one allowed akshare function with keyword arguments; its DataFrame comes back as a table. */
  call(fn: AllowedFunction, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
  /**
   * The same, as work nobody waits on (warming a cache): it does not keep the app running, so a run that
   * is done does not wait for it.
   */
  background(fn: AllowedFunction, args: Record<string, unknown>): Promise<unknown>;
  /** Keep the app running while `work` (background work a caller now waits on) is not done. */
  keep<T>(work: Promise<T>): Promise<T>;
  /** Wait until the process says whether akshare could be imported. */
  ready(): Promise<BridgeState>;
  state(): BridgeState;
  close(): void;
};

type Pending = { fn: AllowedFunction; resolve(value: unknown): void; reject(error: Error): void };

/** One akshare function call, its Python side's requests included, unless the function is slow. */
export const CALL_MS = 30_000;

/**
 * How long Eastmoney's quote servers are left alone once they say this computer asks too often: their
 * first limit lasts about five minutes, and asking during it makes it longer.
 */
export const EASTMONEY_REST_MS = 5 * 60_000;

/**
 * Start the bridge on `python` now, in the background. `env` is the process's environment (the app's
 * own unless given).
 */
export function startAkshare(
  python: string,
  options: { timeoutMs?: number; env?: NodeJS.ProcessEnv } = {},
): AkshareBridge {
  const timeoutMs = options.timeoutMs ?? CALL_MS;
  let child: ChildProcessWithoutNullStreams | undefined;
  let state: BridgeState = { kind: "starting" };
  let readiness: Promise<BridgeState>;
  let restarts = 0;
  let nextId = 1;
  let active = 0;
  let closed = false;
  /** Until when Eastmoney's quote servers are not asked (epoch ms). */
  /** Per push2 server, when it may be asked again and how many times in a row it said no. */
  const resting = new Map<string, { until: number; times: number }>();
  const pending = new Map<number, Pending>();
  const stderr: string[] = [];

  const hold = (held: boolean) => {
    if (!child) return;
    for (const handle of [child, child.stdin, child.stdout, child.stderr] as unknown as {
      ref?(): void;
      unref?(): void;
    }[]) {
      held ? handle.ref?.() : handle.unref?.();
    }
  };

  const launch = () => {
    state = { kind: "starting" };
    stderr.length = 0;
    const started = spawn(python, ["-c", BRIDGE_SCRIPT, JSON.stringify(ALLOWED_FUNCTIONS), String(WORKERS)], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...(options.env ?? process.env), PYTHONUNBUFFERED: "1", PYTHONIOENCODING: "utf-8" },
    });
    child = started;
    readiness = new Promise<BridgeState>((settle) => {
      const lines = createInterface({ input: started.stdout });
      lines.on("line", (line) => {
        let message: {
          ready?: boolean;
          version?: string;
          error?: unknown;
          id?: number;
          ok?: boolean;
          data?: unknown;
        };
        try {
          message = JSON.parse(line);
        } catch {
          return;
        }
        if (message.ready !== undefined) {
          state = message.ready
            ? { kind: "ready", version: message.version ?? null }
            : { kind: "missing", reason: `akshare could not be imported (${String(message.error)})` };
          settle(state);
          return;
        }
        const waiting = message.id === undefined ? undefined : pending.get(message.id);
        if (!waiting || message.id === undefined) return;
        pending.delete(message.id);
        if (message.ok) waiting.resolve(message.data);
        else {
          const server = EASTMONEY_PUSH2[waiting.fn];
          if ((message.error as { type?: string } | undefined)?.type === "Push2RateLimitError" && server) {
            // Each limit in a row lasts longer (akshare: about 5 minutes at first, 40 or more when repeated),
            // so each rest doubles, up to an hour; a limit an hour after the last starts over.
            const before = resting.get(server);
            const times = before && Date.now() - before.until < 60 * 60_000 ? before.times + 1 : 1;
            resting.set(server, {
              until: Date.now() + Math.min(EASTMONEY_REST_MS * 2 ** (times - 1), 60 * 60_000),
              times,
            });
          }
          waiting.reject(failure(message.error));
        }
      });
      started.stderr.setEncoding("utf8");
      started.stderr.on("data", (chunk: string) => {
        stderr.push(chunk);
        if (stderr.length > 20) stderr.shift();
      });
      started.on("error", (error: NodeJS.ErrnoException) => {
        state =
          error.code === "ENOENT"
            ? { kind: "missing", reason: `Python was not found at ${python}` }
            : { kind: "failed", reason: errorText(error) };
        settle(state);
        drop(state.reason);
      });
      started.on("exit", (code, signal) => {
        if (child === started) child = undefined;
        if (state.kind === "starting" || state.kind === "ready") {
          const tail = stderr.join("").trim().split("\n").slice(-3).join(" ");
          state = {
            kind: "failed",
            reason: `the akshare process ended (${signal ?? code})${tail ? `: ${tail}` : ""}`,
          };
        }
        settle(state);
        drop(
          state.kind === "missing" || state.kind === "failed" ? state.reason : "the akshare process ended",
        );
      });
    });
    hold(false);
  };

  const drop = (reason: string) => {
    for (const [id, waiting] of pending) {
      pending.delete(id);
      waiting.reject(
        new DataError("unavailable", `akshare could not answer (${reason})`, { source: SOURCE }),
      );
    }
  };

  launch();

  return {
    async call(fn, args, signal) {
      if (closed) throw new DataError("not_configured", "akshare is closed", { source: SOURCE });
      return keep(request(fn, args, signal));
    },
    keep,
    background(fn, args) {
      if (closed)
        return Promise.reject(new DataError("not_configured", "akshare is closed", { source: SOURCE }));
      return request(fn, args);
    },
    ready: () => readiness,
    state: () => state,
    close() {
      closed = true;
      drop("the app is closing");
      child?.stdin.end();
      child?.kill();
      child = undefined;
    },
  };

  async function keep<T>(work: Promise<T>): Promise<T> {
    if (active++ === 0) hold(true);
    try {
      return await work;
    } finally {
      if (--active === 0) hold(false);
    }
  }

  async function request(fn: AllowedFunction, args: Record<string, unknown>, signal?: AbortSignal) {
    // A process that died is started again once; one that never had akshare is not.
    if (!child && state.kind === "failed" && restarts < 1) {
      restarts++;
      launch();
    }
    const server = EASTMONEY_PUSH2[fn];
    const rests = server ? (resting.get(server)?.until ?? 0) : 0;
    if (Date.now() < rests) {
      throw new DataError(
        "unavailable",
        `Eastmoney is limiting this computer's requests; not asked again until ${new Intl.DateTimeFormat("en-GB", { timeZone: MARKET_ZONE, hour: "2-digit", minute: "2-digit" }).format(rests)} Beijing time`,
        { source: SOURCE },
      );
    }
    const now = await readiness;
    if (now.kind === "missing") throw new DataError("not_configured", now.reason, { source: SOURCE });
    if (now.kind !== "ready" || !child) {
      throw new DataError("unavailable", now.kind === "failed" ? now.reason : "akshare is not running", {
        source: SOURCE,
      });
    }
    const running = child;
    const id = nextId++;
    const allowedMs = SLOW_FUNCTIONS[fn] ?? timeoutMs;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        settle();
        reject(
          new DataError("unavailable", `akshare.${fn} took longer than ${allowedMs / 1000}s`, {
            source: SOURCE,
          }),
        );
      }, allowedMs);
      const onAbort = () => {
        settle();
        reject(new DataError("unavailable", "the request was cancelled", { source: SOURCE }));
      };
      const settle = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        pending.delete(id);
      };
      if (signal?.aborted) return onAbort();
      signal?.addEventListener("abort", onAbort, { once: true });
      pending.set(id, {
        fn,
        resolve: (value) => {
          settle();
          resolve(value);
        },
        reject: (error) => {
          settle();
          reject(error);
        },
      });
      running.stdin.write(`${JSON.stringify({ id, fn, args })}\n`);
    });
  }
}

/** A Python exception as a DataError: a refused name is ours; anything else is the source's. */
function failure(error: unknown): DataError {
  const { type, message } = (error ?? {}) as { type?: string; message?: string };
  const text = `akshare: ${type ?? "Error"}: ${message ?? ""}`.trim();
  if (type === "PermissionError") return new DataError("invalid", text, { source: SOURCE, retry: "never" });
  // A missing column or key, or a TypeError on a None, means the site changed what it serves: the
  // source's failure, not the market's.
  // An empty answer is read as no data by the provider, which knows what it asked for.
  return new DataError("unavailable", text, { source: SOURCE });
}

/** Rows of a table as records by column name. */
export function records(data: unknown): Record<string, unknown>[] {
  const table = data as Partial<Table> | null;
  if (!table || !Array.isArray(table.columns) || !Array.isArray(table.rows)) {
    throw new DataError("unavailable", "akshare answered in a form we do not read", { source: SOURCE });
  }
  const columns = table.columns;
  return table.rows.map((row) => Object.fromEntries(columns.map((column, i) => [column, row[i] ?? null])));
}
