import Foundation
import UIKit
import UserNotifications
import os

// The notes that the person spoke to the phone (plugins/capture), each a file until the server has it. One that finds no
// connection is given to iOS, which sends it when there is one, also with the app closed.
@MainActor
public final class SpokenNotes: NSObject {
  public static let shared = SpokenNotes()

  public enum Outcome {
    // To the assistant of this name.
    case sent(String)
    case waiting
    // The person was told, with their words.
    case refused
  }

  private struct Note: Codable {
    let id: UUID
    let text: String
    let at: Date
    // Whose it is: it goes to no other account.
    let server: String
    let person: String?
    // Whom its button names; neither: whom the person chose for all.
    var assistant: String?
    var space: String?
    var tries = 0
  }
  // `PhoneCaptured` in packages/contracts.
  private struct Captured: Decodable { let name: String }

  nonisolated static let session = "app.yana.notes"
  // A server that cannot be reached, as one at home, is not waited for: the note then waits instead.
  private static let patience: TimeInterval = 10
  // After this long, as when the server is gone for good, the person is told.
  private static let longest: TimeInterval = 7 * 24 * 3600
  private static let log = Logger(subsystem: "app.yana", category: "notes")

  private lazy var background: URLSession = {
    let setup = URLSessionConfiguration.background(withIdentifier: Self.session)
    setup.sessionSendsLaunchEvents = true
    setup.httpShouldSetCookies = false
    return URLSession(configuration: setup, delegate: self, delegateQueue: .main)
  }()
  // What the server said to each, until its task ends.
  private var answers: [Int: Data] = [:]
  // iOS wants to know when all that it woke the app for is done.
  private var woken: (() -> Void)?
  private var sending = false
  // Being sent now by the app itself.
  private var busy: Set<UUID> = []

  // MARK: What the app asks for

  public func send(_ text: String, assistant: String?, space: String?) async -> Outcome {
    guard let phone = CaptureSend.phone else { return .refused }
    let note = Note(id: UUID(), text: text, at: .now, server: phone.server, person: phone.person, assistant: assistant, space: space)
    keep(note)
    let outcome = await post(note)
    // There is a connection: the ones before it too.
    if case .sent = outcome { Task { await sendNow() } }
    return outcome
  }

  // All that wait, the oldest first, as the app is open or has a connection.
  func sendNow() async {
    guard !sending else { return }
    sending = true
    defer { sending = false }
    for note in waiting() where !busy.contains(note.id) {
      for task in await background.allTasks where task.taskDescription == note.id.uuidString { task.cancel() }
      if case .waiting = await post(note) { return await resume() }
    }
  }

  // After a start: the ones that iOS does not have, as when the app ended while it sent one.
  func resume() async {
    let given = await Set(background.allTasks.compactMap(\.taskDescription))
    for note in waiting() where !given.contains(note.id.uuidString) && !busy.contains(note.id) { hand(note) }
  }

  func wake(_ done: @escaping () -> Void) {
    woken = done
    _ = background
  }

  var count: Int { waiting().count }

  // The person leaves this account.
  func forget() async {
    for note in stored() { drop(note.id) }
    for task in await background.allTasks { task.cancel() }
  }

  // MARK: Sending

  private func request(_ note: Note, _ phone: Phone) -> URLRequest? {
    guard let url = URL(string: "\(phone.server)/api/phone/capture") else { return nil }
    var post = URLRequest(url: url, timeoutInterval: Self.patience)
    post.httpMethod = "POST"
    post.httpShouldHandleCookies = false
    post.setValue("Bearer \(phone.secret)", forHTTPHeaderField: "Authorization")
    post.setValue("application/json", forHTTPHeaderField: "Content-Type")
    return post
  }

  private func body(_ note: Note, _ phone: Phone) -> Data? {
    var said = ["text": note.text]
    said["assistantId"] = note.assistant
    said["spaceId"] = note.space
    // An older server refuses what it does not know.
    if phone.person != nil {
      said["id"] = note.id.uuidString.lowercased()
      said["at"] = note.at.ISO8601Format()
    }
    return try? JSONEncoder().encode(said)
  }

  // At once, while the app runs.
  private func post(_ note: Note) async -> Outcome {
    guard let phone = CaptureSend.phone, var post = request(note, phone) else { return .waiting }
    post.httpBody = body(note, phone)
    busy.insert(note.id)
    defer { busy.remove(note.id) }
    let answer = try? await URLSession.shared.data(for: post)
    return settle(note, answer?.0, answer?.1, secret: phone.secret)
  }

  // By iOS, when there is a connection.
  private func hand(_ note: Note) {
    guard let phone = CaptureSend.phone, var post = request(note, phone), let body = body(note, phone) else { return }
    post.timeoutInterval = 60
    let file = Self.folder.appending(path: "\(note.id.uuidString).body")
    guard (try? body.write(to: file, options: Self.protection)) != nil else { return }
    let task = background.uploadTask(with: post, fromFile: file)
    task.taskDescription = note.id.uuidString
    // The first time at once. Then the server did not answer, or not as it should: each time a little later.
    if note.tries > 0 {
      task.earliestBeginDate = .now + min(3600, 30 * pow(2, Double(min(note.tries, 10))))
    }
    task.resume()
    Self.log.info("Given to iOS, try \(note.tries)")
  }

  // What the server's answer means for the note. None: it waits.
  @discardableResult
  private func settle(_ note: Note, _ data: Data?, _ response: URLResponse?, secret: String) -> Outcome {
    // Meanwhile sent another way, or the person left.
    guard FileManager.default.fileExists(atPath: Self.file(note.id).path) else { return .refused }
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    Self.log.info("Answer \(status), spoken \(Int(-note.at.timeIntervalSinceNow)) s ago")
    if status == 200, let data, let captured = try? JSONDecoder().decode(Captured.self, from: data) {
      drop(note.id)
      return .sent(captured.name)
    }
    // The server's own no is JSON; that of a proxy whose server is off is not. The app gets a new secret each time it
    // opens, a moment after the server.
    let itsOwn = data.flatMap { try? JSONSerialization.jsonObject(with: $0) } != nil
    let opens = UIApplication.shared.applicationState != .background
    let old = status == 401 && (opens || CaptureSend.phone?.secret != secret)
    let refused = itsOwn && !old && (400..<500).contains(status) && ![408, 409, 429].contains(status)
    if refused || -note.at.timeIntervalSinceNow > Self.longest {
      drop(note.id)
      tellUnsent(note.text)
      return .refused
    }
    var again = note
    if status != 0 { again.tries += 1 }
    keep(again)
    hand(again)
    return .waiting
  }

  // With what the person said, so that it is not lost.
  private func tellUnsent(_ text: String) {
    let content = UNMutableNotificationContent()
    content.title = CaptureSend.words("capture_unsent")
    content.body = text
    content.sound = .default
    UNUserNotificationCenter.current().add(
      UNNotificationRequest(identifier: "capture-\(UUID().uuidString)", content: content, trigger: nil))
  }

  // MARK: The files

  private static let protection: Data.WritingOptions = [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
  private static let folder = URL.applicationSupportDirectory.appending(path: "notes")
  private static func file(_ id: UUID) -> URL { folder.appending(path: "\(id.uuidString).json") }

  private func keep(_ note: Note) {
    do {
      try FileManager.default.createDirectory(at: Self.folder, withIntermediateDirectories: true)
      try JSONEncoder().encode(note).write(to: Self.file(note.id), options: Self.protection)
    } catch {
      Self.log.error("Not kept: \(error, privacy: .public)")
    }
  }

  private func drop(_ id: UUID) {
    try? FileManager.default.removeItem(at: Self.file(id))
    try? FileManager.default.removeItem(at: Self.folder.appending(path: "\(id.uuidString).body"))
  }

  private func stored() -> [Note] {
    let files = (try? FileManager.default.contentsOfDirectory(at: Self.folder, includingPropertiesForKeys: nil)) ?? []
    return files.filter { $0.pathExtension == "json" }
      .compactMap { try? JSONDecoder().decode(Note.self, from: Data(contentsOf: $0)) }
      .sorted { $0.at < $1.at }
  }

  // Those of the account that is signed in here. One of another account is deleted.
  private func waiting() -> [Note] {
    guard let phone = CaptureSend.phone else { return [] }
    return stored().filter { note in
      let own = note.server == phone.server && (note.person == nil || note.person == phone.person)
      if !own { drop(note.id) }
      return own
    }
  }
}

// On the main queue, as the session was made.
extension SpokenNotes: URLSessionDataDelegate {
  public nonisolated func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    let id = dataTask.taskIdentifier
    MainActor.assumeIsolated { answers[id, default: Data()].append(data) }
  }

  public nonisolated func urlSession(
    _ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?
  ) {
    let ended = task
    MainActor.assumeIsolated {
      let data = answers.removeValue(forKey: ended.taskIdentifier)
      // Cancelled by `sendNow` or `forget`.
      if (error as? URLError)?.code == .cancelled { return }
      guard let id = ended.taskDescription, var note = waiting().first(where: { $0.id.uuidString == id }) else { return }
      // iOS had a connection, but the server did not answer.
      if error != nil { note.tries += 1 }
      let secret = ended.originalRequest?.value(forHTTPHeaderField: "Authorization")?.dropFirst("Bearer ".count) ?? ""
      settle(note, data, error == nil ? ended.response : nil, secret: String(secret))
    }
  }

  public nonisolated func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
    MainActor.assumeIsolated {
      woken?()
      woken = nil
    }
  }
}
