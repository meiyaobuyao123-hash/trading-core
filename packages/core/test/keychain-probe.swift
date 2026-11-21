import Foundation
import Security
let op=CommandLine.arguments[1],account=CommandLine.arguments[2]
let base:[String:Any]=[kSecClass as String:kSecClassGenericPassword,kSecAttrService as String:"com.wenruiwei.tradingagent.claude.trading.selftest",kSecAttrAccount as String:account]
var status:OSStatus=errSecParam
if op=="create"{var item=base;item[kSecValueData as String]=Data(UUID().uuidString.utf8);status=SecItemAdd(item as CFDictionary,nil)}
if op=="read"{var q=base;q[kSecReturnData as String]=true;var value:CFTypeRef?;status=SecItemCopyMatching(q as CFDictionary,&value);value=nil}
if op=="delete"{status=SecItemDelete(base as CFDictionary)}
print("{\"ok\":\(status==errSecSuccess),\"status\":\(status)}")
