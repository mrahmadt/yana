import Combine
import Foundation

@MainActor
protocol WatchStore {
  func read() throws -> WatchAccount?
  func write(_ value: WatchAccount?) throws
}

enum WatchResult: Equatable {
  case sent(String), started(String), answered
  case targetChanged, routineChanged, answerChanged, runUnknown, answerUnknown, expired
  case alreadyRunning, hourlyLimit, runEnded
}

@MainActor
final class WatchSession: NSObject, ObservableObject {
  @Published private(set) var home: WatchHome?
  @Published private(set) var pending: PendingNote?
  @Published private(set) var work: Task<Void, Never>?
  @Published private(set) var language: String?
  @Published private(set) var link: String?
  @Published private(set) var locked = false
  @Published var result: WatchResult?
  private(set) var refreshing = false

  private let store: WatchStore
  private let send: (URLRequest) async throws -> (Int, Data)
  private var active = false
  private var toClear = Set<String>()

  init(store: WatchStore, send: @escaping (URLRequest) async throws -> (Int, Data) = WatchHTTP.send) {
    self.store = store
    self.send = send
  }

  func open() {
    active = true
    refresh()
  }

  func pause() { active = false }

  // A clear can arrive while the keychain is locked. Apply it before returning a link or using it again.
  private func read() throws -> WatchAccount? {
    var account = try store.read()
    if let link = account?.link, toClear.contains(link) {
      try store.write(nil)
      account = nil
    }
    toClear.removeAll()
    return account
  }

  private func reset(_ account: WatchAccount? = nil, locked: Bool = false) {
    work?.cancel()
    work = nil
    home = nil
    result = nil
    link = account?.link
    language = account?.language
    pending = account?.pending
    self.locked = locked
  }

  @discardableResult
  func receive(_ message: [String: Any]) -> [String: Any] {
    do {
      switch message["action"] as? String {
      case "pair":
        guard let account = WatchAccount(message, replacing: try read()) else { return ["ok": false] }
        try store.write(account)
        reset(account)
        if active { refresh() }
        return ["ok": true]
      case "link":
        if let account = try read(), account.token != nil { return ["link": account.link] }
      case "clear":
        if let removed = message["link"] as? String {
          toClear.insert(removed)
          _ = try read()
          if link == removed { reset() }
        }
      default: break
      }
    } catch {
      reset(locked: true)
      if message["action"] as? String == "pair" { return ["ok": false] }
    }
    return [:]
  }

  func refresh() {
    guard active else { return }
    do {
      guard let account = try read(), account.token != nil else {
        if result != .expired { reset() }
        return
      }
      if account.link != link { reset(account) }
      if work == nil { start(.home, account) }
    } catch { reset(locked: true) }
  }

  private func current() -> WatchAccount? {
    guard active, work == nil, result == nil, home != nil else { return nil }
    do {
      guard let account = try read(), account.token != nil, account.link == link else { reset(); return nil }
      return account
    } catch {
      reset(locked: true)
      return nil
    }
  }

  private func save(_ account: WatchAccount) -> Bool {
    do {
      try store.write(account)
      pending = account.pending
      return true
    } catch {
      reset(locked: true)
      return false
    }
  }

  // Persist before the first attempt. Only a tap can send the same payload again.
  func capture(_ text: String, at: String, to target: WatchTarget) {
    let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty, var account = current(), account.pending == nil, home?.target == target else { return }
    let capture = PendingNote.Capture(id: UUID().uuidString.lowercased(), at: at, text: text,
                                      assistantId: target.assistantId)
    account.pending = PendingNote(name: target.name, capture: capture)
    if save(account) { start(.capture(capture), account) }
  }

  func retry() {
    guard let account = current(), let note = account.pending,
          home?.target?.assistantId == note.capture.assistantId else { return }
    start(.capture(note.capture), account)
  }

  func discard() {
    guard var account = current() else { return }
    account.pending = nil
    _ = save(account)
  }

  func run(_ routine: WatchRoutine, confirmed: Bool, at now: Date = Date()) {
    guard var account = current(), home?.buttons.contains(routine) == true,
          !routine.confirm || confirmed else { return }
    // Never queue a start. Protect a quick retry without treating tomorrow's tap as a retry.
    account.requests = account.requests.filter { (0..<300).contains(now.timeIntervalSince($0.value.at)) }
    let attempt = account.requests[routine.id] ?? WatchAccount.Attempt(id: UUID().uuidString.lowercased(), at: now)
    account.requests[routine.id] = attempt
    guard save(account) else { return }
    start(.run(WatchRun(id: routine.id, requestId: attempt.id, confirmed: confirmed), routine.name), account)
  }

  func answer(_ decision: WatchDecision, with choice: WatchAnswer.Choice) {
    guard let account = current(), decision.reviewable, home?.pending.contains(decision) == true,
          let approval = decision.approval, let text = decision.text else { return }
    let answer = WatchAnswer(id: decision.id, approval: approval, text: text, decision: choice)
    start(.answer(answer), account)
  }

  // One operation at a time. A late response cannot mutate the next pairing or clear its keychain item.
  private func start(_ call: WatchCall, _ account: WatchAccount) {
    if case .home = call { refreshing = true } else { refreshing = false }
    work = Task {
      guard !Task.isCancelled else { return }
      let response = try? await send(call.request(for: account))
      guard !Task.isCancelled, account.link == link else { return }
      defer { work = nil }
      let (status, data) = response ?? (0, Data())
      var updated = account
      if status == 401 {
        updated.token = nil
        if updated.pending != nil && save(updated) {
          reset()
        } else {
          receive(["action": "clear", "link": account.link])
        }
        result = .expired
        return
      }
      let stale = status == 404 || status == 409
      switch call {
      case .home:
        home = status == 200 ? try? JSONDecoder().decode(WatchHome.self, from: data) : nil
      case .capture:
        if stale {
          home = nil
          result = .targetChanged
          return
        }
        struct Receipt: Decodable { let name: String }
        updated.pending = nil
        guard status == 200, let receipt = try? JSONDecoder().decode(Receipt.self, from: data),
              !receipt.name.isEmpty, save(updated) else { return }
        result = .sent(receipt.name)
      case .run(let run, let name):
        updated.requests[run.id] = nil
        if stale {
          guard save(updated) else { return }
          struct Problem: Decodable { let textKey: String }
          switch try? JSONDecoder().decode(Problem.self, from: data).textKey {
          case "routines.running": result = .alreadyRunning
          case "routines.hourlyLimit": result = .hourlyLimit
          default:
            home = nil
            result = .routineChanged
          }
          return
        }
        struct Receipt: Decodable { let id: String; let status: String }
        guard status == 200, let receipt = try? JSONDecoder().decode(Receipt.self, from: data),
              !receipt.id.isEmpty, !receipt.status.isEmpty
        else { result = .runUnknown; return }
        guard save(updated) else { return }
        switch receipt.status {
        case "running", "complete", "quiet": result = .started(name)
        case "stopped", "failed", "skipped": result = .runEnded
        default: result = .runUnknown
        }
      case .answer(let answer):
        home?.pending.removeAll { $0.id == answer.id }
        if status == 204 { result = .answered }
        else { result = stale ? .answerChanged : .answerUnknown }
      }
    }
  }
}
