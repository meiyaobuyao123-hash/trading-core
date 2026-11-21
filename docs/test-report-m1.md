# M1 测试报告

验收批次：2026-11-20（自动化证据含UTC运行时间）。M1代码、两端App/DMG、功能自动化与无Key回归已完成。**真实Key/真实模型由用户验收；GUI全量写入审计存在工具限制，不能宣称所有安全验收均已完全通过。**

## 构建与版本

共享运行代码锁定完整Git提交 `b668a43d38181d4d791d9c48292b912fedb88490`，两个产品锁文件一致；后续共享仓库提交仅完善测试和文档。Node24.12.0、pnpm11.25.0、CCXT4.5.93、Tauri2.12.7、Electron45.4.1、Claude Agent SDK0.3.329。Apple芯片Mac；未签名/未公证。

| 产品 | App内容体积 | DMG | 路径（产品仓库内） |
| --- | ---: | ---: | --- |
| DeepSeek 0.2.0 | 918.39 MiB | 594.03 MiB | desktop/target/aarch64-apple-darwin/release/bundle/macos/；desktop/dist/ |
| Claude 0.2.0 | 683.57 MiB | 323.74 MiB | out/Claude Trading Agent-darwin-arm64/；out/make/ |

App体积为普通文件逻辑总量，不重复符号链接；文件系统分配占用可能更大（本机约1110/689 MiB）。DMG按文件字节计。两映像均完成hdiutil校验。依赖在构建时准备，不在首次打开下载。DeepSeek旧命令行部署未改。

## 自动化结果

| 方案项 | 结果 | 实际证据与范围 |
| --- | --- | --- |
| U01～U08 核心 | 通过 | 33项Vitest：三所/四账户解析、权限拒绝、网络/限流/超时/恢复、取消竞态、原子存储、去重、权限撤销、Keychain失败、协议白名单、USDT精确估算与缺价/过期/大数等 |
| core行覆盖率≥80% | 通过 | 403/408行=98.77%；语句95.63%、分支89.12%、函数97.72%。type-only接口不计可执行覆盖 |
| C01～C04 公开契约 | 通过 | 21项实际无Key请求：币安现货/U本位时间/规格/价格；OKX全球/美澳/欧洲时间/现货与SWAP规格/价格；HL meta/spotMeta/allMids。此前451/403限制已消失，未用mock替代 |
| E01～E06 两端界面 | 通过 | 两个实际App：导航/快捷键/收起/缩放，三所四账户向导及返回/取消，原生合成安全输入，保存/断开取消与失败重试、环境筛选隔离，USDT估算/持仓/挂单，14类错误，空余额/过期/离线恢复，浅深色；12张截图 |
| S01 秘密扫描 | 通过（有限范围） | 四仓本次源码、已跟踪历史对象、新测试数据/会话/日志扫描，零交易所/模型秘密及金丝雀命中；旧Harness私有测试日志/启动描述中有短期网页认证入口，另行计数，不进Git。不读取已有凭据、用户会话或Keychain项；最终提交前另扫暂存内容 |
| S02 只读调用 | 通过 | 自有core/集成AST无交易写调用，网络正反向白名单测试；仅CEX固定GET、HL精确info类型，禁止重定向/自定义主机和通用请求IPC。CCXT上游自带交易方法，但未开放 |
| S03 原生与Agent隔离 | 通过（限定威胁模型） | 两产品实际Swift helper合成项put/get/delete；专用随机Keychain探针在合法环境成功，Claude/Harness实际权限profile下直接Security.framework读取被系统拒绝，测试项删除。原生面板是真实NSSecureTextField，合成保存后端为内存；不以此声称真实交易所验证或抵御管理员/所有本机恶意程序 |
| S04 状态/退出/范围 | 部分通过 | 断开/权限增权/删除失败、超时与取消、崩溃Broker后代清理、正式App正常退出、端口释放、Claude单实例、全新诊断与重启设置、~/.claude元数据不变通过。GUI全量写入审计见下节限制 |
| R01 Harness | 通过（无模型） | 真实主窗原版Harness子Webview就绪、仅127.0.0.1、远端无交易所权限；发行版实际原生⌘导航、原版设置、工作区在App数据目录、退出/重启。旧部署start/status/HTTP401认证门/stop通过，3080释放，无外部依赖缺失警告 |
| R02 Claude | 通过（离线/合成） | 原11项离线回归通过；实际窗口合成流式/思考/工具开始结束、允许/拒绝、导航保留消息、停止、新会话、设置、无Key明确拦截。最终捆绑CLI在空配置、网络和钥匙串被禁止时完成initialize，无query/提示词 |
| B01 发行 | 通过 | 两端App/DMG，捆绑原生CLI/Node执行权限、无宿主Node/claude PATH、真正发行窗口与独立diagnostics全新数据、设置重启/退出检查；正式包无测试控制窗口/驱动或可用合成Broker入口 |
| 用户真实Key/模型 | 未执行 | 助手不读取/输入真实凭据，不发模型请求或交易；按人工清单由用户操作 |
| HL API钱包未授权/过期 | 不适用M1 | 用户已确认移到M2；M1没有私钥或API钱包输入，只有主地址观察 |

证据摘要见 [m1-results.json](evidence/m1-results.json)。Rust默认测试的专用Keychain用例标ignored是因为必须由隔离脚本提供随机测试项；已通过isolation.mjs显式执行，不是漏测。

## 写入范围检查的准确结论

已检查应用数据路径、日志/缓存/工作区的显式重定向、Agent文件权限回归与实际全新诊断目录；DeepSeek真实官方workspace登记从开始即指向App数据目录。两个产品测试前后仅查看~/.claude目录元数据，未变；不读内容。运行数据与截图只来自本任务隔离测试，不删除或读取用户正式配置。

尝试在整个Electron GUI外再套“只允许指定目录写入”的系统profile时，Chromium自己的安全机制因嵌套初始化收到Operation not permitted，图形进程退出。**这项额外启动方式失败，未标记通过；未关闭Chromium安全机制。** 改用正常发行包完成其他验收，运行路径与局部文件权限验证通过，但不能等同内核级全GUI写入追踪。未获授权遍历Documents/桌面/其他App，未扩大访问。若要求这项也必须拿到完整证明，需要后续约定可用的系统审计方式后补验收；本报告不称“所有安全门全部通过”。

## 发现并修复

1. CCXT当前版本fetch2的api数组参数和OKX模拟盘头合并；关闭签名请求历史。
2. 外观受原Claude CSS污染；共享样式建立边界。Tauri返回字符串错误先过滤后显示，避免泛化成“操作未完成”。
3. 测试初始化重复删除目录引发保存失败，改为launcher阶段一次初始化；保存完成后才继续导航。
4. 单原子文件提交连接/资产缓存；断开落盘失败保留阻断记录；提现增权后Keychain删除失败仍持久化权限不符。
5. 有限指数退避、Retry-After、总校验超时准确提示，旧响应取消后不复活。
6. Broker先退出后仍回收原生子进程组，关闭管道立即报错；增加真实自有孤儿进程回归。
7. Mac WebDriver无法控制多Webview主窗，测试feature增加同UI控制窗口，并独立断言真实Harness子视图；发行版再做原生窗口检查，未改生产结构。

## 方案实施细化和遗留

网络校验30秒不包含用户在原生输入面板停留时间（120秒）；并发1更保守；OKX普通挂单固定最多100条、满页标不完整；固定前台30秒/后台120秒，无自定义刷新；重启回Agent，外观/连接保留。已在技术方案记录。

Harness外观仍在其原版设置独立管理，共享设置控制自有页面。多Webview备用为独立Harness窗口，预计切换1～2个开发日，主要焦点/导航/回归，不改连接层；本次实际嵌入通过未切换。

保留：未签名仅arm64、App仍大（此前原版约839MiB，需后续瘦身）、普通挂单覆盖边界、实盘严格权限可能拒绝未知字段、同UID恶意软件不在强保证范围、真实Key/模型未验收。M2没有代码。

## 截图和人工验收

[人工逐项清单](manual-acceptance-m1.md)。以下均无真实凭据；DeepSeek截图来自同UI测试控制窗，发行真实Harness另有原生观察。

| 页面 | DeepSeek浅色 | DeepSeek深色 | Claude浅色 | Claude深色 |
| --- | --- | --- | --- | --- |
| 交易所 | [图](screenshots/m1/deepseek-exchanges-light.png) | [图](screenshots/m1/deepseek-exchanges-dark.png) | [图](screenshots/m1/claude-exchanges-light.png) | [图](screenshots/m1/claude-exchanges-dark.png) |
| 连接向导 | [图](screenshots/m1/deepseek-wizard-light.png) | [图](screenshots/m1/deepseek-wizard-dark.png) | [图](screenshots/m1/claude-wizard-light.png) | [图](screenshots/m1/claude-wizard-dark.png) |
| 资产空状态 | [图](screenshots/m1/deepseek-assets-empty-light.png) | [图](screenshots/m1/deepseek-assets-empty-dark.png) | [图](screenshots/m1/claude-assets-empty-light.png) | [图](screenshots/m1/claude-assets-empty-dark.png) |
