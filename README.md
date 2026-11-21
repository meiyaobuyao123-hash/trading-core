# Trading Core

两个独立 Mac 客户端共用的连接、权限校验、资产模型和界面方案。仅服务 DeepSeek Trading Agent 与 Claude Trading Agent，不提供独立网页产品。

**检查点1已确认；先提交本轮方案修订，再开发M1。此提交仍只有文档，没有实现或交易所凭据。** 本次拟开发的里程碑 1 全部只读。里程碑 2 的交易执行仅作设计，不在本次实现。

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
    ├── core/            # 待批准后创建：TypeScript 连接、权限、统一模型
    └── ui/
        └── DESIGN.md   # 当前只有设计规范；React 页面待开发
```

未来采用 pnpm workspace；这张树不表示 workspace、包清单或功能已经实现。批准后固定依赖、构建并打标签，两个产品通过完整 Git 提交引用同一版本，详见技术方案第 2 节。

## 相关私有仓库

- [整体方案](https://github.com/meiyaobuyao123-hash/trading-agent)
- [DeepSeek Mac 客户端](https://github.com/meiyaobuyao123-hash/trading-agent-deepseek)
- [Claude Mac 客户端](https://github.com/meiyaobuyao123-hash/trading-agent-claude)
- [本共享仓库](https://github.com/meiyaobuyao123-hash/trading-core)

本地目录各自独立管理 Git，不使用指向旁边产品目录的运行时依赖。当前没有可运行或可构建的共享包；开发命令在获准开发后补充。
