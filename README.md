# Trading Core

两个独立 Mac 客户端共用的连接、权限校验、资产模型和界面方案。仅服务 DeepSeek Trading Agent 与 Claude Trading Agent，不提供独立网页产品。

**检查点1已确认。当前分支是未验收的 M1 开发草稿，因币安测试网返回地区限制451暂停；两个客户端尚未接入，不用于真实凭据。** 里程碑1全部只读，里程碑2的执行仅作设计。

## 阅读顺序

1. [协作与安全规则](AGENTS.md)
2. [业务方案](docs/business-spec.md)：用户流程、权限、资产展示、错误提示。
3. [技术方案](docs/tech-spec.md)：架构、接口、隔离、接入和测试门槛。
4. [调研记录](docs/research.md)：2026-11-20 的官方来源与限制。
5. [界面设计规范](packages/ui/DESIGN.md)
6. [路线图](docs/roadmap.md)、[决策记录](docs/decisions/)

## 规划结构

```text
trading-core/
├── AGENTS.md
├── README.md
├── docs/
│   ├── business-spec.md
│   ├── tech-spec.md
│   ├── research.md
│   ├── roadmap.md
│   └── decisions/
└── packages/
    ├── core/            # TypeScript连接/权限/模型草稿，未验收
    └── ui/
        ├── DESIGN.md   # 设计规范
        └── src/        # React页面草稿，尚未接入产品
```

已建立pnpm workspace和固定依赖，但不表示功能已通过验收；尚未发布版本标签或供产品引用。产品最终通过完整Git提交引用，详见技术方案第2节。

## 相关私有仓库

- [整体方案](https://github.com/meiyaobuyao123-hash/trading-agent)
- [DeepSeek Mac 客户端](https://github.com/meiyaobuyao123-hash/trading-agent-deepseek)
- [Claude Mac 客户端](https://github.com/meiyaobuyao123-hash/trading-agent-claude)
- [本共享仓库](https://github.com/meiyaobuyao123-hash/trading-core)

本地目录各自独立管理 Git，不使用指向旁边产品目录的运行时依赖。main 保留确认后的方案；codex/m1-readonly-implementation 保存开发草稿。

## 开发草稿状态

共享类型检查和 JS/Swift 编译通过；完整测试、覆盖率、两端接入和 App/DMG 未完成，详见[暂停测试报告](docs/test-report-m1.md)。

依赖安装：`pnpm install --store-dir .build/pnpm-store --cache-dir .build/pnpm-cache --ignore-scripts`；检查与编译：`pnpm run typecheck`、`pnpm run build`。测试用例尚未完成，不能把编译成功当验收通过。
