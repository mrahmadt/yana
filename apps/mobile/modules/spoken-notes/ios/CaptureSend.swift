import Foundation
import Security

// This phone as its app saved it with expo-secure-store (src/phone.ts, src/language.ts, src/widget.ts).
struct Phone: Decodable {
  let server: String
  let secret: String
  // Whose phone it is. An older server does not say.
  let person: String?
}

public enum CaptureSend {
  public static var signedIn: Bool { phone != nil }
  // Yana's own lock.
  public static var locked: Bool { kept("yana.lock") != nil }

  // The language that the app shows; without it, the phone's.
  public static var language: String {
    kept("yana.language").flatMap { String(data: $0, encoding: .utf8) }
      ?? Bundle.main.preferredLocalizations.first ?? "en"
  }

  public static func words(_ key: String) -> String {
    let texts = Bundle.main.path(forResource: language, ofType: "lproj").flatMap { Bundle(path: $0) }
    return NSLocalizedString(key, bundle: texts ?? .main, comment: "")
  }

  // Whom a note can go to (`QuickNotes` in packages/contracts).
  public static func targets() async -> Data? {
    guard let phone, let url = URL(string: "\(phone.server)/api/phone/targets") else { return nil }
    var get = URLRequest(url: url, timeoutInterval: 8)
    get.httpShouldHandleCookies = false
    get.setValue("Bearer \(phone.secret)", forHTTPHeaderField: "Authorization")
    return try? await URLSession.shared.data(for: get).0
  }

  static var phone: Phone? {
    kept("yana.phone").flatMap { try? JSONDecoder().decode(Phone.self, from: $0) }
  }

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
