import React,{useState,useRef,useEffect} from 'react'
import type {TradeClient} from './trade.js'
type Draft={ref:string;kind:'subscribe'|'redeem';amount:string;code:string}
export function FundDesk({client,close,draft}:{client:TradeClient;close:()=>void;draft?:Draft}){
 const modal=useRef<HTMLDialogElement>(null),guard=useRef(false)
 const [busy,lock]=useState(false),[err,fail]=useState(''),[page,show]=useState<any>(),[card,review]=useState<any>()
 const [single,one]=useState('1000'),[total,all]=useState('5000')
 async function doIt(x:any){
  if(guard.current)return
  guard.current=true;lock(true);fail('')
  try{
   const r=await client('fund',x)
   review(r.card)
   if(!r.card){show(r);if(r.caps){one(r.caps.single);all(r.caps.total)}}
  }catch(e){review(undefined);fail(String(e))}
  finally{guard.current=false;lock(false)}
 }
 useEffect(()=>{const m=modal.current!;m.showModal();void doIt({step:'state'});return ()=>m.close()},[])
 const verb=(k:string)=>k==='redeem'?'赎回':k==='revoke'?'撤销委托':'申购'
 const buy=card?.kind==='subscribe'
 return <dialog ref={modal} className="c7 cf dg decision33" aria-label="同花顺基金" style={{height:'auto',maxHeight:'85vh',overflow:'auto'}} onCancel={e=>{e.preventDefault();if(!busy)close()}}>
 <div className="cfh"><h3>同花顺基金 · {card?verb(card.kind):'实盘'}</h3></div>
 <main className="cfb">
 <p className="nt w">基金没有模拟环境。确认后会使用真实资金。未连接请先到连接页扫码，勾选申购、赎回和撤单权限。</p>
 {err&&<p className="nt w" role="alert">{err}</p>}
 {card?<><h3>{card.name} {card.code} · {card.amount} {buy?'元':card.kind==='redeem'?'份':''}</h3>
 {card.kind!=='revoke'&&<>
 <p>费率　{card.fee}</p>
 {buy?<p>起购 {card.minimum} 元　风险 R{card.risk}　你的测评 C{card.rating}</p>:<p>可赎回 {card.available} 份</p>}
 <p>{buy?'预计确认日':'预计到账日'}　{card.expected}</p>
 {card.agreements.map((a:any)=><p key={a.agreementUrl}><a href={a.agreementUrl} target="_blank" rel="noopener noreferrer">{a.title}</a></p>)}</>}
 <button className="b7 p" disabled={busy} onClick={()=>void doIt({step:'confirm',nonce:card.nonce})}>{buy?'同意协议并申购':card.kind==='revoke'?'确认撤销委托':(card.agreements.length?'同意协议并赎回':'确认赎回')}</button>
 </>:page&&<>
 <p>{page.caps?'已开通 · 单笔 '+page.caps.single+' 元 · 累计 '+page.caps.total+' 元':'未开通'}</p>
 {!draft&&<><label>单笔上限（元）<input disabled={busy} value={single} onChange={e=>one(e.target.value)}/></label>
 <label>累计申购上限（元）<input disabled={busy} value={total} onChange={e=>all(e.target.value)}/></label>
 <p>已确认、待确认和结果不明的申购均占用额度，赎回后不自动返还。</p>
 <button className="b7 p" disabled={busy} onClick={()=>void doIt({step:'enable',single,total})}>{page.caps?'核对权限并保存':'核对权限并开通'}</button>
 {page.caps&&<button className="b7" disabled={busy} onClick={()=>void doIt({step:'disable'})}>停用基金交易</button>}</>}
 {draft&&(page.caps?!page.items.some((i:any)=>i.ref===draft.ref)&&<button className="b7 p" disabled={busy} onClick={()=>void doIt({step:'preview',...draft})}>核对 {draft.code} 的{verb(draft.kind)}资料</button>:<p>请先打开设置里的交易，开通同花顺基金。</p>)}
 {page.items.map((r:any)=><p key={r.ref}>{r.code} · {verb(r.kind)} {r.amount} · {r.status} {r.shares&&'确认份额 '+r.shares} {r.nav&&'净值 '+r.nav}
 {page.caps&&r.revocable&&<button className="b7 o" disabled={busy} onClick={()=>void doIt({step:'preview',kind:'revoke',code:r.code,amount:r.amount,ref:r.ref})}>撤销委托</button>}</p>)}
 <button className="b7 o" disabled={busy} onClick={()=>void doIt({step:'state'})}>查看最近核对</button>
 </>}
 </main><footer className="cff"><button className="b7" disabled={busy} onClick={close}>关闭</button></footer></dialog>
}
