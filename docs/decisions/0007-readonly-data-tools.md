# ADR 0007：只读数据源使用受限 Tool，不安装供应商 Skill

- 日期：2026-11-23
- 状态：**方案待用户确认；未实施**
- 范围：GMGN、HyperTracker 首批；AiCoin 仅预留；两个 Mac 产品通过薄适配器复用框架无关核心。
- 关联：[业务方案第12节](../business-spec.md#12-只读数据源工具层2026-11-23待用户确认后开发)、[技术方案第14节](../tech-spec.md#14-只读数据源工具层2026-11-23-设计未实施)、[ADR0006](0006-approved-agent-live-trading.md)。

## 背景

用户希望 Agent 能查询链上代币/资金动向、Hyperliquid 分群持仓和钱包画像，后续接入 AiCoin 的跨所指标；Key 只能存在本产品钥匙串和可信 Broker。两个产品共用供应商 Key，但不共享钥匙串项或读取彼此数据目录。HyperTracker 暂称 Surge，GMGN 是用户描述的100U个人资格，AiCoin未开通；套餐/账期未经后台核实。

官方 GMGN Skill/CLI 不只查询：还提供交易能力、文件凭据和可包含完整请求的调试路径，且429存在短等后自动重试行为，不能直接满足本任务。AiCoin创建/删除提醒甚至是GET接口，HTTP方法不足以证明只读。HyperTracker当前文档的segments路径和不同统计口径，也需要显式契约而非让模型自由组合请求。

## 决定（实施建议，等待确认）

1. 在 `packages/core/src/data/` 设计独立 provider，认证、限流、短缓存、错误和归一化共用；不依赖 Agent 框架。总15个精选Tool，GMGN5+HyperTracker4首启，AiCoin6仅定义契约/禁用，不广告给Agent。每个工具绑定固定origin/路径、输入schema、输出字段/行数/字节上限；详情以技术14.4为准，不做接口逐个照搬。
2. 用**Tool而非Skill**：模型只见可调用的参数/结果，不拿供应商安装说明、shell运行环境或Key。Broker只提供 `data.query` 白名单，没有通用HTTP/签名/秘密getter；协议与网络出口再次验证。Skill是供模型解释和执行的指引，不能代替服务端权限边界；供应商CLI内置凭据/交易/重试行为会扩大攻击面。
3. 原生输入→每产品独立 `<bundle>.data-providers` Keychain；Agent、MCP插件、Rust/Electron宿主和renderer只获得安全DTO。仅受信录入helper在输入时短暂接触秘密，查询时Broker取Key，不进环境变量、文件、日志、提示词。GMGN只收API Key，不收API认证私钥或钱包私钥。
4. Claude 用主进程进程内MCP工具调用Broker；Harness **0.2.2-rc.1** 已有官方 `defineTool`/`ToolsService.register` 及MCP client接口。首选产品Cordis插件+匿名查询管道，经官方profile patch挂载，既不改Harness包源码也不改旧 `.dsh`。stdio MCP relay为兼容备用，失败先汇报，不关闭安全规则。
5. 严格只读：GMGN swap/条件单/发币/签名钱包接口、AiCoin addSignalAlert/delSignalAlert等不入allowlist；工具不能触发订单。采集器未来复用同一provider和额度服务，本次只有接口，份额0，不实现采集。
6. 共用Key拟按Claude40%/DeepSeek40%/预留20%分配，计费按实际出站而非工具次数。无密钥TMPDIR协调器同步速率/冷却，月份额各产品持久化，丢失/冲突时暂停。GMGN429读X-RateLimit-Reset、停止同组出站，不自动重试；不沿用CLI的重试。GMGN月额度未知，30,000次/月仅为待批准的本地预算建议。HyperTracker Surge暂按100请求/分钟、150,000 API tokens/月规划，实际权益/倍率/账期仍待核实；AiCoin预算0。

## 与既有批准的关系

ADR0006用户已批准的币安Agent实盘交易Key是独立 `.agent-trading` service/环境路径，不因本决定撤回；它也**不授予数据源Key进入Agent环境的权限**。原M1只读交易所连接、`.trading` service、Broker方法和网络白名单继续保持。不能借数据源Tool新增任意签名/交易代理，也不能因另一条路径允许Skill就原样加载GMGN Skill。

## 替代方案及取舍

- 直接装官方Skill/CLI：操作快，但无法保证Key不进Agent、只读子集、统一跨App预算或无429重试，拒绝。
- 每App各写provider：重复认证/归一化/限流bug，后续采集再重复；拒绝，保留薄适配器。
- 供应商远程MCP/通用URL工具：秘密/出站边界难以收紧，拒绝。
- Harness官方MCP relay：可行，但新增进程、协议与生命周期；作为Cordis不兼容时的备选，切换要更新方案和回归。
- 只有各App静态限流：无法让一端429即时阻止另一端继续请求，拒绝单独使用；增加无秘密本机协调的复杂度。

## 后果和剩余风险

优点：确定的只读能力、集中配额/脱敏/缓存/字段规范、模型上下文可控；同一普通库将来可服务采集器，框架升级只改适配器。

代价与风险：要维护供应商变化、两端IPC/原生安全输入、跨进程预算和契约样本；尚未做实际兼容性测试。单机协调不能约束第三台设备/其他脚本，同用户恶意程序可篡改非秘密预算文件，Keychain也不是对管理员的绝对隔离。供应商数据可延迟、不完整或带恶意文本；结果交给模型仍含用户查询的钱包信息，不能保证模型分析安全或盈利。GMGN资格/额度、HT计费单位/实际Surge权益与账期、AiCoin单位/接口权益和完整错误码仍须确认，不能以猜测填平。

HyperTracker按要求标注“Powered by HyperTracker”；共享Key、数据输入外部模型、再分发/商用条款须在发行前确认，个人使用不自动覆盖商业许可。短期缓存不是历史数据库，不对齐统计口径的数据不能横向硬算。采集、AiCoin正式启用和任何写接口另行授权。

## 验收与停止点

本次只检查文档的15工具/接口映射/预算算术/范围一致性，提交共享和总仓库文档，等待确认。后续只用合成数据及用户本机录制后自动去敏的结构样本；原始地址、金额、Key和响应不落盘、不交开发助手。全部未来测试见技术14.10，不用本轮调研宣称连接、限流、UI或Harness集成已通过。
