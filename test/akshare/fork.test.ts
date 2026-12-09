// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, test } from "bun:test";
import { calendarContext } from "../../src/cn/calendar.ts";
import { AKSHARE_PROXY_ENV, akshareEnvironment } from "../../src/cn/startup.ts";
import { ROUTES as UPSTREAM } from "../../src/data/routes.ts";
import { ROUTES } from "../../src/data/routes-cn.ts";

describe("routes overlay", () => {
  test("akshare comes first where it serves China, and upstream's chain follows unchanged", () => {
    expect(ROUTES.quotes).toEqual(["akshare", ...UPSTREAM.quotes]);
    expect(ROUTES.statements[0]).toBe("akshare");
    expect(ROUTES.markets[0]).toBe("akshare");
  });
  test("capabilities akshare does not serve keep upstream's chain", () => {
    expect(ROUTES.technicals).toEqual(UPSTREAM.technicals);
    expect(ROUTES.predictionMarkets).toEqual(UPSTREAM.predictionMarkets);
  });
  test("every upstream capability is routed", () => {
    expect(Object.keys(ROUTES).sort()).toEqual(Object.keys(UPSTREAM).sort());
  });
});

describe("akshare's environment", () => {
  const app = { HTTPS_PROXY: "http://127.0.0.1:1", http_proxy: "x", PATH: "/bin" };
  test("goes direct: the proxy is removed, the rest kept", () => {
    expect(akshareEnvironment(app)).toEqual({ PATH: "/bin" });
  });
  test("keeps the proxy when asked", () => {
    const keep = { ...app, [AKSHARE_PROXY_ENV]: "keep" };
    expect(akshareEnvironment(keep)).toEqual(keep);
  });
});

describe("calendar", () => {
  test("is Beijing's: 23:30 UTC is already the next day", () => {
    expect(calendarContext(new Date("2026-12-08T23:30:00Z"))).toContain("today is Wednesday 2026-12-09");
  });
});
