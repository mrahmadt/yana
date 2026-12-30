import Foundation

// Disconnecting or changing identity removes the entire item. An expired token can leave a note
// for the same person after reconnecting, but cannot display or send it.
struct WatchAccount: Codable {
  let server: URL
  let person: String
  let link: String
  var token: String?
  let language: String
  var pending: PendingNote?
  struct Attempt: Codable {
    let id: String
    let at: Date
  }
  var requests: [String: Attempt] = [:]

  init?(_ message: [String: Any], replacing old: WatchAccount?) {
    guard let origin = message["server"] as? String,
          let parts = URLComponents(string: origin, encodingInvalidCharacters: false),
          parts.scheme == "https", parts.host?.isEmpty == false, parts.user == nil, parts.password == nil,
          parts.query == nil, parts.fragment == nil, parts.path.isEmpty || parts.path == "/",
          let server = parts.url,
          let person = message["person"] as? String, !person.isEmpty,
          let link = message["link"] as? String, UUID(uuidString: link) != nil,
          let token = message["token"] as? String, !token.isEmpty,
          token.rangeOfCharacter(from: .whitespacesAndNewlines) == nil,
          let language = message["language"] as? String else { return nil }
    self.server = server
    self.person = person
    self.link = link
    self.token = token
    self.language = language
    if let old, old.server == server && old.person == person {
      pending = old.pending
      requests = old.requests
    }
  }
}

struct WatchHome: Decodable {
  let target: WatchTarget?
  let buttons: [WatchRoutine]
  var pending: [WatchDecision]
  let replies: [WatchReply]
}

// The server can change artwork without changing the recipient or an action under review.
struct WatchTarget: Codable, Hashable {
  let assistantId: String
  let name: String
  let kite: String?

  static func == (lhs: Self, rhs: Self) -> Bool {
    lhs.assistantId == rhs.assistantId && lhs.name == rhs.name
  }
  func hash(into hasher: inout Hasher) { hasher.combine(assistantId) }
}

struct WatchRoutine: Decodable, Identifiable, Hashable {
  let id: String
  let name: String
  let assistant: String
  let confirm: Bool
  let kite: String?

  static func == (lhs: Self, rhs: Self) -> Bool {
    lhs.id == rhs.id && lhs.name == rhs.name && lhs.assistant == rhs.assistant && lhs.confirm == rhs.confirm
  }
  func hash(into hasher: inout Hasher) { hasher.combine(id) }
}

struct WatchDecision: Decodable, Identifiable, Hashable {
  let id: String
  let assistant: String
  let approval: String?
  let text: String?
  let kite: String?

  static func == (lhs: Self, rhs: Self) -> Bool {
    lhs.id == rhs.id && lhs.assistant == rhs.assistant && lhs.approval == rhs.approval && lhs.text == rhs.text
  }
  func hash(into hasher: inout Hasher) { hasher.combine(id) }

  // The server withholds the approval ID for anything that must be reviewed on the phone.
  var reviewable: Bool {
    guard let approval, !approval.isEmpty, let text,
          !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
    return text.utf16.count <= 240
  }
}

struct WatchReply: Decodable, Identifiable {
  let id: String
  let assistant: String
  let text: String
  let at: String
  let kite: String?
}

struct PendingNote: Codable {
  let name: String
  let capture: Capture

  struct Capture: Codable {
    let id: String
    let at: String
    let text: String
    let assistantId: String
  }
}

struct WatchRun: Encodable {
  let id: String
  let requestId: String
  let confirmed: Bool
}

struct WatchAnswer: Encodable {
  enum Choice: String, Encodable { case allow, deny }
  let id: String
  let approval: String
  let text: String
  let decision: Choice
}

// Only this origin and these routes ever receive the Watch bearer.
enum WatchCall {
  case home
  case capture(PendingNote.Capture)
  case run(WatchRun, String)
  case answer(WatchAnswer)

  func request(for account: WatchAccount) throws -> URLRequest {
    guard account.server.scheme == "https", let token = account.token else { throw URLError(.badURL) }
    var request = URLRequest(url: account.server.appendingPathComponent("api/watch"))
    request.httpShouldHandleCookies = false
    request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    func post(_ route: String, _ body: some Encodable) throws {
      request.url?.appendPathComponent(route)
      request.httpMethod = "POST"
      request.httpBody = try JSONEncoder().encode(body)
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    }
    switch self {
    case .home: break
    case .capture(let note): try post("capture", note)
    case .run(let run, _): try post("run", run)
    case .answer(let answer): try post("answer", answer)
    }
    return request
  }
}

final class WatchHTTP: NSObject, URLSessionTaskDelegate, Sendable {
  func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
    completionHandler(nil)
  }

  static func send(_ request: URLRequest) async throws -> (Int, Data) {
    let config = URLSessionConfiguration.ephemeral
    config.httpCookieStorage = nil
    config.httpShouldSetCookies = false
    config.urlCredentialStorage = nil
    config.urlCache = nil
    config.timeoutIntervalForResource = 20
    let client = URLSession(configuration: config, delegate: WatchHTTP(), delegateQueue: nil)
    defer { client.invalidateAndCancel() }
    let (data, response) = try await client.data(for: request)
    guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
    return (http.statusCode, data)
  }
}
