export const scenes=[...[1,2,3,4,5,6,7,8,9,14,15,17,18,19,22,23,24,25,26].map(i=>[i,'']),
   ...[1,2,3,4,5,6].map(i=>[15,String(i)]),[17,'行情中断'],[17,'已放弃'],[18,'flatten'],[23,'check'],[24,'scan'],[24,'saved']];

// Additional variants have no matching artwork. Compare with the same page's existing card.
scenes.push(...['existing','equity','normal','partial','failed','loading'].map(x=>[27,x]),[28,'base'],[28,'alert'],[29,'filter']);
export function newScene(id,state){
 if(id===27)return {selector:state==='existing'?'.ma-ht':state==='equity'?'.ma-equity-source':'.ma-public-source',text:({existing:'HyperTracker',equity:'币安股票报价',normal:'全部正常',partial:'部分取不到',failed:'全部取不到',loading:'正在读取品种表'})[state]};
 if(id===28)return {selector:'.ma-cards',text:state==='alert'?'只在开盘时提醒':'ETH'};
 if(id===29)return {selector:'.ma-list',text:'TSLAUSDT'}
}
