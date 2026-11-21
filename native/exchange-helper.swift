import AppKit
import Security
import Foundation

// 只通过匿名管道交付给受信Broker；禁止日志、参数或文件承载秘密。
func finish(_ object: [String: Any], _ code: Int32 = 0) -> Never {
    let data = (try? JSONSerialization.data(withJSONObject: object)) ?? Data("{}".utf8)
    FileHandle.standardOutput.write(data)
    exit(code)
}
guard CommandLine.arguments.count == 4 else { finish(["ok": false], 1) }
let operation = CommandLine.arguments[1]
let bundle = CommandLine.arguments[2]
let account = CommandLine.arguments[3]
guard ["com.wenruiwei.tradingagent.claude", "com.wenruiwei.tradingagent.deepseek"].contains(bundle),
      account.count < 150, account.range(of: "^[a-z0-9.-]+$", options: .regularExpression) != nil else { finish(["ok": false], 1) }
let service = bundle + ".trading"
let base: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: service, kSecAttrAccount as String: account,
    kSecAttrSynchronizable as String: false]

final class ConnectionPanel: NSObject, NSApplicationDelegate, NSWindowDelegate {
    var panel: NSWindow!
    var fields: [String: NSSecureTextField] = [:]
    var venue = ""
    func applicationDidFinishLaunching(_ notification: Notification) {
        let data = FileHandle.standardInput.readDataToEndOfFile()
        guard data.count < 8192, let input = try? JSONSerialization.jsonObject(with: data) as? [String: String],
              ["binance", "okx"].contains(input["venue"] ?? "") else { finish(["ok": false], 1) }
        venue = input["venue"]!
        panel = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 480, height: venue == "okx" ? 410 : 340),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
        panel.title = "连接交易所 · 安全输入"
        panel.delegate = self
        let stack = NSStackView(); stack.orientation = .vertical; stack.alignment = .leading; stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        panel.contentView!.addSubview(stack)
        NSLayoutConstraint.activate([stack.leadingAnchor.constraint(equalTo: panel.contentView!.leadingAnchor, constant: 24),
            stack.trailingAnchor.constraint(equalTo: panel.contentView!.trailingAnchor, constant: -24),
            stack.topAnchor.constraint(equalTo: panel.contentView!.topAnchor, constant: 24)])
        let headline = NSTextField(labelWithString: "仅用于本机只读连接")
        headline.font = .boldSystemFont(ofSize: 18); stack.addArrangedSubview(headline)
        let text = input["environment"] == "test" && venue == "binance" ? "测试网无法校验权限（测试网无真实资金）" : "请使用专用只读 Key，禁止提现权限。"
        let note = NSTextField(wrappingLabelWithString: text + "\n输入不会交给 Agent，校验后由你确认保存到钥匙串。")
        note.font = .systemFont(ofSize: 12); stack.addArrangedSubview(note)
        for (name, title) in [("apiKey", "API Key"), ("secret", "Secret"), ("passphrase", "Passphrase")].filter({ venue == "okx" || $0.0 != "passphrase" }) {
            stack.addArrangedSubview(NSTextField(labelWithString: title))
            let field = NSSecureTextField(); field.placeholderString = "手动粘贴 \(title)"; field.identifier = NSUserInterfaceItemIdentifier(name)
            field.translatesAutoresizingMaskIntoConstraints = false; field.widthAnchor.constraint(equalToConstant: 432).isActive = true
            fields[name] = field; stack.addArrangedSubview(field)
        }
        let buttons = NSStackView(); buttons.orientation = .horizontal; buttons.spacing = 12
        let cancel = NSButton(title: "取消", target: self, action: #selector(cancel)); cancel.keyEquivalent = "\u{1b}"
        let submit = NSButton(title: "校验连接", target: self, action: #selector(submit)); submit.keyEquivalent = "\r"
        buttons.addArrangedSubview(cancel); buttons.addArrangedSubview(submit); stack.addArrangedSubview(buttons)
        panel.center(); panel.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true)
    }
    @objc func cancel() { fields.values.forEach { $0.stringValue = "" }; finish(["canceled": true]) }
    @objc func submit() {
        var credential: [String: String] = [:]
        for (name, field) in fields {
            let value = field.stringValue
            guard !value.isEmpty, value.count <= 4096, !value.contains(where: { $0.isWhitespace }) else { NSSound.beep(); return }
            credential[name] = value
        }
        fields.values.forEach { $0.stringValue = "" }
        finish(["credential": credential])
    }
    func windowShouldClose(_ sender: NSWindow) -> Bool { cancel(); return false }
}

if operation == "collect" {
    let app = NSApplication.shared; app.setActivationPolicy(.accessory)
    let menu=NSMenu(); let edit=NSMenuItem(); let submenu=NSMenu(title:"编辑")
    for (title,action,key) in [("剪切","cut:","x"),("复制","copy:","c"),("粘贴","paste:","v"),("全选","selectAll:","a")] {
        submenu.addItem(NSMenuItem(title:title,action:Selector(action),keyEquivalent:key))
    }
    edit.submenu=submenu; menu.addItem(edit); app.mainMenu=menu
    let delegate = ConnectionPanel(); app.delegate = delegate; app.run(); exit(0)
}
switch operation {
case "get":
    var query = base; query[kSecMatchLimit as String] = kSecMatchLimitOne; query[kSecReturnData as String] = true
    var result: CFTypeRef?; let status = SecItemCopyMatching(query as CFDictionary, &result)
    if status == errSecItemNotFound { finish([:]) }
    guard status == errSecSuccess, let data = result as? Data,
          let object = try? JSONSerialization.jsonObject(with: data) as? [String: String] else { finish(["ok": false], 1) }
    finish(["credential": object])
case "put":
    let data = FileHandle.standardInput.readDataToEndOfFile()
    guard data.count < 16384, let object = try? JSONSerialization.jsonObject(with: data) as? [String: String],
          object["apiKey"] != nil, object["secret"] != nil, Set(object.keys).isSubset(of: ["apiKey", "secret", "passphrase"]) else { finish(["ok": false], 1) }
    var status = SecItemUpdate(base as CFDictionary, [kSecValueData as String: data] as CFDictionary)
    if status == errSecItemNotFound {
        var query = base; query[kSecValueData as String] = data
        query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        status = SecItemAdd(query as CFDictionary, nil)
    }
    guard status == errSecSuccess else { finish(["ok": false], 1) }; finish(["ok": true])
case "delete":
    let status = SecItemDelete(base as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else { finish(["ok": false], 1) }; finish(["ok": true])
default: finish(["ok": false], 1)
}
