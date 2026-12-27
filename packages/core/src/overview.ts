import type {View} from './types.js';
export const sections=['all','balances','positions','orders'];
type Row=Record<string,any>;
export function sharing(value:unknown){
 const v=value as Row;
 const enabled=v?.enabled===true;
 return {enabled,securities:enabled&&v?.securities===true};
}
// Positive projection only. Account aliases, IDs, addresses, free-text warnings and
// order references are never copied, even when downstream schemas gain new fields.
const number=(v:any)=>typeof v==='string'&&/^-?\d{1,18}(?:\.\d{1,32})?$/.test(v)||typeof v==='number'&&Number.isFinite(v)?v:undefined;
const name=(v:any)=>typeof v==='string'&&/^[\p{L}\p{N} ._\/:@-]{1,50}$/u.test(v)&&!/(?:0x[a-f0-9]{8}|\d{12}|[a-z0-9]{26}|(?:sk|key)-)/i.test(v)?v:'未识别';
function projection(r:Row,labels:string[],values:string[]){
 const result:Row={};
 for(const k of labels)if(r[k]!=null)result[k]=name(r[k]);
 for(const k of values)if(r[k]!=null)result[k]=number(r[k]);
 return result;
}
export function overview(config:unknown,section:string,view:View,assets?:Row){
 const {enabled,securities}=sharing(config);
 if(!enabled)return {state:'没有打开'};
 if(!sections.includes(section))throw Error('请按余额、持仓或挂单查询');
 const want=(s:string)=>s===section||section==='all';
 const result:Row={source:'MoneyAgent 只读账户快照',asOf:new Date().toISOString(),section,
  notice:'没有读取条件单，可能有未显示的止损单。不同币种不相加。快照时间见各行。',accounts:[],omitted:0};
 const put=(dest:any[],record:Row)=>{
   dest.push(record);
   if(Buffer.byteLength(JSON.stringify(result))>14500){dest.pop();result.omitted++}
 };
 for(const c of view.connections){
   const s=view.snapshots.find(v=>v.connectionId===c.id);
   const r:Row={venue:name(c.venue),environment:name(c.environment),kind:name(c.kind),state:name(c.state),
     incomplete:!s||s.partial||c.state!=='connected',
     fetchedAt:s?new Date(s.fetchedAt).toISOString():null,stale:!s||Date.now()-s.fetchedAt>120000||c.state!=='connected'};
   for(const key of sections.slice(1))if(want(key))r[key]=[];
   put(result.accounts,r);
   if(!s||result.accounts.at(-1)!==r)continue;
   if(want('balances'))for(const b of s.balances)put(r.balances,projection(b,['asset'],['net','total','free','used','debt']));
   if(want('positions'))for(const p of s.positions)put(r.positions,projection(p,['market','side','marginMode'],['quantity','entryPrice','markPrice','unrealizedPnl','leverage','liquidationPrice']));
   if(want('orders'))for(const o of s.orders)put(r.orders,projection(o,['market','side','type','status'],['price','quantity','remaining']));
 }
 if(securities&&want('positions')){
   result.securities={positions:[],funds:[],opendAt:assets?.opend?.at??null,fundAt:assets?.fund?.at??null,
     incomplete:assets?.opend?.state!=='已连接'||assets?.fund?.state!=='已连接'||!!assets?.fund?.stale};
   const item=(p:Row)=>projection(p,['name'],['qty','cost','pnl']);
   for(const account of assets?.opend?.items??[])if(account.env==='live')for(const p of account.positions)put(result.securities.positions,item(p));
   for(const f of assets?.fund?.items??[])put(result.securities.funds,item(f));
 }
 if(result.omitted)result.warning='数据不完整，受单次返回长度限制，请分项查询或打开资产页核对';
 return result;
}
