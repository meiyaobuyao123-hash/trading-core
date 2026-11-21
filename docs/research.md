# 前置检查与官方资料调研

调研日期：2026-11-20（使用者时区）。本次仅元数据、依赖公开源码及文档检查；没有安装依赖、启动交易连接、读取钥匙串或个人配置。网络文档可能变化，进入开发时须按固定版本复核并用契约测试验证，资料结论不算运行验收。

## 1. 仓库基线

| 仓库 | 开始时提交 | 开始时 git status | 作用 |
| --- | --- | --- | --- |
| trading-agent | af1f6e6 | 干净 | 整体方案 |
| trading-agent-deepseek | 7e44b72 | 干净 | Tauri Mac 产品 |
| trading-agent-claude | e4299ce | 干净 | Electron Mac 产品 |

GitHub CLI 登录账号 `meiyaobuyao123-hash`，权限范围 `gist`、`read:org`、`repo`、`workflow`。只记录账号与范围，不记录登录凭据。新 trading-core 按 private 创建；两个现有产品不在此阶段改动。根仓库增加 trading-core/ 忽略规则并同步整体方向文档。

## 2. CCXT 支持和版本

官方 npm 元数据此次返回 **ccxt 4.5.93，Node >=18，MIT**；仅查询，未安装。建议批准后固定该版本并锁文件，不在两个现有产品中升级运行时。

- [npm 官方 registry 元数据](https://registry.npmjs.org/ccxt/latest)
- [CCXT Manual：sandbox模式](https://github.com/ccxt/ccxt/wiki/Manual#testnets-and-sandbox-environments)
- [固定版本 Binance 源码](https://github.com/ccxt/ccxt/blob/v4.5.93/ts/src/binance.ts)
- [固定版本 OKX 源码](https://github.com/ccxt/ccxt/blob/v4.5.93/ts/src/okx.ts)
- [固定版本 Hyperliquid 源码](https://github.com/ccxt/ccxt/blob/v4.5.93/ts/src/hyperliquid.ts)
- [CCXT 对照 Hyperliquid 官方 API](https://docs.ccxt.com/docs/comparisons/ccxt-vs-hyperliquid-api)

三者均有适配器；选普通 crypto `ccxt.hyperliquid`，不误用 prediction命名空间。CCXT 支持主钱包 walletAddress＋API钱包 privateKey 的签名组合，本任务无需因“不支持API钱包”更换TS SDK。统一余额/持仓/挂单之外的Key权限检查仍须专有接口。

sandbox 必须是创建实例后首次配置，先于任何网络调用；Binance 4.5.93 的 test与demo URL映射不同，合约demo不能想当然等同setSandboxMode。只读数据请求不需要HL私钥，不应仅因CCXT requiredCredentials列出privateKey就收集它。

## 3. 权限查询与测试环境

| 平台 | 官方事实与业务含义 | 来源 |
| --- | --- | --- |
| Binance | GET /sapi/v1/account/apiRestrictions 查询当前Key读取、提现、交易与划转等开关，签名接口，IP weight=1。账户本身的canTrade/canWithdraw不是Key权限证明 | [官方Wallet接口](https://developers.binance.com/en/docs/catalog/core-trading-wallet/api/rest-api/account) |
| Binance Spot Testnet | https://testnet.binance.vision，仅/api，**不支持/sapi**；资产是虚拟的且会重置。因此无法照搬实盘权限校验，不能把“查询失败”处理为“没有提现权限” | [官方测试网说明](https://github.com/binance/binance-spot-api-docs/blob/master/testnet/general-info.md) |
| Binance USDⓈ-M | 当前官方Postman使用 https://demo-fapi.binance.com；旧SDK/资料仍可见testnet.binancefuture.com，不能自动混用。/fapi/v3/account、positionRisk与openOrders为读取 | [官方Postman集合](https://github.com/binance/binance-api-postman/blob/master/collections/Binance%20Derivatives%20Trading%20USDS%20Futures%20API.json)、[官方JS连接器说明](https://github.com/binance/binance-connector-js/tree/master/clients/derivatives-trading-usds-futures) |
| OKX | GET /api/v5/account/config 的perm描述当前Key权限，含read_only/trade/withdraw；仅账户模式不能证明Key安全。API Key、Secret和Passphrase三字段；模拟Key必须与实盘区分 | [OKX账户配置](https://www.okx.com/docs-v5/en/#trading-account-rest-api-get-account-configuration) |
| OKX模拟 | 模拟请求x-simulated-trading=1，模拟Key独立创建；区域域名依注册站点确定，不能仅按系统语言推断 | [全球文档与区域要求](https://www.okx.com/docs-v5/en/#overview)、[美国/澳洲文档](https://app.okx.com/docs-v5/en/)、[欧洲文档](https://my.okx.com/docs-v5/en/) |
| Hyperliquid | 主账户资产用主地址查询；API钱包仅用于签名。/info userRole的agent结果包含data.user，可核对主地址。官方Python SDK的extraAgents返回address/name/validUntil；过期或未列出不能假定有效 | [Info接口](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint)、[官方SDK info.py](https://github.com/hyperliquid-dex/hyperliquid-python-sdk/blob/master/hyperliquid/info.py) |
| Hyperliquid测试 | 对应测试origin为https://api.hyperliquid-testnet.xyz；与实盘API钱包授权分别处理，过期钱包不复用 | [API环境](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api)、[API钱包与nonce](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/nonces-and-api-wallets) |

OKX当前全球REST域名为openapi.okx.com；注册在app.okx.com的US/AU用us.okx.com，my.okx.com的EU用eea.okx.com；不同区域的产品/模拟功能仍须单独验证。创建说明可引用 [OKX API FAQ](https://www.okx.com/help/api-faq)。交易/提现Key的失活规则与IP绑定有关，不能把它当客户端自己的到期保证。

**初稿问题与后续决定**：HL没有CEX式只读Key权限模型，授权角色/过期查询不能独立证明全部资金转出能力。建议M1只读主地址观察，不收API私钥；用户如坚持原始Key路径，需先补齐安全证据再实现。用户已确认Binance测试环境允许保存但固定提示无法校验权限；实盘SAPI未知一律拒绝，环境不可原地切换。HL本期仅主地址观察，私钥及授权推迟M2。

## 4. 只读接口限流结论

| 平台 | 已核实规则 | 设计处理 |
| --- | --- | --- |
| Binance Spot | exchangeInfo给出当前rateLimits；响应头报告已用权重；429限流，持续超限可418。account权重20；openOrders带symbol6、不带80 | 读取动态配额；端点预算；禁止按单一每秒常量推算所有接口 |
| OKX | config5次/2秒；交易余额/持仓各10次/2秒；资金余额6次/秒；普通挂单60次/2秒，按User ID；公共端点另按IP/接口限制；50011也须识别 | UID与IP多维桶；业务错误码不能只看HTTP状态 |
| Hyperliquid | IP合计1200权重/分钟；allMids/clearinghouseState/spotClearinghouseState各2；userRole60；其他文档info通常20 | 权限低频复核、资产30秒轮询、共享IP预算与退避 |

来源：[Binance官方Spot REST](https://github.com/binance/binance-spot-api-docs/blob/master/rest-api.md#limits)、[OKX读取余额](https://www.okx.com/docs-v5/en/#trading-account-rest-api-get-balance)、[OKX普通挂单](https://www.okx.com/docs-v5/en/#order-book-trading-trade-get-order-list)、[Hyperliquid限流](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/rate-limits-and-user-limits)。

OKX全球公共端点已核实：instruments为20次/2秒（IP＋instType），tickers为20次/2秒（IP），time为10次/2秒（IP）；各区域实现前仍须复核。来源：[公共产品](https://www.okx.com/docs-v5/en/#public-data-rest-api-get-instruments)、[Tickers](https://www.okx.com/docs-v5/en/#order-book-trading-market-data-get-tickers)、[系统时间](https://www.okx.com/docs-v5/en/#public-data-rest-api-get-system-time)。

已解决：定位币安当前官方路径中的usd-s-m-futures。账户V3/余额V3/持仓V3权重各5，挂单单symbol1/全市场40，time和exchangeInfo各1，ticker V2单1/全部2；来源和完整表已写技术方案4.2节，实施前核实完成。没有发送公开或私有交易所契约请求；本次研究访问的是文档/公开包源码，不是已通过测试网连通性验收。

## 5. macOS钥匙串

Apple官方Security.framework generic-password可直接存凭据；查询/更新/删除应检查系统状态码，调用放非UI线程，拒绝/锁定无文件降级。

- [Apple Keychain Services](https://developer.apple.com/documentation/security/keychain-services)
- [添加密码](https://developer.apple.com/documentation/security/adding-a-password-to-the-keychain)
- [SecItemCopyMatching](https://developer.apple.com/documentation/security/secitemcopymatching(_:_:))
- [跨App访问与签名权限](https://developer.apple.com/documentation/security/sharing-access-to-keychain-items-among-a-collection-of-apps)
- [Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage)
- [Tauri Stronghold](https://v2.tauri.app/plugin/stronghold/)

推荐：Tauri Rust原生桥、Electron现有Swift helper模式直接调用Security；统一协议但各产品独立Keychain service。safeStorage返回加密Buffer用于存储，不满足“凭据本身只在钥匙串”的完整要求；Stronghold也不是系统Keychain。未签名构建不能承诺稳定的共享access group或升级免提示；不计划为了共享Key而扩大ACL。以上是结合官方机制形成的方案判断，并非Tauri有内置官方Keychain插件。

## 6. Harness嵌入与桌面自动化

- 现有本机打包依赖只读确认dsh及web-app均0.2.2-rc.1；Tauri锁定2.12.7。没有启动或修改既有部署。
- 本机公开包源码中，dsh-web-app、host-frontend-static、host-webserver检索未见主页面显式frame-ancestors/X-Frame-Options；**静态未检出不代表运行时可iframe嵌入**。账户平台返回页代码有frame-ancestors none，不能整体保证iframe登录链路。
- 推荐独立原生子Webview，同窗显示导航与Harness；不修改Harness响应头、安全默认或网页内容。Tauri当前同窗add_child需要unstable功能，已获用户明确接受风险，版本锁定；独立Harness窗口为备用。
- Harness子Webview不授交易所/Keychain能力；本地shell精确能力授权，不用窗口级通配符。原生跨Webview边界比iframe注入同源桥接更容易审计，仍须实测焦点/快捷键/布局。
- Mac自动化采用测试专用内嵌WebDriver；正式包不含驱动插件。不能写成“tauri-driver在Mac直接可用”。

来源：[Tauri 2.12.7 Window多Webview API](https://docs.rs/tauri/2.12.7/tauri/window/struct.Window.html#method.add_child)、[Tauri capabilities](https://v2.tauri.app/security/capabilities/)、[Tauri WebDriver](https://v2.tauri.app/develop/tests/webdriver/)。

## 7. 证据边界

本次干净仓库检查、公开元数据/官方资料调研和方案写作已做；没有真实凭据、交易请求、资产读取、模型请求、运行写入范围验收、UI测试或构建。CCXT签名支持、测试网限制与设计建议分别记录，不把“资料支持”写成“产品已支持”。所有实现和严格测试从检查点获准后开始。
