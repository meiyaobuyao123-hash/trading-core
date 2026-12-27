"""Isolated anonymous pipes. No Keychain, production data, external calls or model."""
import fcntl, json, os, select, shutil, signal, tempfile, urllib.parse
from pathlib import Path

assert __debug__
node = shutil.which("node")
test = """
import {randomUUID} from 'node:crypto';
import {Socket} from 'node:net';
Socket.prototype.connect=()=>{process.exit(67)};
globalThis.__testDataFeed=['SYNTHETIC',randomUUID()].join('_');
globalThis.fetch=async (url,options)=>{
 if(Object.keys(process.env).some(k=>k!=='__CF_USER_TEXT_ENCODING')||options.method!=='GET'||options.redirect!=='manual'||
   url.origin!=='https://fuyao.aicubes.cn'||url.href.includes(__testDataFeed)||
   options.headers['X-api-key']!==__testDataFeed)process.exit(68);
 let item;
 if(url.pathname.endsWith('/trading-days'))item=[{date:'20261225'}];
 else if(url.pathname.endsWith('/tickers/list'))item=[{thscode:'600519.SH',name:'合成股票',asset_type:'a-share'}];
 else if(url.pathname==='/api/a-share/prices/snapshot')item=[{thscode:'600519.SH',last_price:1234.56,price_change_ratio_pct:1.735669}];
 else if(['/api/news/flash/list','/api/news/stock/timeline-list','/api/news/notice/list','/api/news/anomaly/analysis'].includes(url.pathname)){
   const items=Array.from({length:20},(_,i)=>({seq:String(i+1),title:'标'.repeat(100),summary:'文'.repeat(200),pc_url:'https://example.org/'+i}));
   return Response.json({code:0,data:{items}});
 }
 else if(url.pathname.endsWith('/tickers/search')){
   const q=url.searchParams.get('q');
   if(q==='Echo')return Response.json({code:0,data:{item:[{name:__testDataFeed}]}});
   if(q==='Secret')return Response.json({code:3001,message:__testDataFeed});
   return new Promise((_,fail)=>options.signal.addEventListener('abort',()=>fail(Error('cancel'))));
 }
 else process.exit(69);
 return Response.json({code:0,data:{item}});
};
"""
def pipe():
    def high(fd):
        out=fcntl.fcntl(fd,fcntl.F_DUPFD_CLOEXEC,20)
        os.close(fd)
        return out
    return tuple(map(high,os.pipe()))
def read(stream,seconds=10):
    assert select.select([stream],[],[],seconds)[0]
    b=stream.readline(16385)
    assert b.endswith(b'\n') and len(b)<=16384 and b'SYNTHETIC' not in b
    return json.loads(b)
def send(method, args=None, id=0, fd=None):
    msg={'id':str(id),'method':method}
    if args is not None:msg['args']=args
    b=json.dumps(msg).encode()+b'\n'
    assert os.write(tx if fd is None else fd,b)==len(b)
with tempfile.TemporaryDirectory(prefix='ths-isolated-') as tmp:
    (Path(tmp)/'logs').mkdir()
    rx,tx=pipe()
    reader,w=pipe()
    stdin,admin=pipe()
    ui,stdout=pipe()
    err,stderr=pipe()
    process=os.posix_spawn(node,[node,'--import','data:text/javascript,'+urllib.parse.quote(test),
      str(Path('dist/data-broker.mjs').resolve()),tmp,'isolated'],{},
      file_actions=[(os.POSIX_SPAWN_DUP2,fd,i) for i,fd in enumerate((stdin,stdout,stderr,rx,w))])
    for fd in (stdin,stdout,stderr,rx,w):os.close(fd)
    results=os.fdopen(reader,'rb',buffering=0)
    control=os.fdopen(ui,'rb',buffering=0)
    def alarm(*_):raise TimeoutError()
    signal.signal(signal.SIGALRM,alarm)
    try:
        send('thsStatus',fd=admin)
        assert read(control)['result']['state']=='ready'
        for method in ('thsCheck','thsStatus','thsPrompt','thsRemove','save','import','read','connect','request','order','constructor','__proto__'):
            send(method,{})
            assert 'error' in read(results)
        os.write(tx,b'X'*16384+b'\n')
        assert '16 KB' in read(results)['error']
        for q in ('Echo','Secret'):
            send('cn_search',{'query':q})
            assert 'error' in read(results)
        for i in range(10):send('cn_quote',{'codes':['600519.SH']},i)
        replies=[read(results) for _ in range(10)]
        assert {int(x['id']) for x in replies}==set(range(10))
        for x in replies:
            assert x['result']['source']=='同花顺'
            assert x['result']['items'][0]['price']==1234.56
        for kind in ('flash','stock','notice','anomaly'):
            send('cn_news',{'kind':kind,'code':'600519.SH','limit':20},'b'*64)
            reply=read(results)
            assert reply['id']=='b'*64 and 'result' in reply, kind
            result=reply['result']
            assert result['truncated'] and result['returnedCount']==len(result['items'])==20
            assert 0<len(result['items'][0]['summary'])<200
        print('four news routes, 20 titles, full 16 KiB frame PASS')
        for i in range(21):send('cn_search',{'query':'Test'},i)
        extra=read(results)
        assert extra['id']=='20' and '排队已满' in extra['error']
        for i in reversed(range(20)):send('cancel',id=i)
        assert all(read(results)['error']=='已取消' for _ in range(20))
    finally:
        os.close(admin)
        os.close(tx)
        try:
            signal.alarm(5)
            _,result=os.waitpid(process,0)
            signal.alarm(0)
        except TimeoutError:
            os.kill(process,signal.SIGTERM)
            os.waitpid(process,0)
            raise
        assert result==0,os.waitstatus_to_exitcode(result)
        assert not os.read(err,500)
        os.close(err)
        for path in Path(tmp).rglob('*'):
            if path.is_file():assert b'SYNTHETIC_' not in path.read_bytes()
    print('data FIFO PASS: isolated, control separation, 16 KiB, no echoes, 10 successes, 4+16, 21st denied, cancellation, EOF')
