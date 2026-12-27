"""Packaged public broker and a test-namespace copy of the account broker.
Empty environment, no native helper or network. All records synthetic."""
import fcntl, json, os, select, shutil, subprocess, tempfile, time, urllib.parse, uuid, sys
from pathlib import Path

if not __debug__:sys.exit(64)
base=Path(__file__).resolve().parents[1]
node=shutil.which('node')
block='globalThis.fetch=globalThis.WebSocket=()=>{throw Error("offline")}'
cmd=[node,'--import','data:text/javascript,'+urllib.parse.quote(block)]
def pipe():
    pair=os.pipe()
    lifted=tuple(fcntl.fcntl(fd,fcntl.F_DUPFD_CLOEXEC,21) for fd in pair)
    for fd in pair:os.close(fd)
    return lifted
def line(stream):
    assert select.select([stream],[],[],6)[0]
    raw=stream.readline(16385)
    assert raw.endswith(b'\n') and len(raw)<=16384
    return json.loads(raw)
def encode(o):
    return (json.dumps(o)+'\n').encode()
test_id='com.wenruiwei.tradingagent.deepseek.test'
def account(root):
    assert root.parent==(base/'.build').resolve() and root.name.startswith('qa-overview-')
    assert not (root/'missing-helper').exists()
    return subprocess.Popen(cmd+[str(root/'test-broker.mjs'),str(root),test_id,str(root/'missing-helper')],
        env={},cwd=root,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)
with tempfile.TemporaryDirectory(dir=base/'.build',prefix='qa-overview-') as directory:
    root=Path(directory).resolve()
    # Keep the three compiled identity checks in sync, including NativeCredentials.
    # Never launch with the release identifier or change the release bundle.
    template=(base/'dist/broker.mjs').read_text()
    old_literal=json.dumps(test_id.removesuffix('.test'))
    assert template.count(old_literal)==3 and test_id not in template
    fixture=template.replace(old_literal,json.dumps(test_id))
    assert old_literal not in fixture and fixture.count(test_id)==3
    with (root/'test-broker.mjs').open('x') as f:
        f.write(fixture)
    data=root/'trading'
    data.mkdir(mode=0o700)
    synthetic='CANARY-NOT-FOR-THE-MODEL'
    c=dict(id=synthetic,venue='binance',kind='spot',environment='test',alias='演示',state='connected')
    s=dict(connectionId=synthetic,fetchedAt=int(time.time()*1000),partial=False,orders=[],balances=[dict(asset='TEST',free='12')],positions=[],warnings=[synthetic])
    (data/'connections.json').write_bytes(encode(dict(schemaVersion=1,connections=[c],snapshots=[s])))
    user=account(root)
    req,push=pipe()
    out,reply=pipe()
    ctrl,stop=pipe()
    feed,ack=pipe()
    inspect,emit=pipe()
    pid=os.posix_spawn(node,cmd+[str(base/'dist/public-broker.mjs'),str(root)],{'MONEYAGENT_SUMMARY':'1'},
        file_actions=[(os.POSIX_SPAWN_DUP2,src,dest) for src,dest in [(req,3),(reply,4),(ctrl,0),(feed,11),(emit,12)]])
    for fd in req,reply,ctrl,feed,emit:os.close(fd)
    answer=os.fdopen(out,'rb',buffering=0)
    reader=os.fdopen(inspect,'rb',buffering=0)
    def private(op,**params):
        msg=dict(method='externalHoldings',id='----'+uuid.uuid4().hex,args=[dict(op=op,**params)])
        user.stdin.write(encode(msg));user.stdin.flush()
        return line(user.stdout)
    def query(args,allowed):
        os.write(push,encode(dict(method='account_overview',id='audit',args=args)))
        if not allowed:
            assert 'error' in line(answer)
            assert not select.select([reader],[],[],.05)[0]
            return
        msg=line(reader)
        assert set(msg)=={'section','id'} and msg['section']==args.get('section','all')
        result=private('summary',section=msg['section'])['result']
        assert synthetic not in json.dumps(result)
        os.write(ack,encode(dict(id=msg['id'],value=result)))
        return line(answer)['result']
    def shutdown():
        user.stdin.close()
        assert user.wait(timeout=8)==0
        user.stdout.close()
    try:
        assert query({},True)==dict(state='没有打开')
        for bad in [{'section':'uid'},{'op':'share'},{'enabled':True},{'section':'all','extra':False}]:
            query(bad,False)
        assert 'error' in private('share',enabled=True,securities=True)
        assert query({},True)==dict(state='没有打开')
        assert private('share',enabled=True,securities=False,approved=True)['result']['enabled']
        assert query({'section':'balances'},True)['accounts'][0]['balances']==[dict(asset='TEST',free='12')]
        assert 'balances' not in query({'section':'positions'},True)['accounts'][0]
        shutdown()
        user=account(root)
        assert private('privacy')['result']==dict(enabled=True,securities=False)
        assert 'securities' not in query({},True)
        assert not private('share',enabled=False,securities=True,approved=True)['result']['securities']
        assert query({},True)==dict(state='没有打开')
    finally:
        os.close(stop);os.close(push);os.close(ack);reader.close();answer.close()
        shutdown()
        assert os.waitpid(pid,0)[1]==0
print('双进程摘要隔离通过 · 默认关闭、拒绝注入、明确授权、持久化、分项、最小披露、撤回')
