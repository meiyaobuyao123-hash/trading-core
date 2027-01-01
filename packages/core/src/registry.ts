export const groups=['ths','futu','ht','account'] as const
export type Group=typeof groups[number]
export const toolsFor:Record<Group,string[]>={
 ths:['cn_quote','cn_search','cn_candles','cn_limit_up','cn_dragon_tiger','cn_fundamentals','cn_news','cn_screen'],
 futu:['sec_quote','sec_market','sec_search','sec_candles'], ht:['ht_coin_positions','ht_cohort_history','ht_cohort_now','ht_wallet'], account:['account_overview']
}
export type SourceId='hyperliquid'|'binance'|'okx'|'ths'|'futu'|'ht'|'fund'
type Registration={name:string,mode:string,fields:string[],guide?:string,checks:string[],ability:string,group:Group,examples:[string,string,string],sale:boolean,publicMarket?:boolean}
export const sources:Record<SourceId,Registration>={
 hyperliquid:{name:'Hyperliquid',mode:'填写地址',fields:['主钱包公开地址'],checks:['地址格式','余额'],ability:'永续和现货资产',group:'account',examples:['我的永续持仓有哪些？','可用余额有多少？','列出当前挂单'],sale:true,publicMarket:true},
 binance:{name:'币安',mode:'填写 Key',fields:['API Key','Secret'],guide:'https://www.binance.com/en/my/settings/api-management',checks:['只读权限','禁止提现','余额'],ability:'现货和 U 本位合约',group:'account',examples:['现货里有什么？','查看币安余额','查看合约持仓'],sale:false,publicMarket:true},
 okx:{name:'OKX',mode:'填写 Key',fields:['API Key','Secret','口令'],guide:'https://www.okx.com/account/my-api',checks:['只读权限','禁止提现','余额'],ability:'交易账户余额和持仓',group:'account',examples:['我的 OKX 资产有哪些？','有哪些仓位？','列出挂单'],sale:false,publicMarket:true},
 ths:{name:'同花顺',mode:'填写 Key',fields:['API Key'],guide:'https://fuyao.aicubes.cn/admin/',checks:['读取代码表','读取 A 股行情'],ability:'A 股、指数、选股和新闻',group:'ths',examples:['茅台现在多少钱？','今天哪些股票涨停？','沪深 300 最近表现如何？'],sale:true},
 futu:{name:'富途',mode:'打开 OpenD',fields:[],guide:'https://openapi.futunn.com/futu-api-doc/quick/opend-base.html',checks:['本机 OpenD','已登录','行情权限'],ability:'港股、美股行情和持仓',group:'futu',examples:['苹果股价是多少？','腾讯今天涨了多少？','英伟达最近五日的走势如何？'],sale:true},
 ht:{name:'HyperTracker',mode:'填写 Key',fields:['API Key'],guide:'https://app.coinmarketman.com/hypertracker/api-dashboard',checks:['分群目录','分群持仓'],ability:'大户多空和持仓变化',group:'ht',examples:['大户更看多还是看空？','ETH 多空持仓如何？','过去一周大户多空比怎么变了？'],sale:true},
 fund:{name:'同花顺基金',mode:'扫码连接',fields:[],checks:['扫码授权','读取持仓'],ability:'场外基金持仓与净值',group:'account',examples:['我持有哪些基金？','查看基金净值','昨日基金盈亏多少？'],sale:true}
}
export const namesFor:Record<Group,string>={ths:'同花顺',ht:'HyperTracker',futu:'富途',account:'账户'}
export const platformIds=/* @__PURE__ */ Object.keys(sources) as SourceId[]
export const baseTools=["draft_plan","plan_status","trade_status","trade_orders","draft_fund_subscribe","draft_fund_redeem","ask_user_question", "draft_alert", "draft_dca", "draft_discard", "draft_grid", "draft_order", "draft_recurring", "draft_rule", "draft_update", "journal_add", "journal_close", "journal_list", "market_candles", "market_funding_history", "market_options", "market_orderbook", "market_overview", "market_positioning", "market_rank", "market_search", "market_session", "strategy_change", "strategy_pause", "strategy_status", "strategy_stop", "web_fetch", "web_search", "data_sources"]

