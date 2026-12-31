"""Local platform acceptance. Runs actual esbuild entry point, never uses an exchange account."""
from pathlib import Path
import os,json,subprocess as sp,tempfile,time,shutil,select,contextlib
os.umask(0o077)
os.chdir(Path(__file__).resolve().parents[1])
node=shutil.which('node')
def expect_line(p):
    assert select.select([p.stdout],[],[],14)[0],'response timeout'
    raw=p.stdout.readline()
    assert raw, 'worker closed'
    return json.loads(raw)
with tempfile.TemporaryDirectory() as tmp,contextlib.ExitStack() as cleanup:
    root=Path(tmp).resolve()
    def spawn(args,fds=()):
        p=sp.Popen(args,stdin=sp.PIPE,stdout=sp.PIPE,bufsize=0,env={},pass_fds=fds)
        def finish():
            p.stdin.close()
            try:p.wait(timeout=3)
            except sp.TimeoutExpired:p.terminate();p.wait(timeout=2)
        cleanup.callback(finish)
        return p
    server=spawn([node,'scripts/binance-demo.mjs'])
    port=expect_line(server)['port']
    def rpc(p,data):
        p.stdin.write(json.dumps(data).encode()+b'\n')
        return expect_line(p)
    def platform(op='status',**kw):
        return rpc(server,dict(op=op,**kw))
    # Names are compile-time only. No environment or IPC endpoint override in release.
    entry=root/'trade.mjs'
    build=['node_modules/.bin/esbuild','integrations/trade-broker.ts','--bundle','--format=esm','--platform=node','--target=node24','--minify-syntax','--define:LIVE_TRADING=true','--outfile='+str(entry)]
    sp.run(build+['--define:LOCAL_BINANCE_FIXTURE=undefined'],check=True)
    assert all(x not in entry.read_bytes() for x in [b'LOCAL_BINANCE_FIXTURE',b'127.0.0.1',b'demo-server'])
    sp.run(build+['--define:LOCAL_BINANCE_FIXTURE="http://127.0.0.1:'+str(port)+'"'],check=True)
    def start():
        global worker,reader,writer,seq
        a,writer=os.pipe();reader,b=os.pipe()
        assert a<14 and b<14
        os.dup2(a,14);os.dup2(b,15)
        worker=spawn([node,entry,root/'state'],(14,15))
        for fd in [a,b,14,15]:os.close(fd)
        assert expect_line(worker)=={'event':'ready','protocol':1}
        seq=0
        ticket()
    def stop():
        worker.stdin.close()
        assert worker.wait(timeout=5)==0
        os.close(writer);os.close(reader)
    def call(op,body=None,fail=False):
        global seq
        seq+=1
        message=dict(seq=seq,op=op,value=body) if op in ['status','ticket','wake'] else dict(seq=seq,op='desktop',value={'op':op,'body':body})
        ans=rpc(worker,message)
        while 'event' in ans:ans=expect_line(worker)
        assert ans.get('seq')==seq
        if ('error' in ans)!=fail:
            print('last methods',[(r['path'],r['method']) for r in platform()['events'][-4:]],flush=True)
            raise AssertionError((op,ans.get('error')))
        return ans.get('data')
    def ticket(state='ACTIVE'):
        now=int(time.time()*1000)
        call('ticket',dict(state=state,device='b'*32,floor=now,deadline=None,offlineUntil=now+360000,features=['binance']))
    def bind(restore=False):
        os.write(writer,json.dumps(platform('fixture')).encode()+b'\n')
        assert call('load' if restore else 'authorize')['ok']
        if not restore:assert os.read(reader,1)==bytes([1])
    start()
    assert call('binding')=='none'
    assert all(x['environments']==[] and 'live' not in x['ready'] for x in call('status'))
    bind()
    assert call('check')['ok']
    call('limits',[dict(group='crypto',limits=[50,200,20,1,3])])
    test=call('test')
    assert test['review']['environment']=='demo'
    call('confirm',dict(hash='invalid'),True)
    assert call('confirm',dict(hash=test['review']['hash']))['done']
    assert platform()['positions']['ETHUSDT']==0
    print('PASS load, demo trial inspect cancel protect and flatten',flush=True)
    def place(id,limit=False,take=False,partial=False):
        plan=dict(draft=id,rev=1,symbol='ETH',action='open_long',amount='35',leverage=1,stop='2400.022',orderType='market')
        if limit:plan.update(orderType='limit',price='2450')
        if take:plan['takeProfit']='2600.088'
        review=call('preview',plan)
        assert review['stop'].endswith('2400.1')
        ref=dict(draft=id,rev=1,hash=review['hash'])
        intent=call('approve',ref)
        assert intent['strategy']==id
        call('execute',dict(hash=ref['hash'],intent=dict(intent,qty='900')),True)
        if partial:platform('fault',kind='partial')
        payload=dict(hash=ref['hash'],intent=intent)
        r=call('execute',payload)
        call('execute',payload,True)
        return r
    def manage(id,op,value=None):
        return call('manage',dict(strategy=id,op=op,value=value))
    def row():
        return call('history')['strategies'][0]
    assert place('aa',True)['state']=='pending'
    manage('aa','cancel',row()['orders'][0]['id'])
    assert row()['state']=='已结束' and platform()['open']==0
    print('PASS GTC limit, cancel, idempotent approval and altered request denied',flush=True)
    first=place('bb',take=True)
    assert first['state']=='filled' and float(first['fee'])>0
    sample=platform()
    assert sample['protected']==[first['filled']] and sample['open']==1
    issued=[e for e in sample['events'] if e['method']=='POST' and e.get('type')]
    assert issued[-2]['type']=='STOP_MARKET' and 0<=issued[-2]['when']-issued[-3]['when']<=5000
    assert manage('bb','changeStop','2425')
    assert row()['stop']=='2425' and platform()['protected']==[first['filled']]
    stop();start();bind(True)
    assert call('binding')=='ready'
    assert platform()['trades']==3
    platform('trigger')
    call('wake')
    assert row()['state']=='已结束' and platform()['open']==0
    assert any(o.get('child') and o['average']=='2424.9' and float(o['fee'])>0 for o in row()['orders'])
    print('PASS restart, protective replacement, conditional child fill, fee and closure',flush=True)
    p=place('cc',partial=True)
    assert p['state']=='expired' and platform()['protected']==[p['filled']]
    call('halt');ticket('EXPIRED')
    assert manage('cc','close')
    assert platform()['positions']['ETHUSDT']==0
    call('resume',fail=True)
    ticket();call('resume')
    assert call('disable')['ok']
    assert os.read(reader,1)==bytes([2])
    call('forgotten')
    assert call('binding')=='none'
    print('PASS IOC partial, global halt, expired close, disable',flush=True)
    stop()
