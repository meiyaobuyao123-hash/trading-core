# 技术方案：Mac 客户端只读共享层

日期：2026-11-20。状态：**检查点1已确认；此修订在代码开发前提交**。业务行为以 [业务方案](business-spec.md) 为准，事实来源见 [research.md](research.md)。按2026-11-20确认的四项决定和估值要求实施。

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
