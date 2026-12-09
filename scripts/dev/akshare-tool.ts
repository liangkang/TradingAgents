// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * Run one data tool against live akshare and print what the model would read:
 *   bun scripts/dev/akshare-tool.ts statements '{"symbol":"600519","statement":"income_statement"}'
 * Python is TRADINGAGENTS_PYTHON's (python3 when unset); only akshare is routed.
 */
import { startChinaData } from "../../src/cn/startup.ts";
import { akshareProvider } from "../../src/data/akshare/provider.ts";
import { route } from "../../src/data/router.ts";
import { dataTools } from "../../src/tools/catalog.ts";
import { renderResult } from "../../src/tools/render.ts";

const [name, json = "{}"] = process.argv.slice(2);
const clock = () => new Date();
const bridge = startChinaData();
const akshare = akshareProvider(bridge, { now: clock });
const { capabilities } = route({ akshare });
const tool = dataTools(capabilities, clock, akshare).find(([, one]) => one.name === name)?.[1];
if (!tool) throw new Error(`no data tool ${name}`);
const started = Date.now();
try {
  const input = tool.input.parse(JSON.parse(json));
  const answer = await tool.run(input, { signal: new AbortController().signal, clock });
  if (!("payload" in answer)) throw new Error("not a data answer");
  const label = tool.label?.(input as never, answer.payload as never) ?? "";
  console.log(
    renderResult({
      id: "e1",
      tool: tool.name,
      label,
      provenance: answer.provenance,
      payload: answer.payload,
      ...(tool.render ? { render: tool.render } : {}),
      ...(tool.table ? { table: tool.table } : {}),
    }),
  );
} catch (error) {
  console.log("FAILED", error);
}
console.log(`\n(${Date.now() - started} ms)`);
bridge.close();
