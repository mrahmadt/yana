// From plugins/watch on a Mac:
// swiftc -swift-version 5 WatchData.swift WatchSession.swift tests/WatchChecks.swift -o checks && ./checks
import Foundation

@MainActor
private final class Fixture: WatchStore {
  var saved: WatchAccount?
  var locked = false
  var requests: [URLRequest] = []
  var responses: [(Int, String)] = []
  var pairing = [
    "action": "pair", "server": "https://one.example:8443", "language": "ar",
    "link": UUID().uuidString, "token": "watch-only", "person": "one",
  ]
  let home = """
    {"target":{"assistantId":"A","name":"Nora"},
     "buttons":[{"id":"2","name":"Read","assistant":"Nora","confirm":true},
                {"id":"1","name":"Walk","assistant":"Rosa","confirm":false}],
     "pending":[{"id":"3","assistant":"Rosa","approval":null,"text":null},
                {"id":"4","assistant":"Nora","approval":"5","text":"Save\\nfile: A"}],
     "replies":[{"id":"6","assistant":"Nora","text":"Ready","at":"2026-01-01T00:00:00.000Z"}]}
    """

  func read() throws -> WatchAccount? {
    if locked { throw URLError(.noPermissionsToReadFile) }
    return saved
  }

  func write(_ value: WatchAccount?) throws {
    if locked { throw URLError(.noPermissionsToReadFile) }
    saved = value
  }

  func session() -> WatchSession {
    WatchSession(store: self) { request in
      self.requests.append(request)
      guard !self.responses.isEmpty else { throw URLError(.timedOut) }
      let (status, body) = self.responses.removeFirst()
      return (status, Data(body.utf8))
    }
  }

  func lastBody() throws -> NSDictionary {
    try JSONSerialization.jsonObject(with: requests.last!.httpBody!) as! NSDictionary
  }
}

@main @MainActor
struct WatchChecks {
  static func main() async throws {
    try await access()
    try artwork()
    try await notes()
    try await reconnect()
    try await actions()
    try await uncertainRun()
    try await rejected()
    print("Watch checks passed")
  }

  // Artwork is display data. A refresh may change it without invalidating a draft
  // or a visible confirmation, but changes to the actual action must still matter.
  static func artwork() throws {
    func read(_ json: String) throws -> WatchHome {
      try JSONDecoder().decode(WatchHome.self, from: Data(json.utf8))
    }
    let old = try read(Fixture().home)
    let response = """
      {"target":{"assistantId":"A","name":"Nora","kite":"delta-sky"},
       "buttons":[{"id":"2","name":"Read","assistant":"Nora","confirm":true,"kite":"delta-sky"}],
       "pending":[{"id":"4","assistant":"Nora","approval":"5","text":"Save\\nfile: A","kite":"delta-sky"}],
       "replies":[{"id":"6","assistant":"Nora","text":"Ready","at":"2026-01-01T00:00:00.000Z","kite":"delta-sky"}]}
      """
    let now = try read(response)
    assert(old.target?.kite == nil && now.target?.kite == "delta-sky")
    assert(now.buttons[0].kite == "delta-sky" && now.pending[0].kite == "delta-sky" && now.replies[0].kite == "delta-sky")
    assert(old.target == now.target && Set(old.buttons).contains(now.buttons[0]))
    assert(Set(old.pending).contains(now.pending[0]))
    let changed = try read(response.replacingOccurrences(of: "true", with: "false")
      .replacingOccurrences(of: "file: A", with: "file: B"))
    assert(!now.buttons.contains(changed.buttons[0]) && !now.pending.contains(changed.pending[0]))
  }

  // A clear from an earlier pairing must never unlink its replacement.
  static func access() async throws {
    let f = Fixture()
    let app = f.session()
    for bad in ["http://one.example", "https://a@one.example", "https://one.example/path", "https://one.example/%2F",
                "https://one.example?q", "https://one.example#x", "https://"] {
      var message = f.pairing
      message["server"] = bad
      assert(app.receive(message)["ok"] as? Bool != true && f.saved == nil)
    }
    f.locked = true
    assert(app.receive(f.pairing)["ok"] as? Bool != true)
    f.locked = false
    assert(app.receive(f.pairing)["ok"] as? Bool == true)
    let first = f.pairing["link"]!
    assert(app.receive(["action": "link"])["link"] as? String == first)
    f.responses = [(200, f.home)]
    app.open()
    await app.work?.value
    let get = f.requests[0]
    assert(get.url?.absoluteString == "https://one.example:8443/api/watch")
    assert(get.httpMethod == "GET" && !get.httpShouldHandleCookies)
    assert(get.value(forHTTPHeaderField: "Authorization") == "Bearer watch-only")
    assert(app.home?.replies.first?.text == "Ready" && app.language == "ar")
    f.pairing["link"] = UUID().uuidString
    f.pairing["person"] = "two"
    app.receive(f.pairing)
    assert(app.home == nil)
    app.receive(["action": "clear", "link": first])
    assert(f.saved?.link == f.pairing["link"])
    f.locked = true
    app.receive(["action": "clear", "link": f.pairing["link"]!])
    assert(app.receive(["action": "link"]).isEmpty)
    f.locked = false
    app.open()
    assert(f.saved == nil && app.home == nil)
    f.responses = [(401, "")]
    app.receive(f.pairing)
    await app.work?.value
    assert(f.requests.count == 2, "A cancelled pairing still sent a request")
    assert(f.saved == nil && app.home == nil && app.pending == nil)
    assert(app.result == .expired && app.receive(["action": "link"]).isEmpty)
  }

  // Lost responses, a restart and a new quick-notes destination cannot change a note's address or ID.
  static func notes() async throws {
    let f = Fixture()
    let app = f.session()
    app.receive(f.pairing)
    f.responses = [(200, f.home)]
    app.open()
    await app.work?.value
    let target = app.home!.target!
    let time = "2026-12-30T11:00:00Z"
    app.capture("Call Sam", at: time, to: target)
    app.capture("Second", at: time, to: target)
    await app.work?.value
    let body = try f.lastBody()
    assert(body.count == 4 && body["assistantId"] as? String == "A" && body["text"] as? String == "Call Sam")
    assert(body["at"] as? String == time && UUID(uuidString: body["id"] as! String) != nil)
    assert(f.requests.count == 2 && f.requests.last?.url?.path == "/api/watch/capture")
    assert(app.pending != nil && app.result == nil)
    let stored = try JSONEncoder().encode(f.saved!)
    f.saved = try JSONDecoder().decode(WatchAccount.self, from: stored)
    let reopened = f.session()
    f.responses = [(200, f.home.replacingOccurrences(of: "\"A\"", with: "\"B\""))]
    reopened.open()
    await reopened.work?.value
    reopened.retry()
    await reopened.work?.value
    assert(f.requests.count == 3 && reopened.pending != nil)
    f.responses = [(200, f.home), (200, #"{"name":"Server name"}"#)]
    reopened.refresh()
    await reopened.work?.value
    assert(f.requests.count == 4)
    reopened.retry()
    await reopened.work?.value
    let retry = try f.lastBody()
    assert(retry == body && reopened.pending == nil && reopened.result == .sent("Server name"))

    reopened.result = nil
    reopened.capture("Private", at: time, to: target)
    await reopened.work?.value
    assert(reopened.pending != nil)
    reopened.pause()
    f.pairing["link"] = UUID().uuidString
    reopened.receive(f.pairing)
    assert(reopened.pending?.capture.text == "Private")
    let original = f.saved
    f.pairing["person"] = "two"
    f.pairing["link"] = UUID().uuidString
    reopened.receive(f.pairing)
    assert(reopened.pending == nil && f.saved?.pending == nil)
    f.saved = original
    f.pairing["person"] = "one"
    f.pairing["server"] = "https://two.example"
    f.pairing["link"] = UUID().uuidString
    reopened.receive(f.pairing)
    assert(reopened.pending == nil && f.saved?.pending == nil)
  }

  static func reconnect() async throws {
    let f = Fixture()
    let app = f.session()
    app.receive(f.pairing)
    f.responses = [(200, f.home), (401, "")]
    app.open()
    await app.work?.value
    app.capture("Waiting", at: "2026-12-30T11:00:00Z", to: app.home!.target!)
    await app.work?.value
    assert(app.result == .expired && app.pending == nil && app.home == nil)
    let saved = try JSONEncoder().encode(f.saved)
    assert(!String(decoding: saved, as: UTF8.self).contains("watch-only"))
    let next = f.session()
    next.open()
    assert(next.work == nil && next.pending == nil && next.receive(["action":"link"]).isEmpty)
    f.pairing["link"] = UUID().uuidString
    f.responses = [(200, f.home)]
    next.receive(f.pairing)
    await next.work?.value
    assert(next.pending?.capture.text == "Waiting")
    next.receive(["action": "clear", "link": f.pairing["link"]!])
    assert(f.saved == nil)
  }

  static func uncertainRun() async throws {
    let f = Fixture()
    let app = f.session()
    app.receive(f.pairing)
    f.responses = [(200, f.home)]
    app.open()
    await app.work?.value
    let routine = app.home!.buttons[0]
    app.run(routine, confirmed: true)
    await app.work?.value
    let first = try f.lastBody()
    assert(app.result == .runUnknown)
    let reopened = f.session()
    f.responses = [(200, f.home), (200, #"{"id":"7","status":"complete"}"#),
                   (409, #"{"textKey":"routines.running"}"#), (409, #"{"textKey":"routines.hourlyLimit"}"#)]
    reopened.open()
    await reopened.work?.value
    assert(f.requests.count == 3)
    reopened.run(routine, confirmed: true)
    await reopened.work?.value
    let second = try f.lastBody()
    assert(first == second && reopened.result == .started(routine.name))
    reopened.result = nil
    reopened.run(routine, confirmed: true)
    await reopened.work?.value
    let third = try f.lastBody()
    assert(third != first && reopened.result == .alreadyRunning)
    reopened.result = nil
    reopened.run(routine, confirmed: true)
    await reopened.work?.value
    assert(reopened.result == .hourlyLimit)

    // A new tap long after a timeout must not return yesterday's run.
    reopened.result = nil
    reopened.run(routine, confirmed: true, at: Date(timeIntervalSinceNow: -3600))
    await reopened.work?.value
    let old = try f.lastBody()
    assert(reopened.result == .runUnknown)
    reopened.result = nil
    reopened.run(routine, confirmed: true)
    await reopened.work?.value
    let recent = try f.lastBody()
    assert(old != recent && reopened.result == .runUnknown)
    reopened.result = nil
    f.responses = [(200, #"{"id":"8","status":"failed"}"#)]
    reopened.run(routine, confirmed: true)
    await reopened.work?.value
    let retried = try f.lastBody()
    assert(recent == retried && reopened.result == .runEnded)
  }

  static func actions() async throws {
    let f = Fixture()
    let app = f.session()
    app.receive(f.pairing)
    f.responses = [(200, f.home), (200, #"{"id":"7","status":"running"}"#)]
    app.open()
    await app.work?.value
    let buttons = app.home!.buttons
    assert(buttons.map(\.id) == ["2", "1"])
    app.run(buttons[0], confirmed: false)
    assert(app.work == nil)
    app.run(buttons[0], confirmed: true)
    app.run(buttons[0], confirmed: true)
    await app.work?.value
    let run = try f.lastBody()
    assert(f.requests.count == 2 && f.requests.last?.url?.path == "/api/watch/run")
    assert(run.count == 3 && run["id"] as? String == "2" && run["confirmed"] as? Bool == true)
    assert(UUID(uuidString: run["requestId"] as! String) != nil && app.result == .started("Read"))
    app.result = nil
    app.run(buttons[1], confirmed: false)
    await app.work?.value
    assert(app.result == .runUnknown && f.requests.count == 3)
    app.result = nil

    let decisions = app.home!.pending
    assert(!decisions[0].reviewable)
    app.answer(decisions[0], with: .allow)
    assert(app.work == nil)
    f.responses = [(200, f.home.replacingOccurrences(of: "file: A", with: "file: B")), (204, "")]
    app.refresh()
    await app.work?.value
    app.answer(decisions[1], with: .allow)
    assert(app.work == nil)
    app.answer(app.home!.pending[1], with: .deny)
    await app.work?.value
    let answer = try f.lastBody()
    assert(f.requests.count == 5 && f.requests.last?.url?.path == "/api/watch/answer")
    assert(answer == ["id": "4", "approval": "5", "text": "Save\nfile: B", "decision": "deny"])
    assert(app.home?.pending.map(\.id) == ["3"] && app.result == .answered)
  }

  // A stale response, redirect or ambiguous delivery must never look like success.
  static func rejected() async throws {
    let f = Fixture()
    let app = f.session()
    app.receive(f.pairing)
    f.responses = [(200, f.home), (409, ""), (200, f.home), (302, #"{"name":"Redirect"}"#),
                   (404, ""), (200, f.home), (409, "")]
    app.open()
    await app.work?.value
    let home = app.home!
    let time = "2026-12-30T11:00:00Z"
    app.capture("Check", at: time, to: home.target!)
    await app.work?.value
    assert(app.result == .targetChanged && f.saved?.pending != nil)
    app.result = nil
    app.retry()
    assert(app.work == nil)
    app.refresh()
    await app.work?.value
    app.retry()
    await app.work?.value
    assert(app.result == nil && f.saved?.pending != nil)
    app.discard()
    assert(f.saved?.pending == nil && app.pending == nil)
    app.run(home.buttons[1], confirmed: false)
    await app.work?.value
    assert(app.result == .routineChanged)
    app.result = nil
    app.refresh()
    await app.work?.value
    app.answer(home.pending[1], with: .allow)
    await app.work?.value
    assert(app.result == .answerChanged && app.home?.pending.count == 1)
    app.result = nil
    app.pause()
    app.capture("Locked", at: time, to: home.target!)
    app.run(home.buttons[1], confirmed: false)
    assert(app.work == nil && f.requests.count == 7)
  }
}
