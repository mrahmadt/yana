import Foundation
import Intents
import Security
import UserNotifications

// A push carries a kind and IDs only (Yana Cloud passes it on and must not see more). This fetches what it is about
// from the person's own server and writes the notification's words, with the assistant's picture: iOS puts Yana's icon
// on its corner. When the server does not answer in time, the phone shows the kind's own words, which came with the
// push, and Yana's icon alone.
final class NotificationService: UNNotificationServiceExtension {
  private var deliver: ((UNNotificationContent) -> Void)?
  private var content: UNMutableNotificationContent?
  // The assistant that the push is from, and how it looks.
  private var assistant: String?
  private var picture: Data?
  // Its answers come on the main thread, as `finish` does.
  private let server = URLSession(configuration: .ephemeral, delegate: nil, delegateQueue: .main)

  override func didReceive(
    _ request: UNNotificationRequest,
    withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
  ) {
    deliver = contentHandler
    content = request.content.mutableCopy() as? UNMutableNotificationContent
    let ids = (request.content.userInfo["body"] as? [String: Any])?["ids"] as? [String: String]
    guard let ids, let phone = Phone.saved() else { return finish() }
    let answers = DispatchGroup()
    if let message = ids["message"] {
      get("news/\(message)", from: phone, answers) { data in
        if let news = try? JSONDecoder().decode(News.self, from: data) { self.write(news) }
      }
    }
    assistant = ids["assistant"]
    if let assistant {
      get("assistants/\(assistant)/picture", from: phone, answers) { self.picture = $0 }
    }
    answers.notify(queue: .main) { self.finish() }
  }

  override func serviceExtensionTimeWillExpire() {
    finish()
  }

  private func get(_ path: String, from phone: Phone, _ answers: DispatchGroup, _ use: @escaping (Data) -> Void) {
    guard let url = URL(string: "\(phone.server)/api/phone/\(path)") else { return }
    var get = URLRequest(url: url, timeoutInterval: 15)
    get.setValue("Bearer \(phone.secret)", forHTTPHeaderField: "Authorization")
    answers.enter()
    server.dataTask(with: get) { data, response, _ in
      if (response as? HTTPURLResponse)?.statusCode == 200, let data { use(data) }
      answers.leave()
    }.resume()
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

  // Called when all answers are here and, when time runs out, from another thread: the words are given once.
  private func finish() {
    DispatchQueue.main.async {
      guard let deliver = self.deliver, let content = self.content else { return }
      self.deliver = nil
      self.server.invalidateAndCancel()
      self.withPicture(content, deliver)
    }
  }

  // iOS shows a sender's picture only on a message from someone, and that one's name in place of the title: so the
  // title is given as the name.
  private func withPicture(
    _ content: UNMutableNotificationContent, _ deliver: @escaping (UNNotificationContent) -> Void
  ) {
    guard let assistant, let picture else { return deliver(content) }
    let sender = INPerson(
      personHandle: INPersonHandle(value: assistant, type: .unknown), nameComponents: nil,
      displayName: content.title.isEmpty ? words("someone") : content.title, image: INImage(imageData: picture),
      contactIdentifier: nil, customIdentifier: nil)
    let message = INSendMessageIntent(
      recipients: nil, outgoingMessageType: .outgoingMessageText, content: content.body, speakableGroupName: nil,
      conversationIdentifier: content.threadIdentifier, serviceName: nil, sender: sender, attachments: nil)
    let received = INInteraction(intent: message, response: nil)
    received.direction = .incoming
    received.donate { _ in
      deliver((try? content.updating(from: message)) ?? content)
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
