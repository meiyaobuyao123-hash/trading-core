import D from 'decimal.js';
type Row=Record<string,any>;
type Tick={seed:Row;ctx?:Row;used:number;coin:string};
const host='wss://api.hyperliquid.xyz/ws';
// Only broker-resolved symbols and metadata enter subscriptions. Never use a
// wallet channel. The ordinary snapshot path owns precision and delist checks.
export class Feed {
 private rows=new Map<string,Tick>();
 private connection?:WebSocket;
 private retry=0;
 private errors=0;
 private last=0;
 constructor(private readonly open=(url:string)=>new WebSocket(url),private now=()=>Date.now()){}
 private update(method:'subscribe'|'unsubscribe',coin:string){
   const ws=this.connection;
   if(ws?.readyState===1)ws.send(JSON.stringify({method,subscription:{type:'activeAssetCtx',coin}}));
 }
 private connect(){
   if(this.connection||!this.rows.size||this.now()<this.retry)return;
   const ws=this.connection=this.open(host);
   this.last=this.now();
   ws.onopen=()=>{if(this.connection===ws)for(const v of this.rows.values())this.update('subscribe',v.coin)};
   ws.onclose=ws.onerror=()=>{if(this.connection===ws)this.stop(true)};
   ws.onmessage=ev=>{
    if(this.connection!==ws||typeof ev.data!=='string'||ev.data.length>16384)return;
    try{
      const {channel,data}=JSON.parse(ev.data);
      if(channel!=='activeAssetCtx'&&channel!=='activeSpotAssetCtx')return;
      const name=data.coin;
      for(const row of this.rows.values()){
        if(name!==row.coin)continue;
        const c=data.ctx;
        const read=(v:unknown)=>{
          if(typeof v!=='string'||!/^[-]?\d{1,18}(?:\.\d{1,30})?$/.test(v))throw Error();
          return new D(v);
        };
        const mark=read(c.markPx),prev=read(c.prevDayPx);
        if(!mark.gt(0)||!prev.gt(0))return;
        const extra=name.startsWith('@')?{}:{oi:read(c.openInterest).toFixed(),hourlyPct:read(c.funding).times(100).toFixed()};
        if(extra.oi?.startsWith('-'))return;
        this.last=this.now();this.errors=0;
        row.ctx={...row.seed,mark:c.markPx,change24hPct:mark.div(prev).minus(1).times(100).toFixed(),...extra,at:this.last};
      }
    }catch{/* An invalid frame never renews freshness. */}
   };
 }
 stop(backoff=false){
   const prev=this.connection;this.connection=undefined;
   for(const v of this.rows.values())v.ctx=undefined;
   if(backoff)this.retry=this.now()+Math.min(30000,1000*2**Math.min(5,this.errors++));
   try{prev?.close()}catch{}
 }
 housekeep(){
    const now=this.now();
    for(const [k,r] of this.rows)if(now-r.used>30000){
      this.update('unsubscribe',r.coin);this.rows.delete(k);
    }
    if(!this.rows.size){this.stop();return}
    if(this.connection&&now-this.last>15000)this.stop(true);
    this.connect();
 }
 listen(key:string,coin:string,snapshot:Row){
   if(snapshot.source!=='hyperliquid'||!/^(@\d{1,9}|[A-Za-z0-9._-]{1,24})$/.test(coin))return;
   const old=this.rows.get(key);
   if(!old&&this.rows.size>=90)return;
   if(old&&old.coin!==coin)this.update('unsubscribe',old.coin);
   this.rows.set(key,{seed:snapshot,used:this.now(),coin,ctx:old?.coin===coin?old.ctx:undefined});
   if(this.connection){if(old?.coin!==coin)this.update('subscribe',coin)}
   else this.connect();
 }
 cached(key:string){
   const row=this.rows.get(key),now=this.now();
   if(!row)return;
   row.used=now;
   if(row.ctx&&now>=row.ctx.at&&now-row.ctx.at<4000&&now-row.seed.at<60000)return row.ctx;
 }
}
