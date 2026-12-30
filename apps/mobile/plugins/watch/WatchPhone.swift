import Foundation
import Security
import WatchConnectivity

struct WatchKeychain: WatchStore {
  private let item: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "yana.watch",
    kSecAttrAccount as String: "connection",
  ]

  struct Failure: Error {}

  func read() throws -> WatchAccount? {
    var query = item
    query[kSecReturnData as String] = true
    var found: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &found)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let data = found as? Data else { throw Failure() }
    return try JSONDecoder().decode(WatchAccount.self, from: data)
  }

  func write(_ value: WatchAccount?) throws {
    guard let value else {
      let status = SecItemDelete(item as CFDictionary)
      guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure() }
      return
    }
    let attributes: [String: Any] = [
      kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
      kSecValueData as String: try JSONEncoder().encode(value),
    ]
    var status = SecItemUpdate(item as CFDictionary, attributes as CFDictionary)
    if status == errSecItemNotFound {
      status = SecItemAdd(item.merging(attributes) { _, new in new } as CFDictionary, nil)
    }
    guard status == errSecSuccess else { throw Failure() }
  }
}

// Only an interactive message can provision access. A queued context can only clear a specific link.
extension WatchSession: WCSessionDelegate {
  func listen() {
    guard WCSession.isSupported() else { return }
    let phone = WCSession.default
    phone.delegate = self
    if phone.activationState == .activated {
      clearIfNeeded(phone.receivedApplicationContext)
    } else {
      phone.activate()
    }
  }

  private func clearIfNeeded(_ message: [String: Any]) {
    if message["action"] as? String == "clear" { receive(message) }
  }

  nonisolated func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState,
                           error: Error?) {
    guard state == .activated else { return }
    let context = session.receivedApplicationContext
    DispatchQueue.main.async { self.clearIfNeeded(context) }
  }

  nonisolated func session(_ session: WCSession, didReceiveApplicationContext context: [String: Any]) {
    DispatchQueue.main.async { self.clearIfNeeded(context) }
  }

  nonisolated func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
    DispatchQueue.main.async { self.clearIfNeeded(message) }
  }

  nonisolated func session(_ session: WCSession, didReceiveMessage message: [String: Any],
                           replyHandler: @escaping ([String: Any]) -> Void) {
    DispatchQueue.main.async { replyHandler(self.receive(message)) }
  }
}
