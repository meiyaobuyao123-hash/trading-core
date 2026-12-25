# 0009　公开行情使用独立的 Broker

2026-12-25 · 第 1A 步

## 背景

两个 MoneyAgent 入口需要相同的行情、指标和限流。已有账户 Broker 可触及本机凭据。把它暴露给聊天插件会把账户能力带进模型工具的边界。

## 决定

`integrations/public-broker.ts` 只引用 `packages/core/src/market/`。发行物单独打包，由宿主在空环境下启动。两条继承的匿名管道传输 JSON 行，不监听端口。只接受概览、K 线、盘口、资金费率和按编号取消，单帧 16 KiB，最多 4 个并发请求，每个最多 20 秒。宿主退出由标准输入 EOF 通知。请求中不能带地址、签名、凭据、账户或自定义请求头。

不指定来源时查询 Hyperliquid 主市场永续。固定 POST 到官方 info，逐类型核对字段，拒绝非空 dex、额外字段及 HIP-3。每分钟最多 720 权重，深度 2，其余 20，再按申请时间范围保守计入 K 线每 60 根和费率每 20 条的附加权重。见[官方限流表](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/rate-limits-and-user-limits)。

价格、金额和指标使用十进制。只用已收盘的 K 线计算指标，最多展示最近 30 根。相同查询合并，缓存分别为概览 5 秒、K 线 15 秒、深度 2 秒、费率 300 秒。过期后重新请求，失败就返回错误。上游没有时间戳的地方返回空值。

## 影响

本机同一会话服务共用缓存，两个产品间没有共享进程。公开接口故障不影响原有只读账户。只做研究，不提供执行通道。采样仅保留公开字段，验证构建产物不含账户模块，并在隔离版检查子进程和 PTY 无管道。

## 币安扩展

现货只允许 data-api.binance.vision 的公开 GET，永续只允许 fapi.binance.com 的公开 GET。按路径和参数验证，不跟随重定向。现货看最新成交价，合约看标记价。只接受交易中的 USDT 标准永续，持仓美元值由数量乘标记价估算。费率按 Regular 统计，Special 单列。未列出结算周期时先取 8 小时，用最近两次常规结算交叉核对。公开查询不能换源，也不以过期值顶替。

按[现货市场接口](https://developers.binance.com/docs/binance-spot-api-docs/rest-api/market-data-endpoints)和[合约市场接口](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/market-data)逐次记账。现货每分钟 1200，合约 480，统计类每五分钟 200，资金费率相关调用另设每五分钟 100 的共享预算。单币 premiumIndex 和合约 24 小时行情各计 1，不发送缺 symbol 的请求。权重响应头包含同 IP 其他流量，不能将其差值当作接口单价。429 遵从等待时间，418 后本进程停止全部币安行情请求。未引入代理或备用域名。

固定策略来源检查拒绝草稿内的币安来源。当前无交易执行服务，未来接入策略时仍须在草稿、校验、估算、触发、对账及模拟盘执行前逐一调用并验证该检查。
