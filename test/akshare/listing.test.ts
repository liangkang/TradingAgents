import { describe, expect, test } from "bun:test";
import { chinaInstrument, listingOf, priced, sinaSymbol } from "../../src/data/akshare/listing.ts";
import { DataError } from "../../src/data/errors.ts";

const kindOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return error instanceof DataError ? error.kind : "other";
  }
  return "none";
};

describe("chinaInstrument", () => {
  test("the canonical key and every alias name one listing", () => {
    for (const key of ["XSHG:600519", "600519.SS", "600519.SH", "600519", "security:XSHG:600519"]) {
      expect(chinaInstrument(key)).toEqual({
        kind: "listing",
        venue: "XSHG",
        code: "600519",
        key: "XSHG:600519",
      });
    }
    expect(chinaInstrument("000001.SZ")?.key).toBe("XSHE:000001");
    expect(chinaInstrument("300750")?.key).toBe("XSHE:300750");
    expect(chinaInstrument("688981")?.key).toBe("XSHG:688981");
  });

  test("a bare 000001 is Ping An Bank, never the SSE Composite", () => {
    expect(chinaInstrument("000001")?.key).toBe("XSHE:000001");
  });

  test("indices are series", () => {
    expect(chinaInstrument("series:cn.equity_index.csi300")).toMatchObject({
      kind: "index",
      code: "000300",
      exchange: "sh",
    });
  });

  test("other markets' instruments are not China's", () => {
    for (const key of ["AAPL", "XNAS:AAPL", "XHKG:0700", "fx:USDCNY", "series:us.equity_index.sp500"]) {
      expect(chinaInstrument(key)).toBeUndefined();
    }
  });

  test("codes on A-share venues that are not A-share stocks are refused, not guessed", () => {
    for (const key of ["900901", "200002", "830799", "XSHE:600519", "XSHG:000001", "XSHE:510300"]) {
      expect(kindOf(() => chinaInstrument(key))).toBe("invalid");
    }
  });

  test("an ETF's code is a fund on its exchange: 5xxxxx in Shanghai, 159xxx in Shenzhen", () => {
    expect(chinaInstrument("510300")).toMatchObject({ kind: "fund", venue: "XSHG", key: "XSHG:510300" });
    expect(chinaInstrument("159915.SZ")).toMatchObject({ kind: "fund", venue: "XSHE", key: "XSHE:159915" });
    expect(chinaInstrument("XSHG:588000")).toMatchObject({ kind: "fund", code: "588000" });
    expect(sinaSymbol(priced("159915"))).toBe("sz159915");
  });

  test("an index code on its venue points to the series", () => {
    expect(() => chinaInstrument("XSHG:000300")).toThrow("series:cn.equity_index.csi300");
  });

  test("an unknown China index is refused with the known ones", () => {
    expect(() => chinaInstrument("series:cn.equity_index.nope")).toThrow("series:cn.equity_index.csi300");
  });
});

describe("listingOf and priced", () => {
  test("another market's instrument is unsupported, so the router goes on", () => {
    expect(kindOf(() => listingOf("AAPL"))).toBe("unsupported");
    expect(kindOf(() => listingOf("series:cn.equity_index.csi300"))).toBe("unsupported");
    expect(kindOf(() => priced("AAPL"))).toBe("unsupported");
  });

  test("Sina spells listings and indices with their exchange", () => {
    expect(sinaSymbol(priced("600519"))).toBe("sh600519");
    expect(sinaSymbol(priced("000001"))).toBe("sz000001");
    expect(sinaSymbol(priced("series:cn.equity_index.chinext"))).toBe("sz399006");
    expect(priced("series:cn.equity_index.399006")).toEqual(priced("series:cn.equity_index.chinext"));
    expect(priced("series:cn.equity_index.000300").key).toBe("series:cn.equity_index.csi300");
  });
});
