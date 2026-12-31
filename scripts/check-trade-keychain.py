"""Use the helper's exact storage functions, in a new synthetic namespace only."""
import json, shutil, subprocess, tempfile, uuid
from pathlib import Path
source = (Path(__file__).resolve().parents[1]/'native/trade-helper.swift').read_text()
functions = source[source.index('func item('):source.index('func ask(')]
with tempfile.TemporaryDirectory() as d:
    base=Path(d)
    probe=base/'probe.swift'
    probe.write_text('import Security\nimport Foundation\nlet ident='+json.dumps('moneyagent.synthetic.'+uuid.uuid4().hex)+'''
func fail(_ n: Int32 = 65) -> Never { exit(n) }
''' + functions + '''
guard ident.hasPrefix("moneyagent.synthetic.") else {exit(51)}
let data=Data("random-namespace-test".utf8)
switch CommandLine.arguments[1] {
case "new": add("test-only",data)
case "again": guard read("test-only")==data else {exit(52)}
case "cleanup":
    guard SecItemDelete(selector("test-only") as CFDictionary)==errSecSuccess,
          read("test-only")==nil else {exit(53)}
default: exit(54)
}
''')
    a=base/'one/trade-helper'
    b=base/'two/trade-helper'
    a.parent.mkdir()
    b.parent.mkdir()
    subprocess.run(['xcrun','swiftc','-D','PERSONAL','-module-cache-path',str(base/'modules'),probe,'-o',a],check=True)
    shutil.copy2(a,b)
    assert a.read_bytes()==b.read_bytes()
    subprocess.run([a,'new'],check=True,timeout=15)
    try:
        subprocess.run([b,'again'],check=True,timeout=15)
    finally:
        subprocess.run([a,'cleanup'],check=True,timeout=15)
    print("PASS only synthetic namespace, identical helper, noninteractive read and cleanup")
