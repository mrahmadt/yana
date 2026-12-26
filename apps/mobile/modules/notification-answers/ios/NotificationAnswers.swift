import ExpoModulesCore
import ExpoNotifications
import Security
import UIKit
import UserNotifications

// Sends a reply, a snooze or a yes or no from a notification to the person's server. iOS starts the app for it without its screens,
// where no JavaScript runs. Android does the same in src/answers.ts; the buttons of both are made there.
public final class NotificationAnswers: ExpoAppDelegateSubscriber, NotificationDelegate {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    NotificationCenterManager.shared.addDelegate(self)
    return true
  }

  // False: not one of these, and expo-notifications goes on with it.
  public func didReceive(_ response: UNNotificationResponse, completionHandler: @escaping () -> Void) -> Bool {
    let content = response.notification.request.content
    let about = content.userInfo["body"] as? [String: Any]
    let answer: (path: String, body: [String: String])
    if response.actionIdentifier == "reply", let text = (response as? UNTextInputNotificationResponse)?.userText {
      answer = ("reply", ["text": text])
    } else if response.actionIdentifier.hasPrefix("snooze_") {
      answer = ("snooze", ["choice": String(response.actionIdentifier.dropFirst("snooze_".count))])
    } else if response.actionIdentifier.hasPrefix("approval_") {
      let decision = String(response.actionIdentifier.dropFirst("approval_".count))
      answer = ("approval", ["approval": about?["approval"] as? String ?? "", "decision": decision])
    } else {
      return false
    }
    let ids = about?["ids"] as? [String: String]
    send(answer.path, answer.body, about: ids?["message"]) { sent in
      if !sent { self.tellUnsent(content, answer.path, reply: answer.body["text"]) }
    }
    return true
  }

  private func send(
    _ path: String, _ body: [String: String], about message: String?, _ done: @escaping (Bool) -> Void
  ) {
    guard let message, let phone = Phone.saved(),
      let url = URL(string: "\(phone.server)/api/phone/news/\(message)/\(path)")
    else { return done(false) }
    var post = URLRequest(url: url, timeoutInterval: 20)
    post.httpMethod = "POST"
    post.httpShouldHandleCookies = false
    post.setValue("Bearer \(phone.secret)", forHTTPHeaderField: "Authorization")
    post.setValue("application/json", forHTTPHeaderField: "Content-Type")
    post.httpBody = try? JSONEncoder().encode(body)
    // iOS lets the app run until the answer is here.
    var running = UIBackgroundTaskIdentifier.invalid
    let end = {
      UIApplication.shared.endBackgroundTask(running)
      running = .invalid
    }
    running = UIApplication.shared.beginBackgroundTask(expirationHandler: end)
    URLSession.shared.dataTask(with: post) { _, response, _ in
      let status = (response as? HTTPURLResponse)?.statusCode ?? 0
      DispatchQueue.main.async {
        done((200..<300).contains(status))
        end()
      }
    }.resume()
  }

  // With what the person wrote, so that it is not lost, and the same buttons to try again. A request is answered in the
  // chat then: it may have ended, and its words are no longer here to read.
  private func tellUnsent(_ about: UNNotificationContent, _ answer: String, reply: String?) {
    let key = ["reply": "unsent", "snooze": "not_snoozed"][answer] ?? "not_answered"
    let content = UNMutableNotificationContent()
    content.title = words(key)
    content.body = reply ?? words("\(key)_text")
    // expo-notifications reads a push's `body` for the path to open, but this notice's userInfo itself.
    var info = about.userInfo["body"] as? [AnyHashable: Any] ?? [:]
    info["body"] = about.userInfo["body"]
    content.userInfo = info
    if answer != "approval" { content.categoryIdentifier = about.categoryIdentifier }
    content.threadIdentifier = about.threadIdentifier
    content.sound = .default
    UNUserNotificationCenter.current().add(
      UNNotificationRequest(identifier: "unsent-\(UUID().uuidString)", content: content, trigger: nil))
  }

  // In the language that the app shows (src/language.ts); without it, in the phone's.
  private func words(_ key: String) -> String {
    let texts = kept("yana.language")
      .flatMap { String(data: $0, encoding: .utf8) }
      .flatMap { Bundle.main.path(forResource: $0, ofType: "lproj") }
      .flatMap { Bundle(path: $0) }
    return NSLocalizedString(key, bundle: texts ?? .main, comment: "")
  }
}

// As plugins/notification-service reads them: what the app saved with expo-secure-store.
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

private struct Phone: Decodable {
  let server: String
  let secret: String

  static func saved() -> Phone? {
    kept("yana.phone").flatMap { try? JSONDecoder().decode(Phone.self, from: $0) }
  }
}
