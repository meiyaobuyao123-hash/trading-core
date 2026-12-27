import {Ledger} from './ledger.mjs';
import D from 'decimal.js';
import assert from 'node:assert/strict';

export class Audit{
 constructor(write=()=>{}){this.ledger=new Ledger();this.write=write;this.queue=[];this.checks=0}
 quote(f,q){
  const event={coin:f.symbol,market:f.market,type:'quote',mark:q.mark,at:q.at,hourlyPct:q.hourlyPct};
  this.write(event);this.ledger.apply(event)
 }
 install(paper){
  // Observe the executed fill BEFORE the next level can be filled. Compare only after commit.
  const original=paper.events,audit=this;
  paper.events=function(d,reason,fill,stamp){
   original.call(this,d,reason,fill,stamp);
   const {id}=this.book.db.prepare('SELECT id FROM fills ORDER BY rowid DESC LIMIT 1').get();
   const f=d.fields;
   const maker=/^(网格第|补仓第)/.test(reason)||(f.orderType==='limit'&&reason.startsWith('第 '));
   const raw={id,type:'fill',coin:f.symbol,market:f.market,side:fill.side,price:fill.price,gross:fill.gross,at:stamp,maker};
   const expected=summary(this.rows().map(r=>r.id===d.id?d:r));
   audit.queue.push({raw,expected:{...expected,qty:fill.qty,delta:fill.realized,fee:fill.fee},delta:fill.realized});
  }
 }
 check(paper,frames){
  const rows=paper.rows();
  for(const d of rows){
   const t=frames.get(d.fields.symbol),p=d.paper;
   if(!t||p.last!==t.at)continue;
   this.quote(d.fields,t);
   for(const {raw,expected,delta} of this.queue.filter(v=>v.raw.coin===d.fields.symbol)){
    this.write(raw);
    const real=this.ledger.apply(raw);
    assert.deepEqual(real,expected);
    assert.equal(real.delta,delta);
   }
   assert.ok(new D(p.qty).abs().mul(p.avg).lte(new D(p.cap).times(p.leverage)),'cap');
   assert.equal(new D(p.floating).plus(p.funding).plus(p.realized).minus(p.fees).toFixed(6),new D(p.net).toFixed(6));
  }
  this.queue=[];
  const totals=this.ledger.totals(),balance=paper.balance();
  assert.deepEqual(totals,summary(rows));
  assert.equal(totals.cash,balance.cash);
  assert.equal(totals.floating,balance.floating);
  assert.equal(this.ledger.n,Number(paper.book.db.prepare('SELECT count(*) AS n FROM fills').get().n));
  this.checks++;return totals
 }
}
function summary(rows){
 const positions={};
 let cash=new D(10000),floating=new D(0),fees=new D(0),funding=new D(0),realized=new D(0);
 for(const {paper:p,fields:f} of rows){
  const k=f.market+'/'+f.symbol;
  if(!positions[k]||new D(p.qty).abs().gt(0))positions[k]=[p.qty,p.avg];
  fees=fees.plus(p.fees);funding=funding.plus(p.funding);realized=realized.plus(p.realized);
  cash=cash.plus(new D(p.realized).plus(p.funding).minus(p.fees));
  floating=floating.plus(new D(p.mark).minus(p.avg).mul(p.qty));
 }
 return {positions,cash:cash.toFixed(6),floating:floating.toFixed(6),fees:fees.toString(),funding:funding.toString(),realized:realized.toString(),net:realized.add(funding).sub(fees).add(floating).toFixed(6)}
}
