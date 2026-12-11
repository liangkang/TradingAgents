// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, test } from "bun:test";
import type { AkshareBridge } from "../../src/data/akshare/bridge.ts";
import { cleaned, readable, sectionText } from "../../src/data/akshare/filing-text.ts";
import { filings } from "../../src/data/akshare/filings.ts";
import type { CodeNames } from "../../src/data/akshare/names.ts";

const HEAD = "贵州茅台酒股份有限公司 2025 年年度报告";

/** An annual report's pages as pypdf gives them: a running head, page numbers, the contents, the body. */
const PAGES = [
  `${HEAD}\n1 / 6\n目录\n第一节 释义 ........................ 2\n第三节 管理层讨论与分析 .............. 3\n第八节 财务报告 .................. 5`,
  `${HEAD}\n2 / 6\n第一节 释义\n本报告中，除非文义另有所指。`,
  `${HEAD}\n3 / 6\n第三节 管理层讨论与分析\n一、报告期内公司从事的业务情况\n公司主要业务是茅台酒及系列酒的生产与销售，主导产品贵州茅台酒是我国大曲酱香型白酒的\n鼻祖和典型代表。\n二、报告期内公司所处行业情况\n详见行业格局。`,
  `${HEAD}\n4 / 6\n三、经营情况讨论与分析\n营业收入 1,000.00 2.50\n利润总额 800.00 1.20\n（四）可能面对的风险\n一是宏观经济风险；二是安全风险。\n（五）其他\n无。`,
  `${HEAD}\n5 / 6\n第八节 财务报告\n一、审计报告\n我们审计了财务报表。`,
  `${HEAD}\n6 / 6\n二、财务报表\n合并资产负债表`,
];

describe("an announcement's text", () => {
  const text = cleaned(PAGES);

  test("the running head and page numbers dropped, a printed line's break joined, a table's rows kept", () => {
    expect(text).not.toContain(HEAD);
    expect(text).not.toMatch(/^\d+ \/ 6$/m);
    expect(text).toContain("主导产品贵州茅台酒是我国大曲酱香型白酒的鼻祖和典型代表。");
    expect(text).toContain("营业收入 1,000.00 2.50\n利润总额 800.00 1.20");
  });

  test("a periodic report's parts, from the body and not the contents", () => {
    expect(sectionText(text, "mdna")).toStartWith("第三节 管理层讨论与分析\n一、报告期内公司从事的业务情况");
    expect(sectionText(text, "mdna")).not.toContain("第八节");
    expect(sectionText(text, "business")).toEndWith("详见行业格局。");
    expect(sectionText(text, "risk_factors")).toBe("（四）可能面对的风险\n一是宏观经济风险；二是安全风险。");
    expect(sectionText(text, "financial_statements")).toStartWith("第八节 财务报告");
    expect(sectionText(text, "full")).toBe(text);
    expect(sectionText("一则临时公告的正文。", "mdna")).toBeUndefined();
  });

  test("text whose fonts carry no map to characters is not read as text", () => {
    expect(readable(text)).toBe(true);
    expect(readable("Wֻ∉܋∉ ၵರ஼੝Ḹі ٺܢứྛದˢˢၘứྛࠇٺܢῠթٺܢṉọ")).toBe(false);
    expect(readable("   ")).toBe(false);
  });
});

describe("filing_section for an A-share", () => {
  const names = { peek: () => undefined } as unknown as CodeNames;
  const asked: { fn: string; args: Record<string, unknown> }[] = [];
  const bridge = {
    call: async (fn: string, args: Record<string, unknown>) => {
      asked.push({ fn, args });
      if (fn === "stock_zh_a_disclosure_report_cninfo") {
        return {
          columns: ["代码", "简称", "公告标题", "公告时间", "公告链接"],
          rows:
            args.category === "年报" || args.category === ""
              ? [
                  [
                    "600519",
                    "贵州茅台",
                    "贵州茅台2025年年度报告",
                    "2026-04-17",
                    "http://www.cninfo.com.cn/new/disclosure/detail?stockCode=600519&announcementId=1225114741",
                  ],
                ]
              : [],
        };
      }
      if (fn === "cninfo_pdf_pages") {
        return { columns: ["page", "text"], rows: PAGES.map((page, i) => [i + 1, page]) };
      }
      throw new Error(`no ${fn}`);
    },
  } as unknown as AkshareBridge;

  test("found by its id in the company's announcements, its PDF read by its day, a part answered whole", async () => {
    const source = filings(bridge, names, () => new Date("2026-12-10T08:00:00Z"));
    const part = await source.section(
      { symbol: "600519", accession: "1225114741", section: "risk_factors" },
      {},
    );
    expect(part).toMatchObject({
      form: "年报",
      accession: "1225114741",
      accepted_at: "2026-04-17",
      state: "available",
    });
    expect(part.content).toStartWith("（四）可能面对的风险");
    expect(asked.find((one) => one.fn === "cninfo_pdf_pages")?.args).toEqual({
      day: "2026-04-17",
      announcement_id: "1225114741",
    });
  });

  test("refusals: an id not found, not cninfo's, market_risk, a part the report lacks, after the as-of day", async () => {
    const source = filings(bridge, names, () => new Date("2026-12-10T08:00:00Z"));
    await expect(
      source.section({ symbol: "600519", accession: "1225999999", section: "full" }, {}),
    ).rejects.toMatchObject({ kind: "invalid" });
    await expect(
      source.section({ symbol: "600519", accession: "0000320193-26-000026", section: "mdna" }, {}),
    ).rejects.toMatchObject({ kind: "invalid" });
    await expect(
      source.section({ symbol: "600519", accession: "1225114741", section: "market_risk" }, {}),
    ).rejects.toMatchObject({ kind: "invalid" });
    const before = filings(bridge, names, () => new Date("2026-01-10T08:00:00Z"));
    await expect(
      before.section({ symbol: "600519", accession: "1225114741", section: "full" }, {}),
    ).rejects.toMatchObject({ kind: "invalid" });
  });
});
