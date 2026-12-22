// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * JSON-RPC 2.0 as the Agent Client Protocol carries it over stdio: one JSON message a line. The agent
 * answers the client's requests, takes its notifications, and sends notifications and requests of its own.
 */
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { APP_NAME, errorText } from "../contracts/index.js";

/** The error codes JSON-RPC defines, and the protocol's own for a client that must sign in first. */
export const RPC = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  authRequired: -32000,
} as const;

/** A request refused with a code the client reads, and a message a person reads. */
export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

type Id = string | number | null;
type Handler = (params: unknown) => unknown;

/** Where messages go: a Node writable stream, or anything that takes a line. */
export type Sink = { write(text: string): unknown };

export type Peer = {
  notify(method: string, params: unknown): void;
  /** Ask the client; an abort stops the wait. */
  request(method: string, params: unknown, signal: AbortSignal): Promise<unknown>;
  /** Take the client's answer to a request. */
  answered(message: { id?: Id; result?: unknown; error?: { message?: unknown } }): void;
};

/**
 * Read messages from `input` until it ends, answering each request by its handler and handing each
 * notification to its own. Requests run side by side: a running prompt must not hold up the cancel that
 * stops it. Once the input has ended `ended` is called, and this resolves when every answer is written.
 */
export async function serve(
  input: Readable,
  output: Sink,
  handlers: {
    requests: Record<string, Handler>;
    notifications: Record<string, (params: unknown) => void>;
    answered?: Peer["answered"];
    ended?: () => void;
  },
): Promise<void> {
  const send = (message: object) => output.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const answer = async (id: Id, handler: Handler | undefined, params: unknown, method: string) => {
    try {
      if (!handler) throw new RpcError(RPC.methodNotFound, `Method not found: ${method}`);
      send({ id, result: (await handler(params)) ?? null });
    } catch (error) {
      const code = error instanceof RpcError ? error.code : RPC.internal;
      send({ id, error: { code, message: errorText(error) } });
    }
  };
  const running = new Set<Promise<void>>();
  const lines = createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY });
  for await (const line of lines) {
    if (!line.trim()) continue;
    let message: { id?: Id; method?: unknown; params?: unknown };
    try {
      message = JSON.parse(line);
    } catch {
      send({ id: null, error: { code: RPC.parse, message: "Parse error" } });
      continue;
    }
    if (typeof message !== "object" || message === null) {
      send({ id: null, error: { code: RPC.invalidRequest, message: "Invalid request" } });
      continue;
    }
    const { id, method, params } = message;
    if (typeof method !== "string") {
      handlers.answered?.(message);
      continue;
    }
    if (id === undefined) {
      try {
        handlers.notifications[method]?.(params);
      } catch {
        // A notification has no answer to carry its failure.
      }
      continue;
    }
    const handled = answer(
      id,
      Object.hasOwn(handlers.requests, method) ? handlers.requests[method] : undefined,
      params,
      method,
    );
    running.add(handled);
    void handled.finally(() => running.delete(handled));
  }
  handlers.ended?.();
  await Promise.all(running);
}

/** A peer that sends notifications and requests to `output`. */
export function peerOf(output: Sink): Peer {
  const waiting = new Map<Id, { resolve(value: unknown): void; reject(error: Error): void }>();
  let nextId = 0;
  return {
    async request(method, params, signal) {
      signal.throwIfAborted();
      const id = `${APP_NAME}-${++nextId}`;
      let stop = () => {};
      try {
        return await new Promise((resolve, reject) => {
          stop = () => reject(new Error("cancelled"));
          signal.addEventListener("abort", stop, { once: true });
          waiting.set(id, { resolve, reject });
          output.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
        });
      } finally {
        signal.removeEventListener("abort", stop);
        waiting.delete(id);
      }
    },
    answered({ id, result, error }) {
      const one = waiting.get(id ?? null);
      if (error) one?.reject(new Error(String(error.message ?? "the client answered with an error")));
      else one?.resolve(result);
    },
    notify: (method, params) => output.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`),
  };
}
