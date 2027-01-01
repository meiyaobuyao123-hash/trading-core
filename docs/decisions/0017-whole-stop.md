# 0017 整仓保护与本机模拟网关

2027-01-01，适用 0.15.5 模拟交易。睡眠期间挂单成交会使固定数量的保护不足。仅当平台支持整仓委托时开放对应梯单，实盘保持关闭。

* [币安合约](https://developers.binance.com/docs/derivatives/usds-margined-futures/trade/rest-api/New-Algo-Order) 使用 STOP_MARKET、closePosition=true，不同时指定数量或 reduceOnly。按净仓决定增减，双向中性网格需两侧保护。
* [OKX](https://www.okx.com/docs-v5/en/#order-book-trading-algo-trading-post-place-algo-order) 使用 conditional、net、reduceOnly、closeFraction=1、slOrdPx=-1，不填 sz。同仓整仓止损数量有限，不能证明双向安全时不开中性网格。
* [Hyperliquid 接口](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/exchange-endpoint) 使用 positionTpsl 和动态数量，核对 isPositionTpsl。[仓位止损说明](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/take-profit-and-stop-loss-orders-tp-sl)；零数量编码同时参考 [CCXT 实现](https://github.com/ccxt/ccxt/blob/master/python/ccxt/hyperliquid.py)。
* [富途 OpenD](https://openapi.futunn.com/futu-api-doc/ftapi/init.html) 此次仅验证 127.0.0.1、不加密、模拟账户。未连接用户的 OpenD。

测试使用自建模拟服务，没有向外部交易系统发送订单。成交、止损、滑点、跳空和剩余挂单的实际平台行为仍须另行核实。模拟通过不表示可启用实盘。
