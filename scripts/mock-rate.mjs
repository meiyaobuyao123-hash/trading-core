// Per simulator, independent rolling windows. No access to external addresses.
export function windowBudget(){
 const buckets=new Map()
 return (name,cost,max,window=60000)=>{
  const t=performance.now()
  const rows=(buckets.get(name)??[]).filter(row=>t-row[0]<window)
  buckets.set(name,rows)
  if(rows.reduce((n,x)=>n+x[1],cost)>max)return false
  rows.push([t,cost]);return true
 }
}
