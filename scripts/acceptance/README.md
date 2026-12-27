# 0.9.1 验收工具

在共享仓库根目录使用项目锁定的 Node 24，构建和测试均不加载用户的模型配置。运行输出只进 .build。禁止将含运行数据的目录加入版本控制。

## 固定行情和历史回放

testdata/hl-20261227/index.json 记录每份 gzip 文件的 SHA-256、请求窗口、总数和保守的收盘数。每组最后一根都排除。采集脚本只访问 Hyperliquid 公共 info，网络中断按组续采，遇 403/451 停止。不要重新采集来替代失败断言。

```sh
mkdir -p .build
node --test scripts/acceptance/check.mjs
node_modules/.bin/esbuild scripts/acceptance/history.mjs --bundle --platform=node --format=esm --outfile=.build/history.mjs
for t in alert single limit twap recurring dca grid rule trailing
do
  for m in perp spot
  do
    node .build/history.mjs "$t" "$m" 1000 || exit 1
  done
done
```

每个组合单独固定种子，按样本交替选取连续 500 根收盘线，极值用例在包含该根线的合法窗口内随机选起点。故障六列依次为断网、超时、重复、乱序、崩溃和睡眠。崩溃只在 .build 下独立快照的子进程发生，未提交写入被回滚，重新载入已提交状态后继续。睡眠跨线是独立的合成挂单快照测试，不声称从 K 线还原了真实逐笔成交顺序。历史深度和资金费率为合成，策略触发使用归档的真实 OHLC 数据。

## 独立重算和长测

```sh
node_modules/.bin/esbuild scripts/acceptance/soak.mjs --bundle --platform=node --format=esm --outfile=.build/soak.mjs
node .build/soak.mjs
```

记下第一行随机目录名。脚本使用临时策略数据库和公开盘口、标记价、资金费，按墙钟连续运行至少 24 小时。没有账户、模型、保活或主动睡眠动作。每笔先取得实际原始数量、方向、成交价和流动性类别，独立程序从 10,000 USDC 重建。余额和总盈亏按接口保留六位小数，均价向下取十六位有效数字，手续费、持仓及资金费直接比较十进制值。结算费缺口不能用旧行情弥补。观察端不传入原引擎算出的余额、净数量或手续费。

```sh
node scripts/acceptance/report.mjs "$run"
node scripts/acceptance/ledger.mjs < ".build/$run/tape.jsonl"
```

run 是本轮打印的目录名。report 在时间未满、账本不一致、四项中断或末次行情失联时非零退出。采样间距大于 30 秒仅视为疑似睡眠或阻塞，需有其他证据才能认定原因。

## 页面和对话

node scripts/acceptance/ui.mjs 使用阻断外部请求的隔离浏览器。需同时检出总体方案仓库以读取原稿，仅在测试时使用。拼图左为原图，右为当前组件。宽度与高度使用 CSS 像素，不为对齐而拉伸原图。

对话执行入口 scripts/dialogues.mjs 的 plan(round) 仅计算预算。run 一次只能提交一遍。驱动必须隔离、仅模拟，fresh 和 freshExtra 分别开启主、补充会话，requestCount 是底层传输尝试的单调计数，包含重试和工具返回后的模型请求。由宿主展示本遍报告并保存回执，收到新一遍明确同意后才可继续。禁止从本目录直接调用模型。

## 0.10.0 回归

- `node scripts/acceptance/legacy.mjs` 用本地 Git 中 0.9.0 对应的源码启动合成策略与提醒，写入草稿和判断，再用本分支打开同一份测试库并继续操作。只执行 SQLite 模拟盘。
- `node scripts/acceptance/live.mjs` 仅在本轮未触发数据源停用时运行一次。HTTP 403、451 会写入本地停止标记，后续不再向该来源发送请求。只测试公开接口。
- `node scripts/acceptance/ui.mjs` 使用与客户端共用的场景，设置网页版桥接，生成 56 张拼图。涉及原生凭据输入的步骤只验证交接行为。
- 测试 App 在单独的调试目录构建。开启 DSH_UI_REVIEW=1 的 M1 隔离验收用 WDIO 读取实际 WKWebView 尺寸，并保存 62 张页面截图。安全扫描通过后才能导出。用 `node scripts/acceptance/ui.mjs native ui-review-run-<本次编号>` 与同一套设计稿拼合。测试页面只接合成桥，不参与发行构建。
