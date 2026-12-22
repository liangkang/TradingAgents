// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, test } from "bun:test";
import { ADJUSTED_CASH, DESCRIPTION_PATCHES } from "../../src/cn/tools.ts";
import { CASH_UNIT } from "../../src/data/akshare/actions.ts";
import type { Capabilities } from "../../src/data/capabilities.ts";
import { DATA_TOOLS, dataTools } from "../../src/tools/catalog.ts";

const clock = () => new Date("2026-12-09T02:00:00Z");
const upstream = new Map(DATA_TOOLS.map((entry) => [entry.name, entry.make({} as Capabilities, clock)]));

describe("tool overlay", () => {
  test("every description patch still finds upstream's words (when one fails, upstream changed them)", () => {
    for (const [name, patches] of Object.entries(DESCRIPTION_PATCHES)) {
      const tool = upstream.get(name);
      expect(tool, name).toBeDefined();
      for (const [from] of patches) expect(tool?.description, `${name}: ${from}`).toContain(from);
    }
  });

  test("the catalog's tools carry the patches", () => {
    const statements = dataTools({} as Capabilities, clock).find(
      ([, tool]) => tool.name === "statements",
    )?.[1];
    expect(statements?.description).toContain("A-shares");
    expect(
      statements?.input.safeParse({
        symbol: "600519",
        statement: "income_statement",
        period_type: "cumulative",
      }).success,
    ).toBe(true);
  });
});

describe("A-share period labels", () => {
  test("by the calendar, naming the reports", async () => {
    const { chinaLabel } = await import("../../src/cn/tools.ts");
    expect(chinaLabel("2026-09-30", "quarterly")).toBe("Q3 2026, its own three months (三季报 less 半年报)");
    expect(chinaLabel("2026-03-31", "quarterly")).toBe("Q1 2026 (一季报)");
    expect(chinaLabel("2026-09-30", "cumulative")).toBe("January to September 2026 (三季报)");
    expect(chinaLabel("2025-12-31", "annual")).toBe("fiscal year 2025 (年报)");
    expect(chinaLabel("2026-06-30", "point")).toBe("2026-06-30 (半年报)");
  });
});

describe("price_history adjust", () => {
  test("goes to akshare with the request; refused for another market's security", async () => {
    const { requested } = await import("../../src/data/akshare/request.ts");
    const seen: unknown[] = [];
    const data = {
      priceHistory: {
        daily: async () => {
          seen.push(requested().adjust);
          throw new Error("stop here");
        },
      },
    } as unknown as Capabilities;
    const tool = dataTools(data, clock).find(([, one]) => one.name === "price_history")?.[1];
    if (!tool || tool.kind === "control") throw new Error("no price_history tool");
    const signal = new AbortController().signal;
    const ask = (input: object) => tool.run(tool.input.parse(input), { signal, clock } as never);
    await expect(ask({ symbol: "600519", adjust: "none" })).rejects.toThrow("stop here");
    await expect(ask({ symbol: "600519" })).rejects.toThrow("stop here");
    expect(seen).toEqual(["none", undefined]);
    await expect(ask({ symbol: "AAPL", adjust: "none" })).rejects.toMatchObject({ kind: "invalid" });
  });
});

describe("agent and skill overlay", () => {
  test("every skill patch still finds upstream's words (when one fails, upstream changed them)", async () => {
    const { BUILTIN_SKILLS } = await import("../../src/agents/builtin.generated.ts");
    const { SKILL_PATCHES } = await import("../../src/cn/agents.ts");
    for (const [name, patches] of Object.entries(SKILL_PATCHES)) {
      const skill = BUILTIN_SKILLS.find((one) => one.name === name);
      expect(skill, name).toBeDefined();
      for (const [from] of patches.description ?? [])
        expect(skill?.description, `${name}: ${from}`).toContain(from);
      for (const [from] of patches.body ?? []) expect(skill?.body, `${name}: ${from}`).toContain(from);
    }
  });

  test("the catalog's skills carry the patches", async () => {
    const { builtinCatalog } = await import("../../src/agents/catalog.ts");
    const skills = builtinCatalog().skills;
    expect(skills.find((one) => one.name === "macro-outlook")?.description).toContain("China's by default");
    expect(skills.find((one) => one.name === "risk-assessment")?.body).toContain(
      "series:cn.equity_index.csi300",
    );
  });
});

describe("prediction_markets in English", () => {
  test("a Chinese topic is refused with how to write it, before Polymarket is asked; English goes on", async () => {
    const asked: string[] = [];
    const data = {
      predictionMarkets: {
        search: async (topic: string) => {
          asked.push(topic);
          return { data: { open: [], dropped: 0, more: false }, source: "Polymarket" };
        },
      },
    } as unknown as Capabilities;
    const tool = dataTools(data, clock).find(([, one]) => one.name === "prediction_markets")?.[1];
    if (!tool || tool.kind === "control") throw new Error("no prediction_markets tool");
    expect(tool.description).toContain("write the topic in English");
    const signal = new AbortController().signal;
    const context = { signal } as Parameters<typeof tool.run>[1];
    await expect(tool.run({ topic: "美联储降息", limit: 6 }, context)).rejects.toMatchObject({
      kind: "invalid",
      message: expect.stringContaining("Fed rate cut"),
    });
    expect(asked).toEqual([]);
    await tool.run({ topic: "Fed rate cut", limit: 6 }, context).catch(() => undefined);
    expect(asked).toEqual(["Fed rate cut"]);
  });
});

describe("corporate_actions cash", () => {
  const payload = (unit: string) => ({
    symbol: "600519",
    instrument: "x",
    actions: [{ ex_date: "2026-06-26", action_type: "dividend", value: 2.5, unit, revised: false }],
    through: null,
    stale: null,
  });
  const tool = dataTools({} as Capabilities, clock).find(([, one]) => one.name === "corporate_actions")?.[1];
  const text = (unit: string) => tool?.render?.(payload(unit), { room: 5000 }).join("\n") ?? "";

  test("an A-share's reads as paid, another source's as upstream says", () => {
    expect(text(CASH_UNIT)).not.toContain(ADJUSTED_CASH);
    expect(text(CASH_UNIT)).toContain("as paid, not adjusted for later splits");
    expect(text("USD")).toContain(ADJUSTED_CASH);
  });
});
