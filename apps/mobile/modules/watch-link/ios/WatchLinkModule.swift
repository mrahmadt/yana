import ExpoModulesCore
import UIKit
import WatchConnectivity

public final class WatchLinkModule: Module {
  @MainActor private lazy var watch = WatchSession { [weak self] in self?.sendEvent("onReachable") }

  public func definition() -> ModuleDefinition {
    Name("WatchLink")
    Events("onReachable")

    AsyncFunction("state") { (promise: Promise) in
      MainActor.assumeIsolated { self.watch.state(promise) }
    }.runOnQueue(.main)

    AsyncFunction("link") { (promise: Promise) in
      MainActor.assumeIsolated { self.watch.ask(["action": "link"], promise) }
    }.runOnQueue(.main)

    AsyncFunction("pair") { (server: String, language: String, link: String, token: String, person: String, promise: Promise) in
      guard let url = URLComponents(string: server), url.scheme == "https", url.host?.isEmpty == false,
        url.user == nil, url.password == nil, url.path.isEmpty, url.query == nil, url.fragment == nil,
        UUID(uuidString: link) != nil, !token.isEmpty, !person.isEmpty
      else { return promise.resolve(false) }
      MainActor.assumeIsolated {
        self.watch.ask([
          "action": "pair", "server": server, "language": language, "link": link, "token": token, "person": person,
        ], promise)
      }
    }.runOnQueue(.main)

    AsyncFunction("clear") { (link: String) in
      MainActor.assumeIsolated { self.watch.clear(link) }
    }.runOnQueue(.main)
  }
}

@MainActor
private final class WatchSession: NSObject, WCSessionDelegate {
  private let session: WCSession?
  private let reachable: () -> Void
  private var waiting: [Promise] = []
  private var clearing: String?
  private var generation = 0

  init(reachable: @escaping () -> Void) {
    self.reachable = reachable
    session = UIDevice.current.userInterfaceIdiom == .phone && WCSession.isSupported() ? .default : nil
    super.init()
    session?.delegate = self
  }

  private var open: Bool {
    UIApplication.shared.applicationState == .active && UIApplication.shared.isProtectedDataAvailable
  }

  private var status: String {
    guard open, let session, session.activationState == .activated, session.isPaired else { return "none" }
    return session.isWatchAppInstalled && session.isReachable ? "reachable" : "paired"
  }

  func state(_ promise: Promise) {
    // At first launch activation is asynchronous. Wait only for status, never queue a grant.
    if open, session?.activationState == .notActivated {
      waiting.append(promise)
      if waiting.count == 1 { session?.activate() }
    } else {
      sendClear()
      promise.resolve(status)
    }
  }

  func ask(_ message: [String: String], _ promise: Promise) {
    let pairing = message["action"] == "pair"
    guard let session, status == "reachable" else { return promise.resolve(pairing ? false : nil) }
    let sent = generation
    session.sendMessage(message, replyHandler: { [weak self] reply in
      let ok = reply["ok"] as? Bool == true
      let link = reply["link"] as? String
      DispatchQueue.main.async {
        let current = self?.generation == sent && self?.status == "reachable"
        if pairing { promise.resolve(current && ok) }
        else { promise.resolve(current ? link : nil) }
      }
    }, errorHandler: { _ in promise.resolve(pairing ? false : nil) })
  }

  func clear(_ link: String) {
    guard UUID(uuidString: link) != nil else { return }
    clearing = link
    if session?.activationState == .notActivated && waiting.isEmpty { session?.activate() }
    sendClear()
  }

  // Only a matching clear may travel later, when the Watch is back in range. A new link ignores it.
  private func sendClear() {
    guard let link = clearing, let session, status != "none" else { return }
    let message = ["action": "clear", "link": link]
    if status == "reachable" { session.sendMessage(message, replyHandler: { _ in }) }
    do {
      try session.updateApplicationContext(message)
      clearing = nil
    } catch {
      // Try again on the next activation or state change.
    }
  }

  nonisolated func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {
    DispatchQueue.main.async {
      self.sendClear()
      for promise in self.waiting { promise.resolve(self.status) }
      self.waiting.removeAll()
      if self.status == "reachable" { self.reachable() }
    }
  }

  nonisolated func sessionReachabilityDidChange(_ session: WCSession) {
    DispatchQueue.main.async {
      self.sendClear()
      if self.status == "reachable" { self.reachable() }
    }
  }

  nonisolated func sessionWatchStateDidChange(_ session: WCSession) {
    sessionReachabilityDidChange(session)
  }

  nonisolated func sessionDidBecomeInactive(_ session: WCSession) {
    DispatchQueue.main.async { self.generation += 1 }
  }

  nonisolated func sessionDidDeactivate(_ session: WCSession) {
    session.activate()
  }
}
