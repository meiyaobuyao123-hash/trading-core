# Trading Core

## MoneyAgent 0.4.0 的只读数据源

`packages/core/src/data` 负责同花顺。入口为 `integrations/data-broker.ts`，通过独立管道提供 8 个工具。宿主控制和工具查询分离，详见[决策 0011](docs/decisions/0011-hithink-read-only.md)。请勿直接运行生产助手。

离线开发检查按顺序执行 `node scripts/build.mjs`、`node node_modules/vitest/vitest.mjs run --no-file-parallelism --coverage`、`python3 -B scripts/test-ths-import.py`、`python3 -B scripts/test-ths-pipes.py` 和 `python3 -B scripts/test-public-pipes.py`。导入探针另编测试程序，只使用临时合成文件。

## MoneyAgent 0.3.0

公开行情使用[独立 Broker](docs/decisions/0009-public-market.md)。默认 Hyperliquid 主市场永续，按指定来源支持币安现货与 USDT 永续，不需要连接账户。运行 `node scripts/build.mjs` 后再运行核心测试、`python3 -B scripts/test-public-pipes.py`、`node scripts/test-shell.mjs`。最后一项使用本机 Chrome、独立上下文和模拟接口。公开契约测试需要另外授权联网，与离线测试分开。

DeepSeek Trading Agent 与 Claude Trading Agent 共用的Mac只读连接、权限检查、资产模型、React页面和原生凭据服务。M1已实现，真实测试网Key与模型会话由用户验收；M2只有方案，代码没有交易执行入口。

## 能力与边界

- 币安现货/U本位、OKX交易账户、Hyperliquid永续观察；不含币本位、期权、杠杆账户。
- 导航、连接向导、权限复核、环境隔离、余额/持仓/普通挂单、原币分组和同所公开价格的USDT估算。缺价排除并列出。
- 手动创建凭据，原生NSSecureTextField输入，匿名管道到Broker，秘密仅保存macOS钥匙串。两个产品独立服务名，换环境必须重填重验。没有秘密getter或通用网络/签名IPC给Agent或网页。
- 币安测试环境允许保存并固定警告；实盘未知或写/提现权限拒绝。HL仅公开主地址，不收私钥。

## 目录

```text
packages/core/src/  框架无关连接、权限、状态、解析、估值、只读网络白名单与存储
packages/core/test/ 合成夹具、单元/适配器/存储/原生管道测试
packages/ui/src/    React导航、连接向导、资产、外观与集中设计变量
packages/ui/DESIGN.md 设计规范
integrations/      匿名管道Broker和宿主客户端
native/            Swift安全输入/Keychain helper
scripts/           构建、公开契约、安全和两产品桌面回归
 docs/             业务/技术方案、调研、验收、路线图和决定
```

## 开发与分发

需要Apple芯片Mac、Xcode命令行工具、Node24+、pnpm11.25.0，以及对私有GitHub仓库的权限。依赖版本均锁定。

```sh
pnpm install --store-dir .build/pnpm-store --cache-dir .build/pnpm-cache --ignore-scripts
pnpm run typecheck
pnpm run test:coverage
pnpm run build
pnpm run test:contracts
pnpm run test:security
```

产品依赖使用 `git+https://github.com/meiyaobuyao123-hash/trading-core.git#<完整提交>`，更新时改版本引用并重建锁文件、构建和回归两个App。Git prepare生成JS、声明文件和Swift helper；首次打开App不下载依赖。生产运行不依赖旁边文件夹。

原生自动化需要先在两产品构建测试版，具体见技术方案和脚本；使用单独的`m1-validation`数据，不能接真实Key。`node scripts/prepare-ui-tests.mjs`准备合成原生输入，`M1_TEST_OUT=.build/m1-forge node scripts/ui-electron.mjs`和`node node_modules/@wdio/cli/bin/wdio.js run scripts/wdio.conf.mjs`分别测试两端。`node scripts/keychain-roundtrip.mjs`与`node scripts/isolation.mjs`只创建随机临时测试项，检查后删除；不访问用户已有项。发行包另做无测试驱动检查。

## 文档与验收

2026-11-23新增只读数据源工具层**设计，等待确认后开发**：GMGN/HyperTracker共9个首启Tool，AiCoin6个仅预留；见[业务第12节](docs/business-spec.md#12-只读数据源工具层2026-11-23待用户确认后开发)、[技术第14节](docs/tech-spec.md#14-只读数据源工具层2026-11-23-设计未实施)及[ADR0007](docs/decisions/0007-readonly-data-tools.md)。两个App共用Key但独立Keychain/Broker，拟40/40/20预算并协调429冷却；不把Key交给Agent，不使用交易Skill。这些工具尚未实现，以下M1测试不能作为新工具验收。

先读[规则](AGENTS.md)→[业务方案](docs/business-spec.md)→[技术方案](docs/tech-spec.md)→[设计规范](packages/ui/DESIGN.md)。官方来源见[调研](docs/research.md)。准确结果见[M1测试报告](docs/test-report-m1.md)、[人工清单](docs/manual-acceptance-m1.md)和[12张实际窗口截图](docs/screenshots/m1/README.md)。

当前限制：未签名/未公证、仅Apple芯片；OKX普通挂单最多100条并显式提示；估算不是可提现金额；重启回Agent，外观和连接保留；交易权限/私钥/风控执行只在M2方案中。用户拒绝钥匙串授权时安全失败；不承诺防御本机管理员或全部同用户恶意软件。

四仓均私有：[整体方案](https://github.com/meiyaobuyao123-hash/trading-agent)、[DeepSeek](https://github.com/meiyaobuyao123-hash/trading-agent-deepseek)、[Claude](https://github.com/meiyaobuyao123-hash/trading-agent-claude)、[共享层](https://github.com/meiyaobuyao123-hash/trading-core)。

Claude独立测试App通过产品仓库的 `npm run test:package` 输出到 `.build/m1-forge/`；不覆盖发行包。DeepSeek测试构建需 `node scripts/frontend.mjs --m1-test`，Tauri附加 `--debug --features m1-test --config src-tauri/tauri.test.conf.json`，发行构建不加这些选项。Mac图形测试串行执行，避免窗口焦点相互影响。
