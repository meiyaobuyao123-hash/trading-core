import AppKit
import Security
import CryptoKit
import Darwin
import MachO

// fd 3 goes directly to the isolated broker. fd 4 carries its decision.
// The parent has no reason to read either the secret or a generated private key.
// Only a completely unused exchange or a consumed broker reply can be reused.
enum PipePhase { case unchecked, empty, pending, consumed }
var phase = PipePhase.unchecked
func fail(_ status: Int32 = 65) -> Never {
    if phase == .empty { exit(81) }
    if phase == .consumed { exit(82) }
    exit(status)
}
func requirePipe(_ fd: Int32) {
    var s = stat()
    guard fstat(fd,&s) == 0, (s.st_mode & S_IFMT) == S_IFIFO else { fail() }
}
guard CommandLine.arguments.count == 5, ["1","2"].contains(CommandLine.arguments[4]) else { fail() }
let args = CommandLine.arguments
let operation = args[1], venue = args[2], environment = args[3]
guard ["load","create","forget"].contains(operation),
      ["hyperliquid","binance","okx","futu","fund"].contains(venue),
      ["demo","live"].contains(environment), !(venue=="fund" && environment=="demo")
else { fail() }
requirePipe(3); requirePipe(4)
let root = "/Applications/MoneyAgent.app/Contents/"
let ident = "com.wenruiwei.tradingagent.deepseek"
let parent = getppid()
// A command-line tool nested under Resources may inherit the enclosing .app
// as Bundle.main. Check dyld's actual executable path, not the bundle's GUI binary.
func ownExecutable() -> String? {
    var size: UInt32 = 0
    guard _NSGetExecutablePath(nil,&size) != 0, size>1, size<65536 else { return nil }
    var bytes = [CChar](repeating:0, count:Int(size))
    guard _NSGetExecutablePath(&bytes,&size)==0 else { return nil }
    return URL(fileURLWithPath:String(cString:bytes)).resolvingSymlinksInPath().path
}
func trustedParent() -> Data {
    var code: SecCode?
    var info: CFDictionary?
    var file: SecStaticCode?
    let opts = [kSecGuestAttributePid as String: NSNumber(value:parent)] as CFDictionary
    guard parent>1, getppid()==parent,
          ownExecutable() == root+"Resources/runtime/trading/pinned/renew-helper",
          SecCodeCopyGuestWithAttributes(nil,opts,[],&code) == errSecSuccess, let code,
          SecCodeCheckValidity(code,[],nil) == errSecSuccess,
          SecCodeCopyStaticCode(code,[],&file) == errSecSuccess, let file,
          SecCodeCopySigningInformation(file,SecCSFlags(rawValue:kSecCSSigningInformation),&info) == errSecSuccess,
          let dict=info as? [String:Any], dict[kSecCodeInfoIdentifier as String] as? String == ident,
          let exe=dict[kSecCodeInfoMainExecutable as String] as? URL,
          exe.resolvingSymlinksInPath().path==root+"MacOS/deepseek-harness-desktop",
          let cd=dict[kSecCodeInfoUnique as String] as? Data,cd.count>=20 else { fail(77) }
    return cd
}
let fingerprint=trustedParent()
if operation == "create" { phase = .empty }
func item(_ account:String)->[String:Any] {
    var q:[String:Any] = [kSecClass as String:kSecClassGenericPassword,
     kSecAttrService as String:ident+".trade.renewal",
     kSecAttrAccount as String:account,
     kSecAttrSynchronizable as String:false]
    #if !PERSONAL
    q[kSecUseDataProtectionKeychain as String]=true
    #endif
    return q
}
func selector(_ name:String)->[String:Any] {
    var q=item(name)
    q[kSecUseAuthenticationUI as String]=kSecUseAuthenticationUIFail
    return q
}
func read(_ name:String)->Data? {
    var q=item(name),result:CFTypeRef?
    q[kSecUseAuthenticationUI as String]=kSecUseAuthenticationUIFail
    q[kSecReturnData as String]=true
    let status=SecItemCopyMatching(q as CFDictionary,&result)
    if status == errSecItemNotFound { return nil }
    guard status==errSecSuccess, let data=result as? Data else { fail(70) }
    return data
}
func add(_ name:String,_ bytes:Data){
    var q=item(name)
    q[kSecAttrAccessible as String]=kSecAttrAccessibleWhenUnlockedThisDeviceOnly
    #if PERSONAL
    // Restrict the login keychain ACL to this exact pinned executable.
    var me:SecTrustedApplication?
    var access:SecAccess?
    guard SecTrustedApplicationCreateFromPath(nil,&me)==errSecSuccess, let me,
          SecAccessCreate("MoneyAgent 交易" as CFString,[me] as CFArray,&access)==errSecSuccess,
          let access else {fail(70)}
    q[kSecAttrAccess as String]=access
    #endif
    q[kSecValueData as String]=bytes
    guard SecItemAdd(q as CFDictionary,nil)==errSecSuccess else { fail(70) }
}
func ask(_ title:String, _ message:String, _ ok:String, _ field:NSView?=nil) {
    let _ = NSApplication.shared
    NSApp.setActivationPolicy(.accessory)
    let alert=NSAlert()
    alert.messageText=title;alert.informativeText=message
    alert.accessoryView=field
    alert.addButton(withTitle:"取消");alert.addButton(withTitle:ok)
    NSApp.activate(ignoringOtherApps:true)
    if let field {alert.window.initialFirstResponder=field}
    guard alert.runModal() == .alertSecondButtonReturn else {
        if phase == .pending { decision(1) } // consume the pending wallet check, never persist on cancel
        fail(1)
    }
}
let pinned=read("parent-v1")
if pinned != fingerprint {
    ask("是否允许这个版本的 MoneyAgent 使用交易凭证","只有在你刚安装或更新本机个人版时才应允许。","允许")
    guard trustedParent()==fingerprint else {fail(77)}
    if pinned == nil { add("parent-v1",fingerprint) }
    else {
        guard SecItemUpdate(selector("parent-v1") as CFDictionary,[kSecValueData as String:fingerprint] as CFDictionary)==errSecSuccess else { fail(70) }
    }
}
let slot=venue+"."+environment+"."+args[4]
let label=venue+" · "+(environment=="live" ? "实盘" : "平台模拟")
func secure(_ title:String)->String {
    let field=NSSecureTextField(frame:NSRect(x:0,y:0,width:380,height:26))
    defer {field.stringValue=""}
    ask(label,title,"继续",field)
    let value=field.stringValue
    guard !value.isEmpty, value.utf8.count<=4096, !value.contains(where:{$0.isNewline}) else {fail()}
    return value
}
func walletRegistration(){
    // Only the derived address comes back. The private material never enters a UI field.
    var poller=pollfd(fd:4,events:Int16(POLLIN),revents:0)
    var bytes=[UInt8](repeating:0,count:42)
    guard poll(&poller,1,15000)>0,Darwin.read(4,&bytes,42)==42,
          let address=String(bytes:bytes,encoding:.ascii),
          address.range(of:"^0x[0-9a-fA-F]{40}$",options:.regularExpression) != nil else {fail(71)}
    let field=NSTextView(frame:NSRect(x:0,y:0,width:420,height:45))
    field.isEditable=false;field.isSelectable=true;field.string=address
    ask(label,"在平台 API 页面授权此地址，核对环境与主账户。","已授权",field)
}
func decision(_ value:UInt8){
    var poller=pollfd(fd:4,events:Int16(POLLIN),revents:0), byte:UInt8=0
    guard poll(&poller,1,60000)>0,Darwin.read(4,&byte,1)==1 else {fail(71)}
    if phase == .pending { phase = .consumed }
    guard byte==value,trustedParent()==fingerprint else {fail(71)}
}
func deliver(_ data:inout Data){
    guard trustedParent()==fingerprint,data.count<16384 else {fail()}
    if phase == .empty { phase = .pending }
    let fd=FileHandle(fileDescriptor:3,closeOnDealloc:false)
    do {try fd.write(contentsOf:data);try fd.write(contentsOf:Data([10]))}catch{fail(74)}
}
func run(){
    if operation=="forget" {
        decision(2)
        ask("停用 "+label,"删除后本机不能再撤单。请先核对仍在的止损和持仓，并到平台撤销对应的授权。","删除本机交易凭证")
        guard SecItemDelete(selector(slot) as CFDictionary)==errSecSuccess else { fail(70) }
        return
    }
    if operation=="load" {
        guard var data=read(slot) else {fail(66)}
        defer{data.resetBytes(in:0..<data.count)}
        deliver(&data)
        return
    }
    let replacing=read(slot) != nil
    var values=[String:String]()
    var presentWallet=false
    switch venue {
    case "binance":
        if environment=="live" {
            let key=Curve25519.Signing.PrivateKey()
            let der=Data([0x30,0x2a,0x30,0x05,0x06,0x03,0x2b,0x65,0x70,0x03,0x21,0])+key.publicKey.rawRepresentation
            let pem="-----BEGIN PUBLIC KEY-----\n"+der.base64EncodedString()+"\n-----END PUBLIC KEY-----"
            let publicField=NSTextView(frame:NSRect(x:0,y:0,width:420,height:80))
            publicField.isEditable=false;publicField.string=pem;publicField.isSelectable=true
            ask(label,"请先开通合约账户，再登记下列公钥，授权现货和合约交易。","已登记公钥",publicField)
            values["seed"]=key.rawRepresentation.base64EncodedString()
        } else {values["secret"]=secure("模拟环境专用 Secret")}
        values["api"]=secure("对应的 API Key")
    case "hyperliquid":
        values["owner"]=secure("主账户公开地址")
        var bytes=Data(count:32)
        guard bytes.withUnsafeMutableBytes({SecRandomCopyBytes(kSecRandomDefault,32,$0.baseAddress!)})==errSecSuccess else {fail(70)}
        values["seed"]=bytes.base64EncodedString()
        bytes.resetBytes(in:0..<bytes.count)
        presentWallet=true
    case "okx":
        values["api"]=secure("API Key")
        values["secret"]=secure("Secret")
        values["passphrase"]=secure("API 口令")
    default:fail(69)
    }
    guard var data=try? JSONSerialization.data(withJSONObject:values) else {fail()}
    values.removeAll()
    defer{data.resetBytes(in:0..<data.count)}
    deliver(&data)
    if presentWallet {walletRegistration()}
    decision(1)
    if replacing {
        guard SecItemUpdate(selector(slot) as CFDictionary,[kSecValueData as String:data] as CFDictionary)==errSecSuccess else { fail(70) }
    } else { add(slot,data) }
}
run()
