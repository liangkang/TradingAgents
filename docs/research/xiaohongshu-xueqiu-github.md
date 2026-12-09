# 小红书、雪球股票相关 GitHub 接口调研

核查日期：**2026-12-09（Asia/Kuala_Lumpur，UTC+8）**。本机读取到 `2026-12-09T12:32:07Z`，GitHub REST 响应时间为同日 `12:32:17 GMT`，与任务系统日期一致。下文提交、release、Actions 时间默认使用 UTC；源码自行标注的历史实测日期保留原值。

范围：只读取公开 GitHub 页面、REST 元数据、固定提交源码、README、许可证和公开 issue/Actions 状态；没有登录小红书或雪球，没有读取本机用户 Cookie/凭据，没有安装依赖、执行候选项目或调用平台业务接口。**全部候选均未由本次调研线上跑通**。下载到临时目录的源码仅作静态阅读，仓库内仅新增本文件。

## 结论与选型优先级

1. **小红书优先验证 `xpzouying/xiaohongshu-mcp`**：有真实的近期代码修复、release、搜索和详情/评论入口；适合补充散户叙事、消费反馈和主题情绪，不提供股票行情或证券标识体系。仍依赖登录浏览器，并有近期只读搜索触发安全验证的用户报告。[X1] [X2] [X3] [X4]
2. **雪球行情/热度优先沿当前项目已有的 AKShare 方向验证，社区观点另选接口**：AKShare 有近期发布及雪球热榜修复，但 `stock_hot_tweet_xq` 返回股票讨论热度排名，不能当作帖子全文/评论检索。[A1] [A2] [A3]
3. **雪球社区能力最贴题的是 `CNQQC/xueqiu-mcp`，但当前只能列为待验证候选**：源码确有按股票讨论、全文关键词搜索、作者限定、帖子详情和评论；最近三次公开端到端巡检均为 failure，因此不能写成“近期已稳定可用”。失败根因未能在无需登录的公开日志中确认。[C1] [C2] [C3] [C4]
4. **`liqiongyu/xueqiu_api` 是近期新出现的行情/财务 SDK 候选**：72 个端点、同步/异步、CLI/MCP、限速和结构化模型值得借鉴；明确处于早期开发，`xq_search` 搜的是证券而非社区帖子。[L1] [L2] [L3]
5. **剔除 MediaCrawler 作为新接入依赖**：2026-12-08 的上游提交删除源码并发布永久停止维护公告，仓库已 archived。不能沿用旧文章中的“活跃通用爬虫”推荐。[M1] [M2] [M3]

上述优先级是基于维护与代码证据的工程判断，不是可用性或数据授权保证。

## 如何判断“最近维护”和“能用”

- `updated_at`、星标数、`pushed_at` 只作为元数据，**不作为有效维护的证明**。逐项查看默认分支提交内容：文档、赞助图片、自动依赖更新与接口修复分别记录。
- “源码已核查”表示接口、参数、认证或解析路径确实存在；“上游历史实测声明”表示作者留下日期或测试代码；“公开 CI 状态”表示查到实际 run。三者均不能替代本项目所在网络、账号下的线上验证。
- GitHub REST 的 issue 列表会混入 PR；下文区分 issue 用户报告与已合并修复。零 issue 也不能推出零问题。
- 本轮后半段遇到 GitHub 未认证 REST `403 rate limit exceeded`，部分补充核查使用公开 HTML、commit patch 和固定 SHA 源码。没有使用本机 GitHub token。

## 小红书：3 个接口候选，1 个明确淘汰项

| 仓库                        | 核查版本 / 实质维护证据                                                                                                 | 股票相关性与能力                                                           | 认证、运行依赖                                                                                         | 结论                                                                       |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| `xpzouying/xiaohongshu-mcp` | HEAD `9d5ce63`；2026-12-07 `5d9054f` 修复页面关闭阻塞；release `v2.8.0` 于 11-30 发布                                   | 关键词搜索、笔记详情、评论、作者主页；股票关联需自行按公司名/别名/主题检索 | Go 服务 + rod/Chromium + 小红书登录态；MCP HTTP / REST                                                 | 首选验证；有当前风控与资源成本问题。[X1] [X2] [X3] [X5]                    |
| `jackwener/xiaohongshu-cli` | HEAD `1a4b365`，2026-12-08；12 月提交仅文档/赞助，最近可见功能提交为 03-21 `4d63f3c`；包声明 `0.6.4`，无 GitHub release | 搜索、正文、评论/子评论、用户笔记；JSON/YAML 输出                          | Python ≥3.10，HTTP 签名依赖 `xhshow`；Cookie；扫码路径使用 Camoufox                                    | 可作为 CLI 备选，不能把 12 月文档更新视为签名持续维护。[J1] [J2] [J3] [J4] |
| `ReaJason/xhs`              | HEAD `f4b62d9` 于 2025-07-01；最近记录是上传/登录修复，2025-02 有评论 `xsec_token` 适配；无 GitHub release              | Python API 封装搜索、笔记详情、评论/子评论、用户笔记                       | Python requests；普通 Web 请求要求外部 `sign` 回调，示例靠 Playwright 页内签名；Cookie 和 `xsec_token` | 旧接口参考；不推荐作为当前默认实现。[R1] [R2] [R3]                         |
| `NanmiCoder/MediaCrawler`   | 默认分支 `deprecated`，2026-12-08 `f5a0e810` 删除源码，archived                                                         | 旧版本能力不再是当前可安装上游的能力                                       | 当前默认树只有停维护 README 和赞助图片                                                                 | 淘汰；不推荐转用未知 fork 规避上游停止分发决定。[M1] [M2] [M3]             |

### 1. xpzouying/xiaohongshu-mcp

**已核查的具体入口**：[MCP 注册源码] [X2] 中有 `search_feeds(keyword, filters)`、`get_feed_detail(feed_id, xsec_token, load_all_comments, limit, click_more_replies, ...)`、`user_profile` 等；[REST 路由] [X5] 对应 `GET/POST /api/v1/feeds/search`、`POST /api/v1/feeds/detail`、`POST /api/v1/user/profile`，MCP 为 `/mcp` 的 Streamable HTTP 服务。不能将 issue 中的某个客户端“stdio 接入”描述误写成该服务原生 stdio。

搜索源码实际导航小红书页面并读页面状态；详情也走浏览器页面，保留 `feed_id + xsec_token` 链路。`get_feed_detail` 的默认结果是前 10 条一级评论；`load_all_comments=true` 才进一步滚动，`limit` 默认 20，子回复展开另有参数。工具名“加载全部”不意味着无上限、无漏项的全站抓取。[X2] [X6] [X7]

**数据适用性**：可以用“宁德时代”“新能源车”“消费降级”等词找叙事线索，再读取正文和评论；这只是研究者建议，未用这些股票关键词实测。没有证券行情、交易日历、复权或公司实体匹配能力；把“茅台”笔记解释为 `SH600519` 需要接入层额外消歧。[X2] [X6]

**维护和限制**：`5d9054f` 的实际修复与 issue #932 / PR #933 对应；`v2.8.0` 发布早于此修复，不能假定下载该 release 已含 HEAD 修复。issue #930 报告已登录情况下，少量只读调用后搜索跳到安全验证页；#934 报告并发调用各启 Chrome 导致小内存机器耗尽。这些是具体用户环境下的报告，不能外推统一请求阈值或统一内存占用。[X1] [X3] [X4] [X8]

**测试证据**：有 `//go:build integration` 的真实浏览器搜索测试，普通 `go test` 不运行这一组；本次只读测试源码，没有触发登录或测试，没有确认最新版真实账号下搜索/评论成功。[X9]

**许可证**：固定版本含完整 Apache-2.0 文本，代码可在遵守其通知、许可证、修改说明等条件下商用和再分发；它没有因此授予小红书内容的采集、商用或转授权权利。[X10]

### 2. jackwener/xiaohongshu-cli

这是 `xiaohongshu-cli`，**不是同作者另一个 `xhs-cli` 浏览器项目**。已核查 `XhsClient` 的 HTTP transport、`client_mixins.py` 的 `search_notes`、详情 feed、`/api/sns/web/v2/comment/page` 和子评论路径；CLI 支持结构化输出，适合做进程适配候选。签名适配层调用 `xhshow`，普通数据读取不是每次操作 DOM；二维码登录另有浏览器依赖。[J3] [J5] [J6]

认证代码具有从浏览器提取 Cookie 的行为；若未来评估，必须明确控制凭证输入与本地账号隔离。本轮没有运行 CLI、调用登录或读取任何浏览器配置。`note_id` 单独存在不代表详情/评论可读，仍要保留结果中的 `xsec_token`。[J5] [J6]

**维护判断**：12-08 的 HEAD 只修改 README 一行，12-07 添加赞助内容，12-04 为 Sponsors 配置；公开主分支历史下一条实质功能提交是 03-21 的话题解析。不能从“12 月刚更新”推断签名协议在 12 月已重新验证。开放 issue #80 是评论 API `code=-1`，#85 是确认扫码后 session expired。[J1] [J2] [J7] [J8]

**测试与许可**：`tests/test_smoke.py` 明确调用真实 API，pytest 默认 `not smoke`；存在测试代码不等于测试近期通过。README 和 `pyproject.toml` 声明 Apache-2.0，但本次固定提交源码树未找到独立 LICENSE 文件，依赖再分发前应补齐许可文本与依赖许可证核查。本次未核查 `xhshow` 的独立维护/许可，不能把本仓库声明扩展到所有依赖。[J3] [J9]

### 3. ReaJason/xhs

已核查 `get_note_by_keyword(keyword, page=1, page_size=20, sort, note_type)`、`get_note_by_id(note_id, xsec_token)`、`get_note_comments(..., xsec_token)`、`get_note_sub_comments` 和 `get_note_all_comments`。普通请求的 `_pre_headers` 调用 `self.external_sign(...)`；仅安装包并填 Cookie 并不足以完成该路径。示例签名服务启动 Playwright，在网页中调用签名函数，还要求浏览器与请求 Cookie 的 `a1` 对应。[R2] [R3]

issue #128 长期讨论如何为既有 `note_id` 获得 `xsec_token`，与源码约束相符。最近主分支提交停在 2025-07，不是“最近仍在维护的 2026 API”；无 GitHub release 不等于从未发过 PyPI 包，本轮不声称 PyPI 最新版本已验证。[R1] [R4]

包含 MIT 完整许可证，代码商用/再分发需保留版权和许可通知；平台内容权利不由该许可证覆盖。旧 HTTP 端点和浏览器签名可作结构参考，线上有效性未验证。[R5]

### 4. MediaCrawler 和其他点名项目

当前 README 说明收到平台相关合规通知后永久停止开发、维护与代码分发；本次实际核对默认分支只有公告和赞助图片，`license` 元数据为 null，没有当前可核查的客户端源码/许可证。因此不复述旧版本“Playwright 登录、搜索、评论”等能力为现状，也不替历史版本推断商用限制或许可撤销效果。[M1] [M2] [M3]

`xtekky/xiaohongshu-api`：未认证 GitHub REST 查询返回 **404 Not Found**，公开搜索没有找到可核验的同名仓库。只能确认“核查时此路径不对公共请求可见”，不能区分不存在、已删除、转私有或改名，不能编造接口和许可证。[M4]

`rainx/pytdx` 不作为本题候选：本轮目标是小红书/雪球相关数据，未为无关行情协议另行扩展研究。

## 雪球：4 个主要候选

| 仓库                    | 维护/版本证据                                                                                      | 社区搜索、正文、评论                                                           | 行情/财务                                                                   | 认证与依赖 / 评价                                                                                                                       |
| ----------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `CNQQC/xueqiu-mcp`      | 创建 2026-08-24；11-26 `633def3` 修复社区游标、交易时段等；无 GitHub release，包声明 `0.1.0`       | **有**：股票讨论、关键词/作者检索、正文、评论、用户动态                        | 有，多市场行情、K 线、财报等                                                | Python ≥3.10 + httpx/MCP；匿名 token，受限接口登录；浏览器可选。最近 3 次公开 E2E 均失败，优先研究而非直接生产采用。[C1] [C2] [C3] [C5] |
| `akfamily/akshare`      | 12-09 发布 `v1.20.76`；雪球热榜模块在 11-14 有实质修复                                             | **不覆盖完整社区语料链路**；讨论榜仅股票排名                                   | 有：雪球个股快照、公司资料、关注/讨论/交易热榜；AKShare 的其他源另论        | Python + pandas/requests；快照可传 `token`，热榜先拿匿名会话；成熟度优先，但雪球单接口仍需验证。[A1] [A2] [A3] [A4]                     |
| `liqiongyu/xueqiu_api`  | 创建 11-04；11-06 `00a8570` 跨进程限速/缓存；`0.1.0.dev0`，无 GitHub release，README 说尚未上 PyPI | **无**社区帖子采集；`xq_search` 是证券检索                                     | SDK 注册 72 端点，MCP 5 工具；行情、K 线、资金、F10、财报、指数、基金、组合 | Python ≥3.11 + httpx2/Pydantic；匿名与登录请求分开，4 类账号接口需 Cookie；早期候选。[L1] [L2] [L3] [L4]                                |
| `leewhite97/xueqiu-mcp` | 创建 08-13；09-09 `4c01c17` 修复 Streamable HTTP 多会话；无 GitHub release                         | **部分有**：用户搜索、用户动态、正文、评论、热门帖；未见全站帖子关键词搜索工具 | 行情、批量快照、选股、资料、股息、组合等                                    | Node ≥20 + MCP；匿名 token/本地 Cookie/环境变量，登录辅助用 Chrome/Playwright；TS 备选，缺少近期线上证据。[T1] [T2] [T3]                |

### 1. CNQQC/xueqiu-mcp：社区功能最匹配，但需先定位巡检失败

**源码映射**：[social.py] [C2] 的主路径如下；这是代码可见路径，不代表本轮实调通过。

| 工具                                               | 上游相对路径                                                          | 研究用途                               |
| -------------------------------------------------- | --------------------------------------------------------------------- | -------------------------------------- |
| `get_stock_discussions(symbol, ...)`               | `/query/v1/symbol/search/status`                                      | 按个股读取讨论，可避免只靠中文名的泛搜 |
| `search_users(query, ...)`                         | `/query/v1/search/user.json`                                          | 找作者候选并核对身份                   |
| `search_posts(query, user_id=..., ...)`            | `/query/v1/search/status.json` 或 `/query/v1/user/status/search.json` | 全局/限定作者关键词帖子检索            |
| `get_post(post_id, with_comments, full_text, ...)` | `/statuses/show.json` + `/statuses/comments.json`                     | 原文与评论，全文必要时浏览器补全       |
| `get_user_posts(user_id, ...)`                     | `/v4/statuses/user_timeline.json`                                     | 作者近期动态与增量扫描                 |
| `get_stock_news(symbol, kind, ...)`                | `/statuses/stock_timeline.json`                                       | 股票新闻/公告类时间线                  |

社区请求以 `https://api.xueqiu.com` 为主，行情为 `https://stock.xueqiu.com`；客户端会引导匿名 token 刷新，处理 429、WAF 页面和部分登录业务错误。**“默认匿名”不是“不使用 Cookie”，而是自动获得匿名 Cookie/token**。受限数据需要用户登录，浏览器只作为可选扫码和正文兜底，不是所有查询的硬依赖。[C2] [C6] [C5]

有作者 ID 校验、引用/转发区分、JSON 结构化结果、内容哈希去重及分页继续游标，且部分页失败时保留已获得结果。这些比单纯返回摘要更适合研究证据链，但“无结果”不能解释为“没人讨论”，列表摘要也不能充当完整原文。[C2] [C7]

**真实测试的证据和反证**：有真实 `test_mcp_e2e.py` 和 `test_social_e2e.py`；每周工作流只运行前者，并设置境外 IP 搜索空结果容忍开关。最近三次状态为：

| Run 时间 UTC        | 公开状态 | 固定 SHA / 链接                   |
| ------------------- | -------- | --------------------------------- |
| 2026-12-07 09:13:15 | failure  | `633def3`，[run 47787732629] [C3] |
| 2026-11-30 09:14:19 | failure  | `633def3`，[run 46388632907] [C4] |
| 2026-11-23 08:24:48 | failure  | `9a605a2`，[run 45138404130] [C8] |

公开最新 run 显示进程 exit code 1，但查看详细日志需要登录 GitHub；本轮没有登录，因此未取得失败阶段的详细日志。故只能确认**工作流失败，不能确认是安装、网络、风控、字段断言还是某个接口故障**，更不能将失败外推为所有接口都不可用。README 的历史性能数字也未给完整日期/硬件条件，不用作当前性能保证。[C3] [C9] [C10]

**信息不一致**：repo description 仍写 22 工具，搜索索引中的 README 有 25/29 工具，而核查的固定 HEAD `server.py` 实际有 **30 个 `@mcp.tool()` 注册**，当前 raw README 工具一览也写 30。选型应以固定提交的注册与 schema 为准，后续接入再做 `tools/list` 握手确认。[C1] [C7]

**许可证与凭证**：有完整 MIT 文本。README 的较早搜索摘要称凭证“加密”，当前固定 README 明确说明是文件权限保护，并非加密；代码采用本地持久化/权限控制。不要把登录 Cookie 作为模型可见工具参数或研究文档内容。代码许可不能推定帖子正文、评论的商用/再分发权限。[C10] [C11] [C12]

### 2. AKShare：行情与社区热度的低成本方向

已核查以下函数与真实源码，不把 `_xq` 后缀一概理解成帖子 API：

- `stock_individual_spot_xq(symbol, token=None)` → `stock.xueqiu.com/v5/stock/quote.json`，输出 `item/value` DataFrame，含价格、估值、市值、币种与时间等字段；上游不含 quote 时明确抛错误。`token=None` 会回退库内配置，并不保证永远无需有效凭证。[A4]
- `stock_individual_basic_info_xq` / `_us_xq` → 公司资料；源码特别说明匿名访问可能受限，支持 `token=`。[A5]
- `stock_hot_follow_xq`、`stock_hot_tweet_xq`、`stock_hot_deal_xq` → `xueqiu.com/service/v5/stock/screener/screen`，同一会话先访问首页获得匿名 Cookie。它们给出关注/讨论/交易热榜股票，不给帖子正文、用户观点或评论树。[A3]

维护证据不仅是 AKShare 每天发布：雪球热榜文件在 **2026-11-14 `3ac89ad`** 有修复上游改版的提交；个股快照文件在 10-30 `066e24f` 调整参数接口。`v1.20.76` 是 12-09 当前 release，但该次具体修复主要是期货/债券，不能声称“12-09 专门验证过雪球”。[A1] [A2] [A6]

源码使用纯 HTTP 请求，无浏览器签名脚本运行依赖；Cookie 失效、非 JSON/WAF、字段缺失仍是明确故障路径。本轮未调用任何 AKShare 函数。当前仓库 API 无开放 issue 不表示雪球接口没有风险。[A3] [A4] [A5] [A7]

MIT 完整文本允许在其条件下商用、分发代码；不自动覆盖上游行情与社区用户内容的数据许可。本轮也未做交易所行情再分发授权核查。[A8]

### 3. liqiongyu/xueqiu_api：近期新 SDK，不能误当社区采集器

固定 HEAD `00a8570` 于 **2026-11-06 02:59:40 UTC**，实际新增跨进程 SQLite 限速状态和缓存；不是仅有 README。包为 `0.1.0.dev0`、Pre-Alpha，README 说未上 PyPI，0 星和短历史只说明尚缺长期使用证据，不单独用星数判定质量。[L1] [L2] [L4] [L5]

对 `src/xueqiu_api/endpoints` 逐文件静态计数有 72 个端点定义；证券搜索、批量 quote、K 线、财报等有 Pydantic 参数/结果模型。`xq_search` 对应证券检索，而 `xq_endpoints` 是本地接口目录查询。没有发现社区帖子全文搜索/评论端点，README 也明确要求不要用它采集社区用户内容。[L1] [L3] [L6]

`sites.py` 按主机限速，行情默认最小请求间隔 1 秒，`www.xueqiu.com` 默认 3 秒；有匿名会话初始化及登录凭证分离，不依赖浏览器。README 称 68 端点可匿名，组合持仓/调仓与自选股两类共 4 个端点需登录，且这 4 个的返回结构尚未用真实账号验证；本次没有独立验证其匿名覆盖比例。[L1] [L7]

**测试证据**：源码 `verified_on` 记录 2026-11-05 等作者历史测量日期；测试大量使用 replay fixtures，CI 跑 lint/typecheck/pytest。历史响应重放验证解析，不等于今天上游接口仍可用。本轮未执行 `xueqiu doctor`。[L6] [L8] [L9]

有完整 MIT 文件。README 明确区分代码许可与平台/原作者数据权利，并提示平台协议对程序访问及提供内容给 AI 的限制；这些是该项目作者的声明，本次没有对平台条款做法律解释或授权核验。[L1] [L10]

### 4. leewhite97/xueqiu-mcp：TS 社区备选

已核查 `src/xueqiu-api.ts`，存在 `/v4/statuses/user_timeline.json`、`/statuses/show.json`、`/statuses/comments.json`、`/statuses/hots.json`，另有用户搜索、7×24 新闻、行情和组合信息。MCP 注册涵盖 `get_user_posts`、`get_post_detail`、`get_post_comments` 等，**未见全站帖子关键词搜索**；用户搜索不能替代讨论搜索。[T2] [T3]

近期有效主分支提交为 2026-09-09 `4c01c17`，修复 Streamable HTTP 多会话生命周期，前一提交修正 Accept header；没有 GitHub release。默认可自动获取匿名 token；账号数据依赖登录 Cookie，登录辅助使用已有 Chrome 或 Playwright。读取数据本身主要为 Node HTTP 请求。[T1] [T2] [T4]

`test/xueqiu-api.test.mjs` 将 fetch 替换成测试响应，验证业务错误、字段规范化和计数等；这是离线测试，不是当前真实雪球成功记录。本轮查到的公开 issue 列表为空，也未找到可证明近期线上通过的 run。[T5] [T6]

`package.json` 声明 `license: MIT`，但固定树未找到 LICENSE 文件，GitHub license metadata 为 null。应写作“声明 MIT、许可材料不完整”，不能直接写成“完整 MIT 已核验”或“作者绝对未授权”。商用/再分发代码前应向上游补齐标准许可文本与版权通知，帖子数据权利仍须另行确认。[T4] [T7]

## 点名的 pysnowball：先识别 fork，再判断维护

`mpquant/pysnowball` **确实存在，但不是最新上游**。公开元数据标识它是 `uname-yang/pysnowball` 的 fork；mpquant 默认分支 HEAD 为 **2021-06-13 `b4b7b13`（README）**，更早的实质接口修复为 2021-06-02 `2a08494`（pankou URL）。2026 年的 `updated_at` 不能作为重新维护的证明。[P1] [P2]

已核查 `pysnowball/api_ref.py`、`realtime.py`、`utls.py`、`token.py`：主要是 `stock.xueqiu.com` 行情、财报、资金、F10 请求封装；通过 `set_token` / `XUEQIUTOKEN` 设置 Cookie/token，未见自动浏览器登录或当前社区搜索/评论 API。不要因为 README 写“雪球 API”就把它当成社区舆情连接器。[P3] [P4] [P5]

上游 `uname-yang/pysnowball` 的最近默认分支提交是 **2025-09-21 `e85fe55`，release 0.1.8 / finance v2 fix**；其 `pushed_at=2025-10-26` 与默认分支最后代码日期不同，二者不混用。名称相同的 PyPI 包也不能归属于 mpquant fork。相较之下，先核查上游再考虑 SDK 方案；仍缺 2026 年持续维护及本轮线上测试证据。[P6] [P7]

mpquant 固定版本含完整 Apache-2.0 文本，上游元数据也识别 Apache-2.0。旧接口封装可作历史参考，但新接入优先级低于上面的当前候选。[P8] [P6]

## 许可与数据使用边界

| 代码许可核查结果                                | 候选                                                           | 商用 / redistribution 判断                                                   |
| ----------------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| 完整 Apache-2.0 文件已读                        | xpzouying MCP、mpquant pysnowball                              | 代码可依其条款商用和再分发；保留许可证/必要通知并标记修改。[X10] [P8]        |
| 完整 MIT 文件已读                               | ReaJason/xhs、AKShare、CNQQC MCP、liqiongyu API                | 代码可依其条款商用和再分发；保留版权和许可通知。[R5] [A8] [C11] [L10]        |
| 只有 manifest / README 声明，未找到独立 LICENSE | jackwener/xiaohongshu-cli（Apache-2.0）、leewhite97 MCP（MIT） | 有许可意向证据，但材料核查不完整；不要标注为完整许可证已验证。[J3] [T4] [T7] |
| 当前没有可核查的源码许可                        | MediaCrawler 当前 deprecated 分支                              | 不作为新分发依赖；历史副本须看其取得时对应版本的许可与权利链。[M1] [M3]      |

所有候选都是第三方工具，**开源代码许可证不能自动替代平台授权、行情再分发许可或社区作者内容许可**。本轮没有核验任何候选已获得平台官方授权，也没有核验股票行情的商用/再分发许可。对此不应从“免费接口”“匿名可访问”“MIT/Apache”作推论。liqiongyu 的 README 对代码与数据权利的区分有明确原文。[L1]

## 待验证事项与后续实验边界

以下仅列出后续验证项目，本次没有执行：

1. 固定 SHA/版本，在目标网络分别验证“关键词搜索 → ID/token → 正文 → 评论”的完整链路；记录采集时间、发布时间、币种/市场、返回数量、截断/分页/失败原因。不要用包能安装或登录成功代替数据链路验收。
2. 小红书：搜索结果是否包含股票/公司相关内容、详情 token 是否可用、评论分页是否完整；登录失效与验证页要明确返回不可用状态，避免空结果误判。
3. 雪球：先定位 CNQQC 最新 E2E 失败阶段，再验证个股讨论、全局搜索、作者限定、原帖、评论；AKShare 另外验证匿名热榜与需要有效 token 的快照/资料，不能互相替代。
4. 新 SDK：验证 liqiongyu 的“匿名 68 端点”在目标地区是否仍成立；其 4 个账号端点作者亦未实证，不应优先作为必需能力。
5. 面向商业部署，补齐上游代码许可材料、第三方依赖许可、平台/内容/行情授权范围；本报告未取得授权，不生成“可合法商用数据”的结论。

## 补充候选：双平台 CLI 与托管接口

以下补充来自各项目的一手文档核查；未安装或调用平台，不据此承诺线上可用。补充检索时 GitHub 匿名 API 已返回 403 rate limit，因此未为这几项声明最新有效代码提交日期。

| 候选                                                                                                  | 与本需求相关的能力                                                             | 接入取舍                                                                                                                                                                                                                                                                                                                                                                              |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [jackwener/OpenCLI](https://github.com/jackwener/OpenCLI)                                             | 同时有小红书搜索、笔记和评论命令，以及雪球热帖、热股和个股讨论；支持 JSON 输出 | 适合在已有 Chrome 登录会话的开发机做探索；需要 Browser Bridge，不是独立免登录 HTTP 数据接口。注意雪球 `search` 搜的是股票，`comments` 返回个股讨论列表，不是某帖楼内回复。来源：[小红书命令](https://github.com/jackwener/OpenCLI/blob/main/docs/adapters/browser/xiaohongshu.md)、[雪球命令及边界](https://github.com/jackwener/OpenCLI/blob/main/docs/adapters/browser/xueqiu.md)。 |
| [socialtoai/xiaohongshu-mcp](https://github.com/socialtoai/xiaohongshu-mcp)                           | 服务商声称无需用户的小红书 Cookie，可搜索笔记、读取评论和用户近期发帖          | GitHub 仓库明确是接入、计费和限制说明；MIT 适用于文档/示例，不能理解为采集服务开源。需要 SocialToAI 账号并按 credits 计费，当前价格应另行查询服务端 capabilities；本次没有付费测试。来源：[README](https://github.com/socialtoai/xiaohongshu-mcp/blob/main/README.md)。                                                                                                               |
| [zen-studio-labs/rednote-xiaohongshu-mcp](https://github.com/zen-studio-labs/rednote-xiaohongshu-mcp) | 服务商声称在 Apify 上提供搜索、笔记详情、评论与作者资料，支持远程 MCP/API      | 托管服务和接入资源仓库，不能凭 MIT 徽章推断底层采集器全开源；需要 Apify 账号与运行费用。无需用户小红书登录是供应商声明，本次未独立验证，也未核实搜索覆盖率、价格与服务承诺。来源：[README 架构、API 与计费说明](https://github.com/zen-studio-labs/rednote-xiaohongshu-mcp/blob/main/README.md)。                                                                                     |

OpenCLI 的 [2026-10-01 小红书搜索问题 #2562](https://github.com/jackwener/OpenCLI/issues/2562) 报告验证码重定向、布局差异和滚动只取首批等情况。本次搜索索引显示 open，但未独立重现；这是具体失效模式的参考，不能推断当前所有用户都不可用。

## 当前 cn-market 项目的接入评估（本地源码核查）

以下是接入设计建议，尚未实现；核查对象包括工作区内未提交的 cn-market 代码，而不仅是分支 HEAD。

### 已有能力与真正缺口

- [现有中国新闻实现](../../src/data/akshare/news.ts) 使用 `stock_news_em` 和 `stock_news_global_cls`，提供东方财富个股新闻和财联社电报；缓存 3 分钟，只返回最新一页，没有原生社区帖子、评论、互动量和情绪分类。`article()` 暂不提供这些中国新闻的全文。
- [News 契约](../../src/data/capabilities.ts) 有文章标题、发布时间、摘要、情绪和影响等字段，未表达帖子作者、评论关系、编辑历史、互动量和采样覆盖。不能把帖子点赞数映射成 bullish，把热度映射成影响评级。
- [路由实现](../../src/data/router.ts) 按顺序尝试 provider，首次成功后返回，成功的空结果也会返回；它是回退链，不是聚合器。因此在 [中国路由表](../../src/data/routes-cn.ts) 的 `news` 链后面加雪球，不会在 AKShare 成功时增加雪球观点。
- [项目依赖](../../package.json) 和 [引擎装配](../../src/engine/factory.ts) 未提供任意外部 MCP server 的通用配置与工具发现机制；把 MCP JSON 配置粘入其他 AI 客户端的说明，不能等同于 TradingAgents 已接入。
- [中国扩展工具](../../src/cn/tools.ts)、[自有工具实现](../../src/cn/china-tools.ts)、[agent 叠加层](../../src/cn/agents.ts) 已有最小接线的路径；建议按 [cn-market 约定](../cn-market.md) 将新内容放入自有目录。

### 推荐的接口边界

新增独立的 `SocialData` 适配层（名称为设计建议），分别接雪球和小红书，先只提供两个内部工具：

| 工具（建议名）  | 输入                                                                    | 输出与用途                                            |
| --------------- | ----------------------------------------------------------------------- | ----------------------------------------------------- |
| `social_search` | `platform`、规范化 `symbol` / 中文关键词、时间窗、`sort`、`limit`、游标 | 帖子摘要、作者、时间、互动量、原帖地址和分页/覆盖说明 |
| `social_post`   | 平台及帖子 ID、评论数量上限、游标                                       | 正文、引用/转发关系、评论、媒体描述及不完整原因       |

`social_search` 的 `platform=all` 应由显式聚合器调用两个适配器，分别保留失败原因；任一平台登录失效，不阻断既有行情、公告和新闻分析。不要用新闻 fallback 表示社区聚合。

已核查的最小调用映射如下，左侧是第三方服务提供的接口，不能误认为平台官方公开承诺的 API：

| 适配器           | 搜索/列表                                                                                                               | 详情/评论                                                                         | 传输与核查来源                                                                                                                                                                                                                                                                                                                                                       |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CNQQC 雪球       | `get_stock_discussions(symbol="SH600519", sort="time", format="json")`；`search_posts(query="贵州茅台", format="json")` | `get_post(post_id="...", with_comments=true, format="json")`                      | MCP stdio / Streamable HTTP；[固定提交的工具注册](https://github.com/CNQQC/xueqiu-mcp/blob/633def3dda5645d38e4fceb3798788727018f6f6/src/xueqiu_mcp/server.py)、[结构化结果实现](https://github.com/CNQQC/xueqiu-mcp/blob/633def3dda5645d38e4fceb3798788727018f6f6/src/xueqiu_mcp/results.py)。JSON 参数与 MCP `structuredContent` 在源码中存在，尚未做真实会话调用。 |
| xpzouying 小红书 | `POST /api/v1/feeds/search`，请求体包含 `keyword` 与可选 `filters`，可选“最新”“一天内”等过滤                            | `POST /api/v1/feeds/detail`，传 `feed_id`、搜索返回的 `xsec_token` 与有限评论配置 | 服务默认文档地址 `http://localhost:18060`；[API 文档](https://github.com/xpzouying/xiaohongshu-mcp/blob/main/docs/API.md)、[路由实现](https://github.com/xpzouying/xiaohongshu-mcp/blob/main/routes.go)。HTTP API 后面仍由浏览器读取小红书，不能把 REST 外观当作不依赖登录或页面布局。                                                                               |

接入选型：

1. **雪球社区先做可用性验证**：先定位 CNQQC/xueqiu-mcp 的公开 E2E 失败阶段，再在目标环境测试讨论、搜帖和原帖 JSON 输出。它当前只是候选；若不能确认链路可用，先不引入运行时依赖。可用受控 stdio MCP 客户端桥接，只注册需要的工具；也可在独立 Python 进程中封装它的结构化函数，通过自有 JSON 行协议调用。后者属于对第三方内部接口的依赖，需要固定 commit 与契约测试，不能把它当成稳定官方 SDK。没有核实到该项目提供与小红书候选相同的 REST 路由，不能编造 `/api/v1/...` 地址。
2. **小红书优先验证自托管候选**：xpzouying/xiaohongshu-mcp 已有 HTTP REST API，用 TypeScript `fetch` 对接自托管服务即可。保留第三方浏览器/登录维护在服务侧，不把浏览器代码搬入 TradingAgents。现有 ADR 对 AKTools HTTP 的拒绝针对 AKShare 独占子进程，并非自动禁止所有独立外部服务。
3. **AKShare 雪球人气数据是轻量补充**：如果只需要关注/讨论/交易排行，先检查已安装 AKShare 版本的相应函数，再扩展现有 Python 白名单；不能因此声称已获得帖子正文或完整舆情。

工具注入到 [catalog 接线](../../src/tools/catalog.ts) 和 [factory](../../src/engine/factory.ts)，再由 [agent 叠加层](../../src/cn/agents.ts) 给 equity / risk 使用。现有工具还按 `Capability` 判断 agent 可用性：社会数据是否配置必须单独判定，不能仅用 `news` 或 AKShare 已启用来推断。避免强制把未配置的社区工具加入每个 agent 的必需工具，导致整个 agent 被可用性过滤掉。

### 结构化数据应保留什么

最少保留 `platform`、平台帖子 ID、作者 ID、规范化证券标识、原帖地址、标题/文本、`published_at`、`edited_at`（如有）、`fetched_at`、评论关系、互动量快照、内容摘要哈希、分页游标和完整性说明。发布时间未知时使用 null，采集时间不能伪装成发布时间；互动量和正文都以采集时刻为准。

- 股票映射：本项目 `XSHG:600519` 对应雪球 `SH600519`；`XSHE:000001` 对应 `SZ000001`。上证指数是独立 series，不要和裸代码 `000001` 的平安银行混淆。小红书主要用公司中文全名、简称和代码组合检索，再做实体相关性核对，不假设有股票 symbol 过滤。
- 小红书搜索返回的 `xsecToken` 是后续详情读取需要的上下文，放在适配器/受控存储内。日志与模型结果不输出 Cookie 或服务鉴权令牌。`xsec_token` 属于笔记链接/详情访问上下文，不等同于账号 Cookie：适配器保留原值，提供用户查看链接时应保持必要参数以免破坏可访问性，避免将整批原始访问上下文写进调试日志。
- 去重区分“同一帖子重采集”“转发”“引用”“跨平台搬运”；不能把转发原文当作当前作者的新观点。正文位于图片/视频时，纯文本缺失应明确说明，OCR/转录属于后续扩展。
- 模型给出的 bullish / bearish 等标签须记录分类来源与版本；平台只提供点赞数时，情绪值仍为空。报告说明检索排序、窗口、样本数与返回上限，避免把相关笔记样本说成整个市场情绪。
- 历史研究须依赖采集快照；今天搜索到的一篇旧帖子，其编辑后正文和今天点赞数不代表历史当时可知的信息。
- 默认保留在本地，不主动设置 `syncs: true`；同步和再分发需要单独确认内容与服务使用权限。

### 最小验证顺序与验收

1. 固定第三方 commit；在用户可完成登录的环境，对贵州茅台、宁德时代、一个指数/ETF关键词分别测试。雪球同时测试最新/热门讨论；小红书测试中文名、简称、代码的误命中。
2. 先验证搜索 → 原帖 → 有限条评论的闭环，记录成功率、真实延迟、是否要求登录、字段缺失及分页停止原因。当前调研尚未执行这些平台实测，因此没有成功率或 SLA 结论。
3. 确认登录过期、验证码、429、超时、部分页失败会映射成明确错误或部分结果，不能伪装成“无人讨论”；请求去重、短 TTL、低并发与退避由适配器实现，具体限额以实测为准。
4. 用固定 fixture 检查证券映射、毫秒时间戳、编辑时间、游标、引用归属及来源链接；用一个小规模实测记录验证结构，不以 mock 测试代替平台可用性验证。
5. 在一份现有个股报告中增加可追溯的“社区观点”内容：分别列出观点、原帖与采样限制，和公告/财报证据交叉核对。完成后再评估定时采集、趋势指标和历史回测。

## 核查来源

以下全部为仓库维护方的 GitHub 页面/API或固定提交源码。列表中的 GitHub API/分支页面是动态状态；源码链接固定到本次核查 SHA，方便复核。

[X1]: https://github.com/xpzouying/xiaohongshu-mcp/commit/5d9054f8f0e7
[X2]: https://github.com/xpzouying/xiaohongshu-mcp/blob/9d5ce63c38050aa8ffd0c56737563127e39b9f2f/mcp_server.go
[X3]: https://github.com/xpzouying/xiaohongshu-mcp/releases/tag/v2.8.0
[X4]: https://github.com/xpzouying/xiaohongshu-mcp/issues/930
[X5]: https://github.com/xpzouying/xiaohongshu-mcp/blob/9d5ce63c38050aa8ffd0c56737563127e39b9f2f/routes.go
[X6]: https://github.com/xpzouying/xiaohongshu-mcp/blob/9d5ce63c38050aa8ffd0c56737563127e39b9f2f/xiaohongshu/search.go
[X7]: https://github.com/xpzouying/xiaohongshu-mcp/blob/9d5ce63c38050aa8ffd0c56737563127e39b9f2f/xiaohongshu/feed_detail.go
[X8]: https://github.com/xpzouying/xiaohongshu-mcp/issues/934
[X9]: https://github.com/xpzouying/xiaohongshu-mcp/blob/9d5ce63c38050aa8ffd0c56737563127e39b9f2f/xiaohongshu/search_integration_test.go
[X10]: https://github.com/xpzouying/xiaohongshu-mcp/blob/9d5ce63c38050aa8ffd0c56737563127e39b9f2f/LICENSE
[J1]: https://github.com/jackwener/xiaohongshu-cli/commits/main/
[J2]: https://github.com/jackwener/xiaohongshu-cli/commit/4d63f3c0c85ccd9054fa8e96d7f761aaf2507449
[J3]: https://github.com/jackwener/xiaohongshu-cli/blob/1a4b365d43b2873b77ba731f6d98068dc0da3469/pyproject.toml
[J4]: https://github.com/jackwener/xiaohongshu-cli/releases
[J5]: https://github.com/jackwener/xiaohongshu-cli/blob/1a4b365d43b2873b77ba731f6d98068dc0da3469/xhs_cli/client_mixins.py
[J6]: https://github.com/jackwener/xiaohongshu-cli/blob/1a4b365d43b2873b77ba731f6d98068dc0da3469/xhs_cli/signing.py
[J7]: https://github.com/jackwener/xiaohongshu-cli/issues/80
[J8]: https://github.com/jackwener/xiaohongshu-cli/issues/85
[J9]: https://github.com/jackwener/xiaohongshu-cli/blob/1a4b365d43b2873b77ba731f6d98068dc0da3469/tests/test_smoke.py
[R1]: https://api.github.com/repos/ReaJason/xhs/commits?per_page=6
[R2]: https://github.com/ReaJason/xhs/blob/f4b62d9f8e4078e631fc6e4ec8e430bc711ee9f0/xhs/core.py
[R3]: https://github.com/ReaJason/xhs/blob/f4b62d9f8e4078e631fc6e4ec8e430bc711ee9f0/example/basic_sign_server.py
[R4]: https://github.com/ReaJason/xhs/issues/128
[R5]: https://github.com/ReaJason/xhs/blob/f4b62d9f8e4078e631fc6e4ec8e430bc711ee9f0/LICENSE
[M1]: https://github.com/NanmiCoder/MediaCrawler/blob/f5a0e810fe2d53da6a12c929357883d41baced4c/README.md
[M2]: https://api.github.com/repos/NanmiCoder/MediaCrawler
[M3]: https://api.github.com/repos/NanmiCoder/MediaCrawler/git/trees/deprecated?recursive=1
[M4]: https://api.github.com/repos/xtekky/xiaohongshu-api
[C1]: https://api.github.com/repos/CNQQC/xueqiu-mcp
[C2]: https://github.com/CNQQC/xueqiu-mcp/blob/633def3dda5645d38e4fceb3798788727018f6f6/src/xueqiu_mcp/tools/social.py
[C3]: https://github.com/CNQQC/xueqiu-mcp/actions/runs/47787732629
[C4]: https://github.com/CNQQC/xueqiu-mcp/actions/runs/46388632907
[C5]: https://github.com/CNQQC/xueqiu-mcp/blob/633def3dda5645d38e4fceb3798788727018f6f6/pyproject.toml
[C6]: https://github.com/CNQQC/xueqiu-mcp/blob/633def3dda5645d38e4fceb3798788727018f6f6/src/xueqiu_mcp/client.py
[C7]: https://github.com/CNQQC/xueqiu-mcp/blob/633def3dda5645d38e4fceb3798788727018f6f6/src/xueqiu_mcp/server.py
[C8]: https://github.com/CNQQC/xueqiu-mcp/actions/runs/45138404130
[C9]: https://github.com/CNQQC/xueqiu-mcp/blob/633def3dda5645d38e4fceb3798788727018f6f6/.github/workflows/e2e-weekly.yml
[C10]: https://github.com/CNQQC/xueqiu-mcp/blob/633def3dda5645d38e4fceb3798788727018f6f6/README.md
[C11]: https://github.com/CNQQC/xueqiu-mcp/blob/633def3dda5645d38e4fceb3798788727018f6f6/LICENSE
[C12]: https://github.com/CNQQC/xueqiu-mcp/blob/633def3dda5645d38e4fceb3798788727018f6f6/src/xueqiu_mcp/auth.py
[A1]: https://github.com/akfamily/akshare/releases/tag/v1.20.76
[A2]: https://github.com/akfamily/akshare/commit/3ac89adf0c4d13f0214263898ce04af480625dd0
[A3]: https://github.com/akfamily/akshare/blob/ddb92867e83e857faa74f9ff3f15789002fc972f/akshare/stock/board/stock_hot_xq.py
[A4]: https://github.com/akfamily/akshare/blob/ddb92867e83e857faa74f9ff3f15789002fc972f/akshare/stock/quote/stock_xq.py
[A5]: https://github.com/akfamily/akshare/blob/ddb92867e83e857faa74f9ff3f15789002fc972f/akshare/stock/quote/stock_basic_info_xq.py
[A6]: https://github.com/akfamily/akshare/commit/066e24f3d3fbc44093c4295d92f971644a65346f
[A7]: https://api.github.com/repos/akfamily/akshare
[A8]: https://github.com/akfamily/akshare/blob/ddb92867e83e857faa74f9ff3f15789002fc972f/LICENSE
[L1]: https://github.com/liqiongyu/xueqiu_api/blob/00a857005dc261029c194b3f5c0603638e6a35ce/README.md
[L2]: https://github.com/liqiongyu/xueqiu_api/commit/00a857005dc261029c194b3f5c0603638e6a35ce
[L3]: https://github.com/liqiongyu/xueqiu_api/blob/00a857005dc261029c194b3f5c0603638e6a35ce/src/xueqiu_api/mcp_server/tools.py
[L4]: https://github.com/liqiongyu/xueqiu_api/blob/00a857005dc261029c194b3f5c0603638e6a35ce/pyproject.toml
[L5]: https://api.github.com/repos/liqiongyu/xueqiu_api
[L6]: https://github.com/liqiongyu/xueqiu_api/blob/00a857005dc261029c194b3f5c0603638e6a35ce/src/xueqiu_api/endpoints/search_stock.py
[L7]: https://github.com/liqiongyu/xueqiu_api/blob/00a857005dc261029c194b3f5c0603638e6a35ce/src/xueqiu_api/sites.py
[L8]: https://github.com/liqiongyu/xueqiu_api/blob/00a857005dc261029c194b3f5c0603638e6a35ce/tests/test_cli.py
[L9]: https://github.com/liqiongyu/xueqiu_api/blob/00a857005dc261029c194b3f5c0603638e6a35ce/.github/workflows/ci.yml
[L10]: https://github.com/liqiongyu/xueqiu_api/blob/00a857005dc261029c194b3f5c0603638e6a35ce/LICENSE
[T1]: https://api.github.com/repos/leewhite97/xueqiu-mcp/commits?per_page=6
[T2]: https://github.com/leewhite97/xueqiu-mcp/blob/4c01c1797df4ba5c9337742abd5ea6ca84bcdebe/src/xueqiu-api.ts
[T3]: https://github.com/leewhite97/xueqiu-mcp/blob/4c01c1797df4ba5c9337742abd5ea6ca84bcdebe/src/index.ts
[T4]: https://github.com/leewhite97/xueqiu-mcp/blob/4c01c1797df4ba5c9337742abd5ea6ca84bcdebe/package.json
[T5]: https://github.com/leewhite97/xueqiu-mcp/blob/4c01c1797df4ba5c9337742abd5ea6ca84bcdebe/test/xueqiu-api.test.mjs
[T6]: https://github.com/leewhite97/xueqiu-mcp/issues
[T7]: https://api.github.com/repos/leewhite97/xueqiu-mcp/git/trees/main?recursive=1
[P1]: https://api.github.com/repos/mpquant/pysnowball
[P2]: https://api.github.com/repos/mpquant/pysnowball/commits?per_page=6
[P3]: https://github.com/mpquant/pysnowball/blob/b4b7b1377c0e692b3f485ee52ca7c6ab8c0e3feb/pysnowball/api_ref.py
[P4]: https://github.com/mpquant/pysnowball/blob/b4b7b1377c0e692b3f485ee52ca7c6ab8c0e3feb/pysnowball/utls.py
[P5]: https://github.com/mpquant/pysnowball/blob/b4b7b1377c0e692b3f485ee52ca7c6ab8c0e3feb/pysnowball/token.py
[P6]: https://api.github.com/repos/uname-yang/pysnowball
[P7]: https://github.com/uname-yang/pysnowball/commit/e85fe550c5daed4ad1429d1f4e048dab239df921
[P8]: https://github.com/mpquant/pysnowball/blob/b4b7b1377c0e692b3f485ee52ca7c6ab8c0e3feb/LICENSE
