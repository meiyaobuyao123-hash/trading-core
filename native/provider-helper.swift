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
guard CommandLine.arguments.count == 3 else { exit(2) }
let operation = CommandLine.arguments[1], name = CommandLine.arguments[2]
guard name=="binance-equity" || name=="hypertracker" || name=="fund" else { exit(2) }
@_silgen_name("proc_pidpath")
func executablePath(_ pid: Int32, _ buf: UnsafeMutableRawPointer, _ length: UInt32) -> Int32
var exe = [CChar](repeating: 0, count: 4096)
guard isatty(STDOUT_FILENO) == 0, executablePath(getppid(), &exe, 4096)>0,
      String(cString:exe)=="/Applications/MoneyAgent.app/Contents/Resources/runtime/node/bin/node",
      executablePath(getpid(), &exe, 4096)>0, String(cString:exe)=="/Applications/MoneyAgent.app/Contents/Resources/runtime/trading/pinned/provider-helper" else {exit(2)}
func valid(_ value:String)->Bool {
    if name=="fund" {
        return value.utf8.count<=8192 && (try? JSONSerialization.jsonObject(with:Data(value.utf8))) is [String:Any]
    }
    return !value.isEmpty && value.utf8.count <= 1024 && value.utf8.allSatisfy({$0>32 && $0<127})
}
let base:[String:Any] = [kSecClass as String:kSecClassGenericPassword,
  kSecAttrService as String:"com.wenruiwei.tradingagent.deepseek.data-providers",
  kSecAttrAccount as String:name,kSecAttrSynchronizable as String:false]
func runPanel()->Never {
    let app=NSApplication.shared
    app.setActivationPolicy(.accessory)
    app.activate(ignoringOtherApps:true)
    if name=="fund" && operation=="qr" {
        guard let line=readLine(),let json=try? JSONSerialization.jsonObject(with:Data(line.utf8)) as? [String:Any],
              let raw=json["url"] as? String,raw.hasPrefix("https://trade.5ifund.com/accountDomain/ifundskillsscanauth.html?sessionId="),
              let expires=json["expires"] as? Double,let code=CIFilter(name:"CIQRCodeGenerator") else {finish("invalid")}
        code.setValue(Data(raw.utf8),forKey:"inputMessage")
        guard let ci=code.outputImage?.transformed(by:CGAffineTransform(scaleX:5,y:5)) else {finish("invalid")}
        let rep=NSCIImageRep(ciImage:ci)
        let image=NSImage(size:rep.size)
        image.addRepresentation(rep)
        let alert=NSAlert()
        alert.messageText="授权查看爱基金场外基金持仓"
        let preview=NSImageView(frame:NSRect(x:0,y:0,width:260,height:260))
        preview.image=image
        alert.accessoryView=preview
        alert.addButton(withTitle:"取消")
        let timer=Timer.scheduledTimer(withTimeInterval:1,repeats:true){_ in
            let seconds=Int(expires/1000-Date().timeIntervalSince1970)
            if seconds<=0 {app.abortModal();return}
            alert.informativeText="1. 打开爱基金  2. 扫码  3. 在手机确认授权。剩余 \(seconds) 秒。"
        }
        DispatchQueue.global().async{
           _=readLine()
           DispatchQueue.main.async{app.abortModal()}
        }
        timer.fire()
        reply(["state":"visible"])
        _=alert.runModal()
        finish("closed")
    }
    if operation=="confirm" {
        let alert=NSAlert()
        alert.messageText="删除这项数据授权？"
        alert.informativeText="断开后停止查询，可以稍后重新连接。"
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
    label(name=="binance-equity" ? "币安股票报价" : "录入HyperTracker Key",204,16).font=NSFont.boldSystemFont(ofSize:16)
    _=label("API Key",173)
    let field=NSSecureTextField(frame:NSRect(x:22,y:137,width:396,height:34))
    field.cell?.usesSingleLineMode=true
    window.contentView?.addSubview(field)
    label(name=="binance-equity" ? "请在币安建只读 Key，不要打开交易和提现" : "只保存在这台 Mac 的钥匙串里，不交给 AI。",98,12).textColor = .secondaryLabelColor
    let error=label("",65,12)
    error.textColor = .systemRed
    final class Controller:NSObject,NSWindowDelegate {
        var submit:(()->Void)?
        @objc func send(){submit?()}
        @objc func cancel(){finish("cancel")}
        func windowWillClose(_ n:Notification){finish("cancel")}
    }
    let controller=Controller()
    window.delegate=controller
    func button(_ s:String,_ action:Selector,_ x:CGFloat,_ y:CGFloat,_ w:CGFloat)->NSButton{
        let b=NSButton(title:s,target:controller,action:action)
        b.frame=NSRect(x:x,y:y,width:w,height:34)
        window.contentView?.addSubview(b)
        return b
    }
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
                error.stringValue=result=="invalid" ? "HyperTracker不认这个 Key，请重新录入":(result=="denied" ? "这个 Key 没有这项数据的权限":"检查或保存失败，请重试")
                save.isEnabled=true;field.isEnabled=true
            }
        }
    }
    window.center();window.makeKeyAndOrderFront(nil);window.makeFirstResponder(field)
    withExtendedLifetime(controller){app.run()}
    exit(1)
}
switch operation {
case "prompt","confirm","qr":runPanel()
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
