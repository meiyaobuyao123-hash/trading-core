"""Exercise the compiled private history channel without account access or network."""
import fcntl
import json
import os
from pathlib import Path
import select
import shutil
import signal
import tempfile
import urllib.parse
import uuid
from contextlib import contextmanager

if not __debug__:
    raise SystemExit(64)

@contextmanager
def broker(name):
    ends, actions, sources = {}, [], []
    for fd in (0, 1, 3, 4, 9, 10):
        r, w = os.pipe()
        child, parent = (r, w) if fd in (0, 3, 9) else (w, r)
        high = fcntl.fcntl(child, fcntl.F_DUPFD_CLOEXEC, 20)
        os.close(child)
        actions.append((os.POSIX_SPAWN_DUP2, high, fd))
        sources.append(high)
        ends[fd] = os.fdopen(parent, 'wb' if child == r else 'rb', buffering=0)
    def send(fd, packet):
        line = json.dumps(packet).encode()+b'\n'
        assert ends[fd].write(line) == len(line)
    def read(fd):
        assert select.select([ends[fd]], [], [], 8)[0], f'timeout {fd}'
        row = ends[fd].readline(32769)
        assert row.endswith(b'\n') and len(row) <= 32768
        return json.loads(row)
    node = shutil.which('node')
    with tempfile.TemporaryDirectory() as work:
        (Path(work)/'logs').mkdir()
        js = "globalThis.fetch=async()=>process.exit(69)"
        cmd = [node, '--import', 'data:text/javascript,'+urllib.parse.quote(js),
               str(Path('dist', name+'-broker.mjs').resolve()), str(Path(work).resolve()), 'isolated']
        pid = os.posix_spawn(node, cmd, {'MONEYAGENT_QUOTES':'1','MONEYAGENT_MODULES':'["futu"]'}, file_actions=actions)
        for fd in sources:
            os.close(fd)
        try:
            yield send, read
        finally:
            for end in ends.values():
                end.close()
            if not os.waitpid(pid, os.WNOHANG)[0]:
                os.kill(pid, signal.SIGTERM)
                os.waitpid(pid, 0)

with broker('public') as (send, read):
    send(0, {'seq':1,'input':{'op':'planManual','values':[36,15,50,40,10]}})
    assert 'result' in read(1)
    item = dict(id='stock:1234:0:AAPL', symbol='US.AAPL', currency='USD',
                kind='equity', environment='live', amount='1234.5')
    send(0, {'seq':2,'input':{'op':'planReview','items':[item],'ignored':[]}})
    req = read(10)
    uid = str(uuid.UUID(req['id']))
    assert req == {'id':uid,'kind':'planDays','code':'US.AAPL'}
    send(9, {'id':uid,'days':[100]*1095+[50]})
    assert read(1)['result']['draft']['estimated']=='30'
    send(3, {'id':'50','method':'planDays','args':{'code':'US.AAPL'}})
    assert 'error' in read(4)
with broker('data') as (send, read):
    for extra in ({}, {'amount':'1234.5'}):
        uid = str(uuid.uuid4())
        send(9, {'id':uid,'kind':'planDays','code':'US.AAPL',**extra})
        assert read(10) == {'id':uid,'error':True}
print('planning pipes OK: minimal request, 1096 closes, model isolation, disconnected and extra-field rejection')
