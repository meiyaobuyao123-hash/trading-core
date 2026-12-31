// Never packaged. Fresh random service, no prompts and no queries for pre-existing items.
import Foundation
import Security
import LocalAuthentication

let name = "moneyagent.qa."+UUID().uuidString
let ctx = LAContext()
ctx.interactionNotAllowed = true
let base:[String:Any] = [
 kSecClass as String:kSecClassGenericPassword, kSecAttrAccount as String:name,
 kSecAttrService as String:name, kSecUseDataProtectionKeychain as String:true,
 kSecUseAuthenticationContext as String:ctx, kSecAttrSynchronizable as String:false
]
let payload=Data(UUID().uuidString.utf8)
var request=base
request[kSecAttrAccessible as String]=kSecAttrAccessibleWhenUnlockedThisDeviceOnly
request[kSecValueData as String]=payload
let create=SecItemAdd(request as CFDictionary,nil)
print("add",create)
guard create==errSecSuccess else {exit(1)}
var result:CFTypeRef?
var query=base
query[kSecReturnData as String]=true
let readStatus=SecItemCopyMatching(query as CFDictionary,&result)
let remove=SecItemDelete(base as CFDictionary)
print("read",readStatus,"delete",remove)
guard readStatus==errSecSuccess,remove==errSecSuccess,result as? Data==payload else {exit(2)}
