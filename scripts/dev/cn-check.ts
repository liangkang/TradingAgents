// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * Self-check of China market data: runs every data tool akshare serves once, against the live sites, and
 * says which answered. Run it after upgrading akshare, after a rebase, or when a run's China data looks
 * wrong; China's sites change their pages often, and a broken one shows here first.
 *
 *   bun scripts/dev/cn-check.ts            all checks
 *   bun scripts/dev/cn-check.ts macro      only the checks whose label has "macro"
 *
 * Python is TRADINGAGENTS_PYTHON's (python3 when unset); only akshare is routed, so nothing falls back to
 * another source. Exits 1 when a check fails.
 */
import { startChinaData } from "../../src/cn/startup.ts";
import { akshareProvider } from "../../src/data/akshare/provider.ts";
import { PolymarketClient } from "../../src/data/polymarket/client.ts";
import { polymarketProvider } from "../../src/data/polymarket/provider.ts";
import { route } from "../../src/data/router.ts";
import { dataTools } from "../../src/tools/catalog.ts";
import { renderResult } from "../../src/tools/render.ts";

type Check = {
  label: string;
  tool: string;
  input: Record<string, unknown> | ((found: Found) => Record<string, unknown> | undefined);
  /** A refusal this kind is the right answer (what A-shares do not have). */
  refused?: string;
};
type Found = {
  article?: string | undefined;
  jin10Article?: string | undefined;
  annual?: string | undefined;
  webPage?: string | undefined;
};

const STOCK = "600519";
const CHECKS: Check[] = [
  { label: "find_instrument 茅台", tool: "find_instrument", input: { query: "茅台" } },
  {
    label: "quote stock and index",
    tool: "quote",
    input: { symbols: [STOCK, "series:cn.equity_index.csi300"] },
  },
  { label: "price_history forward", tool: "price_history", input: { symbol: STOCK, period: "1mo" } },
  {
    label: "price_history none",
    tool: "price_history",
    input: { symbol: STOCK, period: "5d", adjust: "none" },
  },
  {
    label: "price_history index",
    tool: "price_history",
    input: { symbol: "series:cn.equity_index.csi300", period: "1mo" },
  },
  {
    label: "statements income",
    tool: "statements",
    input: { symbol: STOCK, statement: "income_statement", periods: 3 },
  },
  {
    label: "statements balance",
    tool: "statements",
    input: { symbol: STOCK, statement: "balance_sheet", periods: 2 },
  },
  {
    label: "statements cash flow",
    tool: "statements",
    input: { symbol: STOCK, statement: "cash_flow", periods: 2 },
  },
  { label: "filings", tool: "filings", input: { symbol: STOCK, limit: 5 } },
  { label: "filings annual", tool: "filings", input: { symbol: STOCK, forms: ["年报"], limit: 3 } },
  {
    label: "filing_section annual mdna",
    tool: "filing_section",
    input: (found) =>
      found.annual ? { symbol: STOCK, accession: found.annual, section: "mdna" } : undefined,
  },
  {
    label: "filing_section annual risk_factors",
    tool: "filing_section",
    input: (found) =>
      found.annual ? { symbol: STOCK, accession: found.annual, section: "risk_factors" } : undefined,
  },
  { label: "news by stock", tool: "news", input: { symbol: STOCK } },
  {
    label: "news by stock months back (THS, with its key)",
    tool: "news",
    input: { symbol: STOCK, until: daysAgo(90) },
  },
  { label: "news market", tool: "news", input: {} },
  { label: "news market a week back", tool: "news", input: { until: weekAgo() } },
  { label: "news search jin10", tool: "news", input: { query: "美联储" } },
  {
    label: "article jin10 (read whole, found by the news search)",
    tool: "article",
    input: (found) => (found.jin10Article ? { id: found.jin10Article } : undefined),
  },
  { label: "global_quotes jin10", tool: "global_quotes", input: {} },
  { label: "global_quotes by name", tool: "global_quotes", input: { codes: ["布伦特原油", "USDCNH"] } },
  {
    label: "article (read in the news list)",
    tool: "article",
    input: (found) => (found.article ? { id: found.article } : undefined),
    refused: "invalid",
  },
  { label: "find_instrument etf by name", tool: "find_instrument", input: { query: "沪深300ETF" } },
  { label: "quote etf (Shanghai, Shenzhen)", tool: "quote", input: { symbols: ["510300", "159915"] } },
  { label: "price_history etf", tool: "price_history", input: { symbol: "159915" } },
  {
    label: "cn_fundamentals etf Shanghai",
    tool: "cn_fundamentals",
    input: { symbol: "510300", view: "etf" },
  },
  {
    label: "cn_fundamentals etf Shenzhen",
    tool: "cn_fundamentals",
    input: { symbol: "159915", view: "etf" },
  },
  { label: "profile of an etf", tool: "profile", input: { symbol: "510300" }, refused: "invalid" },
  { label: "prediction_markets in English", tool: "prediction_markets", input: { topic: "China tariffs" } },
  {
    label: "prediction_markets in Chinese (refused)",
    tool: "prediction_markets",
    input: { topic: "美联储降息" },
    refused: "invalid",
  },
  { label: "web_search", tool: "web_search", input: { query: "德明利 客户", count: 5 } },
  {
    label: "web_search for a price (refused: quote's)",
    tool: "web_search",
    input: { query: "德明利 股价" },
    refused: "invalid",
  },
  {
    label: "web_search read (a page the search found)",
    tool: "web_search",
    input: (found) => (found.webPage ? { read: found.webPage } : undefined),
  },
  { label: "profile", tool: "profile", input: { symbol: STOCK } },
  { label: "estimates", tool: "estimates", input: { symbol: STOCK } },
  { label: "corporate_actions", tool: "corporate_actions", input: { symbol: STOCK } },
  { label: "ownership top holders", tool: "ownership", input: { symbol: STOCK, view: "institutional" } },
  ...[
    "cn.cpi_yoy",
    "cn.ppi_yoy",
    "cn.pmi_manufacturing",
    "cn.m2_yoy",
    "cn.social_financing",
    "cn.retail_sales_yoy",
    "cn.gdp_ytd_yoy",
    "cn.lpr_1y",
    "cn.shibor_3m",
    "cn.cgb_10y",
    "cn.usdcny",
  ].map((series) => ({ label: `macro ${series}`, tool: "macro_series", input: { series, periods: 3 } })),
  ...[
    "equity_summary",
    "indices",
    "sectors",
    "gainers",
    "losers",
    "most_active",
    "yield_curve",
    "sector_rotation",
    "macro",
  ].map((view) => ({ label: `markets ${view}`, tool: "markets", input: { view } })),
  { label: "cn_fundamentals segments", tool: "cn_fundamentals", input: { symbol: STOCK, view: "segments" } },
  {
    label: "cn_fundamentals earnings_notices",
    tool: "cn_fundamentals",
    input: { symbol: STOCK, view: "earnings_notices" },
  },
  {
    label: "cn_fundamentals valuation",
    tool: "cn_fundamentals",
    input: { symbol: STOCK, view: "valuation" },
  },
  {
    label: "cn_fundamentals industry",
    tool: "cn_fundamentals",
    input: { symbol: STOCK, view: "industry" },
  },
  { label: "economic_calendar", tool: "economic_calendar", input: { min_importance: 3 } },
  { label: "cn_events unlocks", tool: "cn_events", input: { symbol: "688981", view: "unlocks" } },
  {
    label: "cn_events insider_trades sse",
    tool: "cn_events",
    input: { symbol: STOCK, view: "insider_trades" },
  },
  {
    label: "cn_events insider_trades szse",
    tool: "cn_events",
    input: { symbol: "000001", view: "insider_trades" },
  },
  { label: "cn_events pledges", tool: "cn_events", input: { symbol: "000002", view: "pledges" } },
  { label: "cn_events pledges none", tool: "cn_events", input: { symbol: STOCK, view: "pledges" } },
  { label: "cn_flows margin sse", tool: "cn_flows", input: { symbol: STOCK, view: "margin" } },
  { label: "cn_flows margin szse", tool: "cn_flows", input: { symbol: "000001", view: "margin" } },
  { label: "cn_flows fund_flow", tool: "cn_flows", input: { symbol: STOCK, view: "fund_flow" } },
  { label: "cn_flows dragon_tiger", tool: "cn_flows", input: { symbol: "688981", view: "dragon_tiger" } },
  { label: "cn_flows block_trades", tool: "cn_flows", input: { symbol: "688981", view: "block_trades" } },
  { label: "cn_flows limit_pools", tool: "cn_flows", input: { view: "limit_pools" } },
  {
    label: "cn_flows moves (THS, with its key)",
    tool: "cn_flows",
    input: { symbol: "300308", view: "moves" },
  },
  {
    label: "cn_flows dragon_tiger_list (THS, with its key)",
    tool: "cn_flows",
    input: { view: "dragon_tiger_list" },
  },
  { label: "cn_flows concepts", tool: "cn_flows", input: { view: "concepts" } },
  { label: "cn_flows popularity", tool: "cn_flows", input: { symbol: "001309", view: "popularity" } },
  { label: "cn_flows hot_rank", tool: "cn_flows", input: { view: "hot_rank" } },
  { label: "Hong Kong search", tool: "find_instrument", input: { query: "腾讯" } },
  { label: "Hong Kong quote", tool: "quote", input: { symbols: ["XHKG:0700"] } },
  {
    label: "Hong Kong history",
    tool: "price_history",
    input: {
      symbol: "0700.HK",
      period: "5d",
      end: new Date().toISOString().slice(0, 10),
      adjust: "none",
    },
  },
  {
    label: "Hong Kong statements",
    tool: "statements",
    input: { symbol: "XHKG:0700", statement: "income_statement", period_type: "cumulative", periods: 2 },
  },
  { label: "Hong Kong profile", tool: "profile", input: { symbol: "XHKG:0700" } },
  { label: "A/H premium", tool: "cn_fundamentals", input: { symbol: "600036", view: "ah_premium" } },
];

const only = process.argv[2];
const clock = () => new Date();
const bridge = startChinaData();
const akshare = akshareProvider(bridge, { now: clock });
const tools = new Map(
  dataTools(
    route({ akshare, polymarket: polymarketProvider(new PolymarketClient()) }).capabilities,
    clock,
    akshare,
  ).map(([, tool]) => [tool.name, tool]),
);
const found: Found = {};
let failed = 0;
const started = Date.now();
console.log(
  `python ${process.env.TRADINGAGENTS_PYTHON || "python3"}: ${await bridge
    .ready()
    .then(
      (state) =>
        state.kind === "ready" ? "ready" : `${state.kind}: ${"reason" in state ? state.reason : ""}`,
      String,
    )}`,
);

// One at a time: Eastmoney limits how fast one address may ask.
for (const check of CHECKS.filter((one) => !only || one.label.includes(only))) {
  const tool = tools.get(check.tool);
  const input = typeof check.input === "function" ? check.input(found) : check.input;
  if (!tool || tool.kind === "control") {
    failed++;
    console.log(`FAIL  ${check.label}: no data tool ${check.tool}`);
    continue;
  }
  if (!input) {
    console.log(`SKIP  ${check.label}: an earlier check found nothing to read`);
    continue;
  }
  const at = Date.now();
  try {
    const parsed = tool.input.parse(input);
    const answer = await tool.run(parsed, { signal: AbortSignal.timeout(120_000), clock });
    if (!("payload" in answer)) throw new Error("not a data answer");
    remember(check.tool, answer.payload);
    if (check.refused) throw new Error(`answered, though ${check.refused} was expected`);
    const text = renderResult({
      id: "e1",
      tool: tool.name,
      label: tool.label?.(parsed as never, answer.payload as never) ?? "",
      provenance: answer.provenance,
      payload: answer.payload,
      ...(tool.render ? { render: tool.render } : {}),
      ...(tool.table ? { table: tool.table } : {}),
    });
    const line =
      text.split("\n").find((one) => one.trim() && !/^(\[|source:|sources:)/i.test(one.trim())) ?? "";
    console.log(`OK    ${check.label} (${Date.now() - at} ms): ${line.trim().slice(0, 110)}`);
  } catch (error) {
    const kind = (error as { kind?: string }).kind;
    if (check.refused && kind === check.refused) {
      console.log(`OK    ${check.label} (${Date.now() - at} ms): refused as expected (${kind})`);
      continue;
    }
    failed++;
    console.log(
      `FAIL  ${check.label} (${Date.now() - at} ms): ${kind ? `${kind}: ` : ""}${String((error as Error).message ?? error).slice(0, 300)}`,
    );
  }
}
console.log(
  `\n${failed ? `${failed} failed` : "all passed"} in ${Math.round((Date.now() - started) / 1000)} s`,
);
bridge.close();
process.exit(failed ? 1 : 0);

/** A week before today, as a date. */
function weekAgo(): string {
  return new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
}

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
}

/** What later checks read: an article's id, and a Jin10 article's. */
function remember(tool: string, payload: unknown) {
  if (tool === "filings") {
    const listed = (payload as { announcements?: { title: string; form: string; accession: string }[] })
      .announcements;
    found.annual ??= listed?.find((one) => one.form === "年报" && !/摘要|英文/.test(one.title))?.accession;
  }
  if (tool === "web_search") {
    found.webPage ??= (payload as { data?: { pages?: { id: string }[] } }).data?.pages?.[0]?.id;
  }
  if (tool === "news") {
    const ids = [...JSON.stringify(payload).matchAll(/"id":"([^"]+)"/g)].map((match) => match[1] as string);
    found.jin10Article ??= ids.find((id) => id.startsWith("jin10:news:"));
    found.article ??= ids.find((id) => !id.startsWith("jin10:"));
  }
}
