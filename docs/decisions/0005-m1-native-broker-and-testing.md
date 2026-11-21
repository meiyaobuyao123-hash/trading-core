# 0005：M1 原生凭据面板、只读 Broker 与桌面测试

日期：2026-11-20。

## 背景

两个产品使用不同桌面框架，共用只读业务；模型工具能运行命令，仅靠提示词不能保护交易所凭据。Mac WebDriver 无法枚举同窗口多 Webview。

## 决定

凭据从 macOS NSSecureTextField 经匿名管道进入只读 Broker，只有 Broker 调用 Security.framework；页面和 Agent 无秘密读取接口。服务名为各产品 bundle id 加 `.trading`，账号含交易所、环境和随机连接ID。CCXT只用于CEX签名读取，最后网络出口强制白名单；Hyperliquid只用公开info。Agent子进程额外拒绝钥匙串Mach服务、Keychains文件、私有任务端口和Apple Events。

Tauri固定2.12.7，多Webview仍用于发行版；若接口失败备用独立Harness窗口。仅测试feature编入WebDriver、额外同UI控制窗口与无秘密状态检查，发行版不包含。Electron仅测试构建允许合成Broker；发行编译删除此入口。自动化的秘密均为合成夹具，真实Key/模型请求由用户人工验收。

## 后果

不用浏览器输入交易所秘密，复杂度增加一个原生面板和Broker进程。未签名本机版可能遇到钥匙串授权提示，拒绝时安全失败。两个客户端独立存储；用户换环境重新连接。原版Harness不改，既有命令行部署不改。切到独立窗口预计1～2个开发日，主要修改导航/焦点/回归，不改连接层；当前未启用备用模式。
