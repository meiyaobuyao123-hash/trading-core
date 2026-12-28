import {check} from './policy.js';
export const codes={us:'EQUITY',hk:'HK_EQUITY',kr:'KR_EQUITY',cn:'CN_EQUITY',tw:'TW_EQUITY',commodity:'COMMODITY',fx:'FX'} as const;
export type Region=keyof typeof codes;
export const regions=Object.keys(codes) as Region[];
const labels={REGULAR:'regular',AFTER_MARKET:'after',PRE_MARKET:'pre',OVERNIGHT:'overnight',NO_TRADING:'closed'} as const;
export type Clock={marketSchedules:Record<string,{sessions:{startTime:number,endTime:number,type:keyof typeof labels}[]}>};
export function session(data:Clock|undefined,region:Region|null,at:number){
 const missing=(reason:string)=>({session:null,nextSessionAt:null,sessionNote:reason});
 if(!region)return missing('无对应市场时间表');
 const rows=data?.marketSchedules?.[codes[region]]?.sessions;
 if(!Array.isArray(rows))return missing('未取得市场时间表');
 const matches=rows.filter(s=>s&&Number.isSafeInteger(s.startTime)&&Number.isSafeInteger(s.endTime)&&s.startTime<=at&&at<s.endTime);
 if(matches.length!==1)return missing('时间表过期、缺失或冲突');
 const row=matches[0];
 if(!Object.hasOwn(labels,row.type)||region!=='us'&&!['REGULAR','NO_TRADING'].includes(row.type))return missing('未知交易时段');
 return {session:labels[row.type],nextSessionAt:new Date(row.endTime).toISOString()};
}
export function clockRange(raw:unknown){
 check(raw&&typeof raw==='object'&&Object.hasOwn(raw,'marketSchedules'),'时间表无效');
 return raw as Clock
}
export function possibleSplit(rows:{close:string}[]){
 return rows.some(({close},i)=>{
   if(!i)return false;
   const r=Number(close)/Number(rows[i-1].close);
   return Math.abs(r-1)>.35&&[1.5,2,3,4,5,10,15,20,25,50,100].some(k=>Math.abs(Math.max(r,1/r)/k-1)<.03);
 })
}
