// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * The China overlay on the built-in agents and skills (docs/cn-market.md): they stay as upstream wrote
 * them (src/agents/builtin.generated.ts), and are changed here as the catalog is assembled.
 *
 * - Skills: where a skill's words assume the US (SPY, Treasury yields, 10-Qs), the China counterpart is
 *   added beside them (`SKILL_PATCHES`; a test checks every one still finds its text).
 * - Agents: the China tools each specialist is given (`AGENT_TOOLS`).
 */
import type { AgentFile } from "../agents/agent-file.js";
import type { SkillFile } from "../agents/skill-file.js";

type Patch = readonly [string, string];

/** Per skill: upstream's words in its description and body, and what they become. */
/** How cases are weighed: a run once took every case's low end, then changed two inputs at once to test it. */
const SCENARIO_RULES =
  "a case given as a range is weighed at its midpoint, the same way in every case, by calc from the numbers shown; a second weighting changes the probabilities only, which still sum to 1; and a claim about what the price implies is checked by calc against the market value";

export const SKILL_PATCHES: Readonly<
  Record<string, { description?: readonly Patch[]; body?: readonly Patch[] }>
> = {
  "dcf-valuation": {
    body: [
      [
        "a year of daily bars for the company and SPY, and the 10-year Treasury yield from macro_series.",
        "a year of daily bars for the company and SPY (for an A-share, the CSI 300: series:cn.equity_index.csi300), and the 10-year Treasury yield from macro_series (for an A-share, cn.cgb_10y, China's 10-year government bond yield).",
      ],
    ],
  },
  "earnings-review": {
    body: [
      [
        "filings finds the latest 10-Q or 10-K and its period.",
        "filings finds the latest 10-Q or 10-K and its period (for an A-share, its latest periodic report: 年报, 半年报, 一季报 or 三季报).",
      ],
      ["(quarterly; annual for a 10-K)", "(quarterly; annual for a 10-K or an A-share's 年报)"],
    ],
  },
  "portfolio-review": {
    body: [
      [
        "(SPY for US stocks)",
        "(SPY for US stocks, the CSI 300, series:cn.equity_index.csi300, for A-shares)",
      ],
      [
        "A Treasury bill yield from macro_series gives the risk-free rate",
        "A Treasury bill yield from macro_series (for A-shares, cn.shibor_3m or cn.cgb_2y) gives the risk-free rate",
      ],
    ],
  },
  "risk-assessment": {
    body: [
      [
        "(SPY for a US stock)",
        "(SPY for a US stock, the CSI 300, series:cn.equity_index.csi300, for an A-share)",
      ],
      [
        "A Treasury bill yield from macro_series gives the risk-free rate",
        "A Treasury bill yield from macro_series (for an A-share, cn.shibor_3m or cn.cgb_2y) gives the risk-free rate",
      ],
    ],
  },
  "full-analysis": {
    body: [
      [
        "the range of outcomes (scenario-analysis),",
        `the range of outcomes (scenario-analysis; ${SCENARIO_RULES}),`,
      ],
      [
        "What was missing is part of the answer.",
        "What was missing is part of the answer, a specialist's gaps too: data that failed to answer is named, not passed over. A source's estimate (主力资金, fund flow by order size) is called one wherever it is given, and a figure from during a session carries its time.",
      ],
    ],
  },
  "scenario-analysis": {
    body: [
      [
        "stated without support they add false precision.",
        `stated without support they add false precision. In weighing them, ${SCENARIO_RULES}.`,
      ],
    ],
  },
  "macro-outlook": {
    description: [
      [
        "The state of the US economy and the markets' macro picture:",
        "The state of an economy (China's by default, the US's when the user names it) and the markets' macro picture:",
      ],
    ],
    body: [
      [
        "For policy expectations,",
        "For China (the default): markets gives macro (China's latest indicators) and yield_curve (the ChinaBond curve); macro_series gives China's series by key (cn.cpi_yoy, cn.ppi_yoy, cn.pmi_manufacturing, cn.m2_yoy, cn.social_financing, cn.retail_sales_yoy, cn.gdp_ytd_yoy, cn.lpr_1y, cn.cgb_10y, cn.usdcny); central_banks, rate_indicators, tips_breakevens and volatility are the US's. For policy expectations,",
      ],
    ],
  },
};

/** Per agent: the China tools it is given beside upstream's. */
export const AGENT_TOOLS: Readonly<Record<string, readonly string[]>> = {
  equity: ["cn_fundamentals", "web_search"],
  risk: ["cn_events", "web_search"],
  quant: ["cn_flows"],
  macro: ["cn_flows", "economic_calendar", "global_quotes"],
};

/** The built-in skills with the China overlay. */
export function chinaSkills<T extends SkillFile>(skills: readonly T[]): T[] {
  return skills.map((skill) => {
    const patches = SKILL_PATCHES[skill.name];
    if (!patches) return skill;
    // A patch whose text upstream changed is left out here; the overlay's test fails for it.
    return {
      ...skill,
      description: applied(skill.description, patches.description),
      body: applied(skill.body, patches.body),
    };
  });
}

/** The built-in agents with the China overlay. */
export function chinaAgents<T extends AgentFile>(agents: readonly T[]): T[] {
  return agents.map((agent) => {
    const tools = AGENT_TOOLS[agent.name];
    return tools
      ? { ...agent, tools: [...agent.tools, ...tools.filter((tool) => !agent.tools.includes(tool))] }
      : agent;
  });
}

function applied(text: string, patches: readonly Patch[] | undefined): string {
  return (patches ?? []).reduce((result, [from, to]) => result.replace(from, to), text);
}
