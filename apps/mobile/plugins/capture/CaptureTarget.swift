import AppIntents

// Whom a button of "Tell Yana" gives its notes: an assistant, a space (its main assistant), or whom the person chose in
// Yana's settings for all. Its id holds all that sending needs, as iOS asks for it also without a connection.
@available(iOS 18.0, *)
struct CaptureTarget: AppEntity {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Yana"
  static let defaultQuery = CaptureTargets()
  static let account = CaptureTarget(id: "account")

  let id: String
  // The space of an assistant, in the list.
  var under: String?

  // "assistant/<id>/<name>" or "space/<id>/<name>", the name as it was when it was chosen.
  private var parts: [String] { id.split(separator: "/", maxSplits: 2).map(String.init) }
  private func part(_ at: Int, of kind: String) -> String? { parts.count == 3 && parts[0] == kind ? parts[at] : nil }
  var assistant: String? { part(1, of: "assistant") }
  var space: String? { part(1, of: "space") }
  var name: String? { parts.count == 3 ? parts[2] : nil }

  var displayRepresentation: DisplayRepresentation {
    guard let name else { return DisplayRepresentation(title: "\(CaptureSession.words("capture_account"))") }
    guard let under = space == nil ? under : CaptureSession.words("capture_space") else {
      return DisplayRepresentation(title: "\(name)")
    }
    return DisplayRepresentation(title: "\(name)", subtitle: "\(under)")
  }
}

@available(iOS 18.0, *)
struct CaptureTargets: EntityQuery {
  func entities(for ids: [String]) async throws -> [CaptureTarget] { ids.map { CaptureTarget(id: $0) } }

  func suggestedEntities() async throws -> [CaptureTarget] { await [.account] + Self.offered() }

  func defaultResult() async -> CaptureTarget? { .account }

  // `QuickNotes` in packages/contracts. None: no connection, signed out or an older server.
  static func offered() async -> [CaptureTarget] {
    struct Offered: Decodable {
      struct One: Decodable { let id: String, name: String }
      struct Space: Decodable { let id: String, name: String, assistants: [One] }
      let spaces: [Space]
    }
    guard let data = await CaptureSession.targets(),
      let offered = try? JSONDecoder().decode(Offered.self, from: data)
    else { return [] }
    return offered.spaces.flatMap { space in
      [CaptureTarget(id: "space/\(space.id)/\(space.name)")]
        + space.assistants.map { CaptureTarget(id: "assistant/\($0.id)/\($0.name)", under: space.name) }
    }
  }
}
