import Foundation
import Security
import UIKit
import Capacitor

/// Hardware-backed iOS Keychain credential plugin using `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`
/// (never synced to iCloud/backups) and a `UserDefaults` first-launch sentinel to purge stale
/// Keychain items if the user previously uninstalled and reinstalled the app.
@objc(MiSecureStoragePlugin)
public class MiSecureStoragePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MiSecureStoragePlugin"
    public let jsName = "MiSecureStorage"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "get", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise)
    ]

    private let serviceName = "dev.cmwang.mibandpulse.credentials"
    private let installSentinelKey = "miband_pulse_keychain_initialized_v1"

    override public func load() {
        super.load()
        let defaults = UserDefaults.standard
        if !defaults.bool(forKey: installSentinelKey) {
            // Fresh install (or reinstall after uninstall): wipe any lingering Keychain items.
            let query: [String: Any] = [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: serviceName
            ]
            SecItemDelete(query as CFDictionary)
            defaults.set(true, forKey: installSentinelKey)
        }
    }

    @objc public func get(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.isEmpty else {
            call.reject("Missing required key parameter.", "INVALID_ARGUMENT")
            return
        }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: serviceName,
            kSecAttrAccount as String: key,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound {
            call.reject("Key not found.", "NOT_FOUND")
            return
        }
        guard status == errSecSuccess, let data = result as? Data,
              let value = String(data: data, encoding: .utf8) else {
            call.reject("Keychain read failed (OSStatus \(status)).", "KEYCHAIN_ERROR")
            return
        }
        call.resolve(["value": value])
    }

    @objc public func set(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.isEmpty,
              let value = call.getString("value"),
              let data = value.data(using: .utf8) else {
            call.reject("Missing required key or value parameter.", "INVALID_ARGUMENT")
            return
        }
        let baseQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: serviceName,
            kSecAttrAccount as String: key
        ]
        SecItemDelete(baseQuery as CFDictionary)
        var addQuery = baseQuery
        addQuery[kSecValueData as String] = data
        addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(addQuery as CFDictionary, nil)
        guard status == errSecSuccess else {
            call.reject("Keychain write failed (OSStatus \(status)).", "KEYCHAIN_ERROR")
            return
        }
        call.resolve(["value": true])
    }

    @objc public func remove(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.isEmpty else {
            call.reject("Missing required key parameter.", "INVALID_ARGUMENT")
            return
        }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: serviceName,
            kSecAttrAccount as String: key
        ]
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            call.reject("Keychain delete failed (OSStatus \(status)).", "KEYCHAIN_ERROR")
            return
        }
        call.resolve(["value": true])
    }
}

/// Custom Capacitor bridge controller that registers the local `MiHttpPlugin`
/// and `MiSecureStoragePlugin` for direct, CORS-free Xiaomi communication and
/// device-only Keychain credential storage.
class AppBridgeViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(MiHttpPlugin())
        bridge?.registerPluginInstance(MiSecureStoragePlugin())
    }
}
