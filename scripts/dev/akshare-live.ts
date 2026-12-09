// Live check of the akshare provider: starts the bridge and asks real sites. Needs network and akshare.
// Run: TRADINGAGENTS_PYTHON=~/.venvs/tradingagents-akshare/bin/python bun scripts/dev/akshare-live.ts

import { akshareEnvironment, PYTHON_ENV } from "../../src/cn/startup.ts";
import { startAkshare } from "../../src/data/akshare/bridge.ts";
import { akshareProvider } from "../../src/data/akshare/provider.ts";

const bridge = startAkshare(process.env[PYTHON_ENV] || "python3", { env: akshareEnvironment() });
const started = Date.now();
console.log("bridge:", await bridge.ready(), `${Date.now() - started}ms`);
const provider = akshareProvider(bridge);
const { quotes, priceHistory, instruments } = provider.capabilities;

async function timed(label: string, work: () => Promise<unknown>) {
  const at = Date.now();
  try {
    const result = await work();
    console.log(`\n== ${label} OK ${Date.now() - at}ms`);
    console.log(JSON.stringify(result, null, 1).slice(0, 1400));
  } catch (error) {
    console.log(`\n== ${label} FAIL ${Date.now() - at}ms`, (error as Error).name, (error as Error).message);
  }
}

await timed("daily XSHG:600519 forward", () =>
  priceHistory.daily("XSHG:600519", { from: "2026-11-25", to: "2026-12-07" }),
);
await timed("daily 000001 none", () =>
  priceHistory.daily("000001", { from: "2026-12-01", to: "2026-12-07", adjust: "none" } as never),
);
await timed("daily csi300", () =>
  priceHistory.daily("series:cn.equity_index.csi300", { from: "2026-12-01", to: "2026-12-07" }),
);
await timed("quote 600519.SS", () => quotes.quote("600519.SS"));
await timed("search 茅台", () => instruments.search("茅台", undefined));
await timed("search 沪深300", () => instruments.search("沪深300", undefined));
await timed("daily AAPL (expect unsupported)", () =>
  priceHistory.daily("AAPL", { from: "2026-12-01", to: "2026-12-07" }),
);
await timed("daily 510300 (expect invalid)", () =>
  priceHistory.daily("510300", { from: "2026-12-01", to: "2026-12-07" }),
);
bridge.close();
