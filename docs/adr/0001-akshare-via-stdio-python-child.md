# 通过常驻 Python 子进程的标准输入输出调用 akshare，不用 AKTools

akshare 只有 Python 版，而 TradingAgents 1.0 是 TypeScript，并打包成单个 Bun 可执行文件。我们决定由 TS 拉起一个常驻 Python 子进程，脚本通过 `python -c` 传入，双方通过标准输入输出用 JSON 行协议通信：每行一个请求，每行一个结果。

## Considered Options

- **AKTools（akshare 官方 HTTP 服务）**：不采用。既然这个进程由 TS 拉起、TS 独占、随 TS 退出，HTTP 带来的只剩成本：要分配端口（8080 常被占用，随机端口又有"探测后被抢占"的竞态），没有鉴权却把所有 akshare 函数暴露在本机端口上，还多一个依赖。
- **每次调用起一个 Python 进程**：不采用。每次导入 pandas 和 akshare 要 1 到 4 秒。
- **用 TS 直接请求东方财富、巨潮等网站的接口**：不采用。这等于自己维护一套爬虫，而这正是 akshare 在做的事。

## Consequences

- 程序启动时就在后台拉起子进程（默认市场是中国，几乎每次都会用到），常驻内存约 150 到 250 MB。
- Python 和 akshare 由用户自行安装；找不到时 akshare 数据源视为未配置，路由链自动跳过它。
- Python 端只允许调用白名单里的 akshare 函数，并发上限为 4，以免触发东方财富的限流。
- 子进程默认去掉代理环境变量，直连国内站点；TS 本身（模型 API、Tauric、Yahoo）继续走代理。原因：走代理时东方财富返回空内容。确实需要代理的用户可以设置 `TRADINGAGENTS_AKSHARE_PROXY=keep`。
