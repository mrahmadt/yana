import Foundation
import Security
import UserNotifications

// A push carries a kind and IDs only (Yana Cloud passes it on and must not see more). This fetches what it is about
// from the person's own server and writes the notification's words. When the server does not answer in time, the
// phone shows the kind's own words, which came with the push.
final class NotificationService: UNNotificationServiceExtension {
  private var deliver: ((UNNotificationContent) -> Void)?
  private var content: UNMutableNotificationContent?
  private var request: URLSessionDataTask?

  override func didReceive(
    _ request: UNNotificationRequest,
    withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
  ) {
    deliver = contentHandler
    content = request.content.mutableCopy() as? UNMutableNotificationContent
    guard
      let message = (request.content.userInfo["body"] as? [String: Any])?["ids"] as? [String: String],
      let messageId = message["message"],
      let phone = Phone.saved(),
      let url = URL(string: "\(phone.server)/api/phone/news/\(messageId)")
    else { return finish() }
    var get = URLRequest(url: url, timeoutInterval: 15)
    get.setValue("Bearer \(phone.secret)", forHTTPHeaderField: "Authorization")
    self.request = URLSession(configuration: .ephemeral).dataTask(with: get) { data, response, _ in
      if (response as? HTTPURLResponse)?.statusCode == 200, let data,
        let news = try? JSONDecoder().decode(News.self, from: data)
      {
        self.write(news)
      }
      self.finish()
    }
    self.request?.resume()
  }

  override func serviceExtensionTimeWillExpire() {
    request?.cancel()
    finish()
  }

  private func write(_ news: News) {
    let name = news.name ?? words("someone")
    let key = news.kind.replacingOccurrences(of: "-", with: "_")
    if let group = news.group {
      content?.title = words("\(key)_in_group", ["name": name, "group": group])
    } else {
      content?.title = words("\(key)_by", ["name": name])
    }
    content?.body = news.text.isEmpty ? words("\(key)_text") : news.text
    // Read by the app when the notification is tapped (src/push.ts).
    var body = content?.userInfo["body"] as? [String: Any] ?? [:]
    body["path"] = news.path
    content?.userInfo["body"] = body
  }

  // Called from the request's thread and, when time runs out, from another: the words are given once.
  private func finish() {
    DispatchQueue.main.async {
      guard let deliver = self.deliver, let content = self.content else { return }
      self.deliver = nil
      deliver(content)
    }
  }

  private func words(_ key: String, _ values: [String: String] = [:]) -> String {
    values.reduce(NSLocalizedString(key, comment: "")) { text, value in
      text.replacingOccurrences(of: "{{\(value.key)}}", with: value.value)
    }
  }
}

// GET /api/phone/news/:id (`PhoneNews` in packages/contracts).
private struct News: Decodable {
  let kind: String
  let name: String?
  let group: String?
  let text: String
  let path: String
}

// What the app saved with expo-secure-store (src/phone.ts) in the keychain group that both share.
private struct Phone: Decodable {
  let server: String
  let secret: String

  static func saved() -> Phone? {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "app:no-auth",
      kSecAttrAccount as String: Data("yana.phone".utf8),
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
    ]
    var found: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data else {
      return nil
    }
    return try? JSONDecoder().decode(Phone.self, from: data)
  }
}
