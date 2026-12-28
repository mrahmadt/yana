import Foundation
import Security

// Gives a note to the person's server, with the secret of this phone (src/phone.ts).
enum CaptureSend {
  private struct Phone: Decodable {
    let server: String
    let secret: String
  }
  // `PhoneCaptured` in packages/contracts.
  private struct Captured: Decodable { let name: String }

  static var signedIn: Bool { phone != nil }
  // Yana's own lock.
  static var locked: Bool { kept("yana.lock") != nil }

  // The name of the assistant that got it; nil when the server did not take it.
  static func send(_ text: String) async -> String? {
    guard let phone, let url = URL(string: "\(phone.server)/api/phone/capture") else { return nil }
    var post = URLRequest(url: url, timeoutInterval: 20)
    post.httpMethod = "POST"
    post.httpShouldHandleCookies = false
    post.setValue("Bearer \(phone.secret)", forHTTPHeaderField: "Authorization")
    post.setValue("application/json", forHTTPHeaderField: "Content-Type")
    post.httpBody = try? JSONEncoder().encode(["text": text])
    guard let (data, response) = try? await URLSession.shared.data(for: post),
      (response as? HTTPURLResponse)?.statusCode == 200
    else { return nil }
    return try? JSONDecoder().decode(Captured.self, from: data).name
  }

  // The language that the app shows (src/language.ts); without it, the phone's.
  static var language: String {
    kept("yana.language").flatMap { String(data: $0, encoding: .utf8) }
      ?? Bundle.main.preferredLocalizations.first ?? "en"
  }

  static func words(_ key: String) -> String {
    let texts = Bundle.main.path(forResource: language, ofType: "lproj").flatMap { Bundle(path: $0) }
    return NSLocalizedString(key, bundle: texts ?? .main, comment: "")
  }

  private static var phone: Phone? {
    kept("yana.phone").flatMap { try? JSONDecoder().decode(Phone.self, from: $0) }
  }

  // What the app saved with expo-secure-store.
  private static func kept(_ key: String) -> Data? {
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
}
