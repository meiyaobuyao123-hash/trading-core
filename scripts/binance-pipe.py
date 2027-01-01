"""Local platform acceptance. Runs actual esbuild entry point, never uses an exchange account."""
from pathlib import Path
import sys
from decimal import Decimal
spot='--spot' in sys.argv
hl='--hyperliquid' in sys.argv
local=hl and spot
platform_name='hyperliquid' if hl else 'okx' if '--okx' in sys.argv else 'binance'
okx=platform_name=='okx'
import os,json,subprocess as sp,tempfile,time,shutil,select,contextlib
os.umask(0o077)
os.chdir(Path(__file__).resolve().parents[1])
node=shutil.which('node')
markers=set()
def noLeak(b):
    assert all(v not in b for v in markers),'synthetic marker leaked'
def expect_line(p):
    assert select.select([p.stdout],[],[],14)[0],'response timeout'
    raw=p.stdout.readline()
    assert raw, 'worker closed'
    if markers and p is worker:noLeak(raw)
    return json.loads(raw)
with tempfile.TemporaryDirectory() as tmp,contextlib.ExitStack() as cleanup:
    root=Path(tmp).resolve()
    audit=cleanup.enter_context((root/'stderr').open('wb'))
    def spawn(args,fds=()):
        p=sp.Popen(args,stdin=sp.PIPE,stdout=sp.PIPE,bufsize=0,env={},pass_fds=fds,stderr=audit)
        def finish():
            p.stdin.close()
            try:p.wait(timeout=3)
            except sp.TimeoutExpired:p.terminate();p.wait(timeout=2)
        cleanup.callback(finish)
        return p
    server=spawn([node,f'scripts/{platform_name}-demo.mjs'])
    port=expect_line(server)['port']
    def rpc(p,data):
        p.stdin.write(json.dumps(data).encode()+b'\n')
        return expect_line(p)
    def platform(op='status',**kw):
        state=rpc(server,dict(op=op,**kw))
        if spot and 'spot' in state:
            v=state['spot']
            state.update(positions={'ETHUSDT':Decimal(v['coin'])-Decimal('2.5')},open=v['active']-int(v['locked']!='0'),protected=v['protections'],trades=v['count'])
        return state
    # Names are compile-time only. No environment or IPC endpoint override in release.
    entry=root/'trade.mjs'
    build=['node_modules/.bin/esbuild','integrations/trade-broker.ts','--bundle','--format=esm','--platform=node','--target=node24','--minify-syntax','--define:LIVE_TRADING=true','--outfile='+str(entry)]
    sp.run(build+['--define:LOCAL_BINANCE_FIXTURE=undefined'],check=True)
    assert all(x not in entry.read_bytes() for x in [b'LOCAL_BINANCE_FIXTURE',b'127.0.0.1',b'demo-server'])
    # Isolated virtual clock and crash barrier. No such hooks in release bundles.
    offset=root/'offset'
    offset.write_text('0')
    barrier=root/'before-send'
    banner="""import {readFileSync as qaRead,existsSync as qaExists,writeFileSync as qaWrite} from 'node:fs'
const wallMillis=Date.now, outbound=globalThis.fetch
Date.now=()=>wallMillis()+Number(qaRead(%s,'utf8'))
globalThis.fetch=async(u,o)=>{
 if(new URL(u).hostname!=='127.0.0.1')throw Error('unexpected destination')
 if(((new URL(u).pathname==='/exchange'&&JSON.parse(o.body).action.type==='order')||['/fapi/v1/order','/api/v3/order','/api/v5/trade/order'].includes(new URL(u).pathname))&&o.method==='POST'&&qaExists(%s)){
  qaWrite(%s,'blocked')
  await new Promise(()=>{})
 }
 return outbound(u,o)
}
"""%(json.dumps(str(offset)),json.dumps(str(barrier)),json.dumps(str(barrier)))
    def advance(ms):
        v=str(int(offset.read_text())+ms)
        platform('advance',ms=int(v))
        tmp=root/'tick';tmp.write_text(v);tmp.replace(offset)
    sp.run(build+['--banner:js='+banner,'--define:LOCAL_BINANCE_FIXTURE="http://127.0.0.1:'+str(port)+'"'],check=True)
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
        rc=worker.wait(timeout=5)
        if rc:
            import re
            stderr=(root/'stderr').read_bytes()
            noLeak(stderr)
            print('worker exit',rc, re.findall(rb"(?m)^(?:(?:\w+)?Error|Warning|Node.js v)[\w: ._\-]*",stderr)[-5:],re.findall(rb"(?m)trade.mjs:\d+[:\d]*",stderr)[-8:],flush=True)
        assert rc==0
        os.close(writer);os.close(reader)
    notices=[]
    def call(op,body=None,fail=False):
        global seq
        seq+=1
        message=dict(seq=seq,op=op,value=body) if op in ['status','ticket','wake','programNext','programSend'] else dict(seq=seq,op='desktop',value={'platform':platform_name,'op':op,'body':body})
        ans=rpc(worker,message)
        while 'event' in ans:
            notices.append(ans.get('message',''));ans=expect_line(worker)
        assert ans.get('seq')==seq
        if ('error' in ans)!=fail:
            print('last methods',[(r['path'],r['method']) for r in platform()['events'][-4:]],flush=True)
            raise AssertionError((op,ans.get('error')))
        return ans.get('data')
    def ticket(state='ACTIVE'):
        now=int(time.time()*1000)+int(offset.read_text())
        call('ticket',dict(state=state,device='b'*32,floor=now,deadline=None,offlineUntil=now+360000,features=['binance']))
    def bind(restore=False):
        synthetic=platform('fixture')
        markers.update(str(v).encode() for v in synthetic.values() if len(str(v))>=20)
        assert markers
        noLeak(sp.check_output(['/bin/ps','eww','-p',str(worker.pid),'-o','command=']))
        os.write(writer,json.dumps(synthetic).encode()+b'\n')
        assert call('load' if restore else 'authorize')['ok']
        if hl and not restore:assert os.read(reader,42).startswith(b'0x')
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
    def place(id,limit=False,take=False,partial=False,fail=False,crash=False):
        plan=dict(draft=id,rev=1,symbol='ETH',action='open_long',amount='35',leverage=1,stop='2400.022',orderType='market')
        if spot:plan.update(market='spot',action='buy')
        if limit:plan.update(orderType='limit',price='2500' if limit=='matched' else '2450')
        if take:plan['takeProfit']='2600.088'
        review=call('preview',plan)
        assert review['stop'].endswith('2400.1')
        if id=='aa':
            assert review['stopLevel']=='2400.1' and review['quoteUntil']>int(time.time()*1000)+int(offset.read_text())
            assert Decimal(review['remaining'])==200-Decimal(review['price'])*Decimal(review['quantity'])
            assert call('history')['budget']['used']=='0'
        ref=dict(draft=id,rev=1,hash=review['hash'])
        intent=call('approve',ref)
        assert intent['strategy']==id
        call('execute',dict(hash=ref['hash'],intent=dict(intent,qty='900')),True)
        if partial:platform('fault',kind='partial')
        payload=dict(hash=ref['hash'],intent=intent)
        if crash:
            worker.stdin.write(json.dumps(dict(seq=seq+1,op='desktop',value=dict(platform=platform_name,op='execute',body=payload))).encode()+b'\n')
            return
        r=call('execute',payload,fail)
        call('execute',payload,True)
        return r
    def manage(id,op,value=None):
        return call('manage',dict(strategy=id,op=op,**({} if value is None else dict(value=value))))
    if '--programs' in sys.argv:
        assert not spot
        driver=root/'program.mjs'
        sp.run([build[0],'scripts/program-driver.mjs',*build[2:6],'--outfile='+str(driver)],check=True)
        agent=spawn([node,str(driver)])
        def step(tamper=False):
            packet=call('programNext')
            assert packet
            move=rpc(agent,dict(op='step',tick=packet['tick']))
            assert 'driverError' not in move,move.get('driverError')
            if tamper:move['order']['qty']='9999'
            call('programSend',dict(ref=packet['ref'],move=move),tamper)
            call('programSend',dict(ref=packet['ref'],move=move),True)
        def program(name,**f):
            base='anchor' if name=='trailing' else name
            if name=='trailing':assert place(base)['state']=='filled'
            kind='order' if name in ['twap','trailing'] else name
            d=rpc(agent,dict(op='draft',id=name,kind=kind,fields=dict(symbol='ETH',market='perp',kind=name,**f)))
            check=call('preview',d)
            assert check.get('note') or name=='trailing'
            h=check['hash']
            proposal=call('approve',dict(hash=h,draft=name,rev=1))
            intent=rpc(agent,dict(op='approve',id=name,proposal=proposal))
            assert call('execute',dict(hash=h,intent=intent))['state']=='scheduled'
            def lookup():return next(r for r in call('history')['strategies'] if r['id']==base)
            if name=='grid':
                step()
                platform('quote',px=2480)
            if name=='rule':step(True)
            step()
            assert platform()['positions']['ETHUSDT']>0 and platform()['protected'],name
            if name=='dca':
                platform('quote',px=2470)
                step()
                assert lookup()['steps']==2
            if name=='trailing':assert Decimal(lookup()['stop'])>=2450
            if name=='twap':
                stop();start();bind(True)
                advance(61000);ticket();step()
                assert lookup()['steps']==2
            manage(base,'pause')
            assert lookup()['state']=='已暂停' and platform()['protected'] and call('programNext') is None
            manage(base,'continue')
            assert lookup()['state']=='运行中'
            manage(base,'stop')
            assert lookup()['state']=='已停止' and platform()['protected']
            manage(base,'close')
            assert platform()['positions']['ETHUSDT']==0 and lookup()['state']=='已结束'
            print('PASS',platform_name,name,'start run protect pause continue stop close',flush=True)
            platform('quote',px=2500)
            advance(62000);ticket()
        program('recurring',amount=35,every='hours',hours=2,times=4)
        program('grid',amount=300,lower=2400,upper=2600,grids=10,direction='long',lowerStop=2300)
        program('dca',direction='long',firstAmount=35,stepPct=1,maxAdds=2,takeProfitPct=5,stopLossPrice=2300)
        program('twap',action='open_long',amount=200,durationMinutes=5,stopLossPrice=2300)
        program('trailing',trailPct=2)
        program('rule',amount=40,action='open',times=3,direction='long',stopLossPrice=2300,conditions=[dict(metric='price',compare='above',value=2400)])
        call('disable')
        assert os.read(reader,1)==bytes([2])
        call('forgotten')
        stop()
        sys.exit(0)
    def protected_qty(r):
        if not spot:return r['filled']
        assert Decimal(r['baseFee'])==Decimal(r['filled'])*Decimal('.001')
        return format((Decimal(r['filled'])-Decimal(r['baseFee'])).quantize(Decimal('.00001'),rounding='ROUND_DOWN').normalize(),'f')
    def flat():
        q=platform()['positions']['ETHUSDT']
        if spot:
            v=platform()['spot']
            return 0<=q<Decimal('0.0001') and v['locked']=='0' and not v['active']
        return q==0
    def row():
        return call('history')['strategies'][0]
    if '--external-exit' in sys.argv:
        assert not spot
        for name,why in [('manualFlat','在平台上平仓'),('liquidate','被强平')]:
            assert place(name)['state']=='filled'
            cut=len(platform()['events'])
            platform(name)
            call('wake')
            state=row()
            print('exit check',name,state['state'],state.get('exit',{}).get('reason'),len(platform()['events'])-cut,flush=True)
            assert state['state']=='已结束' and state['exit']['reason']==why and state['exit'].get('avg')
            assert not platform()['protected']
        sys.exit(0)
    assert place('aa',True)['state']=='pending'
    held=call('history')['budget']
    assert Decimal(held['used'])>0 and held['byVenue'][platform_name]==held['used']
    assert Decimal(held['used'])+Decimal(held['remaining'])==200
    manage('aa','cancel',row()['orders'][0]['id'])
    assert call('history')['budget']['remaining']=='200'
    print('PASS preview quote deadline, demo reservation and cancel release',flush=True)
    assert row()['state']=='已结束' and platform()['open']==0
    print('PASS GTC limit, cancel, idempotent approval and altered request denied',flush=True)
    first=place('bb',take=True)
    assert first['state']=='filled' and float(first['fee'])>0
    sample=platform()
    def guarded(r):
        if local:return row()['local'] and not platform()['protected'] and Decimal(platform()['spot']['coin'])>=Decimal('2.5')+Decimal(protected_qty(r))
        return platform()['protected']==[protected_qty(r)]
    assert guarded(first) and sample['open']==(0 if okx or local else 1)
    issued=[e for e in sample['events'] if e['method']=='POST' and e.get('type')]
    if okx and spot:
        assert sample['spot']['active']==1 and issued[-1]['type']=='oco'
    if spot and not local:assert Decimal(sample['spot']['locked'])==Decimal(protected_qty(first))
    if okx:assert issued[-1]['type']=='oco' and 0<=issued[-1]['when']-issued[-2]['when']<=5000
    elif hl and not spot:
        orders=[x for x in issued if x['type'] in ('limit','trigger')]
        assert orders[-2]['type']=='trigger' and 0<=orders[-2]['when']-orders[-3]['when']<=5000
    elif not spot:assert issued[-2]['type']=='STOP_MARKET' and 0<=issued[-2]['when']-issued[-3]['when']<=5000
    assert manage('bb','changeStop','2425')
    assert row()['stop']=='2425' and guarded(first)
    stop();start();bind(True)
    assert call('binding')=='ready'
    assert platform()['trades']==(1 if spot else 3)
    if local:platform('price',px=2424.9)
    else:platform('trigger')
    call('wake')
    if local:platform('price',px=2500)
    assert row()['state']=='已结束' and platform()['open']==0
    if spot:assert Decimal(row()['remainder'])==platform()['positions']['ETHUSDT'] and flat()
    assert any((o.get('child') or hl and (o['purpose']=='reduce' if local else o['purpose']=='protect')) and o['average']=='2424.9' and float(o['fee'])>0 for o in row()['orders'])
    print('PASS restart, protective replacement, conditional child fill, fee and closure',flush=True)
    if spot or okx:
        assert place('win',take=True)['state']=='filled'
        if local:platform('price',px=2600)
        else:platform('profit')
        assert call('wake')
        if local:platform('price',px=2500)
        assert row()['state']=='已结束' and flat()
        assert any((o.get('child') or hl and (o['purpose']=='reduce' if local else o['purpose']=='protect')) and o['average']=='2600' and float(o['fee'])>0 for o in row()['orders'])
        print('PASS local take profit without venue stop' if local else 'PASS OCO take profit with fee, sibling cancelled, initial balance preserved',flush=True)
    p=place('cc',partial=True)
    assert p['state']=='expired' and guarded(p)
    ticket('EXPIRED')
    expired=len(platform()['events'])
    call('preview',dict(draft='blocked',rev=1,symbol='BTC',action='open_long',amount='35',leverage=1,stop='2400',orderType='market'),True)
    assert len(platform()['events'])==expired
    call('halt')
    assert manage('cc','close')
    assert flat()
    call('resume',fail=True)
    ticket();call('resume')
    def run_recovery():
        def methods(suffix):
            if hl:return [e for e in platform()['events'] if e['type']==('trigger' if suffix=='/algoOrder' else 'limit')]
            if okx:return [e for e in platform()['events'] if e['method']=='POST' and e['path']=='/api/v5/trade/'+('order-algo' if suffix=='/algoOrder' else 'order')]
            return [e for e in platform()['events'] if e['method']=='POST' and (e['path'].endswith(suffix) if not spot else (e['path']=='/api/v3/order' and (e.get('type','').startswith('STOP_LOSS') if suffix=='/algoOrder' else not e.get('type','').startswith('STOP_LOSS'))))]
        def fault(name):platform('fault',kind=name)
        def wait(f):
            end=time.monotonic()+6
            while not f():
                assert time.monotonic()<end
                time.sleep(.1)
        def plan(id):return dict(draft=id,rev=1,symbol='ETH',market='spot' if spot else 'perp',action='buy' if spot else 'open_long',amount='35',leverage=1,stop='2400',orderType='market')
        before=len(methods('/order'))
        call('preview',{**plan('tiny'),'amount':'0.001'},True)
        fault('low');call('preview',plan('low'),True);fault('')
        assert before==len(methods('/order'))
        print('CASE 03a small and insufficient balance rejected before order',flush=True)
        fault('lost')
        assert place('lost')['state']=='unknown'
        wait(lambda:row()['local'] if local else platform()['protected'])
        assert len(methods('/order'))==before+1
        assert row()['orders'][0]['state']=='filled'
        print('CASE 04 missing receipt reconciled without second opening',flush=True)
        prev=len(methods('/algoOrder'))
        platform('dropStop');assert call('wake')
        assert (row()['local'] and len(methods('/algoOrder'))==prev and not platform()['protected']) if local else (len(methods('/algoOrder'))==prev+1 and len(platform()['protected'])==1)
        print('CASE 11 local monitoring remained armed (no venue stop)' if local else 'CASE 11 protection repaired after external cancellation',flush=True)
        platform('pressure',enabled=True);call('wake')
        assert manage('lost','close')
        platform('pressure',enabled=False)
        assert flat()
        print('CASE 13 protective and closing requests remain available while over soft limit',flush=True)
        stop();start();bind(True)
        if local:
            assert place('noNativeStop')['state']=='filled'
            assert row()['local']
            platform('price',px=2399.9);wait(lambda:call('wake'))
            assert flat() and row()['state']=='已结束'
            platform('price',px=2500)
            print('CASE 10 native stop inapplicable, local breach liquidated strategy balance',flush=True)
        else:
            fault('noStop');prev=len(methods('/algoOrder'))
            assert place('unsafe')['state']=='filled'
            fault('')
            assert len(methods('/algoOrder'))==prev+3 and flat()
            assert any('紧急' in n for n in notices)
            print('CASE 10 only confirmed rejection repeated, unprotected exposure flattened',flush=True)
        fault('rejectTick')
        assert place('tick')['state']=='rejected'
        print('CASE 03b rejected tick not re-sent',flush=True)
        stop();start();bind(True)
        def resume_worker():
            worker.kill();assert worker.wait(timeout=3)<0
            os.close(writer);os.close(reader)
            start();bind(True)
        def reconcile():
            wait(lambda:call('wake'))
        def cleanup_order(id):
            manage(id,'close')
            assert flat()
        before=platform()['trades']
        barrier.write_text('armed')
        place('preflight',crash=True)
        wait(lambda:barrier.read_text()=='blocked')
        barrier.unlink()
        resume_worker()
        assert row()['id']=='preflight' and platform()['trades']==before
        advance(31000);reconcile()
        assert row()['orders'][0]['state']=='expired' and platform()['trades']==before
        manage('preflight','stop')
        print('CASE 08 interrupted after journal commit before wire, reconciled absent',flush=True)
        fault('crash')
        place('afterwire',crash=True)
        wait(lambda:platform()['trades']==before+1)
        resume_worker()
        reconcile()
        assert row()['orders'][0]['state']=='filled' and (row()['local'] if local else len(platform()['protected'])==1) and platform()['trades']==before+1
        cleanup_order('afterwire')
        print('CASE 09 interrupted after fill before receipt, recovered exactly once and protected',flush=True)
        before=platform()['trades']
        fault('miss')
        assert place('missing')['state']=='unknown'
        assert not call('wake')
        advance(31000);reconcile()
        assert row()['orders'][0]['state']=='expired' and platform()['trades']==before
        old_id=row()['orders'][0]['id']
        manage('missing','stop')
        # New explicit approval only. Never resubmit a prior intent on reconnect.
        assert place('newapproval')['state']=='filled'
        assert row()['orders'][0]['id']!=old_id and platform()['trades']==before+1
        cleanup_order('newapproval')
        print('CASE 05 not delivered, confirmed absent after thirty seconds and reconfirmed',flush=True)
        advance(61000)
        assert place('resting',True)['state']=='pending'
        fault('offline')
        assert not call('wake')
        advance(60000)
        before=len(methods('/order'))
        call('preview',plan('offline'),True)
        fault('');reconcile()
        assert row()['state']=='运行中' and len(methods('/order'))==before
        print('CASE 07 virtual 60s offline, reconcile before continuing',flush=True)
        platform('manualCancel')
        assert not call('wake')
        assert row()['state'] in ('已停止','已结束') and any('平台撤销' in n for n in notices)
        reconcile()
        assert len(methods('/order'))==before
        print('CASE 12 manual platform cancellation stops strategy and informs user',flush=True)
        advance(61000)
        platform('clock',ms=3000)
        assert place('clock3')['state']=='filled'
        assert any('时钟偏差' in n for n in notices)
        platform('clock',ms=0);cleanup_order('clock3')
        before=len(methods('/order'))
        platform('clock',ms=11000)
        place('clock11',fail=True)
        assert len(methods('/order'))==before
        platform('clock',ms=0)
        print('CASE 14 three-second warning and eleven-second opening blocked',flush=True)
        advance(61000)
        # A GTC trades part of its requested quantity, then reports an older NEW message.
        assert place('outoforder',limit='matched',partial=True)['state']=='partial'
        saved=row()['orders']
        assert float(saved[0]['filled'])>0
        platform('stale');reconcile();reconcile()
        assert row()['orders']==saved
        assert guarded(saved[0])
        cleanup_order('outoforder')
        print('CASE 06 partial, stale NEW, duplicate PARTIALLY_FILLED, no regression or extra stop',flush=True)
        advance(61000)
        assert place('credential')['state']=='filled'
        fault('auth')
        assert not call('wake')
        assert any('需要你处理' in n for n in notices)
        a=call('history')
        assert a['unverified'] and a['strategies'][0]['symbol']=='ETH' and (a['strategies'][0]['local'] if local else a['strategies'][0]['orders'][1]['state']=='pending')
        before=len(methods('/order'))
        call('preview',plan('denied'),True)
        assert len(methods('/order'))==before
        fault('');reconcile()
        assert not call('history')['unverified']
        fault('rate')
        assert not call('wake')
        before=len(platform()['events'])
        assert not call('wake')
        assert len(platform()['events'])==before
        advance(2000);reconcile()
        print('CASE 13b blocked by Retry-After, no new requests until server cooldown',flush=True)
        cleanup_order('credential')
        print('CASE 16 authentication failure surfaces last known holdings and protection, blocks opening',flush=True)
    run_recovery()
    assert call('disable')['ok']
    assert os.read(reader,1)==bytes([2])
    call('forgotten')
    assert call('binding')=='none'
    print('PASS IOC partial, global halt, expired close, disable',flush=True)
    stop()
    audit.flush()
    for item in root.rglob('*'):
        if item.is_file():noLeak(item.read_bytes())
    print('PASS no synthetic credentials in broker frames, ledger, errors, arguments or environment')
