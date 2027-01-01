// V4.2: only the reviewed build may offer enrollment. No runtime override or automatic opt-in.
export const LIVE_REVIEWED=true
export const venues=['hyperliquid','binance','okx','futu','fund'] as const
export type Platform=typeof venues[number]
export type Environment='live'|'demo'
export type Market='spot'|'perp'|'US'|'HK'|'fund'
export const defaults={crypto:[50,200,20,1,3],US:[300,1000,50,1,3],HK:[10000,30000,1000,1,3],fund:[1000,5000,0,1,0]} as const
export const ceilings={crypto:[500,2000,200,3,10],US:[1000,5000,250,1,10],HK:[20000,60000,5000,1,10],fund:[5000,20000,0,1,0]} as const
export type Group=keyof typeof defaults
