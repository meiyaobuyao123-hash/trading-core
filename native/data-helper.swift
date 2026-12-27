import AppKit
import Foundation
import Security
import LocalAuthentication
import Darwin

// Private stdin/stdout pipes to the data broker, never API arguments or diagnostics.
func reply(_ response: [String:String]) {
    guard var data = try? JSONSerialization.data(withJSONObject: response) else { exit(2) }
    data.append(10)
    FileHandle.standardOutput.write(data)
}
func finish(_ state:String,_ value:String = "") -> Never {
    reply(["state":state, "value":value])
    exit(0)
}
guard CommandLine.arguments.count == 2 else { exit(2) }
let operation = CommandLine.arguments[1]
#if THS_TEST
let userHome = FileManager.default.currentDirectoryPath
#else
@_silgen_name("proc_pidpath")
func executablePath(_ pid: Int32, _ buf: UnsafeMutableRawPointer, _ length: UInt32) -> Int32
var exe = [CChar](repeating: 0, count: 4096)
guard isatty(STDOUT_FILENO) == 0, executablePath(getppid(), &exe, 4096)>0,
      String(cString:exe)=="/Applications/MoneyAgent.app/Contents/Resources/runtime/node/bin/node",
      executablePath(getpid(), &exe, 4096)>0, String(cString:exe)=="/Applications/MoneyAgent.app/Contents/Resources/runtime/trading/node_modules/@trading-agent/trading-core/dist/data-helper",
      let pw = getpwuid(getuid()) else { exit(2) }
let userHome = String(cString:pw.pointee.pw_dir)
#endif

func valid(_ value:String)->Bool {
    !value.isEmpty && value.utf8.count <= 1024 && value.utf8.allSatisfy({$0>32 && $0<127})
}
func legacy() -> Never {
    // Anchor traversal at the account directory. No path argument, HOME or symlink.
    var dir = open(userHome,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC)
    guard dir >= 0 else { finish("missing") }
    for part in [".hithink-finance","auth","production"] {
        let next=openat(dir,part,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC)
        close(dir)
        guard next >= 0 else { finish("missing") }
        dir=next
    }
    let fd=openat(dir,"auth.json",O_RDONLY|O_NOFOLLOW|O_CLOEXEC|O_NONBLOCK)
    close(dir)
    var info=stat()
    guard fd>=0,fstat(fd,&info)==0, (info.st_mode & S_IFMT)==S_IFREG,info.st_uid==getuid(),
          info.st_nlink==1,info.st_mode & 0o077 == 0,info.st_size>0,info.st_size<=1048576 else { finish("missing") }
    struct File: Decodable {
        struct Entry: Decodable { struct Secret:Decodable{let api_key:String}; let secret:Secret }
        struct Map: Decodable { enum CodingKeys:String,CodingKey{case item="api-key"}; let item:Entry }
        let credentials: Map
    }
    let handle=FileHandle(fileDescriptor:fd,closeOnDealloc:true)
    guard let data=try? handle.read(upToCount:1048577),data.count==info.st_size,
          let file=try? JSONDecoder().decode(File.self,from:data) else { finish("missing") }
    let value=file.credentials.item.secret.api_key
    guard valid(value) else { finish("missing") }
    finish("found",value)
}
if operation=="import" { legacy() }
#if THS_TEST
finish("missing")
#else
let base:[String:Any] = [kSecClass as String:kSecClassGenericPassword,
  kSecAttrService as String:"com.wenruiwei.tradingagent.deepseek.data",
  kSecAttrAccount as String:"ths",kSecAttrSynchronizable as String:false]
func runPanel()->Never {
    let app=NSApplication.shared
    app.setActivationPolicy(.accessory)
    app.activate(ignoringOtherApps:true)
    if operation=="confirm" {
        let alert=NSAlert()
        alert.messageText="删除同花顺 Key？"
        alert.informativeText="删除后，AI 就不能查 A 股了。可以随时重新录入。"
        alert.addButton(withTitle:"取消")
        alert.addButton(withTitle:"删除")
        finish(alert.runModal() == .alertSecondButtonReturn ? "confirmed":"cancel")
    }
    let window=NSPanel(contentRect:NSRect(x:0,y:0,width:440,height:250),styleMask:[.titled,.closable],backing:.buffered,defer:false)
    window.title="MoneyAgent"
    window.isReleasedWhenClosed=false
    window.appearance=NSAppearance(named:.aqua)
    func label(_ s:String,_ y:CGFloat,_ size:CGFloat=13)->NSTextField{
        let f=NSTextField(labelWithString:s)
        f.font=NSFont.systemFont(ofSize:size)
        f.frame=NSRect(x:22,y:y,width:400,height:24)
        window.contentView?.addSubview(f)
        return f
    }
    label("录入同花顺 Key",204,16).font=NSFont.boldSystemFont(ofSize:16)
    _=label("API Key",173)
    let field=NSSecureTextField(frame:NSRect(x:22,y:137,width:396,height:34))
    field.cell?.usesSingleLineMode=true
    window.contentView?.addSubview(field)
    label("只保存在这台 Mac 的钥匙串里，不交给 AI。",98,12).textColor = .secondaryLabelColor
    let error=label("",65,12)
    error.textColor = .systemRed
    final class Controller:NSObject,NSWindowDelegate {
        var submit:(()->Void)?
        @objc func send(){submit?()}
        @objc func cancel(){finish("cancel")}
        func windowWillClose(_ n:Notification){finish("cancel")}
        @objc func guide(){
            NSWorkspace.shared.open(URL(string:"https://fuyao.aicubes.cn/admin/")!)
        }
    }
    let controller=Controller()
    window.delegate=controller
    func button(_ s:String,_ action:Selector,_ x:CGFloat,_ y:CGFloat,_ w:CGFloat)->NSButton{
        let b=NSButton(title:s,target:controller,action:action)
        b.frame=NSRect(x:x,y:y,width:w,height:34)
        window.contentView?.addSubview(b)
        return b
    }
    let guide=button("去同花顺查看 Key",#selector(Controller.guide),288,96,136)
    guide.isBordered=false
    guide.contentTintColor = .systemBlue
    button("取消",#selector(Controller.cancel),223,18,76).keyEquivalent="\u{1b}"
    let save=button("保存并检查",#selector(Controller.send),300,18,120)
    save.keyEquivalent="\r"
    controller.submit={
        let value=field.stringValue.trimmingCharacters(in:.whitespacesAndNewlines)
        guard valid(value) else {error.stringValue="请检查输入格式";return}
        save.isEnabled=false;field.isEnabled=false
        error.stringValue="正在检查…"
        reply(["state":"candidate","value":value])
        DispatchQueue.global().async{
            guard let result=readLine() else { exit(1) }
            DispatchQueue.main.async{
                if result=="ok" {field.stringValue="";finish("ok")}
                error.stringValue=result=="invalid" ? "同花顺不认这个 Key，请重新录入":(result=="denied" ? "这个 Key 没有这项数据的权限":"检查或保存失败，请重试")
                save.isEnabled=true;field.isEnabled=true
            }
        }
    }
    window.center();window.makeKeyAndOrderFront(nil);window.makeFirstResponder(field)
    withExtendedLifetime(controller){app.run()}
    exit(1)
}
switch operation {
case "prompt","confirm":runPanel()
case "read":
    var query=base
    query[kSecReturnData as String]=true
    let context=LAContext()
    context.interactionNotAllowed=true
    query[kSecUseAuthenticationContext as String]=context
    var ref:CFTypeRef?
    let status=SecItemCopyMatching(query as CFDictionary,&ref)
    if status==errSecItemNotFound {finish("missing")}
    guard status==errSecSuccess,let d=ref as? Data,let value=String(data:d,encoding:.utf8),valid(value) else {finish("locked")}
    finish("found",value)
case "save":
    guard let value=readLine(),valid(value) else {finish("invalid")}
    var q=base
    let fields=[kSecValueData as String:Data(value.utf8)]
    q[kSecValueData as String]=fields[kSecValueData as String]
    q[kSecAttrAccessible as String]=kSecAttrAccessibleWhenUnlockedThisDeviceOnly
    var result=SecItemAdd(q as CFDictionary,nil)
    if result==errSecDuplicateItem {result=SecItemUpdate(base as CFDictionary,fields as CFDictionary)}
    finish(result==errSecSuccess ? "ok":"failed")
case "remove":
    let result=SecItemDelete(base as CFDictionary)
    finish(result==errSecSuccess || result==errSecItemNotFound ? "ok":"failed")
default:exit(2)
}
#endif
