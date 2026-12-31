import Decimal from 'decimal.js';
/** Human message evidence only. Avoid interpreting prices, timestamps or percentages as capital. */
const digits='零一二三四五六七八九';
function scalar(s:string){
  if(/^\d+(?:\.\d+)?$/.test(s))return Number(s);
  const units:Record<string,number>={'十':10,'百':100,'千':1000};
  let value=0,part=0,last=1;
  for(const c of s){
    if(c in units){last=units[c];value+=(part||1)*last;part=0}
    else if(digits.includes(c)){part=part*10+digits.indexOf(c);if(c==='零')last=1}
    else return NaN;
  }
  return value+part*(last>10&&part<10?last/10:1);
}
export function normalize(text:string){
  return text.normalize('NFKC').toLowerCase().replace(/两/g,'二').replace(/(?<=\d),(?=\d{3}(?!\d))/g,'')
    .replace(/百分之/g,'pct:').replace(/([零一二三四五六七八九十百千]+)/g,s=>String(scalar(s)))
    .replace(/pct:(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)个点/g,(_,x,y)=>(x??y)+'%')
    .replace(/(\d+(?:\.\d+)?)\s*(到|至|~|-)\s*(\d+(?:\.\d+)?)\s*(万|w|k)/g,'$1$4$2$3$4')
    .replace(/(\d+(?:\.\d+)?)\s*(万|w|k)\s*(\d+)?/g,(_,x,u,y)=>new Decimal(x).plus('0.'+(y||0)).mul(u==='k'?1000:10000).toString());
}
export const nums=(s:string)=>Array.from(normalize(s).matchAll(/\d+(?:\.\d+)?/g),m=>Number(m[0]));
export type Fields=Record<string,any>;
const directions:Record<string,RegExp>={long:/做多|开多|看涨|买|抄底/,short:/看跌|做空|开空|卖空/,buy:/买|抄底/,sell:/卖(?!空)/,close:/平仓|平掉|清仓/,reduce:/减仓/,neutral:/中性/};
export function human(fields:Fields,field:string,lines:string[]){
  const val=String(fields[field]).startsWith('open_')?fields[field].slice(5):fields[field];
  for(const original of [...lines].reverse()){
    const line=normalize(original);
    if(/假如|假设|例如|不要|别|取消|网页|引用|人民币|[?？]|能否|要不要|是否|吗/.test(line))return;
    if(field==='reducePct'||field==='closePct'){
      if((nums(line).includes(val)&&line.includes(val+'%')||val===100&&/全部/.test(line))&&/卖|平|减/.test(line))return original;
      continue;
    }
    if(field==='direction'||field==='action'){
      if(!Object.hasOwn(directions,val))return;
      if((directions.long.test(line)&&directions.short.test(line))||(/买/.test(line)&&/卖/.test(line)))return;
      if(Object.values(directions).some(re=>re.test(line)))return directions[val].test(line)?original:undefined;
    }else if(field==='leverage'){
      const m=[...line.matchAll(/(\d+(?:\.\d+)?)\s*(?:倍|x\b)/g)];
      if(m.length)return m.length===1&&Number(m[0][1])===val?original:undefined;
    }else if(field==='amountType'){
      if(/本金|保证金|仓位价值|名义/.test(line))return (/本金|保证金/.test(line)!==/仓位价值|名义/.test(line))&&
        ((val==='margin')===/本金|保证金/.test(line))?original:undefined;
    }else{
      // 数量乘限价必须等于该笔本金，不能把止损或代码中的数字当作本金。
      if(field==='amount'&&fields.market==='us_stock'&&fields.orderType==='limit'&&fields.action==='buy'){
        const shares=line.match(/买(?:入)?\s*(\d+)\s*股\s*([a-z][a-z\d-]*)[，,\s]+限价\s*(\d+(?:\.\d+)?)(?=$|[，,\s。])/)
        if(shares&&'US.'+shares[2].toUpperCase()===fields.symbol&&new Decimal(shares[3]).eq(fields.limitPrice)&&
          new Decimal(shares[1]).mul(shares[3]).eq(val))return original
      }
      const matches=[...line.matchAll(/(?:本金|金额|仓位价值|名义|投入|每次|首单|首笔|用|就按你说的|买入|加仓|改成|换成)?\s*(\d+(?:\.\d+)?)\s*(?:usdc|美元|刀|u\b)?/g)].filter(m=>{
        const before=line.slice(0,m.index).trimEnd(),after=line.slice(m.index!+m[0].length).trimStart();
        if(/^[%.:倍格次元天年月日分秒到至-]|^x\b/.test(after)||/(?:[:.到至-]|价格|止损|止盈|涨到|跌到|现价|单价|上限|下限)$/.test(before))return false;
        if(field==='firstAmount'&&/加仓|每次/.test(m[0]))return false;
        if(field==='addAmount'&&/首单|首笔/.test(m[0]))return false;
        return /[a-z\u4e00-\u9fa5]/.test(m[0])||m[0].trim()===line.trim();
      });
      if(matches.length)return matches.length===1&&Number(matches[0][1])===val?original:undefined;
    }
  }
}
