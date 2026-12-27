"""Only anonymous file descriptors and in-memory synthetic traffic. Never create a server."""
import os, select, subprocess, sys, json, shutil, time, urllib.parse
from pathlib import Path
if not __debug__: sys.exit(64)
node=shutil.which("node")
js="""globalThis.fetch=async(url,options)=>{
 if(Object.keys(process.env).some(k=>/key|home|proxy|dsh/i.test(k)))process.exit(65);
 if(url!=='https://api.hyperliquid.xyz/info')throw Error('url');
 const body=JSON.parse(options.body);
 if(body.type==='l2Book')return new Promise((_,fail)=>options.signal.addEventListener('abort',()=>fail(Error('cancel'))));
 return Response.json([{universe:['BTC','ETH','ADA','SOL'].map(name=>({name}))},Array.from({length:4},()=>({markPx:'123',prevDayPx:'100',dayNtlVlm:'543',oraclePx:'125',openInterest:'1',funding:'0.0001'}))]);
};"""
# posix_spawn mappings avoid shell/env and guarantee real FIFOs, including on Darwin.
def open_pipes():
    import fcntl
    def high(fd):
        result=fcntl.fcntl(fd,fcntl.F_DUPFD_CLOEXEC,20)
        os.close(fd)
        return result
    return tuple(map(high,os.pipe()))
request,tx=open_pipes()
rx,response=open_pipes()
stdin,done=open_pipes()
pid=os.posix_spawn(node,[node,'--import','data:text/javascript,'+urllib.parse.quote(js),str(Path('dist/public-broker.mjs').resolve())],{},
   file_actions=[(os.POSIX_SPAWN_DUP2,request,3),(os.POSIX_SPAWN_DUP2,response,4),(os.POSIX_SPAWN_DUP2,stdin,0)])
for fd in request,response,stdin:os.close(fd)
reader=os.fdopen(rx,'rb',buffering=0)
def read(seconds=5):
    assert select.select([rx],[],[],seconds)[0],'no response'
    row=reader.readline(16385)
    assert row.endswith(b'\n') and len(row)<=16384
    return json.loads(row)
def send(i,method,args=None):
    row={'id':str(i),'method':method}
    if args is not None:row['args']=args
    os.write(tx,json.dumps(row).encode()+b'\n')
try:
    send(1,'market.overview',{'coins':['BTC']})
    assert read()['result']['items'][0]['markPrice']=='123'
    for m in ('http','account','market.cancel','market.constructor','login'):
        send(2,m,{})
        assert 'error' in read()
    os.write(tx,b'X'*16384+b'\n')
    assert '16 KB' in read()['error']
    for i,coin in enumerate(['BTC','ETH','ADA','SOL']):
        send(i,'market.orderbook',{'coin':coin})
    for i in range(4,20):send(i,'market.overview',{'coins':['BTC']})
    send(20,'market.overview',{'coins':['BTC']})
    excess=read()
    assert excess['id']=='20' and '并发' in excess['error']
    for i in range(14,20):send(i,'cancel')
    assert {read()['error'] for _ in range(6)}=={'已取消'}
    for i in range(4):send(i,'cancel')
    replies=[read() for _ in range(14)]
    assert {int(x['id']) for x in replies if x.get('error')=='已取消'}==set(range(4))
    assert {int(x['id']) for x in replies if x.get('result',{}).get('items',[{}])[0].get('markPrice')=='123'}==set(range(4,14))
    send('deadline','market.orderbook',{'coin':'BTC'})
    start=time.monotonic()
    assert '超时' in read(22)['error'] and 19<=time.monotonic()-start<=21
    print('public FIFO PASS: fixed methods, bounded frames, env, cancellation, concurrency, deadline')
finally:
    os.close(done)
    for _ in range(100):
        status=os.waitpid(pid,os.WNOHANG)
        if status[0]:break
        time.sleep(.03)
    else:
        os.kill(pid,15);os.waitpid(pid,0)
        raise RuntimeError('stdin close did not stop broker')
    assert status==(pid,0),status
    reader.close()
    os.close(tx)
