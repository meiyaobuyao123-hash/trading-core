# 技术方案：Mac 客户端只读共享层

日期：2026-11-20。状态：**检查点1已确认；此修订在代码开发前提交**。业务行为以 [业务方案](business-spec.md) 为准，事实来源见 [research.md](research.md)。按2026-11-20确认的四项决定和估值要求实施。

**2026-11-23 补充优先级：** 新增第 13 节记录用户已批准的币安 Agent 实盘自动交易实施方案，见 [ADR 0006](decisions/0006-approved-agent-live-trading.md)。本次只改文档，不改产品代码或依赖 SHA。前文 M1 的秘密隔离/只读出口仍适用于原 Broker；第 10 节提案确认与硬风控是历史可选路径，不再是新增直持 Key 自动路径的强制要求。不得把两个路径的保证混用。

## 1. 架构与信任边界

```mermaid
flowchart LR
  U[用户] --> S[本地导航与资产 UI]
  U --> N[原生凭据输入面板]
  N --> B[受信连接 Broker]
  K[(macOS 钥匙串)] <--> B
  S -->|固定类型命令与连接 ID| H[Tauri Rust / Electron 主进程]
  H -->|匿名管道 / 私有 MessagePort| B
  B --> C[trading-core 连接与权限模型]
  C --> R[只读请求白名单与限流器]
  R --> E[币安 / OKX / Hyperliquid]
  C -->|不含凭据的数据 DTO| H
  H --> S
  A[Harness 网页 / Claude 对话] --> G[各自 Agent 进程与模型]
```

共享代码不等于共享进程或共享秘密。`packages/core` 只在受信 Broker 中运行；`packages/ui` 只拿经校验的 DTO。Agent 页、模型请求、工具、记忆、MCP、Shell 环境和 workspace 均没有 Keychain 句柄、Broker 通道或原始签名/HTTP 能力。M1 不提供给 Agent 的资产工具；用户复制资产到聊天属于用户主动行为，不做自动注入。

凭据流：用户在独立原生安全输入面板手动粘贴 → 匿名进程管道交给 Broker 的临时内存 → 仅对选定白名单主机做权限验证 → 用户点保存后写 macOS generic-password 项 → 刷新时 Broker 读取并在回调作用域内签名 → 只返回去除原始响应的模型。校验失败、取消、超时均清空临时引用。不给渲染进程 getter，不经命令参数、进程环境或临时文件传秘密。JS/系统库可能复制字符串，不能宣称内存能够彻底擦除；缩短存活时间、关闭 dump/网络调试/遥测是补充措施。

Broker 不监听 HTTP/TCP，本机网页或 Agent 不能猜端口调用。输入端的 native panel 与模型内容显示端分离，凭据不会进入 React state、自动填充、DOM 截图或浏览器存储。剪贴板由用户主动粘贴；App 不后台读取，不自动清空或覆盖用户剪贴板。

## 2. 仓库、包与版本管理

批准后的结构（当前只有 Markdown 文件）：

```text
trading-core/
├── pnpm-workspace.yaml / package.json / pnpm-lock.yaml  # 开发时才建
├── packages/
│   ├── core/
│   │   ├── src/{adapters,permissions,models,network,errors,audit}/
│   │   ├── src/broker/                 # 宿主私有入口，不在 UI 导出
│   │   └── test/{fixtures,unit,contracts,security}/
│   └── ui/
│       ├── DESIGN.md
│       └── src/{tokens,navigation,connections,assets,settings}/
├── native/keychain/                    # 后续：macOS 原生凭据面板与 Security 桥
├── integrations/{tauri,electron}/      # 后续：最小宿主协议和示例，不 import Agent SDK
└── docs/{business-spec.md,tech-spec.md,research.md,roadmap.md,decisions/}
```

pnpm workspace 包名拟定 `@trading-agent/core`、`@trading-agent/ui`，Node 最低基线采用两个产品可共同支持的 Node 24；调研时 CCXT 4.5.93 自身声明 Node >=18，不降低现有 Harness 运行时要求。核心依赖建议固定 `ccxt@4.5.93`，开发批准后重新核实安全公告、锁定完整依赖；不自动用 latest。React UI 不 import core 的 Broker/凭据模块，TS 类型通过单独 `./types` 导出。

pnpm 不能被假定支持 Git URL 后随意指定 monorepo 子目录。采用**根目录作为私有 Git 分发包**，对外子路径导出 `@trading-agent/trading-core/core`、`/types`、`/ui`，根 build 生成对应 dist，内部开发仍为两个 workspace 包。每个产品依赖形如 `git+ssh://git@github.com/meiyaobuyao123-hash/trading-core.git#<完整提交 SHA>`，真实 SHA 由发布记录给出，不用 main 浮动引用、不用旁边的 file: 路径、不在 Git URL 带 token。使用现有 Git 登录方式；开发脚本不读取或输出 GitHub token。

构建：共享仓库测试/构建 → 标签 `v0.1.0` 与完整 SHA → 产品在构建准备阶段通过已固定包管理器、锁文件，从 Git 下载并构建共享包 → 打入 App。根 prepare/build 的实现必须专门验证 pnpm Git 依赖的 workspace 构建，不假定子包自动执行；依赖生命周期脚本默认禁用，只允许受审的根构建步骤。若这种分发不成立，停止更新方案，不静默改成源码软链接。App 首次运行不下载共享代码、Node 或依赖。

升级：共享层兼容性说明和测试报告 → 两产品各自更新 Git SHA 及锁文件 → 完整回归/构建 → 分别提交。可暂时使用不同版本，但报告准确记录；回退只回退软件引用，不擅自回退/导出凭据。数据元信息有 schemaVersion、事务迁移和损坏恢复路径。

## 3. 关键 TypeScript 接口（仅文档契约）

以下代码块是待实现的类型设计，不是当前可执行代码。所有 Decimal 用字符串与精确十进制库处理，禁止用 IEEE 浮点相加资金。时间统一 UTC 毫秒，UI 本地化展示。

```ts
type Venue = 'binance' | 'okx' | 'hyperliquid';
type Environment = 'test' | 'live';
type Decimal = string;
type ConnectionId = string;
type CredentialRef = string; // 随机不透明引用，非密钥/密钥片段
type ConnectionState = 'disconnected' | 'validating' | 'connected'
  | 'degraded' | 'invalid' | 'permission_mismatch';
type Scope = 'read' | 'trade' | 'transfer' | 'withdraw' | 'unknown';
type MarketKind = 'spot' | 'linear_perpetual';

interface Connection {
  id: ConnectionId;
  venue: Venue;
  environment: Environment;
  region?: 'global' | 'us_au' | 'eea';
  accountAlias: string;
  mode: 'credential' | 'public_address'; // Hyperliquid仅后者
  state: ConnectionState;
  reason?: ErrorCode;
  generation: number; // 断开/替换/取消递增，旧响应无法落盘
}
interface PermissionCheck {
  subject: 'credential' | 'public_address';
  decision: 'allow' | 'reject' | 'unknown';
  source: 'binance_restrictions' | 'binance_test_unverified' | 'okx_config' | 'public_only';
  read: boolean | 'unknown' | 'not_applicable';
  trade: boolean | 'unknown' | 'not_applicable';
  transfer: boolean | 'unknown' | 'not_applicable';
  withdraw: boolean | 'unknown' | 'not_applicable';
  unknownScopes: string[]; // 已按可打印字符与长度限制处理
  checkedAt: number;
  validUntil?: number; // API 钱包实际到期，不是校验缓存 TTL
  evidenceExpiresAt: number;
  reasons: ErrorCode[];
}
interface RequestContext {
  signal: AbortSignal;
  requestId: string;
  connectionGeneration: number;
}
interface ReadOnlyExchangeAdapter {
  readonly venue: Venue;
  checkPermissions(ctx: RequestContext): Promise<PermissionCheck>;
  fetchAccounts(ctx: RequestContext): Promise<Account[]>;
  fetchBalances(accountId: string, ctx: RequestContext): Promise<Balance[]>;
  fetchPositions(accountId: string, ctx: RequestContext): Promise<Position[]>;
  fetchOpenOrders(accountId: string, ctx: RequestContext): Promise<OpenOrderPage>;
  close(): Promise<void>;
}
```

`ReadOnlyExchangeAdapter` 是 allowlist 契约，不继承完整 CCXT 类型，不暴露 `request()`、`sign()`、私有原始方法或任意 URL。权限解析须把缺字段映射 unknown；无证据不得 allow。公开地址模式注明“无凭据”，subject为public_address，凭据能力为not_applicable，不伪造一个已认证的Key权限对象；credential模式绝不允许not_applicable通过保存门槛；唯一例外为已批准的币安test环境：source=binance_test_unverified，withdraw等为unknown，UI显示固定警告，不伪造权限证据。

凭据接口只在 Broker 内部导出，UI/宿主 IPC 返回类型不可引用 SecretMaterial：

```ts
type SecretMaterial =
  | { kind: 'binance'; apiKey: Uint8Array; secret: Uint8Array }
  | { kind: 'okx'; apiKey: Uint8Array; secret: Uint8Array; passphrase: Uint8Array };

interface CredentialStore {
  exists(ref: CredentialRef): Promise<boolean>; // 不读取 value 的属性查询
  saveValidated(ref: CredentialRef, value: SecretMaterial,
                evidence: PermissionCheck): Promise<void>;
  withSecret<T>(ref: CredentialRef,
                use: (value: SecretMaterial) => Promise<T>): Promise<T>;
  remove(ref: CredentialRef): Promise<void>;
}
interface DesktopTradingBridge { // 本地 shell 唯一能调用的宿主门面
  listConnections(): Promise<Connection[]>;
  openNativeConnectionWizard(venue: Venue, environment: Environment): Promise<void>;
  disconnect(id: ConnectionId): Promise<void>;
  refresh(id?: ConnectionId): Promise<void>;
  getPortfolio(environment: Environment): Promise<PortfolioSnapshot>;
}
```

`withSecret` 是受信内部约定，不能把回调返回值随意送 IPC；实现用 schema 限制返回 DTO，禁止返回 Uint8Array/签名/原始错误/HTTP body。保存必须由同 generation、同环境、同账户且 TTL 内的校验结果驱动；不能接受 UI 自报 decision=allow。

统一数据模型：

```ts
interface Freshness {
  fetchedAt: number; sourceAt?: number;
  status: 'fresh' | 'aging' | 'stale';
}
interface Account {
  id: string; connectionId: ConnectionId; venue: Venue; environment: Environment;
  type: 'spot' | 'funding' | 'derivatives' | 'unified';
  dedupeIdentity: string; // 本地加盐摘要，不将原 UID/地址放日志
  equity?: Money; availableMargin?: Money;
  supported: boolean; warnings: ErrorCode[];
}
interface Money { amount: Decimal; currency: string }
interface AssetId {
  venueAssetId: string; symbol: string;
  chain?: string; contract?: string; canonicalId?: string;
}
interface Balance {
  accountId: string; asset: AssetId;
  total: Decimal; free?: Decimal; used?: Decimal;
  debt?: Decimal; net?: Decimal; // 已净额口径不能再扣同一负债
  valuation?: Valuation; freshness: Freshness;
}
interface Valuation {
  quote: 'USD' | 'USDT' | 'USDC'; amount: Decimal;
  price: Decimal; source: string; priceAt: number;
  quality: 'market' | 'estimated';
}
interface Position {
  id: string; accountId: string; marketId: string;
  base: string; quote: string; settle: string;
  kind: 'linear_perpetual'; side: 'long' | 'short';
  baseQuantity: Decimal; contracts?: Decimal; contractSize?: Decimal;
  entryPrice?: Decimal; markPrice?: Decimal; liquidationPrice?: Decimal;
  leverage?: Decimal; marginMode?: 'cross' | 'isolated';
  unrealizedPnl?: Money; marginUsed?: Money; freshness: Freshness;
}
interface OpenOrder {
  id: string; accountId: string; marketId: string; kind: MarketKind;
  side: 'buy' | 'sell'; type: string; price?: Decimal;
  quantity: Decimal; remaining: Decimal; filled?: Decimal;
  status: 'open' | 'partially_filled' | 'unknown';
  createdAt?: number; freshness: Freshness;
}
interface OpenOrderPage {
  items: OpenOrder[]; cursor?: string;
  complete: boolean; coverage: 'ordinary_orders_only';
}
interface PortfolioSnapshot {
  environment: Environment;
  accounts: Account[]; balances: Balance[]; positions: Position[];
  openOrders: OpenOrder[];
  totals: { quote: 'USD' | 'USDT' | 'USDC'; amount: Decimal }[];
  valuationCoverage: { valued: number; unvalued: number };
  completeness: 'complete_for_supported_scope' | 'partial';
  warnings: ErrorCode[]; oldestIncludedAt?: number;
}
type ErrorCode = 'INVALID_INPUT' | 'AUTH_INVALID' | 'WRONG_ENVIRONMENT'
  | 'READ_MISSING' | 'WITHDRAW_FORBIDDEN' | 'WRITE_FORBIDDEN'
  | 'PERMISSIONS_UNKNOWN' | 'PERMISSION_API_UNSUPPORTED'
  | 'HL_UNAUTHORIZED' | 'HL_EXPIRED' | 'HL_MASTER_MISMATCH'
  | 'HL_ROLE_UNSAFE' | 'HL_EXPIRY_UNKNOWN' | 'NETWORK' | 'TIMEOUT'
  | 'RATE_LIMIT' | 'CLOCK_SKEW' | 'REGION_OR_IP_DENIED' | 'VENUE_UNAVAILABLE'
  | 'SCHEMA_CHANGED' | 'UNSUPPORTED_ACCOUNT' | 'PRICE_UNAVAILABLE'
  | 'KEYCHAIN_UNAVAILABLE' | 'DISCONNECT_FAILED' | 'DUPLICATE_ACCOUNT'
  | 'LOCAL_STORAGE' | 'BROKER_UNAVAILABLE' | 'UNKNOWN';
interface TradingError {
  code: ErrorCode; retryable: boolean; retryAt?: number;
  safeMessage: string; diagnosticId: string;
  // 无原始 Error.cause / request / headers / response / stack 字段
}
```

## 4. 交易所适配、字段与限流

### 4.1 网络策略与 CCXT 使用边界

固定 HTTPS origin＋HTTP 方法＋完整路径＋允许的查询参数/JSON schema，禁止重定向、任意代理/用户提供 endpoint、关闭 TLS 校验和将签名请求跨域重发。签名只发生在白名单检查后，错误对象立即转安全码。HL 的 POST `/info` 是查询，不能简单把所有 POST 当作写操作；按 type 枚举允许值。`/exchange` 一律不可达。

CCXT 提供模型/错误映射和签名的复用，但权限查询使用交易所专有接口，不凭 unified `has` 能力当 Key 权限。禁止把整个 CCXT 实例暴露给 UI、Agent 或插件；关闭 verbose/debug、关闭自动币种资金网络查询和其他超出白名单的隐式加载。每个适配器的 loadMarkets 实际请求要通过出口单测，没在表中的路径默认拒绝。

上游依赖里会有写操作实现，本期自有源码不调用、不导出，也不通过动态方法名反射调用；构建安全审计区分“依赖中存在不可达方法”和“本产品存在调用”。若用户希望连依赖源码都不得含写方法，CCXT 就不适用，需要先改方案为直接只读 HTTP，不擅自裁剪上游包。

### 4.2 币安

| 用途 | 允许端点/字段映射 |
| --- | --- |
| 权限（实盘） | GET `/sapi/v1/account/apiRestrictions`；enableReading 必须 true；提现、内部/通用划转及各写能力必须明确 false；FIX 只读/IP 限制是独立元数据 |
| 现货余额 | GET `/api/v3/account`：balances 的 free＋locked→total；free→free，locked→used；不以 canTrade/canWithdraw 替代 Key 权限 |
| 现货普通挂单 | GET `/api/v3/openOrders`：orderId 字符串、symbol、side/type、price、origQty、executedQty；remaining 精确相减；整页标明覆盖范围 |
| USDⓈ-M 账户/持仓 | GET `/fapi/v3/account`、`/fapi/v3/positionRisk`：assets 的 walletBalance/availableBalance、账户 margin/equity；positionAmt 的符号结合 positionSide，entryPrice/markPrice/unRealizedProfit/leverage 等按实际 schema 校验，不从缺字段猜值 |
| USDⓈ-M 普通挂单 | GET `/fapi/v1/openOrders`；同上并处理合约精度；不启用账号模式、不调整杠杆 |
| 元数据/时间/价格 | GET `/api/v3/time`、`/api/v3/exchangeInfo`、`/api/v3/ticker/price`；对应 `/fapi/v1/time`、`/fapi/v1/exchangeInfo`、`/fapi/v2/ticker/price` |

Origin：实盘 Spot/SAPI `https://api.binance.com`，USDⓈ-M `https://fapi.binance.com`；现货测试网 `https://testnet.binance.vision`；当前合约模拟 `https://demo-fapi.binance.com`。CCXT 固定版本的 sandbox 与 demo 是两套映射：Spot Testnet 第一时间 `setSandboxMode(true)`；合约 demo 用 `enableDemoTrading(true)`，不能与 sandbox 混用或拿旧 `testnet.binancefuture.com` 当自动备用。正式实现先检查方法存在并做无 Key 契约测试，版本不符停止。

测试请求只能去测试 origin；SAPI 不得沿用 CCXT 默认实盘地址。币安test环境在对应账户签名读取成功后允许保存，permission source=binance_test_unverified，始终标注“测试网无法校验权限（测试网无真实资金）”。live必须由SAPI明确确认enableWithdrawals=false，unknown拒绝。连接environment、region、账户类型不可更新；新环境必须新的连接ID、新凭据项并重新校验；任何平台不允许旧连接原地切换环境。

限流：权限 IP weight=1，现货 account=20，openOrders 指定 symbol=6/全市场=80（官方 Spot 文档），其余按固定版本端点权重登记并在开发时核实。Spot/Futures 的总预算读取各自 exchangeInfo.rateLimits 与返回权重头，不把某个默认每分钟额度写死到所有产品；未来版本变化也必须匹配。USDⓈ-M权重已从当前官方文档核实（2026-11-20）：见下表，不使用猜测值。

#### 币安U本位官方权重（实施前核实）

| GET端点 | IP权重 |
| --- | --- |
| /fapi/v3/account | 5 |
| /fapi/v3/balance（备用，不重复查询） | 5 |
| /fapi/v3/positionRisk | 5 |
| /fapi/v1/openOrders | 单symbol=1；省略symbol=40 |
| /fapi/v1/time | 1 |
| /fapi/v1/exchangeInfo | 1 |
| /fapi/v2/ticker/price | 单symbol=1；省略symbol=2 |

官方来源：[账户](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/account)、[持仓/挂单](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/trade)、[行情](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/market-data)。ticker V2的X-MBX-USED-WEIGHT-1M官方声明不准确，不能据它放大预算；用本地权重与其他响应/动态exchangeInfo限制。

### 4.3 OKX

只允许 GET：`/api/v5/account/config`（权限及 uid/mainUid/acctLv/posMode）、`/api/v5/account/balance`（交易账户）、`/api/v5/account/positions`、`/api/v5/trade/orders-pending`、`/api/v5/public/time`、`/api/v5/public/instruments`、`/api/v5/market/tickers`。挂单路径带 trade 但 GET 是读取，审计不可按子串误判。

config.perm 拆分集合，仅已知 read_only 允许；withdraw、trade、其他写权限拒绝，未知 token 拒绝。余额 eq/availBal/frozenBal/liab、totalEq 保留净值含义，缺字段不可统一用 cashBal 替代；本期不查询资金账户。交易账户以details.eq作各币净权益进行USDT估值，totalEq仅独立USD参考字段，不与details.eq、保证金、持仓盈亏重复相加。发现MARGIN/期权/币本位分区不纳入支持范围。持仓 pos/posSide＋ctVal/ctValCcy/合约规格转换为基础币数量；张数与数量都保留。挂单 ordId、instId、side、ordType、px、sz、accFillSz、state、cTime 对应统一模型，分页 after/before/limit 受控，complete=false 时显示不完整。

注册地区固定 origin：全球 `https://openapi.okx.com`；美国/澳洲 `https://us.okx.com`；欧洲 `https://eea.okx.com`。使用对应区域文档验证功能，不仅更换域名。模拟请求必须带 `x-simulated-trading: 1`，实盘显式省略，凭据分开；CCXT sandbox 模式须在任何请求之前设置，并测试最终头和主机，而非只检查布尔值。

按 User ID 的只读端点预算：config 5次/2秒，balance 和 positions 各10次/2秒，（资金余额6次/秒为调研项，本期不用），普通挂单60次/2秒。公共instruments为20次/2秒（IP＋instType）、tickers为20次/2秒（IP）、time为10次/2秒（IP）；不与UID桶混用，实现前按所选地区文档复核。`50011` 即限流，即使 HTTP 200 也处理；API body.code 不是0也不当成功。

### 4.4 Hyperliquid

Origin 实盘 `https://api.hyperliquid.xyz`，测试 `https://api.hyperliquid-testnet.xyz`，仅 POST `/info`。允许 type：`meta`、`spotMeta`、`allMids`、`clearinghouseState`、`frontendOpenOrders`。未列 type 默认拒绝，加载元数据若需要组合 type 先更新清单与测试。

CCXT已支持主walletAddress＋API wallet privateKey，但M1完全不收私钥、不创建signer、不查钱包授权/到期。仅主地址的clearinghouseState、frontendOpenOrders与公开行情；允许info type缩减为meta、spotMeta（仅换算市场元数据）、allMids、clearinghouseState、frontendOpenOrders。主地址格式校验不代表所有权验证，固定标注“观察模式（只读）”。M2才加入userRole/extraAgents与私钥签名。

永续marginSummary.accountValue按USDC记净权益，assetPositions.position的szi/entryPx/marginUsed/unrealizedPnl等映射持仓；不再加一遍持仓名义价值或PnL。过滤spot的@订单与非原始perp dex，不查spotClearinghouseState。价格可读取同所spotMeta/allMids以换算USDC→USDT；缺可信交易路径时USDC明确列为未估值，不假定1:1。

限流每IP1200权重/分钟；allMids、clearinghouseState各2；其他本期info通常20。M2 userRole为60，extraAgents为20，现阶段无此调用。M1无WebSocket/签名/action额度。

### 4.5 通用调度与部分成功

每个 origin/IP、UID 和端点多维令牌桶，CCXT enableRateLimit=true 为第二道限制；应用保守使用官方预算的最多50%，同一 App 多连接共享桶。两个独立 App 无法精确知道对方预算，收到权重头/429仍需退避；首版不增加跨 App 锁或共享数据目录。

默认连接并发2、连接内私有请求并发1；10秒请求超时、整个向导30秒上限。网络/5xx 最多三次指数退避加抖动，429 尊重 Retry-After，418/封禁停止并提示；认证错误不循环重试。离线暂停、恢复先校验，手动刷新与定时刷新合并。实盘权限证据5分钟 TTL；过期未能复核就停资产请求（币安test例外标签不代表已验证证据）。新连接通过对应环境规则才读数据，通过初始读取才供用户保存；支持范围内部分读取失败可带警告保存为部分异常，不绕过权限门槛。

## 5. 两个客户端接入与 macOS 钥匙串

### DeepSeek / Tauri

本地 React shell 承载导航/交易所/资产/设置；原版 Harness 放同一 NSWindow 的独立原生子 Webview，显示于 Agent 内容区。Tauri 2.12.7 的 `Window::add_child` 需 `unstable`，已获用户同意并锁定版本；原生 resize、缩放、收起侧栏、焦点和快捷键专门验收。

**备用方案**：若锁定多Webview API失效，保留本地shell，改用稳定WebviewWindowBuilder打开独立Harness窗口，仍不给Keychain/交易所IPC。切换成本为宿主窗口创建、焦点/生命周期、快捷键和双窗口回归调整；core、凭据、Harness服务无需重写。估计1～2个开发工作日，实际以构建与Mac回归为准；不静默切换，先更新决定并在汇报说明。

不选 iframe 作为默认：固定版本主页面源码检索未见显式 frame-ancestors 不能证明所有路由可被嵌入；DeepSeek 账户平台登录返回页存在 frame-ancestors none，且跨源 Cookie/登录流程需要运行测试。不得移除上游 CSP/X-Frame-Options 或做代理改头。子 Webview 是顶层浏览上下文，不受 iframe 限制，也不继承本地 shell 权限。

Harness 继续随机127.0.0.1端口、现有HTTP就绪检测、原安全默认、原工作区和进程退出逻辑，不改 Harness 包或 `.dsh` 功能配置。原有Harness启动适配器仍在本App runtime/ 保存短期认证描述，官方启动日志也可能含认证入口；按敏感运行数据保护、权限600、禁止分享/截图/Git。本期不改该既有机制，新增交易所Broker不使用这类令牌。Host 对非当前 origin 导航阻断或在用户明确操作时打开官方外链；新建窗口和 scheme 受限。

Tauri capability 仅精确授予本地 `shell` Webview；Harness 子 Webview没有 exchange/Keychain 命令能力，不能用窗口级通配授权合并边界。Host 校验调用者 label/origin、参数 schema、用户交互与 generation；不授权通用 fs/shell/http。用已打包 Node24 运行 core Broker sidecar，与 Harness 子进程分开，匿名 stdin/stdout 通道不含可被 Agent继承的 fd。窗口退出分别正常结束两个进程组及子进程；重启不出现重复实例。

### Claude / Electron

React shell 接入现有对话内容与工具审批，保留模型设置、流式输出、停止、单实例、CLI ASAR 解包和退出清理。SDK 仍在现有主进程，交易所 core 在独立 utilityProcess/Broker，主进程只路由固定协议，不持久化交易所秘密。`contextIsolation:true`、`sandbox:true`、`nodeIntegration:false` 和受限 preload不变；不启用 webviewTag，不给 Agent HTML 任意 IPC。

模型内容按不可信文本/受控 Markdown 渲染；禁止脚本、HTML事件、远端资源和危险链接方案。连接 native panel 不和对话共用 DOM。审批事件不具有连接凭据读取权。CLAUDE_CONFIG_DIR、settingSources=[]、关闭自动记忆、现有 CLAUDE_CODE_TMPDIR 和 workspace 边界保持。

### 钥匙串实现

两端都直接用 Apple Security.framework generic-password（SecItemAdd/CopyMatching/Update/Delete），Tauri由Rust桥接独立Broker再调用共享Swift helper，Electron同样由独立Broker调用helper；接口实现可共用原生 helper 源码，打包与进程权限由各产品负责。所有秘密走匿名管道，错误输出仅状态码。存在性查询不取 value。默认不启用 iCloud 同步、导出、文件降级存储；钥匙串锁定/拒绝时安全失败。

Keychain service 为各产品 bundle id＋`.trading`，account 为交易所＋环境＋随机 connection ID；模型 Key 与交易所项分离，不以 Key 明文或其片段命名。默认两个 App 各保存自己的项，不承诺未签名 App 可以安全共享 access group。升级可能重新弹出系统钥匙串授权提示，签名/ACL策略需要专门验收。

Electron safeStorage 用钥匙串保护加密密钥、返回密文供落盘，不等同把交易所凭据直接存钥匙串；Tauri Stronghold 是另一种加密保险库，也不满足本要求，二者均不作为本期凭据后端。Keychain 的系统数据库属于 macOS管理的例外，并非应用自行写凭据文件。

## 6. 安全设计与边界验证

| 威胁 | 防护与必须验证的证据 |
| --- | --- |
| 凭据被 UI/XSS/模型获取 | 原生输入；Broker 私有 Secret 接口；固定 DTO；HTML/CSP/导航限制；用合成金丝雀检查所有 IPC、prompt、工具、会话记录无秘密 |
| 日志/异常/签名URL泄漏 | 仅字段白名单日志；关闭 CCXT verbose；抛弃远端原始异常；任何展示前脱敏；不抓包签名请求，不上传 crash dump |
| Agent 通过 Shell 自取钥匙串 | 单靠“不传给模型”不够。子进程不继承 Broker fd/环境；系统层限制 Agent 的 Keychain Security Mach 服务访问及 helper 执行；workspace之外的交换数据不可读。两产品真实子进程分别验证，不以提示词代替硬隔离 |
| Agent 通过本机网络或调试器越权 | Broker 无网络监听/公开 token；连接入口无 generic sign/fetch；发行 App 无 DevTools/CDP/内嵌测试驱动；原有Harness端口不代理交易所请求 |
| 恶意交易所响应/注入 | schema、大小、数量、字符长度限制；受控表格；decimal溢出/NaN拒绝；不渲染任意 HTML；远端文本不进模型 |
| Key 远端增权/到期 | 校验TTL、认证异常复核、到期定时、未知拒绝；确认提现权限则立即停用/删除；不承诺零延迟发现 |
| CCXT或依赖误调用写接口 | 精确出口白名单与拒绝重定向；静态调用扫描＋运行时拦截测试；不导出整个实例；供应链固定版本与安装脚本审查 |
| 本机其他程序、同用户恶意进程、管理员 | Keychain ACL、无网络Broker、最小持久化、签名计划；未签名且同UID环境不构成抵御所有恶意软件的强安全边界，不能承诺防root/屏幕录制/键盘记录。失败或证据不足不宣称“Agent绝对拿不到” |

特别风险：现有 Agent 具备命令执行，若只改 UI/IPC 而不限制 `/usr/bin/security`、原生helper与Security Mach访问，仍可能从系统钥匙串获取秘密。M1 必须在不读取用户真实凭据的前提下，通过专用合成项目验证访问被系统拒绝，测试项存取由临时 native harness完成，输出只成功/失败、不输出 value。**不得对用户已有 Keychain 项执行检查**。若 Harness 默认沙箱或现有 CLI 在加强隔离后无法正常初始化，停止并汇报，不关闭默认沙箱、不把这条安全验证标为通过。

数据保留：本产品 Application Support 下单独 `trading/{connections.json,audit.log}`；connections 只存别名、环境、opaque ref、状态/时间和非秘密地址；资产缓存24小时 TTL，用户可清除；日志7天轮换，默认不含资产数值。Agent workspace不包含 trading目录；App可写自身bundle id标准缓存/偏好/状态/HTTP目录及用户临时目录，Agent不因此获得这些路径。严禁Documents、桌面、~/.claude、仓库或其他App目录写入。原有模型凭据机制保持原样，本期“只存钥匙串”约束针对新增交易所凭据。

## 7. 日志与审计

仅记：本地诊断ID、伪匿名连接ID、交易所、环境、允许的操作枚举、成功/失败码、耗时、重试/限流时间、状态变化、权限校验结论和用户断开事件。不记：API Key/Secret/Passphrase/私钥、签名、请求头、完整URL/query、正文、CCXT原始对象、钱包完整地址/UID、资产明细、模型提示词、剪贴板。

敏感过滤为最后防线，先构造白名单日志对象再序列化。递归屏蔽大小写不敏感的 apiKey/api_key/secret/passphrase/privateKey/authorization/signature/token/credentials 等字段；字符串屏蔽 sk-ant-/sk-样式值、长十六进制私钥、JWT/Bearer、PEM、多行及URL编码变体，截断控制字符。不能靠前缀正则判断币安/OKX无固定格式的秘密安全；真实输入值不进入日志路径，临时已知秘密指纹/精确替换也不持久化。脱敏失败丢弃消息，显示固定安全错误。测试用跨chunk、嵌套、异常cause、双重编码与stderr合成夹具验证。

所有UI错误、日志、测试报告、截图都走同一安全DTO/脱敏策略；测试录屏在凭据步骤只用合成测试数据，人工真Key验收不截图该步骤。记录“凭据可用：是/否”不记Key片段或长度。

## 8. 设计规范

规范正文见 [packages/ui/DESIGN.md](../packages/ui/DESIGN.md)。共享tokens和React页面，宿主只实现桥接、窗口和原生敏感输入；外观不因Tauri/Electron分叉。

扁平、克制、系统字体、细分割线，图标栏＋可收起二级列表；浅色优先、跟随系统深浅；无重阴影、统一圆角、等宽数字。连接小圆点绿/红/灰与文字同时表达；顶部环境条始终显示测试网或实盘·只读。加载用骨架屏，空状态有明确下一步。⌘1/2/3/⌘,及键盘焦点、减少动态效果、对比度均验收。未来订单仅预留设计，无可触发执行控件。

## 9. 测试方案与发布门槛

**当前全部为计划，尚未执行功能测试；本阶段不生成“通过”的M1报告。** 开发批准后新增 `docs/test-report-m1.md`，记录日期、提交/依赖/系统版本、命令、每例结果、证据、缺陷修复复测和覆盖率。不记录秘密。任何失败先修复；跳过注明原因，不计通过。币安test权限未知允许保存必须作为显式例外测试；live未知拒绝测试仍不可删除。

### 9.1 核心单元测试（Vitest＋网络mock）

| 编号 | 三交易所必须覆盖的夹具与断言 |
| --- | --- |
| U01 | 安全权限成功、初始余额成功、保存/重启元数据；断开删除、Keychain失败与原子替换 |
| U02 | 错误凭据、缺读取、提现为true、读＋提现、读＋交易/转账、未知权限、字段缺失；拒绝时无持久化 |
| U03 | 币安测试网无SAPI仍可保存且有警告/live未知拒绝/环境不可变/期货权限不足；OKX read_only集合/HTTP200但业务错误/地区域名/模拟头；HL仅主地址、无私钥入口和signer，私钥/授权相关测试归M2 |
| U04 | 429/418/50011、Retry-After、5xx、超时、断网恢复、取消竞态、旧generation响应、权限TTL过期、时钟偏差 |
| U05 | 三所余额/负债/持仓/合约张数/方向/挂单部分成交/分页解析，缺价格/精度/大金额/负数/零/未知币；净值不重复计入 |
| U06 | 多账户去重、环境隔离、报价桶、旧数据时效、部分快照；HL spot index/perp分流；未知字段/超大响应安全失败 |
| U07 | 不允许的HTTP路径/方法/type、重定向、任意host、CCXT隐式加载、下游秘密返回、无genericIPC/签名出口 |
| U08 | 脱敏、stderr跨chunk、异常嵌套、URL编码、日志白名单、Agent上下文金丝雀检测；模型Key与交易所Key隔离 |

HL必须测试仅地址、不收私钥、不创建signer、不伪称所有权，不发授权查询；API钱包未授权/过期用例明确移至M2，不标成M1通过。

USDT估算单测必须覆盖同所直接/反向/最多两跳、精确小数、缺价/过期/零负价格排除、未估值币种清单、净权益不重复加持仓PnL、同币跨所不借价与跨环境隔离。

覆盖率：packages/core 行覆盖率≥80%，收集全部生产src（含adapter、broker、permissions、network、models、errors、audit），不通过排除低覆盖模块达标；类型声明、构建产物、纯夹具单独排除并列明。权限门、网络白名单和状态机关键分支单列覆盖，80%总线覆盖不替代关键安全分支测试。

### 9.2 无Key公开接口契约测试

| 编号 | 目标与检查 |
| --- | --- |
| C01 | Spot Testnet GET /api/v3/time、exchangeInfo、ticker/price；响应serverTime/rateLimits/symbols和价格字符串 |
| C02 | USDⓈ-M demo GET /fapi/v1/time、exchangeInfo、/fapi/v2/ticker/price；确认当前白名单域名和字段；不尝试任何账户/写请求 |
| C03 | OKX各支持地区的模拟公开time/instruments(SPOT、SWAP)/tickers；确认模拟头、code/data结构、ctVal与计价币；地区不提供则如实阻塞该地区 |
| C04 | HL测试 /info meta、spotMeta、allMids；确认主机、type和资产index；可用公开无所有权地址只测空响应结构，不能宣称真实账户权限通过 |

公开测试不附凭据、签名或Authorization头，发送量受预算限制。保存脱敏schema快照，不保存个人账户数据；网络/地区不可达标记阻塞，不能用缓存伪造通过。私有账户字段契约仍需用户手工测试网验收，mock不能证明真实Key可用。

### 9.3 两个真实客户端的界面自动化

Electron 使用 Playwright Electron；Tauri 使用官方文档推荐的 WebdriverIO＋`@wdio/tauri-service` embedded driver（macOS），仅测试专用构建启用测试插件，发行版必须验证无测试驱动/调试端口。工具版本在开发时锁定，不能假定传统tauri-driver直接支持Mac。

| 编号 | 两端重复执行的场景 |
| --- | --- |
| E01 | 导航点击、⌘1/2/3/⌘,、二级栏收起、窗口缩放、Agent页焦点/滚动保留、重启当前页 |
| E02 | 未连接资产空状态、无余额空状态、骨架屏、部分失败/过期/离线、无估值与单位显示 |
| E03 | 三所向导每一步：选择环境/地区、创建说明、输入（原生测试适配器）、校验、摘要、保存、取消、重复点击、后退；测试D1/D2拒绝/替代路径 |
| E04 | 所有业务错误文案、修正入口、无绕过权限保存、断开成功/失败/取消、旧响应不复活 |
| E05 | 跟随系统/浅色/深色、重启保留；连接点和常驻环境条、键盘导航/可访问名称/对比度 |
| E06 | 每产品六张无秘密截图：交易所、连接向导、资产空状态×浅/深色；截图使用合成数据，无auth URL或真实输入 |

原生输入面板/钥匙串与系统拒绝流程用原生自动化/XCTest配合合成后端；页面mock不算原生输入通过。发行构建另做无调试插件启动验收，不把测试构建当最终App。

### 9.4 安全、回归与打包

S01：扫描四仓本次源码、暂存区、Git历史和新功能运行数据/日志的秘密模式；不打开用户已有凭据/会话内容，不读Keychain。用扫描器在隔离合成测试数据中只输出路径/行号/规则、不输出匹配值。已有私有历史的扫描需本地过滤并汇报位置，不能打印内容。

S02：AST/静态调用审计＋网络出口反向测试，确认自有代码、IPC、工具无写调用；拦截CCXT直接/动态/隐式越界请求；HL只允许info白名单。检查依赖中方法存在不等于本产品允许调用。

S03：合成凭据在合法native harness中写入临时测试Keychain项；分别从Harness/Claude真实Agent子进程权限环境尝试文件读取、helper调用、Security Mach服务、Broker通道探测，只输出拒绝/成功布尔，不把值交给模型；测试后删除本测试项。未达成硬隔离就是失败；不访问用户真实项。Prompt/IPC/session/log/cache中金丝雀泄漏检测必须为零。

S04：断开、权限撤销/提现增权、过期、崩溃/重启、Keychain拒绝；确认无秘密文件、无残余Broker/Node/claude/dsh进程、端口释放、单实例保留。App正常运行写入仅产品允许范围；对~/.claude只核对元数据，不读内容。Documents/桌面元数据观察若需要扩大到此前未授权路径，先报告，不擅自遍历个人文件。

R01：DeepSeek原版Harness加载、模型设置入口、导航来回会话保持、HTTP就绪和停止，现有部署不改。真实对话由用户测试；自动化只走无Key/无模型请求与合成消息事件，报告“未执行真实模型回归”。

R02：Claude新建会话、流式事件、工具开始/结束、权限允许/拒绝、停止、错误、模型设置、CLI路径/配置隔离、正常退出；mock与无Key复现自动化，真实会话和工具由用户验收。本任务不读取模型Key或发送模型请求。

B01：两端完整构建.app/.dmg、磁盘映像校验、arm64与捆绑Node/CLI可执行、无宿主Node/claude PATH、全新安装及升级/重启；新共享包不在首次启动下载。DeepSeek既有部署仅在用户既定范围允许下做start/status/stop，发现外部依赖问题停止，不尝试修复。

自动化全通过、core行覆盖率≥80%、无高危遗留、发行构建验证通过后，才可记“自动化验收通过”。用户未做的真实Key/模型验收单列待人工，不能宣称端到端全通过。

### 9.5 给用户的人工验收清单（未来交付时执行）

| 顺序 | 用户操作（只用测试环境，勿给助手Key） | 预期 |
| --- | --- | --- |
| M01 | 全新安装两个App，打开并切导航/快捷键，检查深浅色 | 空状态正确；顶部测试网；Agent原界面可见 |
| M02 | OKX模拟盘官网建只读Key，自己在原生向导粘贴三字段 | 权限摘要只读；确认后保存；余额/普通挂单显示；无交易按钮 |
| M03 | 使用专用无资金测试凭据验证错误/不适当权限 | 明确错误；提现权限一律不能保存；不为了测试去开启实盘提现 |
| M04 | 币安现货测试网、合约demo各建专用Key | 按D2已批准规则验收；测试读取成功可保存，固定警告可见；实盘权限不明仍拒绝，不发真实Key测试 |
| M05 | HL测试网输入主地址 | 主账户数据正确；“观察模式（只读）”准确；没有私钥/授权界面 |
| M06 | 连接第二账户、重复连接同账户、切测试/实盘视图 | 分区/去重/报价口径正确；测试实盘不混合；不要求切真实交易 |
| M07 | 断网后恢复、后台等待后回前台、手动刷新 | 旧数据标时效；恢复先复核；不会密集重试 |
| M08 | 在测试官网删Key/改权限或撤销API钱包 | 周期内发现并停用；Keychain相应处理；不绕过继续刷新 |
| M09 | 断开、取消断开、重启、重新连接 | 确认删除后不再更新；重启保留非秘密设置；凭据不回显 |
| M10 | 用户自行测试两端原有模型对话、工具审批/停止 | 原有功能无回退；交易所秘密不进入对话或工具；助手不参与真实Key/模型请求 |

## 10. 里程碑 2 技术设计（本次不实现）

> **DeepSeek 已被取代**。请按[规格 V1.1 第 1.3 节](https://github.com/meiyaobuyao123-hash/trading-agent/blob/main/docs/specs/交易Agent功能与策略规格_V1.1_20261224.md#13-取代的旧决定)执行。Claude 产品暂停，以下内容仅保留历史背景。

历史可选提案模式：以下“只取得提案工具/必须人工确认/硬风控”的约束不适用于第 13 节已批准的币安直持 Key 自动模式。可选模式也尚未实现。

未来单独包/进程承载执行，不扩充M1只读适配器的运行时能力。Agent只取得 `submitProposal`，没有任何执行、签名或风险override工具。以下仅接口设计：

```ts
interface TradeProposal {
  id: string; version: number; environment: Environment; accountId: string;
  marketId: string; side: 'buy' | 'sell'; quantity: Decimal;
  orderType: 'market' | 'limit'; limitPrice?: Decimal;
  leverage?: Decimal; stopLossPrice?: Decimal;
  maxSlippageBps: number; estimatedFees: Money;
  quoteAt: number; expiresAt: number; rationale: string;
}
interface ProposalTool {
  submitProposal(proposal: TradeProposal): Promise<{ proposalId: string }>;
}
interface RiskDecision {
  allowed: boolean; ruleVersion: string; reasons: string[];
  checkedAt: number; expiresAt: number; snapshotHash: string;
}
interface UserConfirmation {
  proposalHash: string; proposalVersion: number; accountId: string;
  environment: Environment; confirmedAt: number; nonce: string;
  // 宿主原生确认界面生成，不能相信Agent提交的同名JSON
}
interface RiskEngine {
  evaluate(p: TradeProposal, snapshot: PortfolioSnapshot): Promise<RiskDecision>;
}
interface ExecutionGateway { // 只向受信宿主开放，M1不导出/不实现
  executeConfirmed(p: TradeProposal, confirmation: UserConfirmation,
                   idempotencyKey: string): Promise<{ intentId: string }>;
}
```

流程：schema验证提案 → 非权威预检查 → 原生用户确认不可变摘要 → 执行层核验环境/账户/权限/TTL/签名授权 → 取新行情与余额 → 硬风控规则引擎检查并原子预留风险预算 → 持久化intent → 一次提交 → 状态同步。任何字段变化、规则/余额/行情过期都要求重新确认；Agent修改“风控通过”字段不影响执行层。

规则引擎在执行进程，规则库版本化，默认deny；单笔、日亏损、杠杆、品种、总敞口、频率、行情/账户新鲜度均硬限制，Agent不能写配置/预算。用户确认也不能越过硬上限。实盘能力启用另人工确认，环境切换两次确认，凭据/预算/订单命名空间完全隔离。

幂等键绑定环境、账户、proposalHash和用户nonce，SQLite事务唯一约束、单写执行者、确认一次性消费、客户端禁重复点击；重复调用返回同一intent。交易所clientOrderId按其限制稳定映射；网络结果未知记submitted_unknown，按client ID/交易所ID查询后收敛，不自动重发。不同App同时执行同账户需要跨进程/跨产品协调，这是M2前置决定，不能以两个本地独立锁宣称全局幂等。

订单状态拟为created→confirmed→risk_reserved→submitting→accepted/unknown/rejected→partially_filled→filled/canceled/expired，事件去重与顺序号保护；用户流＋REST对账，断网恢复先对账再开放执行。取消及复杂订单策略若要加入另行评审，本次没有执行代码、网络路径或模拟下单调用。

## 11. 风险、待定与开发顺序

D1～D4见业务方案第10节。另有上线前硬门槛：OKX所选地区限流与实际可用性、私有响应字段真实契约、原生多Webview兼容、Git monorepo包分发、Agent系统级Keychain访问阻断和未签名升级提示。调研结果不等于这些已验证。

开发获批后顺序：固定接口/夹具与出口防护 → native Keychain/Broker合成测试与Agent隔离 → 三适配器及解析 → UI shell与页面 → 两端集成 → 完整自动化/覆盖率 → 公开契约 → 最终发行构建 → 用户测试网与模型验收。安全门或依赖能力不成立立即停下报告，不先做外观掩盖阻塞。

检查点1已获确认，先提交本修订再推进第4～6步。真实凭据与模型请求仍由用户人工验收。

## 12. USDT估算算法（已确认）

按连接所在交易所的公开市场构造有向价格图，直接/反向优先，最多两跳；只用90秒内正价，不跨交易所/环境取价，不假设稳定币平价。输入为支持账户的每币净权益（已含其PnL/负债口径），不把持仓再加入。USDT本币1:1无需行情；其他币缺路径时排除并列明。返回estimateUsdt、excludedAssets、priceSources和estimatedAt；无一可估值时为null而非0。两跳仅允许元数据确认的BTC/ETH/USDC/USDT中转，不能用同名代币猜身份；精确Decimal运算。UI标题固定“USDT估算总值”，显示未估值币种与覆盖率。

## 实施记录

元信息和资产缓存合并到trading/connections.json，通过一次原子rename提交，兼容旧cache.json只读迁移；不包含秘密。为匹配固定CCXT版本，专有fetch2使用api数组并合并模拟头，关闭请求历史。公开契约21项通过；源码覆盖率/产品集成以最终测试报告为准。

Mac自动化实施补充：当前embedded WebDriver仅枚举单WebviewWindow；测试专用构建增加automation窗口复用相同React界面与Broker，并用测试命令独立断言真实主窗Harness子视图、HTTP就绪、本机origin和凭据访问拒绝。生产构建不包含automation窗口/驱动/测试命令，仍使用主窗原生子Webview；最终另做发行窗口检查。

### M1实施细化

原生凭据面板允许用户停留最长120秒；仅其后的权限与资产网络校验受30秒总期限限制。连接刷新按顺序执行（并发1，比上限2更保守），连接内同样串行；网络/超时/5xx最多三次尝试，250/500毫秒指数基数加抖动，429/418不立即重试，遵守retryAt。OKX普通挂单首版固定最多100项，满页显示不完整，不静默视作完整列表。导航当前页仅进程内保留，重启回Agent；外观和连接持久化。刷新频率首版固定前台30秒/后台120秒，不提供可调刷新选项。

实现说明：Electron的Agent内容保留在原受信renderer的独立DOM区域，只有模型文本渲染，不创建远端HTML。它与交易所UI不是两个WebContents；秘密输入在原生进程，Agent CLI在独立受限进程。每次刷新重验权限，比5分钟TTL更保守；定时到期API钱包不适用于M1。

## 13. Agent 交易 Key（2026-11-23 实施方案，待开发）

> **DeepSeek 已被取代**。请按[规格 V1.1 第 1.3 节](https://github.com/meiyaobuyao123-hash/trading-agent/blob/main/docs/specs/交易Agent功能与策略规格_V1.1_20261224.md#13-取代的旧决定)执行。Claude 产品暂停，以下内容仅保留历史背景。

### 13.1 两条独立凭据通路

```text
用户 → 新原生安全输入 → 受信宿主权限校验 → <bundle>.agent-trading Keychain
                                              ↓ 受信内存校验；仅启动时注入环境
             Claude SDK / Harness 子进程 env：BINANCE_API_KEY / BINANCE_SECRET_KEY / BINANCE_API_ENV
                                              ↓ Agent 及后代可读
                      离线打包的派生 Skill → 受限 Binance CLI → 币安交易接口
                                              ↓ 安全摘要
                                  本产品 agent-trading/audit.jsonl

原只读连接 → <bundle>.trading → 原只读 Broker → 原只读出口：保持不变
```

用户批准的暴露对象是**产品运行时 Agent**，不是开发本项目的 Codex/助手。不把 Key 作为模型提示词输入，但 Agent 可通过任何命令读环境变量并把结果交回模型，无法给出不外泄的绝对保证。CLI 限制和本地限额可绕过；交易所权限与账户资金隔离才是独立于此 App 的限制。

**未来文件：** core 新增 `packages/core/src/agent-trading/{types,credentials,permissions,validation,lifecycle,audit}.ts` 和 `native/agent-trading-helper.swift`；现有 `protocol.ts`、`service.ts`、`network.ts`、`integrations/broker.ts` 不增加交易能力。两产品新增私有宿主接口，不在只读 Bridge 添加 getSecret/rawRequest。

### 13.2 原生安全输入、Keychain 与验证

- 新 helper 使用 NSSecureTextField 与 Security.framework。提供宿主私有的 collect/validate/store/load/remove 入口，秘密仅经匿名管道到宿主临时内存；UI 得到的只有 hasKey、别名、环境、市场、权限摘要与 enabled。禁止秘密进入 renderer、URL、参数、文件或全局 `process.env`。
- service 分别为 `com.wenruiwei.tradingagent.claude.agent-trading`、`com.wenruiwei.tradingagent.deepseek.agent-trading`；account 为 `binance:<prod|testnet|demo>:<market>:<random-id>`。模型 Key、原 `.trading` 与另一产品项不复用。HMAC Key/Secret 作为一个受保护记录原子保存；不支持 PEM/文件私钥。保留 Keychain ACL 与 Agent 的 Security Mach 拒绝。
- 一个Agent进程只选择一个active Key记录；market可为spot/usds/both，实盘both须证实两种交易权限，测试/demo须分别通过所选环境的只读鉴权，不声称核实了SAPI开关。不能把多个账户Key塞进同名变量或让Agent选Key；换账户/市场/环境先停进程、递增generation、重新验证后重启。
- 受信 helper 用临时内存 HMAC-SHA256 签名查询固定 `https://api.binance.com/sapi/v1/account/apiRestrictions`，校时 GET `/api/v3/time`；拒绝重定向、任意 base URL、宽松 TLS、原始错误正文输出。实盘必要字段 `enableWithdrawals` 必须明确 false，`enableReading` 和所选 `enableSpotAndMarginTrading`/`enableFutures` 必须明确 true；`ipRestrict` 必须是 boolean，false 为显著警告。缺失/未知/网络失败不保存、不注入，不将 `canWithdraw` 等账户字段替代该证据。其他已知开关作为受限枚举摘要显示，不自动改交易所权限。
- 建议关闭 `enableInternalTransfer`、`permitsUniversalTransfer` 等额外能力；显示其状态及风险。它们不是提现开关的别名；关闭提现不代表关闭划转。现货/杠杆共享权限也不能靠本 CLI 禁用 margin 命令就声称交易所已禁止杠杆。
- 实盘保存/首次启用前重新校验，证据有效期最多30秒；已启用运行中的临时复核失败按13.7降级，不终止Agent。**testnet/demo允许保存/启用**：环境固定到非实盘origin，显著提示“测试网无法校验权限（无真实资金）”，记录`permissionEvidenceSource=test_environment_exception`、`withdrawals=unknown`，不伪造false。仅向该环境的`GET /api/v3/account`（spot）/`GET /fapi/v3/account`（usds）做只读鉴权；不为验证下单、不向prod SAPI发送测试Key。预期无SAPI不触发循环复核失败；有效鉴权与必要账户状态恢复可支持测试态许可。任何可信提现true仍拒绝。A阶段manager/CLI均硬编码阶段能力仅testnet/demo，prod在保存/注入/出站三处拒绝，不能只隐藏UI。
- 非秘密状态放本产品`agent-trading/state.json`：schemaVersion、opaque账户/凭据ref、环境/市场、enabled、generation、evidenceSource、permissionMode、最近成功检查/原因、policyVersion；另存限额和UTC计数，不存Key/Secret/签名/原始权限正文。该目录不加进Agent文件白名单；不因暂时降级清空Keychain或计数。

**未来文件：** 上述 core 新 helper/模块、`packages/ui/src/agent-trading/index.tsx`；Claude 新 `src/main/agent-trading.ts` 和现有 `index.ts`/`preload.ts`/`src/shared/types.ts`；DeepSeek 新 `desktop/src-tauri/src/agent_trading.rs`、现有 `main.rs`、新增 `permissions/agent-trading.json` 与本地 shell capability。调用方仍核对窗口/origin，Harness 远端 webview 没有秘密 getter。

官方权限依据：[Get API Key Permission](https://developers.binance.com/en/docs/catalog/core-trading-wallet/api/rest-api/account)。接口权重按该固定官方端点/后续实现时最新官方资料建立预算，不沿用资产读取权重或猜测交易接口权重；本次未调用该接口。

### 13.3 Claude 的具体注入点、Skills 与权限

现状已读：`src/main/agent.ts` 的 `Agent.run()` 构建局部 `env`，`Options` 当前为 `skills: []`、`plugins: []`、`settingSources: []`；`PreToolUse` 和 `canUseTool` 都把写/命令交用户审批。`spawnClaudeCodeProcess` 通过 sandbox-exec 启动打包的原生 claude，`permissions.ts` 只允许工作区文件工具，系统 profile 也尚未放行额外 Skill/CLI 资源路径。

计划改动：

1. `index.ts` 启动前从独立manager取得本次generation的交易凭据，在`agent.ts`局部env增加三变量，`BINANCE_API_ENV`显式prod/testnet/demo；A只接受后两者。仅传原生claude子进程，不赋Electron全局环境、不传Broker/renderer。未启用/诊断无Key/首次实盘验证未通过/完整停用时不含三键；**运行中一级降级保留现有env，不停Agent也不假称已撤Key**。`runtime.ts`只保存允许变量名称/资源，不保存值。
2. Forge 把固定 Skill 派生包、arm64 CLI、独立 helper 放 `Contents/Resources/agent-trading/`，原生二进制在 ASAR 外且为 0755。SDK 用显式 `plugins: [{type:'local', path:实际资源路径}]` 加载仅含该 Skill 的本地插件，`skills` 从空数组改为指定插件限定名，例如 `agent-trading:binance`，不是 `all`。保留 `settingSources: []`、独立 `CLAUDE_CONFIG_DIR`、关闭自动记忆、空 MCP；无需启用 user/project 源或访问 `~/.claude`。
3. `permissions.ts` 为工具列表/工具策略增加仅该名称的 Skill 支持，并允许只读访问已校验的 bundle Skill/CLI 资源；不放宽 workspace 以外的任意用户路径。`agent.ts` 的 systemPrompt 删除“没有交易/禁止下单”的旧全局措辞，写明已启用自动模式及禁提现/不泄密规则。**只改 skills 数组不能完成集成。**
4. 同时改PreToolUse/canUseTool：受审CLI绝对路径、固定子命令、合法schema与对应策略通过才自动allow，不逐笔确认；一级降级时仍能调用纯撤单/可证明减仓，不能用“所有CLI都需新鲜SAPI”的总闸误封。CLI自身再次执行权限/限额/减仓判断。完整解析argv并拒绝管道、重定向、替换、复合命令、env覆盖、profile/base URL覆盖；普通写/其他Bash保留审批、permissionMode=default，不用bypassPermissions。失败拒绝这条调用，不据此承诺任意脚本读不到Key。
5. 为 Bash 显式配置 SDK sandbox：`enabled: true`、`failIfUnavailable: true`、`allowUnsandboxedCommands: false`。网络只放行当前环境所需币安域名，采用 `strictAllowlist`，不为了运行 CLI 关闭文件隔离或全部网络限制。`autoAllowBashIfSandboxed` 不全局开启，自动批准在上述精确工具策略内完成。新 Binance 变量须可被这条命令继承，不被 credentials deny/mask 阻断；保留其他秘密（包括模型 Key）的子命令隔离。SDK 内层与现有外层 profile 叠加是否兼容，须以无真实 Key 的合成集成测试验证，不凭配置名字宣称通过。

**未来文件：** Claude `src/main/{agent,agent-trading,runtime,permissions,index,processes,preload,diagnostics,events}.ts`、`src/shared/{types,redaction}.ts`、`forge.config.cjs`、`scripts/build.py`、新增插件资源。SDK 本地锁定 `0.3.329` 的类型声明已核对支持上述 `skills/plugins/sandbox` 项；官方 [Skills](https://code.claude.com/docs/en/agent-sdk/skills)、[Plugins](https://code.claude.com/docs/en/agent-sdk/plugins) 支持显式本地插件加载。发现的 Skill 名称与初始化事件必须实际验收，不能把示例限定名当已验证事实。

### 13.4 DeepSeek 的具体注入点与环境清理适配

现状已读：`desktop/src-tauri/src/main.rs` 的 `launch()` 使用局部 `Command` 与 `env_clear()`，随后设置 DSH/XDG/TMP；入口为 `desktop/runtime/desktop-entry.mjs` 的官方 `runProfile()`。本任务前的文件白名单继续有效，原只读 Broker 单独启动。

**重要依赖事实：** 固定 `@deepseek-ai/dsh@0.2.2-rc.1` 的 `@deepseek-ai/dsh-subprocess` 使用 `/KEY|PASSWORD|SECRET|TOKEN/i` 清理子命令继承的环境。只向 Harness Node 注入两个秘密，工具 Bash/PTY 仍会丢失；`BINANCE_API_ENV` 本身不被这条名称规则过滤。官方服务允许显式 `spec.env` 在清理后覆盖，因此不修改包源码、不关闭清理规则，而使用产品侧扩展。

计划：

1. Rust `launch()` 在受信 manager 验证本次 generation 后，仅给 Harness 的 `Command.env` 注入三变量；不修改 HOME，不设 Rust 进程全局环境，不把变量交给 Broker。`--diagnostic-no-key` 和未启用模式不加载真实凭据。
2. 新产品插件 `desktop/runtime/agent-trading-subprocess.mjs` 派生官方 `LocalSubprocessRuntime`，对 `spawn(spec)`/`spawnTerminal(spec)` 仅在已启用的这份 Harness 运行实例中显式补入三键，再委托原实现，保留同步/异步接口与终端/后代回收语义。通过 `runProfile.patchFiles` 的打包补丁替换原 subprocess provider，**不能在同一 Cordis context 同时挂两个 provider**（官方服务会拒绝重复注册）。该 service 不是天然的单会话身份边界，所有走该实例 provider 的工具/PTY/LSP 后代可能继承，所有同进程插件可读父环境；UI 必须说明启用/停用影响整个 Harness 实例，不能承诺只有一个 CLI/会话可见。不把秘密放补丁、JSON、持久配置或 spec 调试输出里。
3. 本方案仅 Mac。已读本地提供方：darwin PTY 直接经 node-pty 启动；带环境的 `launch-request.json` 路径用于 Linux scope，不沿用为本产品方案。实现时必须以合成环境标记验证普通 spawn、Bash、PTY 和所有临时文件/日志没有意外序列化；有落盘就阻止启用并报告，不能把 0600 当作允许秘密文件的理由。
4. 用官方 skill-filesystem 提供方的 `includeDefaultRoots: false` 和显式 `bundledSkillDir` 指向打包受控 Skill；只设 `DSH_BUNDLED_SKILL_DIR` 配合关闭默认根不够，因为该版本会忽略默认根环境值。通过同一产品资源补丁设置，不改现有用户 `.dsh/` 或旧部署。保留官方工具注册/安全模式；若自动命令能力需改官方可配置审批策略，限定于该自动交易模式，不使用全局不受限模式。
5. `trading.rs` 的 Harness profile 只增加实际 bundle 内 CLI **文件**与 Skill **只读子树**，动态 canonicalize/转义；十个数据子目录、trading/Keychain 拒绝规则保持。新宿主 `agent-trading/` 状态/审计目录不开放给 Agent；不把整个资源目录、HOME 或用户配置加入白名单。

**未来文件：** DeepSeek 新 `desktop/src-tauri/src/agent_trading.rs`、`desktop/runtime/agent-trading-subprocess.mjs`、`desktop/runtime/agent-trading.patch.yaml`；修改 `desktop/src-tauri/src/main.rs`、`trading.rs`、`desktop/runtime/desktop-entry.mjs`、`desktop/frontend/main.ts`、`desktop/scripts/build.py` 与资源声明。原 Harness npm 包与旧部署 `harness.py`/`.dsh/` 不改。环境适配器/patch 的运行兼容性尚未验证，是实施门槛。

### 13.5 官方 Skill、CLI 与发布固定清单

只计划启用 **一个**官方来源 Skill 的受审派生版，不把 spot/futures 两个参考页冒称两个独立官方 Skill：

| 上游对象 | 固定版本/提交 | 计划用途与审核结果 |
| --- | --- | --- |
| `binance/binance-skills-hub` 的 `skills/binance/binance/SKILL.md` | `7d1b1f78d525f9e653b96819f91a549302fda1da`；frontmatter 2.1.0 | 已逐项阅读 SKILL、auth、spot/futures 参考页；派生后只保留现货/U 本位命令。现货用于行情/账户/订单，U 本位用于行情/持仓/订单与必要杠杆/保证金模式设置 |
| `binance/binance-cli` | `f7c7e4ee5e36f27e7712cfa28c91b1bc2597ae87`；Cargo 2.3.0 | 已读 main、utils、custom_requests、profile；核对 spot/usds 命令分派到每个 SDK 调用，追查 wallet/sub_account 的危险分支；不运行 CLI |
| `binance-sdk` | Cargo.lock 77.2.0；crate SHA-256 `b193f2f00dabd41539ba21afde0da32f28fc123fca016d74a9e7557b98b25c6d` | 已下载并按锁校验源码，无安装/执行；`binance-connector-rust` 对应 VCS `aec7a9d054821889474737ddba6cc0f38dbcf3cb`。逐一核对 spot 48、usds 95 个 REST method/path，另核对危险接口 |

构建期获取以上固定提交，保存 provenance、许可证、派生补丁与每个文件/二进制哈希。新增 `agent-skills.lock.json`，产品构建从固定共享分发版本打包资源；本次不更新任何产品 Git SHA。未来共享功能提交后才分别升级产品锁文件，禁止相邻目录 link/file 生产依赖。

上游与本产品的必要差异必须显式记录：删除运行时 curl/npm 安装元数据与教程；删除 profile create/view/active-file、`.env` 和任意 request 教程；只保留环境变量认证；将上游逐笔实盘确认改为已启用模式下自动执行，保留禁提现与不泄密要求。原上游文档/CLI 并不天然满足本产品规则。

受限 CLI 由上述 Rust 源码派生后构建 macOS arm64 二进制，SDK 只开启 `spot`、`derivatives_trading_usds_futures` features，另用专用最小验证模块请求 apiRestrictions。删除未列出命令的分派/实现；不打包完整上游 CLI 再只隐藏帮助。完全去掉 profile 文件读写、任意 URL/签名 request、自定义 base path/private-key 文件、interactive/未校验 JSON 参数入口，HMAC 仅读三环境键，prod 不使用缺省推断。显式固定 API origin、method、path、query schema、禁止重定向；禁用写请求自动重试。必要 JSON 数组等参数须单独 schema 校验，不接受任意字段透传。源码/构建均不执行上游安装器。

Claude 用 Forge extraResource；DeepSeek 用 Tauri 资源映射，二进制 0755、App 内自包含，构建检查不能链接用户 Homebrew 路径的 dylib。两个产品运行时 PATH 仅加入此二进制目录，不依赖宿主 Node/npm/Claude Code/CLI；不在运行时下载。

**未来文件：** core 新 `agent-skills.lock.json`、`skills/binance/{SKILL.md,references/}`、`native/binance-agent-cli/{Cargo.toml,Cargo.lock,src/}`、`scripts/{prepare-agent-skills,audit-agent-skills}.mjs`；两产品构建文件见 13.3/13.4。锁定 SHA 是审查基线，不等于对其所有上游模块背书；未启用的其他 Hub Skill 不宣称已审计。

### 13.6 出站、提现/划转禁用与能力限制

生产仅用`api.binance.com`（spot/SAPI）、`fapi.binance.com`（usds）；spot testnet用`testnet.binance.vision`，spot demo用`demo-api.binance.com`。2026-11-23复核[官方U本位General Info](https://developers.binance.com/en/docs/products/derivatives-trading-usds-futures/general-info)现将testnet REST写为`demo-fapi.binance.com`，不能继续把固定SDK旧`testnet.binancefuture.com`常量视为当前可用承诺；后续受控CLI须显式核实并映射官方非实盘地址，保留派生差异，不自动升级上游SHA。testnet/demo在U本位如落到同一官方模拟服务，不代表两份独立账户/配额；本地Key记录仍按环境隔离。所选环境不支持则明示不支持，绝不混合试Key或退回prod。A阶段prod host禁止出站。

testnet/demo可按13.2环境例外启用。参考[官方现货Testnet](https://developers.binance.com/en/docs/products/spot/testnet/general-info)、[现货Demo](https://developers.binance.com/en/docs/products/spot/demo-mode/general-info)核对入口/模拟规则；本次只读文档，没有调用公开/私有数据接口或验证真实Key。

受限 CLI 只保留附表标“计划启用”的接口；其余命令不分派、不构建成入口。整组 wallet、sub-account、margin-trading、convert、algo、coin/options/portfolio、支付/理财/链上及 WebSocket 命令均不开放；不把普通读取名称当成资金操作许可。特别禁止任意 `request --signed` 和 `BINANCE_*_BASE_PATH`，否则能够越过子命令限制或向任意服务器发送鉴权材料。

CLI 出口/自动 Bash 白名单只是所带组件限制。Agent 已直接持 Key，即使只放币安域名，也可以自行对同域其他端点签名；域名过滤无法证明不调用提现/划转。提现硬底线依赖交易所确实不授予提现能力；建议关闭所有多余划转权限，无法由 App 保证交易所权限粗粒度限制之外的行为。不得把删掉 wallet 子命令写成“Agent 绝对无法提现/划转”的验收结论。

**未来文件：** core `native/binance-agent-cli/src/{main,permissions,network,spot,futures_usds}.rs`、锁定清单与安全测试；Claude `permissions.ts`/`agent.ts`；DeepSeek 产品 subprocess 适配器和受控 profile 补丁。原 M1 `packages/core/src/network.ts`、只读 Broker 不变。

### 13.7 权限复核与一键停用

**状态与复核源：** 宿主记录enabled/generation与`verified | test_exception | restricted_reduce_only | disabled`。prod首次保存/启动必须有新鲜合格SAPI，运行证据TTL最多30秒，宿主正常每15秒复核并在唤醒/回前台触发；testnet/demo使用环境例外及对应只读鉴权，不去请求不存在的SAPI。轮询服从官方限流/Retry-After，单一在途、退避，不承诺固定周期必达。新开仓每次通过宿主策略快照复核，而不是每个CLI各无界轮询。

| 级别/事件 | 触发与处理 | 恢复与远端影响 |
| --- | --- | --- |
| 一级 `restricted_reduce_only` | 权限复核429/418、超时、断网、5xx、证据过期/字段不完整、所需许可暂缺/无法确认；保留enabled和当前Agent/env，更新policyVersion。CLI拒绝新开/加仓/增风险修改/增加杠杆，仅放行读、纯撤单、可证明减仓。UI精确显示“权限暂时无法确认，已暂停开新仓”。 | prod同环境/账户/generation取得≤30秒合格SAPI；测试例外在对应环境鉴权/必要状态恢复后返回test_exception。更新版本后允许新请求，不自动重发被拒/未知订单，不清计数。挂单仍可能成交、持仓不自动变，主动撤单/减仓仍受网络/交易所限流。 |
| 二级 `disabled` | 受信权限结果明确enableWithdrawals=true，或官方明确Key失效/认证失败；持久化禁用并执行完整停用。用户停用/退出也用此生命周期，但不是把临时复核失败升级成失效。 | 无自动恢复。修复/重录后由用户明确重新启用：prod重新取得合格SAPI，testnet/demo按环境例外鉴权；新generation。停用不会自动撤单/平仓/划转；提示到交易所核对并处理，Key泄漏无法收回。 |

明确认证失败以可信接口的已核实认证错误码为准，不能只靠HTTP401/403、WAF页或模型叙述；普通订单参数/余额错误、429和模糊失败不当Key删除。实施时为认证错误建固定映射/合成夹具；例如供应商把Key/IP/权限共用一个认证错误时提示“认证失败，请核对Key/IP/权限”，不捏造具体原因。测试环境按预期无SAPI不进入一级；若API真的返回提现true则仍二级。首次prod验证未知仍不注入，这与已运行Agent的一级降级有别。

明确提现true或可信Key失效/认证失败后：先持久化停用/递增generation，阻断新启动与迟到响应，再abort查询、终止Agent全后代/PTY，确认退出、清除宿主临时引用，以无三变量环境重启；不自动启用。用户修复后明确启用须遵守13.2：prod有新鲜无提现等证据，testnet/demo按环境例外及鉴权；已知提现违规未解决不能用例外覆盖。若不能回收或持久化状态，保持失败/禁止新交易并提示到币安撤销Key，不能只改父进程env就声称子进程已撤Key。

同一流程供一键停用使用；不自动撤单、平仓或划转。停用不等于删除交易所 Key；本机 remove 只删除该独立 service 项，可与保留但停用分开。App 崩溃、强制退出、系统睡眠或网络分区无法保证远端权限变化的实时发现，在途订单也无法回滚。不同产品的进程与 Key 互不控制。

**如何证明减仓（不是只看side）：** 受控CLI仅对普通MARKET/LIMIT收敛路径做首版许可。spot限无借贷现货SELL，数量不超过已确认可用持币/相应减仓预留，不调用margin；U本位单向模式必须`reduceOnly=true`，对冲模式按`LONG+SELL`或`SHORT+BUY`并绑定positionSide，禁止附对冲模式不支持的reduceOnly。读取同环境持仓/余额/既有平仓单，做并发数量预留，不能超量翻仓；无法刷新/证明时只拒绝该条为REDUCTION_NOT_PROVEN，Agent仍运行。混合批量、撤后重开、增量改单/换方向、条件单未经专门证明不得借减仓标签放行。恢复不补发旧单；旧开仓挂单是否撤由用户/Agent主动选择，系统不自动撤。[官方U本位订单约束](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/trade)用于核对参数；应用许可不表示断网/418时交易所仍能执行撤单。

**第一版受控CLI建议限额（待用户确认，不是本轮启用）：**

| 项/字段 | 建议默认值与计算 | 拒绝码/界面 |
| --- | --- | --- |
| `maxOrderNotionalUsdt` | **100 USDT**，限制新增风险订单。LIMIT用quantity×price；spot MARKET BUY优先quoteOrderQty；其他MARKET用≤5秒参考价估算，标估算，成交滑点不能保证绝对上限。U本位按名义额非保证金；未知换算/缺价不发新增风险。 | ORDER_NOTIONAL_LIMIT：“预计名义金额X USDT超过上限100 USDT，未发送”；估值不可用为NOTIONAL_UNAVAILABLE。交易所minNotional高于上限则拒绝，不自动抬上限。 |
| `maxFuturesLeverage` | **3倍**；受控杠杆设置不得超过3，新风险订单前确认实际symbol杠杆≤3。已有高杠杆持仓只允许收敛，不强制平仓/自动改配置。 | LEVERAGE_LIMIT：“当前/请求杠杆X倍超过3倍，未发送”；无法确认实际杠杆则不新增风险。 |
| `maxDailyOrders` | **20次/UTC日**，口径为新增风险出站子订单；按产品+opaque账户范围+环境持久化，spot/usds共用。批量逐子单、撤后新单另计；同一requestId重试查结果不重复计，未知发送状态保守保留占额。 | DAILY_ORDER_LIMIT：“今日新增风险下单已达20次，UTC次日恢复”；计数缺失/损坏显示COUNTER_UNAVAILABLE，不自动当0。 |

所有纯撤单和可证明减仓不占新增风险次数，也不受开仓金额/杠杆值拦截，另记审计数量；这个减风险豁免与数值一并待确认。普通交易所数量/最小额/限流仍适用。计数按实际尝试发送而非只按成交，交易所拒单/取消后不退，出站前本地校验失败不计；重启/停用/更换generation不归零，同账户换Key应沿用scope。两个App各自计数，不宣称全账户/跨App强制20次。

设置页只允许用户显式改三项正值和确认版本，不接受Agent聊天或CLI覆盖limit/日期/计数、0或无限值。宿主保存非秘密`agent-trading/limits.json`/`counters.json`，Agent不可读写；独立agent-trading策略通道（非只读Broker）向打包CLI提供当前generation/permissionMode/policyVersion和原子次数/减仓预留，宿主审计交易摘要。CLI复核后拒绝超限，不信argv/env自报限额；多CLI并发、批量子订单、崩溃/回执丢失须保守且幂等。设置调小只约束后续请求，不自动撤单/平仓；缺策略通道时返回策略不可用，不伪称通过。Agent直持Key仍可完全绕过此CLI/通道，自编请求不受本限额或降级状态强制约束。

**未来文件：** core `agent-trading/{validation,lifecycle,policy,limits}.ts`，CLI `src/{permissions,limits,policy_client,spot,futures_usds}.rs`；Claude `agent-trading.ts`/`agent.ts`/`permissions.ts`/`processes.ts`/`index.ts`；DeepSeek `agent_trading.rs`/`main.rs`/`runtime/desktop-entry.mjs`；共享设置UI/类型/审计schema。临时降级不得让PreToolUse总闸禁掉撤单/减仓；完整停用须回收本App全后代。这些不覆盖泄漏Key的远端进程。

### 13.8 审计、脱敏和订单结果

在本产品 `agent-trading/audit.jsonl` 以 0600 记录受控通路的摘要：时间、产品/运行/环境/opaque 账户 ID、动作、交易对、方向、数量、clientOrderId、订单号、开始/成功/拒绝/结果未知。不记录 Key/Secret、签名、认证头、环境对象、完整 URL、请求体或原始响应。数量用 Decimal 字符串；只提交 quoteOrderQty 或 closePosition 时保留对应安全字段，未知基础数量与订单号为 null，不编造。摘要由 CLI 的参数/安全响应映射形成，宿主通过专用非秘密事件通路落盘，不让 Agent 获得日志目录写权限；事件不是不可伪造的交易所证明。

执行前先写审计 intent，失败则阻断受控 CLI 后续交易；响应后写结果。超时或 ACK 丢失记 unknown，先按稳定 clientOrderId 查单，不自动重发写请求。同一 App 内序列与唯一 ID 降低重复风险，但两产品/绕过 CLI 的 Agent 无统一强制幂等。合约 algo 与普通订单分开字段/查询，不能把单个普通订单号当覆盖全部算法单。

host stderr/SDK/tool 流先按 DTO 与内存中已知合成/真实秘密值过滤再记录/显示；需要精确值及常见编码过滤，币安 Key 没有 `sk-ant-` 前缀，不能沿用模型 Key 前缀过滤就算安全。过滤器不持久化秘密或指纹，原始 chunk 不进日志；禁止诊断输出整个 env。Agent 自编脚本仍可能编码/外传 Key 或绕开摘要，UI 明示本机审计不是完整账本，币安历史为准。

**未来文件：** core `agent-trading/audit.ts`、CLI `src/audit.rs`、摘要 schema；Claude `events.ts`/`diagnostics.ts`/`src/shared/redaction.ts`/`agent-trading.ts`；DeepSeek 新 subprocess 适配器的输出过滤与非秘密摘要通路、Rust `agent_trading.rs`。不读取旧运行日志或连接文件做迁移，不向旧只读审计混写真实交易。

### 13.9 实施验收与改动映射

以下全是后续计划，**本次没有执行功能测试、构建、Skill/CLI命令或任何交易所私有请求**。本轮只做四仓规则/方案一致性、文档链接与仅Markdown差异检查；固定源码/接口审查沿用13.10历史记录，不声称本轮重跑了源码或新功能验收。

下表文件均为各自仓库内路径；core 的 `agent-trading/` 简写指 `packages/core/src/agent-trading/`，对应测试在 `packages/core/test/agent-trading/`；Claude 的主进程短文件名位于 `src/main/`；DeepSeek 的 Rust 短文件名位于 `desktop/src-tauri/src/`。标为新增的文件尚不存在。

| 设计/测试点 | core 未来文件 | Claude 未来文件 | DeepSeek 未来文件 |
| --- | --- | --- | --- |
| 安全输入、独立 Keychain service、环境分离；原只读项不动 | `native/agent-trading-helper.swift`；`agent-trading/credentials.ts`；`test/agent-trading/credentials.test.ts` | `agent-trading.ts`、`index.ts`、`preload.ts`、`src/shared/types.ts` | `agent_trading.rs`、`main.rs`、`permissions/agent-trading.json` |
| 实盘提现true/首次未知拒绝；测试/demo环境例外、鉴权、固定host；无IP警告 | `agent-trading/{validation,permissions}.ts`；对应合成测试 | `agent-trading.ts`；`scripts/tests.ts` | `agent_trading.rs` 的单元/诊断测试（C） |
| 三变量仅注入 Agent；无 Key/诊断模式无值；不泄给 Broker/UI | `agent-trading/types.ts`；合成进程/秘密标记测试 | `agent.ts`、`runtime.ts`、`scripts/smoke-initialize.mjs` | `main.rs`、新 subprocess 适配器；普通 spawn/Bash/PTY 合成测试 |
| Skill 发现、只加载指定 Skill、CLI 自动批准与越界拒绝 | `skills/binance/`、`agent-skills.lock.json`、CLI 解析/出站反向测试 | `agent.ts`/`permissions.ts`；真实无 Key 初始化验证 | 资源 patch、`desktop-entry.mjs`；官方服务挂载/清理回归 |
| 官方 CLI 的提现/划转/任意签名 URL/profile 入口被删除 | `native/binance-agent-cli/`、`scripts/audit-agent-skills.mjs`、完整 method/path 快照/拒绝测试 | 发行资源/argv 与网络捕获测试 | 发行资源/profile/环境适配器测试 |
| 一级429/断网/过期保留Agent，撤单/减仓可用/无法证明拒绝；证据恢复不重放 | `agent-trading/{validation,policy}.ts`；fake-clock/状态转换/订单分类/竞态测试 | `agent-trading.ts`、`agent.ts`、`permissions.ts`；PID/generation不变 | C复验普通spawn/PTY/策略状态，不用重启实现降级 |
| 二级提现true/明确失效/认证失败，一键停用、退出失败/重启/睡眠 | `agent-trading/lifecycle.ts`及可信错误分类/竞态测试 | `processes.ts`、`agent.ts`、`index.ts`；全后代与无Key重启 | `main.rs`/`agent_trading.rs`、PTY树回收、无Key重启 |
| 建议100 USDT/3倍/20次限额，设置版本、并发/批量/UTC持久计数、减风险豁免 | `agent-trading/{limits,policy}.ts`、CLI `src/{limits,policy_client}.rs`与测试 | 设置UI/manager/类型；阈值前后/改值/重启用例 | C复用核心并验证策略通道，计数不跨产品冒充统一 |
| 摘要/未知订单/不重试写请求；脱敏后才入流/日志 | `agent-trading/audit.ts`、CLI `audit.rs`；嵌套/分块/编码合成标记测试 | `events.ts`/`diagnostics.ts`/`redaction.ts` | 产品适配器/宿主摘要接收；不得采集正式日志原文 |
| 原 M1 与 Agent 原功能回归、打包后离线资源/权限 | 原 M1 测试保持；新增 Agent 用例不得改其预期 | Forge/build、对话/普通审批/单实例/退出测试 | build、原 `cargo test`、M1 串行、Harness 嵌入/设置/PTY；文件白名单金丝雀 |

测试使用自建合成凭据、mock/拦截传输、临时专用测试 Keychain 项及隔离数据，须在实际执行前按任务明确测试项创建/清理范围，不访问用户真实项。本次未创建或删除任何钥匙串项。用户自行做真实 Key/真实实盘验收；助手不代执行，源码审查不替代实际签名/账户接口可用性验证。任何失败按失败/跳过记录，不关闭内置安全机制换取通过。

**A阶段测试网/demo端到端验收清单（计划，全部尚未执行）：** 每个实际支持的非实盘市场逐项记录，不支持/失败不可填通过。

1. 原生录入→独立service→测试例外标记/醒目提示；A阶段prod UI/manager/CLI均拒绝；错环境Key无跨host重试。对应credentials/validation测试及Claude设置。
2. 合成子进程捕获器断言只向本次Agent/受审CLI注入三变量、无Key诊断不注入；Broker/UI/日志/持久文件无秘密，正常普通审批/配置隔离不回退。对应agent.ts/runtime.ts及env合成测试。
3. 唯一打包Skill可发现并实际经受控CLI发往固定非实盘host；不在线安装、不加载其他Skill、无任意URL/profile。先合成网络截获，再由用户自行带测试Key操作，助手不运行Skill/CLI。
4. 用户自行做一笔符合交易所filters与已确认限额的模拟撮合订单，查询结果、纯撤单/减仓；验证订单号/环境，而不以`order/test`参数校验接口代替真实模拟撮合。合成覆盖超100 USDT/3倍/20次和修改设置后的拒绝、未发送、减仓豁免、批量/并发计数。
5. 合成摘要包含时间/环境/标的/方向/数量/订单号/拒绝码，unknown先查单不重发；用户核对真实测试审计，助手只看合成样本。日志/界面不可出现Key/Secret/签名/完整URL。
6. 合成复核429/超时/断网/字段缺失→一级，PID/generation/env保留，新风险被拒、撤单/可证明减仓通路可用；无法证明减仓须准确拒绝。模拟恢复→仅接收新请求，不自动补单、不清计数；测试无SAPI不被错判为一级。
7. 合成提现true/明确Key失效/认证失败→二级；用户一键停用同样回收全后代/PTY并无Key重启。对已提交挂单/持仓不自动发撤单/平仓；停止失败不显示成功，用户去交易所处理。用户可自行做测试Key删除/恢复验收，不向助手提供Key。

**分期发布门槛：** A仅core+Claude testnet/demo，完成上述合成与用户非实盘端到端记录；B在A通过后为Claude加prod保存/注入/出站和SAPI证据，专项验收两级状态/限额/IP警告，实盘由用户自行操作；C再做DeepSeek，须A/B门槛及DeepSeek沙箱收紧任务完成。C开工前核对产品ADR0005/对应提交与验收记录，新增资源路径/环境适配/PTY仍须重新回归；现有白名单任务已有提交不等于本功能C通过。每阶段更新报告/路线图、失败如实记录，不以政策批准跳过门槛。本次四仓只改文档，不进入A。

未解决的设计限制：Key 直接给 Agent 时，App 内硬限额、全量交易审计、全局幂等、远端瞬时撤权和不可泄漏都无法严格保证。这些不是待加一个正则即可消失的缺陷；若未来要强保证，需改成 Agent 不持签名 Key 的受控执行架构并另记录决定。

### 13.10 固定源码审查与接口附表

审查只读取官方公开源码，未安装/执行 Skill、CLI 或 SDK。拟启用来源唯一为 `binance` 的限定派生版；其余 Hub Skill 不加载。审查链条为 Skill 参考命令 → CLI enum/handler → `rest_client.<method>` → SDK `send_request` 的 HTTP method/path；下表不靠命令名猜路径。

- [固定 SKILL.md](https://github.com/binance/binance-skills-hub/blob/7d1b1f78d525f9e653b96819f91a549302fda1da/skills/binance/binance/SKILL.md)、[auth.md](https://github.com/binance/binance-skills-hub/blob/7d1b1f78d525f9e653b96819f91a549302fda1da/skills/binance/binance/references/auth.md)、[spot.md](https://github.com/binance/binance-skills-hub/blob/7d1b1f78d525f9e653b96819f91a549302fda1da/skills/binance/binance/references/spot.md)、[futures-usds.md](https://github.com/binance/binance-skills-hub/blob/7d1b1f78d525f9e653b96819f91a549302fda1da/skills/binance/binance/references/futures-usds.md)。
- [CLI main](https://github.com/binance/binance-cli/blob/f7c7e4ee5e36f27e7712cfa28c91b1bc2597ae87/src/main.rs)、[spot](https://github.com/binance/binance-cli/blob/f7c7e4ee5e36f27e7712cfa28c91b1bc2597ae87/src/spot.rs)、[U 本位](https://github.com/binance/binance-cli/blob/f7c7e4ee5e36f27e7712cfa28c91b1bc2597ae87/src/derivatives_trading_usds_futures.rs)、[utils](https://github.com/binance/binance-cli/blob/f7c7e4ee5e36f27e7712cfa28c91b1bc2597ae87/src/utils.rs)、[profile](https://github.com/binance/binance-cli/blob/f7c7e4ee5e36f27e7712cfa28c91b1bc2597ae87/src/profile.rs)、[custom request](https://github.com/binance/binance-cli/blob/f7c7e4ee5e36f27e7712cfa28c91b1bc2597ae87/src/custom_requests.rs)。
- [SDK 固定源码](https://github.com/binance/binance-connector-rust/tree/aec7a9d054821889474737ddba6cc0f38dbcf3cb/src)：下表对应 `spot/rest_api/apis`、`derivatives_trading_usds_futures/rest_api/apis`，危险分支对应 wallet/sub_account。同名 GET 和 POST 必须按方法分别处理。

上游原版并非无提现/划转：wallet 有外部提现、Travel Rule 提现、通用划转和 Dust 资产转换；sub-account 有主/子账户与托管子账户资金操作；通用 request 可签名任意 URL，profile create 会把 Key/Secret 写到 HOME 下的 `.binance` 文件。仅删除 Skill 教程或隐藏按钮不足以禁用。未来派生 CLI 删除这些分派/实现与 profile 文件功能，限定命令出口和环境；原 Skill 的在线安装、profile 认证与逐笔确认要求也必须在派生说明中逐条列出差异。

以下“计划启用”只表示方案中保留，不是当前发行 App 已有该调用；其余全部从派生 CLI 删除。原版参考页中的其余命令组也全部关闭，不声称已逐行审计所有未启用组的每个 API。

#### 现货：`binance-cli spot`

| CLI 子命令 | 实际 HTTP 接口 | 派生版计划 |
| --- | --- | --- |
| `account-commission` | `GET /api/v3/account/commission` | 计划启用 |
| `all-order-list` | `GET /api/v3/allOrderList` | 删除/不启用 |
| `all-orders` | `GET /api/v3/allOrders` | 计划启用 |
| `get-account` | `GET /api/v3/account` | 计划启用 |
| `get-open-orders` | `GET /api/v3/openOrders` | 计划启用 |
| `get-order` | `GET /api/v3/order` | 计划启用 |
| `get-order-list` | `GET /api/v3/orderList` | 删除/不启用 |
| `my-allocations` | `GET /api/v3/myAllocations` | 删除/不启用 |
| `my-filters` | `GET /api/v3/myFilters` | 删除/不启用 |
| `my-prevented-matches` | `GET /api/v3/myPreventedMatches` | 删除/不启用 |
| `my-trades` | `GET /api/v3/myTrades` | 计划启用 |
| `open-order-list` | `GET /api/v3/openOrderList` | 删除/不启用 |
| `order-amendments` | `GET /api/v3/order/amendments` | 删除/不启用 |
| `rate-limit-order` | `GET /api/v3/rateLimit/order` | 计划启用 |
| `exchange-info` | `GET /api/v3/exchangeInfo` | 计划启用 |
| `execution-rules` | `GET /api/v3/executionRules` | 删除/不启用 |
| `ping` | `GET /api/v3/ping` | 计划启用 |
| `time` | `GET /api/v3/time` | 计划启用 |
| `agg-trades` | `GET /api/v3/aggTrades` | 计划启用 |
| `avg-price` | `GET /api/v3/avgPrice` | 计划启用 |
| `depth` | `GET /api/v3/depth` | 计划启用 |
| `get-trades` | `GET /api/v3/trades` | 计划启用 |
| `historical-block-trades` | `GET /api/v3/historicalBlockTrades` | 删除/不启用 |
| `historical-trades` | `GET /api/v3/historicalTrades` | 计划启用 |
| `klines` | `GET /api/v3/klines` | 计划启用 |
| `reference-price` | `GET /api/v3/referencePrice` | 删除/不启用 |
| `reference-price-calculation` | `GET /api/v3/referencePrice/calculation` | 删除/不启用 |
| `ticker` | `GET /api/v3/ticker` | 删除/不启用 |
| `ticker24hr` | `GET /api/v3/ticker/24hr` | 计划启用 |
| `ticker-book-ticker` | `GET /api/v3/ticker/bookTicker` | 计划启用 |
| `ticker-price` | `GET /api/v3/ticker/price` | 计划启用 |
| `ticker-trading-day` | `GET /api/v3/ticker/tradingDay` | 删除/不启用 |
| `ui-klines` | `GET /api/v3/uiKlines` | 计划启用 |
| `delete-open-orders` | `DELETE /api/v3/openOrders` | 计划启用 |
| `delete-order` | `DELETE /api/v3/order` | 计划启用 |
| `delete-order-list` | `DELETE /api/v3/orderList` | 删除/不启用 |
| `new-order` | `POST /api/v3/order` | 计划启用 |
| `order-amend-keep-priority` | `PUT /api/v3/order/amend/keepPriority` | 计划启用 |
| `order-cancel-replace` | `POST /api/v3/order/cancelReplace` | 计划启用 |
| `order-list-oco` | `POST /api/v3/orderList/oco` | 删除/不启用 |
| `order-list-opo` | `POST /api/v3/orderList/opo` | 删除/不启用 |
| `order-list-opoco` | `POST /api/v3/orderList/opoco` | 删除/不启用 |
| `order-list-oto` | `POST /api/v3/orderList/oto` | 删除/不启用 |
| `order-list-otoco` | `POST /api/v3/orderList/otoco` | 删除/不启用 |
| `order-oco` | `POST /api/v3/order/oco` | 删除/不启用 |
| `order-test` | `POST /api/v3/order/test` | 计划启用 |
| `sor-order` | `POST /api/v3/sor/order` | 删除/不启用 |
| `sor-order-test` | `POST /api/v3/sor/order/test` | 删除/不启用 |

#### U 本位：`binance-cli futures-usds`

| CLI 子命令 | 实际 HTTP 接口 | 派生版计划 |
| --- | --- | --- |
| `account-information-v2` | `GET /fapi/v2/account` | 删除/不启用 |
| `account-information-v3` | `GET /fapi/v3/account` | 计划启用 |
| `futures-account-balance-v2` | `GET /fapi/v2/balance` | 删除/不启用 |
| `futures-account-balance-v3` | `GET /fapi/v3/balance` | 计划启用 |
| `futures-account-configuration` | `GET /fapi/v1/accountConfig` | 删除/不启用 |
| `futures-trading-quantitative-rules-indicators` | `GET /fapi/v1/apiTradingStatus` | 删除/不启用 |
| `get-bnb-burn-status` | `GET /fapi/v1/feeBurn` | 删除/不启用 |
| `get-current-multi-assets-mode` | `GET /fapi/v1/multiAssetsMargin` | 计划启用 |
| `get-current-position-mode` | `GET /fapi/v1/positionSide/dual` | 计划启用 |
| `get-download-id-for-futures-order-history` | `GET /fapi/v1/order/asyn` | 删除/不启用 |
| `get-download-id-for-futures-trade-history` | `GET /fapi/v1/trade/asyn` | 删除/不启用 |
| `get-download-id-for-futures-transaction-history` | `GET /fapi/v1/income/asyn` | 删除/不启用 |
| `get-futures-order-history-download-link-by-id` | `GET /fapi/v1/order/asyn/id` | 删除/不启用 |
| `get-futures-trade-download-link-by-id` | `GET /fapi/v1/trade/asyn/id` | 删除/不启用 |
| `get-futures-transaction-history-download-link-by-id` | `GET /fapi/v1/income/asyn/id` | 删除/不启用 |
| `get-income-history` | `GET /fapi/v1/income` | 计划启用 |
| `notional-and-leverage-brackets` | `GET /fapi/v1/leverageBracket` | 计划启用 |
| `query-user-rate-limit` | `GET /fapi/v1/rateLimit/order` | 计划启用 |
| `symbol-configuration` | `GET /fapi/v1/symbolConfig` | 计划启用 |
| `toggle-bnb-burn-on-futures-trade` | `POST /fapi/v1/feeBurn` | 删除/不启用 |
| `user-commission-rate` | `GET /fapi/v1/commissionRate` | 计划启用 |
| `accept-the-offered-quote` | `POST /fapi/v1/convert/acceptQuote` | 删除/不启用 |
| `list-all-convert-pairs` | `GET /fapi/v1/convert/exchangeInfo` | 删除/不启用 |
| `order-status` | `GET /fapi/v1/convert/orderStatus` | 删除/不启用 |
| `send-quote-request` | `POST /fapi/v1/convert/getQuote` | 删除/不启用 |
| `adl-risk` | `GET /fapi/v1/symbolAdlRisk` | 删除/不启用 |
| `asset-index` | `GET /fapi/v1/assetIndex` | 删除/不启用 |
| `basis` | `GET /futures/data/basis` | 删除/不启用 |
| `check-server-time` | `GET /fapi/v1/time` | 计划启用 |
| `composite-index-symbol-information` | `GET /fapi/v1/indexInfo` | 删除/不启用 |
| `compressed-aggregate-trades-list` | `GET /fapi/v1/aggTrades` | 计划启用 |
| `continuous-contract-kline-candlestick-data` | `GET /fapi/v1/continuousKlines` | 删除/不启用 |
| `exchange-information` | `GET /fapi/v1/exchangeInfo` | 计划启用 |
| `get-funding-rate-history` | `GET /fapi/v1/fundingRate` | 计划启用 |
| `get-funding-rate-info` | `GET /fapi/v1/fundingInfo` | 计划启用 |
| `index-price-kline-candlestick-data` | `GET /fapi/v1/indexPriceKlines` | 删除/不启用 |
| `kline-candlestick-data` | `GET /fapi/v1/klines` | 计划启用 |
| `long-short-ratio` | `GET /futures/data/globalLongShortAccountRatio` | 删除/不启用 |
| `mark-price` | `GET /fapi/v1/premiumIndex` | 计划启用 |
| `mark-price-kline-candlestick-data` | `GET /fapi/v1/markPriceKlines` | 删除/不启用 |
| `old-trades-lookup` | `GET /fapi/v1/historicalTrades` | 删除/不启用 |
| `open-interest` | `GET /fapi/v1/openInterest` | 计划启用 |
| `open-interest-statistics` | `GET /futures/data/openInterestHist` | 删除/不启用 |
| `order-book` | `GET /fapi/v1/depth` | 计划启用 |
| `premium-index-kline-data` | `GET /fapi/v1/premiumIndexKlines` | 删除/不启用 |
| `quarterly-contract-settlement-price` | `GET /futures/data/delivery-price` | 删除/不启用 |
| `query-index-price-constituents` | `GET /fapi/v1/constituents` | 删除/不启用 |
| `query-insurance-fund-balance-snapshot` | `GET /fapi/v1/insuranceBalance` | 删除/不启用 |
| `recent-trades-list` | `GET /fapi/v1/trades` | 删除/不启用 |
| `rpi-order-book` | `GET /fapi/v1/rpiDepth` | 删除/不启用 |
| `symbol-order-book-ticker` | `GET /fapi/v1/ticker/bookTicker` | 计划启用 |
| `symbol-price-ticker` | `GET /fapi/v1/ticker/price` | 删除/不启用 |
| `symbol-price-ticker-v2` | `GET /fapi/v2/ticker/price` | 计划启用 |
| `taker-buy-sell-volume` | `GET /futures/data/takerlongshortRatio` | 删除/不启用 |
| `test-connectivity` | `GET /fapi/v1/ping` | 计划启用 |
| `ticker24hr-price-change-statistics` | `GET /fapi/v1/ticker/24hr` | 计划启用 |
| `top-trader-long-short-ratio-accounts` | `GET /futures/data/topLongShortAccountRatio` | 删除/不启用 |
| `top-trader-long-short-ratio-positions` | `GET /futures/data/topLongShortPositionRatio` | 删除/不启用 |
| `trading-schedule` | `GET /fapi/v1/tradingSchedule` | 删除/不启用 |
| `classic-portfolio-margin-account-information` | `GET /fapi/v1/pmAccountInfo` | 删除/不启用 |
| `account-trade-list` | `GET /fapi/v1/userTrades` | 计划启用 |
| `all-orders` | `GET /fapi/v1/allOrders` | 计划启用 |
| `auto-cancel-all-open-orders` | `POST /fapi/v1/countdownCancelAll` | 删除/不启用 |
| `cancel-algo-order` | `DELETE /fapi/v1/algoOrder` | 计划启用 |
| `cancel-all-algo-open-orders` | `DELETE /fapi/v1/algoOpenOrders` | 计划启用 |
| `cancel-all-open-orders` | `DELETE /fapi/v1/allOpenOrders` | 计划启用 |
| `cancel-multiple-orders` | `DELETE /fapi/v1/batchOrders` | 删除/不启用 |
| `cancel-order` | `DELETE /fapi/v1/order` | 计划启用 |
| `change-initial-leverage` | `POST /fapi/v1/leverage` | 计划启用 |
| `change-margin-type` | `POST /fapi/v1/marginType` | 计划启用 |
| `change-multi-assets-mode` | `POST /fapi/v1/multiAssetsMargin` | 删除/不启用 |
| `change-position-mode` | `POST /fapi/v1/positionSide/dual` | 删除/不启用 |
| `current-all-algo-open-orders` | `GET /fapi/v1/openAlgoOrders` | 计划启用 |
| `current-all-open-orders` | `GET /fapi/v1/openOrders` | 计划启用 |
| `futures-tradfi-perps-contract` | `POST /fapi/v1/stock/contract` | 删除/不启用 |
| `get-order-modify-history` | `GET /fapi/v1/orderAmendment` | 删除/不启用 |
| `get-position-margin-change-history` | `GET /fapi/v1/positionMargin/history` | 删除/不启用 |
| `modify-isolated-position-margin` | `POST /fapi/v1/positionMargin` | 删除/不启用 |
| `modify-multiple-orders` | `PUT /fapi/v1/batchOrders` | 删除/不启用 |
| `modify-order` | `PUT /fapi/v1/order` | 删除/不启用 |
| `new-algo-order` | `POST /fapi/v1/algoOrder` | 计划启用 |
| `new-order` | `POST /fapi/v1/order` | 计划启用 |
| `place-multiple-orders` | `POST /fapi/v1/batchOrders` | 删除/不启用 |
| `position-adl-quantile-estimation` | `GET /fapi/v1/adlQuantile` | 删除/不启用 |
| `position-information-v2` | `GET /fapi/v2/positionRisk` | 删除/不启用 |
| `position-information-v3` | `GET /fapi/v3/positionRisk` | 计划启用 |
| `query-algo-order` | `GET /fapi/v1/algoOrder` | 计划启用 |
| `query-all-algo-orders` | `GET /fapi/v1/allAlgoOrders` | 计划启用 |
| `query-current-open-order` | `GET /fapi/v1/openOrder` | 计划启用 |
| `query-order` | `GET /fapi/v1/order` | 计划启用 |
| `test-order` | `POST /fapi/v1/order/test` | 计划启用 |
| `users-force-orders` | `GET /fapi/v1/forceOrders` | 删除/不启用 |
| `close-user-data-stream` | `DELETE /fapi/v1/listenKey` | 删除/不启用 |
| `keepalive-user-data-stream` | `PUT /fapi/v1/listenKey` | 删除/不启用 |
| `start-user-data-stream` | `POST /fapi/v1/listenKey` | 删除/不启用 |

#### 原版危险分支：全部不启用

这些是已追查的原版提现设置或资金操作接口，不能说原版 Skill 没有提现/划转，也不能把子账户资金移动都称为链上提现。以下分派与实现全部从派生 CLI 删除；其余 wallet/sub-account（包括只读入口）也不开放。

| CLI 组/子命令 | 实际 HTTP 接口 | 禁用方法 |
| --- | --- | --- |
| `wallet disable-fast-withdraw-switch` | `POST /sapi/v1/account/disableFastWithdrawSwitch` | 删除整个组的命令分派、实现及 Skill 引用 |
| `wallet enable-fast-withdraw-switch` | `POST /sapi/v1/account/enableFastWithdrawSwitch` | 删除整个组的命令分派、实现及 Skill 引用 |
| `wallet dust-convert` | `POST /sapi/v1/asset/dust-convert/convert` | 删除整个组的命令分派、实现及 Skill 引用 |
| `wallet dust-transfer` | `POST /sapi/v1/asset/dust` | 删除整个组的命令分派、实现及 Skill 引用 |
| `wallet user-universal-transfer` | `POST /sapi/v1/asset/transfer` | 删除整个组的命令分派、实现及 Skill 引用 |
| `wallet withdraw` | `POST /sapi/v1/capital/withdraw/apply` | 删除整个组的命令分派、实现及 Skill 引用 |
| `wallet broker-withdraw` | `POST /sapi/v1/localentity/broker/withdraw/apply` | 删除整个组的命令分派、实现及 Skill 引用 |
| `wallet withdraw-travel-rule` | `POST /sapi/v1/localentity/withdraw/apply` | 删除整个组的命令分派、实现及 Skill 引用 |
| `sub-account futures-transfer-for-sub-account` | `POST /sapi/v1/sub-account/futures/transfer` | 删除整个组的命令分派、实现及 Skill 引用 |
| `sub-account margin-transfer-for-sub-account` | `POST /sapi/v1/sub-account/margin/transfer` | 删除整个组的命令分派、实现及 Skill 引用 |
| `sub-account sub-account-futures-asset-transfer` | `POST /sapi/v1/sub-account/futures/internalTransfer` | 删除整个组的命令分派、实现及 Skill 引用 |
| `sub-account transfer-to-master` | `POST /sapi/v1/sub-account/transfer/subToMaster` | 删除整个组的命令分派、实现及 Skill 引用 |
| `sub-account transfer-to-sub-account-of-same-master` | `POST /sapi/v1/sub-account/transfer/subToSub` | 删除整个组的命令分派、实现及 Skill 引用 |
| `sub-account universal-transfer` | `POST /sapi/v1/sub-account/universalTransfer` | 删除整个组的命令分派、实现及 Skill 引用 |
| `sub-account withdrawl-assets-from-the-managed-sub-account` | `POST /sapi/v1/managed-subaccount/withdraw` | 删除整个组的命令分派、实现及 Skill 引用 |
| `request <method> <url> --signed` | 任意 method/host/path，包括上述危险路径 | 删除 `custom_requests` 与通用请求入口；禁止 base URL 覆盖 |
| `profile create/view` | 本地文件操作，非交易所接口 | 删除 `profile.rs` 与 profile 文件读写/fallback；仅从三环境变量取值 |

已对照两组上游 REST 调用共 143 项，计划保留 66 项，其余删除。保留集合没有提现或账户划转 endpoint；`modify-isolated-position-margin`、Convert、批量单、WebSocket 与其他写设置也未纳入首批。字段或枚举中的 `maxWithdrawAmount`、`TRANSFER` 不等于资金接口，按 HTTP method/path 分类，不能靠关键词误报或漏报。

权限校验另外由受信宿主/helper（受限 CLI 如需自行复核则用单独最小实现）调用 `GET /api/v3/time` 与 `GET /sapi/v1/account/apiRestrictions`，不为此开放 wallet 整组。

源码出处：[wallet](https://github.com/binance/binance-cli/blob/f7c7e4ee5e36f27e7712cfa28c91b1bc2597ae87/src/wallet.rs)、[sub_account](https://github.com/binance/binance-cli/blob/f7c7e4ee5e36f27e7712cfa28c91b1bc2597ae87/src/sub_account.rs)、SDK `wallet/rest_api/apis/{capital,travel_rule,asset,account}_api.rs` 与 `sub_account/rest_api/apis/*`。禁用方法是后续实现要求，本次没有修改或构建派生 CLI。
## 14. 只读数据源工具层（2026-11-23 设计，未实施）

> **仍有效**。实施时间调整到[开发计划 V1.1 第 2B 步](https://github.com/meiyaobuyao123-hash/trading-agent/blob/main/docs/specs/交易Agent开发计划_V1.1_20261224.md)。

本节与业务第 12 节及 [ADR 0007](decisions/0007-readonly-data-tools.md) 配套，须用户确认后另行实施。本轮仅修改方案文档；没有安装供应商 Skill、执行 CLI、读取真实 Key、发认证数据请求、改产品代码或产品锁定 SHA。第 13 节币安 Agent 交易 Key 的注入例外**不适用于本节**。

### 14.1 调研基线和官方依据

| 编号 | 官方来源与本次核对范围 |
| --- | --- |
| G1 | [GMGN Agent API](https://docs.gmgn.ai/index/gmgn-agent-api)：查询/交易凭据区别、IPv4 限制。网页示例含安装 Skill 和写 `.env` 的建议，本方案不执行、不沿用。 |
| G2 | [GMGNAI/gmgn-skills 固定源码](https://github.com/GMGNAI/gmgn-skills/tree/3a8cd516d640dd6d5322b9890ff819f860b61280)：逐项阅读 `skills/gmgn-token/SKILL.md`、`gmgn-market/SKILL.md`、`gmgn-track/SKILL.md` 的查询/限流部分及[OpenApiClient.ts](https://github.com/GMGNAI/gmgn-skills/blob/3a8cd516d640dd6d5322b9890ff819f860b61280/src/client/OpenApiClient.ts)、[signer.ts](https://github.com/GMGNAI/gmgn-skills/blob/3a8cd516d640dd6d5322b9890ff819f860b61280/src/client/signer.ts)，核对路径、权重和认证；只是只读研究，未运行。 |
| H1 | [Cohort intelligence](https://docs.coinmarketman.com/endpoints/cohort-intelligence)：当前分群 ID、summary、bias-history、coin/segment metrics 及时间窗语义。 |
| H2 | [Position/market data](https://docs.coinmarketman.com/endpoints/positions-and-market-data)、[Wallet data](https://docs.coinmarketman.com/endpoints/trader-and-wallet-data)：全市场指标、钱包结构、快照周期。 |
| H3 | [限流/套餐](https://docs.coinmarketman.com/endpoints/rate-limits-and-pricing)、[API dashboard](https://docs.coinmarketman.com/api-dashboard-how-to-use)：额度、头部与重置日；不读取用户后台。 |
| H4 | [官方使用条款](https://coinmarketman.com/terms-of-service/)：按适用要求注明 Powered by HyperTracker；再分发、转售或对外发布前核对许可，不把个人订阅当商用授权。 |
| A1 | [AiCoin 快速开始](https://docs.aicoin.com/quickstart)、[签名](https://docs.aicoin.com/apis/generate-signature)：API base、HmacSHA1 与认证参数，只核对算法，不复制示例 Key。 |
| A2 | [币种接口](https://docs.aicoin.com/apis/coins)：资金费率、聚合持仓、实际爆仓历史；[特色接口](https://docs.aicoin.com/apis/features)：多空比、大单、信号及禁止的提醒写接口。 |
| A3 | [公开套餐表](https://www.aicoin.com/zh-Hans/opendata)：每分钟/月额度；端点权限仍需另查，不以总配额推断全部接口可用。 |
| D1 | [Harness tools 服务文档](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/core/tools/README.md)、[官方 MCP client](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/mcp/mcp-client/README.md)。master 会变化，以下结论以本机已打包 **0.2.2-rc.1** 的公开类型/实现核对为准，不声称核验了未安装的稳定版 0.2.2。 |
| C1 | [Claude Agent SDK 自定义工具](https://code.claude.com/docs/en/agent-sdk/custom-tools)；已打包 SDK **0.3.329** 的 `sdk.d.ts` 中 `createSdkMcpServer`/`tool`/`mcpServers`。不升级 SDK。 |

官方文档公开响应仅用于理解契约，不作为未经去敏的用户样本提交。研究用克隆/下载在忽略的 `.build/` 下，不进版本控制。供应商可能改变字段和套餐，实施前复核；缺失的错误码/计费语义列为未知，不编造。

### 14.2 分层与拟建目录

```text
原生设置面板 ──保存/删除──> 本产品 Keychain（<bundle>.data-providers）
                                 │ 仅可信 Broker 读取
Claude 主进程 MCP handler ─┐       v
                         ├──> 固定 data.query -> DataService
Harness 产品 Cordis Tool ──┘        │ schema/权限/预算/缓存/归一化
  （匿名管道经 Rust 宿主转发）      v
                         GMGN / HyperTracker / AiCoin（预留）
                                 │ 固定 HTTPS 只读路径
                                 v
                         有上限的安全 DTO -> Agent / 模型
未来 Collector ──同一接口+单独额度──┘（本次只定义接口）
```

每个 App 运行自己的 Broker；新数据方法与已有只读交易所方法分域、分能力授权。数据凭据不进 Agent/MCP 插件进程、Rust 宿主、Electron 主进程、renderer 或环境变量。原生安全输入 helper 在保存时必然短暂持有输入，只以受控管道交给 Broker 或直接保存 Keychain；不经 UI IPC 返回秘密。Broker 查询时才从本产品 Keychain 取秘密，内存不落盘。不能承诺 JS 字符串可可靠原地擦除，最小存活期、禁止 dump 是必要缓解。

```text
packages/core/src/data/
  types.ts          # 输入/输出与 consumer 契约，无框架类型
  registry.ts       # 15 个精选工具及固定 endpoint allowlist；首批 active=9
  service.ts        # schema -> budget/cache/provider -> DTO
  auth.ts           # Broker 私有凭据句柄与供应商认证
  limits.ts         # 权重桶、429 冷却，不向 Agent 导出
  budget.ts         # 账期/进程间协调和每 App 月份额
  cache.ts          # 仅短期内存 LRU、并发去重
  errors.ts         # 对外错误码/固定人话文案
  normalize.ts      # 小数、时间、三态、单位与截断
  gmgn.ts           # 固定查询适配
  hypertracker.ts  # 固定 JSON 查询适配
  aicoin.ts         # 预留契约；第一版拒绝执行，不发送请求
  collector.ts      # 仅采集复用类型，无任务调度
packages/core/test/data/  # 合成测试与严格去敏的结构样本
packages/ui/src/data-providers/ # 状态/套餐/删除 UI，不含秘密输入框
native/data-provider-helper.swift # 原生输入/Keychain，按产品 service 隔离
integrations/broker.ts           # 可信数据服务实例与宿主能力分流
```

以上都是**计划新建/修改**，本次不创建这些实现。core provider 不 import Electron、Tauri、Claude SDK、Cordis、React 或供应商 CLI。现有 pnpm workspace/Git SHA 引用方式不变，开发通过后才在两产品各自升级固定完整 SHA；没有相邻目录运行依赖。

### 14.3 类型与 Broker 能力契约（文档示意）

```ts
type Provider = 'gmgn' | 'hypertracker' | 'aicoin';
type Consumer = 'claude-agent' | 'deepseek-agent' | 'collector';
type ActiveTool =
  | 'gmgn.token_overview' | 'gmgn.token_security' | 'gmgn.trending'
  | 'gmgn.smart_money_activity' | 'gmgn.kol_activity'
  | 'hypertracker.cohort_bias_current' | 'hypertracker.cohort_bias_history'
  | 'hypertracker.coin_position_metrics' | 'hypertracker.wallet_profile';
type ReservedTool =
  | 'aicoin.funding_compare' | 'aicoin.open_interest' | 'aicoin.liquidations'
  | 'aicoin.long_short_ratio' | 'aicoin.big_orders' | 'aicoin.market_signals';
// ToolInputs/ToolOutputs 为 14.4 各行的逐工具 schema 映射，不是 Record<string, any>。
interface DataQuery {
  query<T extends ActiveTool | ReservedTool>(
    toolName: T, args: ToolInputs[T], signal?: AbortSignal
  ): Promise<DataResult<ToolOutputs[T]>>;
}
interface DataResult<T> {
  provider: Provider; tool: ActiveTool | ReservedTool; queryId: string;
  asOf: number | null; fetchedAt: number; expiresAt: number;
  freshness: 'fresh' | 'stale' | 'unknown'; cacheAgeMs: number;
  partial: boolean; truncated: boolean; warnings: string[];
  requestedRange?: [number, number]; returnedRange?: [number, number];
  nextCursor?: string; sourceSemantics: string; data: T;
}
interface ProviderAdapter {
  readonly provider: Provider;
  // 仅 Broker 内部；plan 产生固定 endpointId，不接受 URL/method/headers。
  plan(tool: ActiveTool | ReservedTool, validatedArgs: unknown): ReadPlan;
  execute(plan: ReadPlan, context: TrustedQueryContext): Promise<NormalizedResult>;
}
interface CredentialVault { // 仅 Broker 内部，不导出到 Agent/UI 的包入口
  withCredential<T>(ref: CredentialRef, use: (value: ProviderCredential) => Promise<T>): Promise<T>;
  remove(ref: CredentialRef): Promise<void>;
}
interface CollectorPort { // 仅接口预留；首批 consumer 配额=0
  queryBatch(requests: readonly CuratedQuery[], context: CollectorContext): AsyncIterable<DataResult<unknown>>;
}
```

`Consumer`、credentialRef、quotaGroupId 来自宿主绑定，不能由模型参数选择或冒充；取消信号不通过 JSON 序列化，协议另有绑定 queryId 的 cancel。统一金额/价格/比率为十进制字符串或 null，时间 UTC 毫秒，单位显式字段；计数须安全整数，否则十进制整数字符串。供应商未给单位或基准用 `unknown`，不把 null 变 0。

Broker Agent capability 只放行 `data.query(toolName,args)` 和取消自己查询，不向其开放原管理协议或秘密读取。宿主设置 capability 才有固定 `data.beginConnect(provider)`、`data.status()`、`data.configureQuota(nonSecretConfig)`、`data.removeCredential(provider,ref)`；原生录入结果只返回凭据引用/保存成功。宿主来源校验、管道角色、方法白名单均需在服务端做，不能靠前端隐藏按钮。不存在 `getKey`、`rawRequest`、`sign`、任意 host/path/header 或可由调用方指定的 Keychain service。

Keychain service：`com.wenruiwei.tradingagent.claude.data-providers` 和 `com.wenruiwei.tradingagent.deepseek.data-providers`；account=`provider:random-id`。元数据只存 provider、随机引用、套餐、额度组、hasCredential/状态，路径为各自数据目录 `trading/data-providers/`；该目录继续处于 Agent 文件拒绝范围。删除后递增 generation、取消请求、丢弃缓存/迟到响应，防旧结果重新变成“已连接”。钥匙串移除不是供应商撤销，也不删除另一产品保存项。

### 14.4 工具、实际接口、字段和上限

公共参数：拒绝未知字段/任意 URL/超长地址和字符串；链/分群/时间窗/排序/信号类型均受 schema 约束。EVM 地址和 Solana 地址按链验证，保留用于查询的用户目标地址只在请求和受控工具结果中，不写日志。limit 有默认和硬上限。游标由 Broker 返回有时效的本地随机引用，绑定 provider/tool/参数/凭据 generation，不让模型传任意上游 URL 或跨查询复用 token；不自动翻完全部页面。

**GMGN base `https://openapi.gmgn.ai`，来源 G1/G2；仅以下 6 条路径。** 首批链 `sol/bsc/base`，其他链待独立验证，不从源码枚举直接全开。

| 工具 | 固定 GET 路径与上游参数 | 字段映射和语义 | 出站成本 / 模型输出上限 |
| --- | --- | --- | --- |
| `gmgn.token_overview` | `/v1/token/info` + `/v1/token/pool_info`；`chain,address` | `price.price→priceUsd`（不是把 price 对象直接转数字）；`circulating_supply,total_supply,holder_count,liquidity`；主池来自 pool info。市值仅在价格/流通量齐全时 Decimal 相乘，`marketCapDerived=true`，不猜 FDV；creation/open timestamp 秒转 ms。 | 最多 2 GET，各权重 1；1 对象 4 KiB |
| `gmgn.token_security` | `/v1/token/security`；`chain,address` | `is_honeypot,owner_renounced` 的 yes/no/unknown；`renounced_mint,renounced_freeze_account` 按官方类型映射三态；`buy_tax,sell_tax` 保留分数单位；`top_10_holder_rate,rug_ratio`。不支持某链的字段为 null。 | 1 GET，权重 1；12 标志/4 KiB |
| `gmgn.trending` | `/v1/market/rank`；`chain,interval`，仅固定排序与受限 limit | 排名/合约/符号和可用的价格、成交、流动性、持有人字段；缺字段不计算伪精确排名指标。 | 1 GET，权重 3；默认10、最多20行/12 KiB |
| `gmgn.smart_money_activity` | `/v1/user/smartmoney`；`chain,limit≤100` | `maker,side,base_address,base_token.symbol,amount_usd,token_amount,price_usd,timestamp,maker_info.tags`；side 在本地筛选，不伪造上游 side 参数。 | 1 GET，权重 1；默认10、最多20行/8 KiB |
| `gmgn.kol_activity` | `/v1/user/kol`；`chain,limit≤100` | 同上，额外可用的 KOL 昵称限长；只标“最近样本”，不宣称全部交易或穷尽历史。 | 1 GET，权重 1；默认10、最多20行/8 KiB |

`overview` 组合请求逐跳预算，不因一次工具调用算 1；部分失败注明哪个子结果缺失，不把缺失池数据当零流动性。GMGN 成功 JSON envelope `code===0` 后才解析 `data`，HTTP 200 不能单独作为成功证据。名称/社交文本只作不可信数据，不附可执行命令、不自动访问外链。字段兼容性实施时用合成 schema 测试锁定。

**HyperTracker base `https://ht-api.coinmarketman.com`，来源 H1/H2。** 当前文档用 segments 路径，不采用旧文章中的 `/cohorts/metrics`。只用 JSON，不启用 CSV/S3 重定向导出。

| 工具 | 固定 GET 路径与上游参数 | 字段映射和语义 | 出站成本 / 模型输出上限 |
| --- | --- | --- | --- |
| `hypertracker.cohort_bias_current` | `/api/external/segments/{segmentId}/summary`；`positionAge`；分群目录 `/api/external/segments` 最多每日取一次并缓存 | ID 目前1–16且须存在于目录；`openPerpsSummary.perpBias,exposureRatio,countOpenPositions,countTradersInPosition,totalValue,totalLongValue,totalActivePerpEquity,bySide`。bias 有符号，非0–1份额；全市场，不接收 coin。重叠汇总字段不相加。 | 每个 cohort 1 GET，最多4；冷目录额外1；4组/8 KiB |
| `hypertracker.cohort_bias_history` | scope=market：`/api/external/segments/{segmentId}/bias-history`；scope=coin：`/api/external/position-metrics/coin/{coin}/segment/{segment}`；`start,end` ISO8601、`limit,nextCursor,positionRecencyTimeframe` | market 按 `historySnapshotStructure` 列名解码 `history`，得到 timestamp/bias/exposureRatio/openValue/openLongValue/openShortValue/activePerpEquity；coin 用 metrics 中长短仓数量/价值/规模。不得为 coin 模式伪造供应商 bias。 | 1 GET；默认24、最多96点/16 KiB，时间窗≤7天 |
| `hypertracker.coin_position_metrics` | `/api/external/position-metrics/coin/{coin}`；必需 start，可选 end、limit、nextCursor | `metrics[].createdAt,coin,positionCount,positionCountLong,totalPositionValue,totalPositionValueLong,totalPositionSize,totalPositionSizeLong,totalFunding,totalUnrealizedPnl`；short 仅在总数与 long 都可用且语义相同才相减并标 derived。总值包含双方，不冒充单边 OI 或直接据此判断看多。 | 1 GET；默认24、最多96点/16 KiB，时间窗≤7天 |
| `hypertracker.wallet_profile` | `/api/external/wallets`；`address` 精确匹配、`limit=1` | `items[0]` 的 segments、showName/verified、perpEquity、perpMarginEquity、totalEquity、perpBias、openValue、sumUpnl、countOpenPerps、closestLiq.{coin,progress}、exposureRatio；两种权益分别保留，不互相替代；空 items 明确 not_found。 | 1 GET；1画像/6 KiB，不拉 fills/历史批量导出 |

market 时间窗是“每个快照按最近开仓资格筛钱包，再计算这些钱包的完整状态”；coin/segment metrics 的滚动仓位窗口按该接口说明呈现，不能当完全相同群体。`positionAge/positionRecencyTimeframe` 只取 all/24h/7d/30d。快照约 15–20 分钟不是实时 tick；响应没有可证实的供应商时点就 `asOf=null`、freshness=unknown，不用 fetchedAt 冒充。

**AiCoin base origin `https://open.aicoin.com`，来源 A1/A2。以下是完整路径，已经包含 `/api`。全部只预留，不注册/调用。**

| 工具 | 固定 GET 路径与参数 | 字段映射和模型上限 |
| --- | --- | --- |
| `aicoin.funding_compare` | `/api/upgrade/v2/futures/funding-rate/history`；每个供应商格式 symbol（如合约+交易所）、interval=`15m/30m/8h`、limit、start_time/end_time 毫秒；最多3合约 | `data` 的 time/open/high/low/close，保持资金费率 OHLC 口径；每合约最多12点，总36点/12 KiB。非结算周期未知时不年化，不把 close 说成当前结算费率。 |
| `aicoin.open_interest` | `/api/upgrade/v2/futures/open-interest/aggregated-stablecoin-history` 或 `/api/upgrade/v2/futures/open-interest/aggregated-coin-margin-history`（按 margin 二选一）；symbol=币种、interval=`1m/15m/30m`、limit、start_time/end_time | time/OHLC 和保证金类别；公开说明未明确数值单位的部分用 unit=unknown，不猜 USD；最多48点/8 KiB。 |
| `aicoin.liquidations` | `/api/upgrade/v2/futures/liquidation/history`；合约 symbol、interval=`2m/15m/30m`、limit、start_time/end_time | time/long_liquidation_usd/short_liquidation_usd；实际强平 USD，不接“预计强平图”冒充已发生；最多48点/8 KiB。 |
| `aicoin.long_short_ratio` | `/api/v2/mix/ls-ratio`；无业务参数，不能添加文档没有的 coin/exchange 过滤 | `data.detail.last,last_day,last_week`；ratioBasis=provider_unspecified，不当作 HT bias；1对象/2 KiB。 |
| `aicoin.big_orders` | `/api/v2/order/bigOrder`；symbol=供应商交易对标识；上游文档是最近100条，没有假定 server limit | list 的 start_time、trade_type（spot/futures/others市场类型，非方向）、depth_type（委单方向）、depth_price/depth_state、depth_amount（合约为张）、depth_vol（币量）、depth_turnover（USD）、last_amount/trade_amount 等；本地只取20行/8 KiB，未知方向枚举保留unknown。 |
| `aicoin.market_signals` | `/api/v2/signal/changeSignal`；type 固定枚举1–12/17/18/23/24内最多3项、currency=usd | list 的 id/key/created_at/type/price/trade/degree_24h，加受限说明字段；合并排序后20行/8 KiB；不创建个性化提醒。 |

所有 AiCoin 时间范围默认24小时、硬限7天；有时间参数的接口才传时间，不向多空比/大单/异动接口臆造过滤。limit 默认≤工具上限；历史需分页时只返回游标，不自动遍历。新增 endpoint 的套餐权限/单位需实施前再确认，未确认不启用。

**写接口不能只按 HTTP 方法判断。** AiCoin 官方 `GET /api/v2/signal/addSignalAlert`、`GET /api/v2/signal/delSignalAlert` 也是写操作，始终不在 allowlist；提醒配置/订阅列表也非本期用途。GMGN `/v1/trade/*`、条件单/发币/钱包签名接口不进入库；不提供通用请求兜底。为避免归一化错误造成交易语义，以上工具也不挂接任何订单动作。
### 14.5 认证、错误映射与出站边界

固定 HTTPS origin/path + URLSearchParams 构建请求；禁止调用方 URL、重定向（含跨主机 302）、代理配置、任意请求头/正文及自动跟随响应链接。响应体限 512 KiB、单跳超时 10 秒、整个工具 30 秒，全部受取消信号控制；fan-out 串行或有限并发，不能产生无限排队。HTTP 只在 Broker 内；原始认证头、签名 URL、响应正文、错误栈中的请求对象不出 Broker。

| 供应商 | 认证与成功契约 | 错误映射与行动 |
| --- | --- | --- |
| GMGN | 查询只用 `X-APIKEY`；每次 `timestamp` 为 Unix 秒、`client_id` 为 UUID（源码说明时间容差±5秒）；不收 GMGN_PRIVATE_KEY、不生成签名。JSON `code===0` 才成功。 | 401/AUTH_KEY_INVALID/AUTH_INVALID→AUTH_INVALID；403/AUTH_IP_BLOCKED→IP_BLOCKED；403/PLAN_UPGRADE_REQUIRED→NOT_ENTITLED；400/CHAIN_NOT_SUPPORTED/BAD_REQUEST→INVALID_INPUT；429/RATE_LIMIT_EXCEEDED、RATE_LIMIT_BANNED、RATE_LIMIT_BANNED_MAX→COOLDOWN；500/502→UPSTREAM_UNAVAILABLE。遇未知签名要求为契约异常，停止而非索要私钥。**本 provider 所有错误均不自动重试**。 |
| HyperTracker | `Authorization: Bearer <token>`；结构校验后才归一化；只限固定 JSON 路径。 | 401→AUTH_INVALID；403→ACCESS_DENIED（只有明确套餐证据才映射 NOT_ENTITLED）；429 或已文档化 rate_limit_exceeded→COOLDOWN，尊重 retry_after 与 X-RateLimit-Reset 较晚值；5xx/网络/超时→对应可恢复错误。仅网络/5xx 可做至多1次带抖动的 GET 重试，每次重新占预算；429/月用尽不自动重放。官方未公布完整月额度错误码，不杜撰状态码，证据不足→UPSTREAM_REJECTED。 |
| AiCoin（预留） | 认证 query：AccessKeyId、SignatureNonce、Timestamp、Signature。按官方样例，`AccessKeyId=<id>&SignatureNonce=<nonce>&Timestamp=<秒>` 做 HmacSHA1，**先转小写 hex，再对 hex 的 ASCII 文本做 Base64**，不是 Base64 原始20字节摘要。nonce 用安全随机数；时间有效约30秒；逐值 URL 编码一次。 | 旧 `/api/v2` 家族以 `success`/`errorCode` 判业务结果，upgrade 家族以 `code==="0"` 判结果；HTTP200也可能业务失败。401/明确认证失败→AUTH_INVALID；明确权限证据→NOT_ENTITLED；429→COOLDOWN；月额度明确耗尽→QUOTA_EXHAUSTED。完整业务错误目录未公开核实，未知→UPSTREAM_REJECTED；不按消息子串推测后循环签名重试。首批直接 FEATURE_RESERVED，0 HTTP。 |

通用错误还包括 NOT_CONFIGURED、UNVERIFIED、QUOTA_UNKNOWN、BUDGET_COORDINATION_UNAVAILABLE、TIMEOUT、NETWORK_UNAVAILABLE、SCHEMA_CHANGED、NOT_FOUND、CANCELLED、RESPONSE_TOO_LARGE。对外只返回固定 code、人话 message、可用时 retryAt 和 requestId，不转发供应商原始 message/响应/URL。日志白名单字段为 UTC、provider、工具名、内部 endpointId、状态、耗时、缓存命中、估计成本、剩余预算/冷却；**不记地址、账户、金额、参数、完整 URL、正文、认证头或 Key/Secret**。过滤是第二层，不代替不采集：丢弃已知秘密值和 Bearer/X-APIKEY/AccessKeyId/Signature 等形态，未知栈/文本不写入。

GMGN 的 `X-RateLimit-Reset` 为 Unix 秒；同时有 body.reset_at/Retry-After 时取较晚截止，再加1秒时钟余量。头缺失/非法不立即解封，进入至少5分钟保守暂停并提示“准确恢复时间未知”；服务明确更长则服从更长。任一429立刻取消同组尚未发送的请求、写入共享 cooldown，结束当前查询；到期不自动重试。本地时钟漂移不能使截止提前。官方描述冷却中继续请求会逐次延长，最严重情况下重置5分钟封禁，故不能复用上游 CLI 的短等待后自动重试逻辑。

### 14.6 限流预算表与两个 App 共用 Key

**单位和假设：** 每个真实出站请求计次，缓存命中不计次；重试、验证连接、目录刷新也计费。工具 fan-out 在计划阶段显示成本上界，发送前逐跳原子预留，不因“一个工具”算一次。未证实退款的失败/取消在途请求照计，不在异常时返还额度。HyperTracker 的 API token 不是模型 token，所选普通 JSON 路径暂按每出站1 token预留，实施前须以官方后台/接口说明确认倍率；未知倍率不显示精确可用，不能拿假设当计费保证。

拟用 40% Claude + 40% DeepSeek + 20% 预留；各 App 不自动挪用，未来采集首期仍为0。每分钟是节流上限，不要求把额度花满；同时遵守供应商秒级/滑动窗口、账号/Key总桶和账期额度。

**GMGN（G2）：rate/capacity 的单位分别为权重/秒、最大突发权重；下表分钟是补充权重换算，不是请求数。**

| 套餐 | 官方 rate / capacity | 每分钟补充权重 | Claude / DeepSeek / 预留（权重/分钟） | 官方月额度 |
| --- | --- | --- | --- | --- |
| Free（暂定保守配置，非账户确认） | 5 / 5 | 300 | 120 / 120 / 60 | 本次官方资料未公布 |
| Plus | 20 / 20 | 1,200 | 480 / 480 / 240 | 未公布 |
| Pro | 50 / 50 | 3,000 | 1,200 / 1,200 / 600 | 未公布 |

全局突发始终≤5/20/50，不将容量简单分成40%导致权重3的热门永远不能执行；各 App 另受分钟份额、调度和全局桶制约。每次 overview 权重最多2、security1、trending3、smartmoney1、kol1。月预算建议 **本地 30,000 出站次/月**，两端各12,000、预留6,000；待用户批准并定义本地月界，**与官方未公布月限额不同**。未知官方限制仍需服从动态响应，不承诺30,000一定可用；用户“100U个人条件”不能换算成 Plus/Pro 权益。

**HyperTracker（H3）：请求/分钟；月单位为供应商 API tokens。用户暂称 Surge，待核对。**

| 套餐 | 官方每分钟 | 官方月额度 | 每 App 每分钟 / 每 App 月份额 | 20%预留每分钟 / 月 |
| --- | --- | --- | --- | --- |
| Free | 未公布（表中 X） | 非月制：100/日 | 日份额40；分钟需确认，不猜数 | 20/日，分钟待确认 |
| Pulse | 60 | 50,000 | 24 / 20,000 | 12 / 10,000 |
| Surge（暂定） | 100 | 150,000 | 40 / 60,000 | 20 / 30,000 |
| Flow | 200 | 400,000 | 80 / 160,000 | 40 / 80,000 |
| Stream | 500 | 2,000,000 | 200 / 800,000 | 100 / 400,000 |

Free 不虚构“每月3,000”，不把未公布分钟限额设为无限。首次实际启用前确认请求/token 倍率、resetDate/时区与已用量；后台有其他调用也要扣除，不能只看本机。预留额度不是额外赠送，当前不启用 WebSocket/Webhook。

**AiCoin（A3）：请求数；仅容量设计，不代表六个接口的套餐授权。当前未开通，实际分配0。**

| 套餐 | 官方每分钟 | 官方月次数 | 每 App 每分钟 / 月份额 | 20%预留每分钟 / 月 |
| --- | --- | --- | --- | --- |
| 免费 | 15 | 20,000 | 6 / 8,000 | 3 / 4,000 |
| 基础 | 30 | 20,000 | 12 / 8,000 | 6 / 4,000 |
| 标准 | 80 | 500,000 | 32 / 200,000 | 16 / 100,000 |
| 高级 | 300 | 1,500,000 | 120 / 600,000 | 60 / 300,000 |
| 专业 | 1,200 | 3,500,000 | 480 / 1,400,000 | 240 / 700,000 |

AiCoin 月请求量必须持久化、发送前预留；所有返回错误/重试也纳入保守统计。账期不假定每月1日/UTC，后续根据供应商 reset 元信息配置，跨账期原子切换。应用重装、计数丢失、系统时间回退不能自动把已用量归零，状态 QUOTA_UNKNOWN，待用户仅录入非秘密后台用量/重置日期。

**不同用法的分配：** 单 App 独占独立额度池可80%给该 App、20%保留；两个 App 共用 Key 按上表40/40/20。两把 Key 但同账户套餐仍按共享池；仅供应商明确两份独立额度时，两池分别80/20。不能通过轮换 Key 绕过账号限流。外部脚本/第三台设备使用同一 Key 不受本机协调器控制，UI 明示本地用量是估计，需预留和后台核对。

**跨进程方案（待确认）：** 单靠静态40/40无法让另一端及时停在429之后。建议在用户已有允许写入的 `$TMPDIR/com.wenruiwei.tradingagent.data-budget/<quotaGroupId>.sqlite` 建立**无密钥协调器**，而不是访问另一个产品数据目录或新增共享 HOME 目录。quotaGroupId 为用户复制的随机额度组编号，非 Key/Key哈希。文件仅包含组/成员/配置版本、分钟桶、在途租约和 cooldownUntil；无地址、金额、请求参数、缓存正文或凭据。目录0700、文件0600，拒绝符号链接，校验所有者；它不是秘密存储或抵御同用户恶意程序的强边界。

SQLite 原子事务在实际发送前预留；GMGN 同组最多一个在途请求，429截止写入后才释放租约，另一端发送前必检。取消未发送队列、异常进程租约超时保守处理，短期状态缺失/损坏/成员配置不一致先暂停，不偷偷各自退回独立桶。新建组按 GMGN 最坏5分钟冷却起步；没有可恢复的截止证据不提前恢复。协调器不能收回已发出的网络包，也不能让第三方调用自动停止，文档不承诺这些能力。

月计数由每 App 自己的 `trading/data-providers/budgets.json` 原子持久化其40%份额，临时 SQLite 不是月用量权威；每次真实发送同时扣自己的持久份额和共享速率租约。崩溃允许多计不允许漏计，临时状态丢失不能恢复月配额；重复扣减用 requestId 幂等。变更份额需同组版本一致并延续已用量，不自动借额。删除 Key 不删除同组计费记录；采集尚未实现，不启动第三进程。协调器不是新常驻服务，无凭据监听端口，随着 App 关闭停止。

### 14.7 缓存、归一化和模型输出

每 Broker 内存 LRU 最多128条、总16 MiB；Key为 provider+credentialRef/generation+canonicalArgs，绝不含原始Key/认证头。相同输入合并在途请求；单调用取消不错误取消其他订阅者。仅 schema 通过的成功响应可缓存；认证/限流错误不作为成功数据缓存。过期默认不返回，冷却时仍可返回**尚有效**缓存并附冷却提示；删除凭据立即失效。

| 数据 | 建议 TTL（秒） | 说明 |
| --- | --- | --- |
| GMGN overview / security / trending / 两种活动 | 15 / 60 / 15 / 10 | 不把 TTL 当链上最终性保证 |
| HT 分群目录 / summary / history / coin metrics / wallet | 86,400 / 60 / 300 / 60 / 60 | 上游15–20分钟快照和本地缓存年龄分别展示 |
| AiCoin 未来资金费/OI/强平/比例/大单/信号 | 60 / 60 / 60 / 60 / 30 / 15 | 预留参数，无运行缓存/请求 |

十进制用精确计算库/字符串，归一化时明确币/张/USD/比率/百分比；价格缺失不推零。GMGN security 未知/不适用保留三态；HT signed bias、曝光比和 AiCoin 多空比各有 sourceSemantics，不能混成统一“看多百分比”。数据只归一，不生成投资保证。

每工具有固定行数和 2–16 KiB 上限（业务表/14.4）；输出按时间/排名确定排序，逐条删尾直到**完整 UTF-8 线缆消息**在限额内，含元信息、转义、MCP包装，不用字符数代替字节数，不截坏 JSON。description/name 等外来文本限长并转义，不渲染 HTML/远程图片、不跟随 URL；最多少量枚举 warnings，阻止上游长错误撑满。工具返回一种结果表示，避免 content 和 structuredContent 重复全文。截断后返回计数、覆盖区间及可用游标；未取的页面不称不存在。

### 14.8 两产品薄适配器与 Harness 调研结论

**Claude：** Electron 主进程 `createSdkMcpServer`+`tool` 创建进程内 `market_data` 服务，9个固定 MCP 工具（例如 `mcp__market_data__gmgn_token_overview`），逐一映射点号 Broker 名；annotation `readOnlyHint=true` 只是提示，实质只读由 Broker endpoint allowlist 保证。handler 只获得 DataQuery capability，不持 Key，不启动供应商 CLI，也不把 Key 放 MCP env。

当前 `src/main/agent.ts` 的 `mcpServers:{}`、`strictMcpConfig:true` 将改为显式本地 server；`permissions.ts`/PreToolUse/canUseTool 对这9个确切名字放行并校验参数，不将未知MCP名称当普通读文件，也不开放所有MCP。普通 Bash/写文件审批保持，`settingSources:[]`、`skills:[]`、配置目录/记忆隔离不因本工具层放宽；网络只在 Broker 出站。模型 Key 路径不动。读数据仍消耗供应商额度，预算不足由 Broker 拒绝，非 SDK 权限自动允许即无限查询。

**DeepSeek，已读实际部署公开代码的结论：**

- `desktop/runtime/node_modules/@deepseek-ai/dsh-tools/package.json` 为 **0.2.2-rc.1**；其 `lib/types/index.d.ts`、`contracts.d.ts`、`schema.d.ts` 明确提供 `ToolsService.register()`、`defineTool()`、工具 parameters、必需 output.schema/render、execute、timeoutMs/isConcurrencySafe 等契约；注册返回 disposer。官方 `dsh-tool-skill/lib/index.js` 有实际 defineTool→ctx.tools.register 示例。只读这些包文件，没读取 `.dsh/`。
- 同版本 `@deepseek-ai/dsh-mcp-client` 的公开类型支持 stdio / streamable-http 外部 MCP，所以官方 MCP 也可行；不是声称 Harness 没外部工具接口。原版 MCP 支持 env 不能成为向供应商透传 Key 的理由。
- 首选**产品自有 Cordis Tool 插件**：新 `desktop/runtime/data-tools-plugin.mjs` 注入 `tools` 服务，注册9个固定 ToolDefinition，parameters/output 严格 schema、execute 走管道，转发取消信号。插件定义的 schema 不能替代 Broker 再次验证；插件销毁注销工具，需合成集成测试确认可见性/namespace，不宣称已运行通过。
- 在现有 `desktop/runtime/desktop-entry.mjs` 的 `runProfile({patchFiles:[]})` 用官方资源配置 patch 挂载本产品插件；不改 `node_modules` 源码、不改旧部署 `.dsh` 或 HOME，不引入 deepbyte-brand、不改 Harness 原版界面。
- Rust 宿主为 Harness 创建**独立匿名继承管道**，`data_bridge.rs` 只接 data.query/取消并转发已有可信 Broker。插件仅拿该查询管道，不拿 Broker 管理管道；FD号非秘密，协议有请求ID、大小/并发/超时限制和关闭回收。不能将现有全功能 Broker stdin 直接交给 Agent，也不开任意本地 HTTP 代理。
- 安全profile只增加实际 bundle 中本插件所需的精确只读资源路径/继承FD验证；继续拒绝 trading/、Keychain/Mach、task port、Apple Events，保持现有数据子目录白名单。不增加用户目录读取或 Harness 的供应商网络出口；只有可信 Broker 发 HTTPS。若现有匿名FD方案不兼容，先汇报并修订方案，不自行关闭安全规则。

**备选：** 官方 stdio MCP 本地 relay（同样只用无密钥 Broker 查询通道）也可实现，代价是新增一个子进程、生命周期/消息封装和权限回归；HTTP MCP 还需监听器和会话认证，不首选。两方案均不允许供应商远程 MCP 持有 Key。选择 Cordis 是少一层 relay、能复用已打包官方接口；这是实施建议，兼容性未实测。

### 14.9 采集层预留与安全边界

未来采集用同一个 ProviderAdapter/DataService/registry，传受信 consumer=collector、since/cursor/批次；额度由相同预算服务分配。认证、429、schema、缓存、归一化不复制实现，禁止采集器绕过 provider 直接请求。当前 collector 的份额=0，只有接口文档，不启动 scheduler、守护进程、长期数据库、CSV 导出或模型循环。

只读数据仍有隐私/提示注入风险：钱包查询结果会传给所选模型，UI需说明，Key不随结果传输；外部文本一律不可信，不解析成系统提示、不触发命令。数据 Key 放在 Broker 是防止正常 Agent 读取，不是对管理员/同用户恶意程序的绝对保护。未来币安自动交易 Agent 已获准持其他用途Key，不能以此扩大本库能力或在供应商报错时降级为有Key CLI。再分发/商业授权、数据源延迟/完整性、供应商账户共享条款须在对外发行前核对。

### 14.10 实施文件映射、测试和确认门槛

| 设计点 | 未来改动文件（本次均不改） |
| --- | --- |
| provider、精确路径、schema、归一化/错误/缓存/预算/采集类型 | core `packages/core/src/data/` 上述文件；`packages/core/src/index.ts` 只导出安全类型/受限工具入口，不导出认证；`packages/core/test/data/` |
| Broker 数据方法和能力隔离、凭据输入、日志 | core `integrations/broker.ts`、`packages/core/src/protocol.ts`、新增 `native/data-provider-helper.swift`、现 `scripts/build.mjs` 的打包入口 |
| 状态、套餐/共享组、删除 UI | core 新 `packages/ui/src/data-providers/`，现 `packages/ui/src/index.tsx` |
| Claude 进程内 MCP、主进程/renderer衔接、构建资源 | `src/main/data-tools.ts`（新）、`agent.ts`、`permissions.ts`、`trading.ts`、`index.ts`、`src/shared/types.ts`、`src/renderer/index.ts`、`forge.config.cjs`；维持设置安全输入原生化 |
| DeepSeek Cordis插件/资源patch、查询管道、动态资源只读 | `desktop/runtime/data-tools-plugin.mjs`（新）、`desktop-entry.mjs`、`desktop/src-tauri/src/data_bridge.rs`（新）、`main.rs`、`trading.rs`、`desktop/frontend/main.ts`、`desktop/scripts/build.py` |
| 最终依赖版本、验证和文档 | 两产品 package/lock 固定新完整SHA（开发通过后）；各 README/roadmap/ADR；core测试报告，总仓库整体进度 |

测试要求（均为未来门槛，**本轮未执行功能测试**）：

1. **合成单元/契约：** 15工具schema/9active/6reserved、每条固定路径/参数、供应商成功与错误envelope、空/缺字段/畸形响应/大响应/超时/取消。GMGN嵌套price、派生市值、税率三态；HT按列名解码、时间窗差异/双边OI/权益不混算；AiCoin合成HmacSHA1向量与hex→Base64、秒/ms、双envelope及“GET也能写”的拒绝用例。AiCoin reserved 必须0 HTTP，未配置不能偷试请求。
2. **预算/并发：** 假时钟覆盖各套餐单位、权重/fan-out、缓存不计费、每跳预留/失败不退、周期切换/时钟回退/崩溃/重启/重装未知；两 Broker 同组并发，GMGN429后无新的出站、无自动重试/队列重放，协调器损坏/租约失效/成员不一致fail closed；后台其他客户端用量偏差明确显示未知。AiCoin未来月预算不能超额，采集consumer本期0。
3. **秘密/权限：** 全程假Key，验证正常主进程/插件/工具返回/环境/日志/缓存/共享SQLite不含Key；任意toolName/URL/header/管理方法/伪造consumer被拒；原生输入不经过renderer；删Key后迟到结果不复活、同组计数不归零。用合成金丝雀验证Agent读不到trading/，不读真实凭据或其他App数据。编译包/源码/测试历史扫描不包含写接口调用和真Key，不把禁止路径文本当实际调用。
4. **适配/回归：** Claude进程内MCP九工具名/审批保留/停止取消；DeepSeek真实Cordis加载、工具目录、参数/输出和继承管道、取消/退出回收、Harness设置/新会话/PTY。不依赖日志首行，无Key、无模型调用；真实带Key/模型工具链由用户自行测，不能用mock标为通过。
5. **上限/缓存：** 最大UTF-8转义和多字节字符、MCP封装后字节限制、确定性截断/游标绑定、去重取消、TTL/供应商时点unknown、Key generation隔离、可信缓存与429提示共存。core行覆盖率目标仍≥80%，新增安全/限流分支逐项测试，不以总体覆盖替代行为验收。
6. **用户自行录制、自动去敏：** 后续录制脚本只由用户在本机通过本产品Broker/native输入执行，不从环境/.env/CLI参数接收Key。原始headers/URL/body只在内存，绝不先落HAR/日志再清洗。输出使用字段白名单：删地址/钱包/账户ID/UID/交易哈希、Key/签名/认证头、URL/社交文本和未知字段，**价格、数量、金额、盈亏、成交量等真实金融值全部移除**。保留结构/类型/null/枚举；若测试需数值或地址，重新生成明确synthetic值，标 `syntheticValues:true`，不对真实地址做可关联hash。仅去敏样本写本App导出目录，扫描+用户复核后才可能入测试库；助手不接触原始内容。本次未编写/运行录制脚本，没有录制用户数据。

确认门槛：用户同意15工具/9active、40/40/20及TMPDIR无密钥协调器、本地GMGN月预算建议；提供套餐/账期等非秘密信息或接受未知时暂停。之后先做合成协议与双进程限流测试，再做产品适配，最后由用户自行带Key验收。不在本轮写实现或把文档研究冒充集成通过。
