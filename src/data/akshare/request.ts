// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * What a tool call asks of akshare beyond what upstream's capabilities carry: an upstream tool builds its
 * own data calls, so the China overlay cannot add an argument to them. It runs the tool within a request
 * instead, and akshare reads the request where it answers. Other sources never see it.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { Adjust } from "./prices.js";

export type ChinaRequest = {
  /** How A-share daily prices are adjusted (price_history's `adjust`). */
  adjust?: Adjust;
};

const current = new AsyncLocalStorage<ChinaRequest>();

/** `work` run as one request with `request`'s options. */
export function withRequest<T>(request: ChinaRequest, work: () => T): T {
  return current.run(request, work);
}

/** The options of the request this call is part of; none outside one. */
export function requested(): ChinaRequest {
  return current.getStore() ?? {};
}
