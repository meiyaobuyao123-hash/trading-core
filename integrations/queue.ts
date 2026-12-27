// Only active jobs have a deadline. Cancellation also applies while waiting.
type Job={run:(signal:AbortSignal)=>Promise<unknown>,done:(value:unknown)=>void,ms:number};
export class Queue {
  private active=new Map<string,AbortController>();
  private waiting=new Map<string,Job>();
  cancel(id:string){
    this.active.get(id)?.abort();
    const job=this.waiting.get(id);
    if(job){this.waiting.delete(id);job.done({error:'已取消'})}
  }
  clear(){for(const id of [...this.waiting.keys(),...this.active.keys()])this.cancel(id)}
  add(id:string,run:Job['run'],done:Job['done'],ms=20000){
    if(this.active.has(id)||this.waiting.has(id))throw Error('请求重复');
    if(this.waiting.size>=16)throw Error('并发排队已满，请稍后查询');
    this.waiting.set(id,{run,done,ms});
    this.next();
  }
  private next(){
    if(this.active.size>=4||!this.waiting.size)return;
    const [id,job]=this.waiting.entries().next().value!;
    this.waiting.delete(id);
    const ac=new AbortController();
    this.active.set(id,ac);
    const timer=setTimeout(()=>ac.abort('timeout'),job.ms);
    void Promise.resolve().then(()=>job.run(ac.signal)).then(
      result=>({result}),error=>({error:/^[\u4e00-\u9fff]/.test(error?.message)?error.message:'行情查询失败'})
    ).then(reply=>{
      clearTimeout(timer);this.active.delete(id);
      job.done(ac.signal.aborted?{error:ac.signal.reason==='timeout'?'行情查询超时':'已取消'}:reply);
      this.next();
    });
  }
}
