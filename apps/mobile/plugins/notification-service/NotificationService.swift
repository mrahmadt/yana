import Foundation
import Intents
import Security
import UserNotifications
import WidgetKit

// A push carries a kind and IDs only (Yana Cloud passes it on and must not see more). This fetches what it is about
// from the person's own server and writes the notification's words, with the assistant's picture: iOS puts Yana's icon
// on its corner. When the server does not answer in time, the phone shows the kind's own words and Yana's icon alone.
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
    let body = request.content.userInfo["body"] as? [String: Any]
    // The kind's own words in Yana's language; iOS wrote them in the phone's.
    if let kind = body?["kind"] as? String { content?.body = words(kind) }
    let ids = body?["ids"] as? [String: String]
    guard let ids, let phone = Phone.saved() else { return finish() }
    let answers = DispatchGroup()
    if let message = ids["message"] {
      get("news/\(message)", from: phone, answers) { data in
        if let news = try? JSONDecoder().decode(News.self, from: data) { self.write(news) }
      }
    }
    if let space = ids["space"] {
      // Also when the server does not answer now.
      lead(to: "/s/\(space)/ideas")
      let seen = {
        // iOS shows every push: without a sound or a banner, and not as news.
        self.content?.body = self.words("ideas_seen")
        self.content?.sound = nil
        self.content?.interruptionLevel = .passive
      }
      get("ideas/\(space)", from: phone, answers, gone: seen) { data in
        if let ideas = try? JSONDecoder().decode(Ideas.self, from: data) { self.write(ideas) }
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

  // `gone`: the server says that it is no longer news.
  private func get(
    _ path: String, from phone: Phone, _ answers: DispatchGroup, gone: (() -> Void)? = nil,
    _ use: @escaping (Data) -> Void
  ) {
    guard let url = URL(string: "\(phone.server)/api/phone/\(path)") else { return }
    var get = URLRequest(url: url, timeoutInterval: 15)
    get.setValue("Bearer \(phone.secret)", forHTTPHeaderField: "Authorization")
    answers.enter()
    server.dataTask(with: get) { data, response, _ in
      let status = (response as? HTTPURLResponse)?.statusCode
      if status == 200, let data { use(data) } else if status == 404 { gone?() }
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
    // Its buttons, which the app made (src/answers.ts). A server from before them sends none.
    if let answers = news.answers { content?.categoryIdentifier = answers }
    if news.quiet == true { content?.sound = nil }
    lead(to: news.path, approval: news.approval)
  }

  private func write(_ ideas: Ideas) {
    let values = ["name": ideas.name, "count": String(ideas.count)]
    // The app can be in another language than the server knew, without this form: iOS then gives the key back.
    let key = "ideasIn_\(ideas.form)"
    content?.title = words(words(key) == key ? "ideasIn_other" : key, values)
    content?.body = ideas.text
    lead(to: ideas.path)
  }

  // Read by the app when the notification is tapped (src/push.ts).
  private func lead(to path: String, approval: String? = nil) {
    var body = content?.userInfo["body"] as? [String: Any] ?? [:]
    body["path"] = path
    body["approval"] = approval
    content?.userInfo["body"] = body
  }

  // Called when all answers are here and, when time runs out, from another thread: the words are given once.
  private func finish() {
    DispatchQueue.main.async {
      guard let deliver = self.deliver, let content = self.content else { return }
      self.deliver = nil
      self.server.invalidateAndCancel()
      WidgetCenter.shared.reloadAllTimelines()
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
    let text = NSLocalizedString(key, tableName: "NotificationServiceWords", bundle: texts, comment: "")
    // In an Arabic text each value keeps its own order, as `fill` in src/news-words.ts does.
    let arabic = text.unicodeScalars.contains { (0x600...0x6FF).contains($0.value) }
    return values.reduce(text) { text, value in
      text.replacingOccurrences(
        of: "{{\(value.key)}}", with: arabic ? "\u{2068}\(value.value)\u{2069}" : value.value)
    }
  }

  // The texts in the language that the app shows (src/language.ts); without it, in the phone's.
  private lazy var texts: Bundle = kept("yana.language")
    .flatMap { String(data: $0, encoding: .utf8) }
    .flatMap { Bundle.main.path(forResource: $0, ofType: "lproj") }
    .flatMap { Bundle(path: $0) } ?? .main
}

// GET /api/phone/news/:id (`PhoneNews` in packages/contracts).
private struct News: Decodable {
  let kind: String
  let name: String?
  let group: String?
  let text: String
  let path: String
  let answers: String?
  let approval: String?
  let quiet: Bool?
}

// GET /api/phone/ideas/:space (`PhoneIdeas` in packages/contracts).
private struct Ideas: Decodable {
  let name: String
  let text: String
  let path: String
  let count: Int
  let form: String
}

// What the app saved with expo-secure-store in the keychain group that both share.
private func kept(_ key: String) -> Data? {
  let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "app:no-auth",
    kSecAttrAccount as String: Data(key.utf8),
    kSecReturnData as String: true,
    kSecMatchLimit as String: kSecMatchLimitOne,
  ]
  var found: CFTypeRef?
  guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess else { return nil }
  return found as? Data
}

// src/phone.ts.
private struct Phone: Decodable {
  let server: String
  let secret: String

  static func saved() -> Phone? {
    kept("yana.phone").flatMap { try? JSONDecoder().decode(Phone.self, from: $0) }
  }
}
