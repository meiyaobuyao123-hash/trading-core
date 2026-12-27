"""Compile a separate, import-only probe and operate entirely inside a temporary home."""
from pathlib import Path
import json, os, stat, subprocess, tempfile, uuid

repo=Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(prefix='test-import-only-') as path:
    root=Path(path)
    binary=root/'probe'
    subprocess.run(['/usr/bin/xcrun','swiftc','-D','THS_TEST','-module-cache-path',str(repo/'.build/clang'),str(repo/'native/data-helper.swift'),'-o',str(binary)],check=True)
    env={'PATH':'/usr/bin:/bin','HOME':str(root/'irrelevant')}
    file=root/'.hithink-finance/auth/production/auth.json'
    def load():
        r=subprocess.run([binary,'import'],cwd=root,env=env,capture_output=True,check=True)
        assert not r.stderr
        return json.loads(r.stdout)
    def missing():
        assert load()==dict(state='missing',value='')
    missing()
    key='SYNTHETIC_'+uuid.uuid4().hex
    body=dict(schema_version=2,environment='production',active_method='api-key',
              credentials={'api-key':dict(known_state='available',secret={'api_key':key})})
    file.parent.mkdir(parents=True)
    file.write_text(json.dumps(body))
    file.chmod(0o600)
    def snapshot():
        s=file.stat()
        return (file.read_bytes(),stat.S_IMODE(s.st_mode),s.st_mtime_ns)
    before=snapshot()
    assert load()==dict(state='found',value=key)
    assert before==snapshot()
    assert subprocess.run([binary,'import',file],cwd=root,env=env,capture_output=True).returncode!=0
    file.chmod(0o644)
    missing()
    file.chmod(0o600)
    other=root/'other'
    file.rename(other)
    file.symlink_to(other)
    missing()
    file.unlink()
    os.link(other,file)
    missing()
    file.unlink()
    file.mkdir()
    missing()
    file.rmdir()
    other.rename(file)
    prod=file.parent
    prod.rename(root/'testdir')
    prod.symlink_to(root/'testdir')
    missing()
    prod.unlink()
    (root/'testdir').rename(prod)
    assert before==snapshot()
    for s in ('', '{','{}',json.dumps(body)+' '*1048576,json.dumps(body).replace(key,'invalid with space')):
        file.write_text(s)
        missing()
    print('isolated import 13/13 (including unchanged file, no extra path, every unsafe fixture rejected)')
