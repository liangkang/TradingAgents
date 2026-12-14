// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * The Python side of the akshare bridge, run as `python -c` so nothing is written to disk. It reads one
 * JSON request per line ({"id", "fn", "args"}), calls the named akshare function (or one of the fork's own
 * requests, EXTRAS) when it is allowed,
 * and writes one JSON reply per line ({"id", "ok", "data"} or {"id", "ok": false, "error"}). A table
 * comes back as {"columns", "rows"}, dates as ISO text and missing numbers as null. The first line it
 * writes says whether akshare could be imported. akshare's own printing goes to stderr, so it cannot
 * break the protocol on stdout.
 */

/** The akshare functions the bridge may call; any other name is refused. */
export const ALLOWED_FUNCTIONS = [
  // Listings, the trading calendar, quotes and daily bars.
  "stock_info_a_code_name",
  "calendar_trade_date_hist_sina",
  "stock_bid_ask_em",
  "stock_zh_a_spot_tx",
  "stock_zh_a_hist_em",
  "stock_zh_a_hist_sina",
  "stock_zh_a_hist_tx",
  "index_zh_daily_em",
  "index_zh_daily_sina",
  "index_zh_daily_tx",
  // Statements, filings, profiles, news.
  "stock_financial_report_sina",
  "stock_zh_a_disclosure_report_cninfo",
  "stock_profile_cninfo",
  "stock_value_em",
  "stock_news_em",
  "stock_news_global_cls",
  // Analysts, the report schedule, segments, earnings notices, valuation, unlocks.
  "stock_profit_forecast_ths",
  "stock_report_disclosure",
  "stock_zygc_em",
  "stock_yjyg_em",
  "stock_yjkb_em",
  "stock_industry_pe_ratio_cninfo",
  "stock_restricted_release_queue_em",
  // Insider trades, pledges; margin, fund flow, dragon-tiger, block trades, limit pools, concept boards.
  "stock_share_hold_change_sse",
  "stock_share_hold_change_szse",
  "stock_gpzy_individual_pledge_ratio_detail_em",
  "stock_margin_detail_sse",
  "stock_margin_detail_szse",
  "stock_fund_flow_individual_hist_em",
  "stock_lhb_stock_detail_date_em",
  "stock_lhb_stock_detail_em",
  "stock_dzjy_detail_em",
  "stock_zt_pool_em",
  "stock_zt_pool_dtgc_em",
  "stock_zt_pool_zbgc_em",
  "stock_fund_flow_concept_ths",
  // Corporate actions and ownership.
  "stock_fhps_detail_em",
  "stock_gdfx_top_10_em",
  "stock_gdfx_free_top_10_em",
  // Macro series and market views.
  "macro_china_cpi",
  "macro_china_ppi",
  "macro_china_pmi",
  "macro_china_social_financing",
  "macro_china_new_financial_credit",
  "macro_china_consumer_goods_retail",
  "macro_china_gdp",
  "interest_rate_shibor_js",
  "fx_boc_rate_sina",
  "macro_china_money_supply_em",
  "interest_rate_lpr_em",
  "bond_zh_us_yield_em",
  "index_zh_spot_sina",
  "stock_board_industry_name_em",
  "stock_board_industry_summary_ths",
  "bond_china_yield",
  "index_analysis_daily_sw",
  // China's ETFs: Sina's list with quotes, Eastmoney's fund overview, the exchanges' share tables.
  "fund_etf_category_sina",
  "fund_overview_em",
  "fund_etf_scale_szse",
  // Eastmoney's popularity (人气榜, from its stock forum's readers): a stock's daily rank over a year, its
  // latest, its hot concepts and the stocks its readers look at too.
  "stock_hot_rank_detail_em",
  "stock_hot_rank_latest_em",
  "stock_hot_keyword_em",
  "stock_hot_rank_relate_em",
  "stock_industry_clf_hist_sw",
  // The fork's own requests, not akshare's (EXTRAS in the script): Wallstreetcn's flash news and economic
  // calendar, Shenwan's industry names, an announcement's text from cninfo's PDF (with pypdf). They go out
  // as akshare's do, from the Python child.
  "wscn_lives",
  "wscn_calendar",
  "sw_industry_names",
  "cninfo_pdf_pages",
  // akshare's fund_etf_scale_sse, with a day the SSE did not publish (a weekend, a holiday, today before
  // its table is out) an empty table, not a KeyError.
  "etf_scale_sse",
  // Eastmoney's popularity lists (the top 100 now, and the biggest risers since yesterday) without the
  // prices akshare adds from push2, which refuses Python's requests (stock_hot_rank_em fails on it).
  "em_hot_list",
  // Hong Kong: Sina's bars, Eastmoney's company and statements; the fork supplies single quotes,
  // name suggestions and report metadata (the financial currency is often CNY rather than HKD).
  "stock_hk_hist_sina",
  "stock_hk_company_profile_em",
  "stock_financial_hk_report_em",
  "hk_report_meta",
  "hk_search",
  "tx_quotes",
] as const;

export type AllowedFunction = (typeof ALLOWED_FUNCTIONS)[number];

/** Functions that read a whole market and take longer than a call is allowed by default, with their time. */
export const SLOW_FUNCTIONS: Partial<Record<AllowedFunction, number>> = {
  // Reads the code lists of all three exchanges: about a minute.
  stock_info_a_code_name: 120_000,
  // Every A-share's quote from Tencent: about 20 seconds.
  stock_zh_a_spot_tx: 60_000,
  // An index's whole history from Tencent, a year a page: about 10 seconds.
  index_zh_daily_tx: 60_000,
  // cninfo's announcements for a range of days, thirty a page: a busy company's ten years is many pages.
  stock_zh_a_disclosure_report_cninfo: 90_000,
  // A stock's every trading day's valuation since 2018: about 20 seconds.
  stock_value_em: 60_000,
  // The LPR's history since 1991, four pages: about 13 seconds.
  interest_rate_lpr_em: 60_000,
  // Eastmoney's fund overview page: 5 to 7 seconds, at times much longer.
  fund_overview_em: 60_000,
  stock_fund_flow_concept_ths: 60_000,
  // A week of Wallstreetcn's calendar, every region's: 7 to 25 seconds (2026-12-10), the site is slow.
  wscn_calendar: 120_000,
  // Shenwan's classification of every A-share since 2014 and its code table: a few seconds each.
  stock_industry_clf_hist_sw: 60_000,
  sw_industry_names: 60_000,
  // An announcement's PDF read page by page: an annual report (150 pages) about 16 seconds (2026-12-11),
  // a long one longer.
  cninfo_pdf_pages: 240_000,
};

/** Worker threads: calls run in parallel up to this, so Eastmoney's limits are not tripped. */
export const WORKERS = 4;

/**
 * The functions behind Eastmoney's quote servers (push2), by server: a server that stops answering a
 * computer that asks too often is not asked for a while (akshare's `Push2RateLimitError` says so), and
 * Eastmoney limits each server on its own (push2his limited, push2ex still answers). Only functions whose
 * requests go to push2 hosts belong here; others (THS, ChinaBond, Tencent, Eastmoney's datacenter) keep
 * answering.
 */
export const EASTMONEY_PUSH2: Readonly<Partial<Record<AllowedFunction, "push2" | "push2his" | "push2ex">>> = {
  stock_bid_ask_em: "push2",
  stock_board_industry_name_em: "push2",
  stock_zh_a_hist_em: "push2his",
  index_zh_daily_em: "push2his",
  stock_fund_flow_individual_hist_em: "push2his",
  stock_zt_pool_em: "push2ex",
  stock_zt_pool_dtgc_em: "push2ex",
  stock_zt_pool_zbgc_em: "push2ex",
};

export const BRIDGE_SCRIPT = String.raw`
import sys, json, math, threading, datetime, decimal
from concurrent.futures import ThreadPoolExecutor

out = sys.stdout
sys.stdout = sys.stderr
lock = threading.Lock()

def write(message):
    line = json.dumps(message, ensure_ascii=False, default=plain)
    with lock:
        out.write(line + "\n")
        out.flush()

def plain(value):
    if isinstance(value, (datetime.datetime, datetime.date)):
        return value.isoformat()
    if isinstance(value, decimal.Decimal):
        return float(value)
    if hasattr(value, "isoformat"):
        return value.isoformat()
    if hasattr(value, "item"):
        return value.item()
    return str(value)

def cell(value):
    if value is None:
        return None
    if isinstance(value, float) and (math.isnan(value) or math.isinf(value)):
        return None
    try:
        import pandas
        if value is pandas.NaT or (not isinstance(value, (str, bytes, list, dict)) and pandas.isna(value)):
            return None
    except (TypeError, ValueError):
        pass
    if hasattr(value, "item") and not isinstance(value, (str, bytes)):
        value = value.item()
        if isinstance(value, float) and (math.isnan(value) or math.isinf(value)):
            return None
    if isinstance(value, (datetime.datetime, datetime.date)) or hasattr(value, "isoformat"):
        return value.isoformat()
    return value

def shaped(result):
    import pandas
    if isinstance(result, pandas.DataFrame):
        frame = result.reset_index(drop=True)
        return {"columns": [str(c) for c in frame.columns],
                "rows": [[cell(v) for v in row] for row in frame.itertuples(index=False, name=None)]}
    if isinstance(result, pandas.Series):
        return {"columns": ["item", "value"], "rows": [[str(k), cell(v)] for k, v in result.items()]}
    return result

try:
    import akshare
except Exception as error:
    write({"ready": False, "error": type(error).__name__ + ": " + str(error)})
    sys.exit(0)

WSCN = "https://api-one-wscn.awtmt.com/apiv1"

def wscn_lives(channel="a-stock-channel", cursor=None, limit=50):
    import requests
    params = {"channel": channel, "limit": int(limit)}
    if cursor:
        params["cursor"] = int(cursor)
    reply = requests.get(WSCN + "/content/lives", params=params, timeout=20)
    reply.raise_for_status()
    items = ((reply.json() or {}).get("data") or {}).get("items") or []
    columns = ["id", "time", "title", "text", "score", "uri", "symbols"]
    rows = [[item.get("id"), item.get("display_time"), item.get("title") or "", item.get("content_text") or "",
             item.get("score"), item.get("uri"),
             ",".join(str(one.get("key") or "") for one in (item.get("symbols") or []) if one.get("key"))]
            for item in items]
    return {"columns": columns, "rows": rows}

def wscn_calendar(start, end):
    import requests
    reply = requests.get(WSCN + "/finance/macrodatas", params={"start": int(start), "end": int(end)}, timeout=100)
    reply.raise_for_status()
    items = ((reply.json() or {}).get("data") or {}).get("items") or []
    columns = ["id", "time", "country", "title", "importance", "actual", "forecast", "previous", "revised",
               "unit", "kind", "uri", "preview"]
    rows = [[item.get("id"), item.get("public_date"), item.get("country"), item.get("title"),
             item.get("importance"), item.get("actual"), item.get("forecast"), item.get("previous"),
             item.get("revised"), item.get("unit"), item.get("calendar_type"), item.get("uri"),
             item.get("foresight")]
            for item in items]
    return {"columns": columns, "rows": rows}

def sw_industry_names():
    import io, pandas
    from akshare.index.index_research_sw import _sw_session
    from akshare.utils.cons import headers
    url = "https://www.swsresearch.com/swindex/pdf/SwClass2021/SwClassCode_2021.xls"
    reply = _sw_session().get(url, headers=headers, timeout=40)
    reply.raise_for_status()
    return pandas.read_excel(io.BytesIO(reply.content), dtype={"行业代码": "str"})

def cninfo_pdf_pages(day, announcement_id):
    import io, re, requests
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(day)) or not re.fullmatch(r"\d{5,15}", str(announcement_id)):
        raise ValueError("an announcement is its day (YYYY-MM-DD) and cninfo's id")
    try:
        from pypdf import PdfReader
    except ImportError:
        raise RuntimeError("reading announcements needs pypdf beside akshare: pip install pypdf")
    url = "http://static.cninfo.com.cn/finalpage/" + str(day) + "/" + str(announcement_id) + ".PDF"
    try:
        reply = requests.get(url, timeout=90)
    except requests.exceptions.Timeout:
        # cninfo's file server is slow at times: once more before giving up.
        reply = requests.get(url, timeout=90)
    if reply.status_code == 404:
        raise LookupError("cninfo has no PDF for announcement " + str(announcement_id) + " of " + str(day))
    reply.raise_for_status()
    reader = PdfReader(io.BytesIO(reply.content))
    return {"columns": ["page", "text"],
            "rows": [[number + 1, page.extract_text() or ""] for number, page in enumerate(reader.pages)]}

def etf_scale_sse(date):
    import pandas
    try:
        return akshare.fund_etf_scale_sse(date=date)
    except KeyError:
        return pandas.DataFrame(columns=["基金代码", "基金简称", "统计日期", "基金份额"])

def em_hot_list(kind="current"):
    import requests, pandas
    paths = {"current": "getAllCurrentList", "rising": "getAllHisRcList"}
    if kind not in paths:
        raise ValueError("kind is current or rising")
    reply = requests.post("https://emappdata.eastmoney.com/stockrank/" + paths[kind], timeout=30,
                          json={"appId": "appId01", "globalId": "786e4c21-70dc-435a-93bb-38", "marketType": "",
                                "pageNo": 1, "pageSize": 100})
    reply.raise_for_status()
    return pandas.DataFrame(reply.json().get("data") or [])

def tx_quotes(symbols):
    import re, requests
    if not isinstance(symbols, list) or not 1 <= len(symbols) <= 10 or any(
        not isinstance(s, str) or not re.fullmatch(r"hk[0-9]{5}|s[hz][0-9]{6}|whHKDCNY", s) for s in symbols
    ):
        raise ValueError("one to ten Tencent HK, Shanghai, Shenzhen or HKDCNY symbols")
    reply = requests.get("https://qt.gtimg.cn/q=" + ",".join(symbols), timeout=20)
    reply.raise_for_status()
    reply.encoding = "gb18030"
    return {name: value.split("~") for name, value in re.findall(r'v_([A-Za-z0-9]+)="([^"]*)"', reply.text)
            if name in symbols}

def hk_search(query):
    import re, requests
    from urllib.parse import quote
    if not isinstance(query, str) or not 1 <= len(query) <= 80:
        raise ValueError("query is one to eighty characters")
    reply = requests.get("https://suggest3.sinajs.cn/suggest/type=31&key=" + quote(query, safe="") +
                         "&name=suggestdata", timeout=20)
    reply.raise_for_status()
    reply.encoding = "gb18030"
    match = re.search(r'="([^"]*)"', reply.text)
    rows = []
    for entry in (match.group(1) if match else "").split(";"):
        fields = entry.split(",")
        if len(fields) >= 5 and fields[1] == "31" and re.fullmatch(r"[0-9]{5}", fields[2]):
            rows.append([fields[2], fields[4]])
    return {"columns": ["code", "name"], "rows": rows}

def hk_report_meta(symbol):
    import re, requests, pandas
    if not re.fullmatch(r"[0-9]{5}", str(symbol)):
        raise ValueError("symbol is a five-digit Hong Kong code")
    reply = requests.get("https://datacenter.eastmoney.com/securities/api/data/v1/get", timeout=20,
                         params={"reportName": "RPT_CUSTOM_HKSK_APPFN_CASHFLOW_SUMMARY",
                                 "columns": "SECUCODE,SECURITY_CODE,SECURITY_NAME_ABBR,START_DATE,REPORT_DATE,"
                                            "FISCAL_YEAR,CURRENCY,ACCOUNT_STANDARD,REPORT_TYPE",
                                 "filter": '(SECUCODE="' + symbol + '.HK")', "source": "F10", "client": "PC"})
    reply.raise_for_status()
    payload = reply.json()
    if not payload.get("success"):
        raise RuntimeError("Eastmoney's Hong Kong report metadata did not answer")
    data = (payload.get("result") or {}).get("data") or []
    return pandas.DataFrame(data[0].get("REPORT_LIST") or []) if data else pandas.DataFrame()

EXTRAS = {"wscn_lives": wscn_lives, "wscn_calendar": wscn_calendar, "sw_industry_names": sw_industry_names,
          "cninfo_pdf_pages": cninfo_pdf_pages, "etf_scale_sse": etf_scale_sse,
          "em_hot_list": em_hot_list, "tx_quotes": tx_quotes, "hk_search": hk_search,
          "hk_report_meta": hk_report_meta}

allowed = set(json.loads(sys.argv[1]))
write({"ready": True, "version": getattr(akshare, "__version__", None)})

def run(request):
    rid = request.get("id")
    name = request.get("fn")
    try:
        if name not in allowed:
            raise PermissionError("akshare." + str(name) + " is not allowed")
        result = (EXTRAS.get(name) or getattr(akshare, name))(**(request.get("args") or {}))
        write({"id": rid, "ok": True, "data": shaped(result)})
    except Exception as error:
        write({"id": rid, "ok": False, "error": {"type": type(error).__name__, "message": str(error)[:500]}})

pool = ThreadPoolExecutor(max_workers=int(sys.argv[2]))
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    try:
        request = json.loads(line)
    except ValueError:
        continue
    pool.submit(run, request)
pool.shutdown(wait=False, cancel_futures=True)
`;
