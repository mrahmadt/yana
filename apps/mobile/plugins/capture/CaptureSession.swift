import ActivityKit
import AVFoundation
import AudioToolbox
import Speech
import UIKit
import UserNotifications
import os

// One spoken note: the phone listens, turns it into words by itself and sends them. It runs in the app without its
// screens, where no JavaScript does, also while the phone is locked.
@available(iOS 18.0, *)
@MainActor
final class CaptureSession {
  // No new words for this long ends a note; so does saying nothing at all, or going on and on.
  private static let pause: TimeInterval = 2
  private static let silence: TimeInterval = 8
  private static let longest: TimeInterval = 60
  // The last words come a moment after the microphone stops.
  private static let lastWords: TimeInterval = 3
  private static let log = Logger(subsystem: "app.yana", category: "capture")

  // The one that listens now.
  private static var current: CaptureSession?

  static func toggle() throws {
    if let current { return current.finish() }
    try CaptureSession().start()
  }

  private let activity: Activity<CaptureAttributes>
  private let engine = AVAudioEngine()
  private let request = SFSpeechAudioBufferRecognitionRequest()
  private var task: SFSpeechRecognitionTask?
  private var clock: Task<Void, Never>?
  private var interrupted: NSObjectProtocol?
  // iOS lets the app run on for a while once the microphone stopped.
  private var running = UIBackgroundTaskIdentifier.invalid

  private let began = Date.now
  private var heardAt: Date?
  // Finished pieces, and the last one while it may still change.
  private var done = ""
  private var now = ""
  private var ended = false

  // The Live Activity comes before the microphone: without one, iOS ends an app that records.
  private init() throws {
    for old in Activity<CaptureAttributes>.activities {
      Task { await old.end(nil, dismissalPolicy: .immediate) }
    }
    do {
      activity = try Activity.request(
        attributes: CaptureAttributes(), content: .init(state: .init(phase: .listening), staleDate: nil))
    } catch {
      Self.log.error("No Live Activity: \(error, privacy: .public)")
      throw NoLiveActivity()
    }
  }

  private func start() {
    keepRunning()
    guard CaptureSend.signedIn else { return close(.signIn) }
    // iOS asks for these only while the app is open.
    guard AVAudioApplication.shared.recordPermission == .granted,
      SFSpeechRecognizer.authorizationStatus() == .authorized
    else { return close(.allow) }
    do {
      try listen()
    } catch {
      Self.log.error("No microphone: \(error, privacy: .public)")
      quiet()
      return close(.failed)
    }
    Self.current = self
    touch()
    // Such as a phone call: what was said until then counts.
    interrupted = NotificationCenter.default.addObserver(
      forName: AVAudioSession.interruptionNotification, object: nil, queue: .main
    ) { [weak self] _ in MainActor.assumeIsolated { self?.finish() } }
    clock = Task { [weak self] in
      while let self, !self.isOver {
        guard (try? await Task.sleep(for: .milliseconds(200))) != nil else { return }
      }
      self?.finish()
    }
  }

  private var isOver: Bool {
    if ended || -began.timeIntervalSinceNow > Self.longest { return true }
    guard let heardAt else { return -began.timeIntervalSinceNow > Self.silence }
    return -heardAt.timeIntervalSinceNow > Self.pause
  }

  private func listen() throws {
    guard let recognizer = Self.recognizer(), recognizer.isAvailable else { throw CocoaError(.featureUnsupported) }
    request.shouldReportPartialResults = true
    request.addsPunctuation = true
    request.requiresOnDeviceRecognition = recognizer.supportsOnDeviceRecognition
    // Not one that mixes with other sound: iOS starts no such recording for a closed app.
    let audio = AVAudioSession.sharedInstance()
    try audio.setCategory(.playAndRecord, mode: .default, options: [.allowBluetoothHFP, .defaultToSpeaker])
    try? audio.setAllowHapticsAndSystemSoundsDuringRecording(true)
    try audio.setActive(true)
    Self.feed(request, from: engine)
    engine.prepare()
    try engine.start()
    task = recognizer.recognitionTask(with: request) { [weak self] result, error in
      let text = result?.bestTranscription.formattedString
      let over = error != nil || result?.isFinal == true
      Task { @MainActor in self?.hear(text, over: over) }
    }
  }

  // Outside the main actor, as the sound comes on a thread of its own.
  private nonisolated static func feed(_ request: SFSpeechAudioBufferRecognitionRequest, from engine: AVAudioEngine) {
    let microphone = engine.inputNode
    microphone.installTap(onBus: 0, bufferSize: 1024, format: microphone.outputFormat(forBus: 0)) { sound, _ in
      request.append(sound)
    }
  }

  // Yana's language, as the person's phone has it (en-GB), or as Apple has it.
  private static func recognizer() -> SFSpeechRecognizer? {
    let language = CaptureSend.language
    let own = Locale.preferredLanguages.first { $0.split(separator: "-").first.map(String.init) == language }
    return own.flatMap { SFSpeechRecognizer(locale: Locale(identifier: $0)) }
      ?? SFSpeechRecognizer(locale: Locale(identifier: language)) ?? SFSpeechRecognizer()
  }

  private func hear(_ text: String?, over: Bool) {
    if let text, !text.isEmpty, text != now {
      // After a short pause the phone can start anew, without what it heard before.
      if text.count < now.count, text.split(separator: " ").first != now.split(separator: " ").first {
        done += now + " "
      }
      now = text
      heardAt = .now
    }
    if over { ended = true }
  }

  // Stops listening, and sends what was heard.
  private func finish() {
    guard Self.current === self else { return }
    Self.current = nil
    clock?.cancel()
    if let interrupted { NotificationCenter.default.removeObserver(interrupted) }
    // Anew: the time that iOS gives counts from here.
    keepRunning()
    engine.stop()
    engine.inputNode.removeTap(onBus: 0)
    request.endAudio()
    Task {
      let limit = Date.now.addingTimeInterval(Self.lastWords)
      while !ended, Date.now < limit { try? await Task.sleep(for: .milliseconds(50)) }
      task?.cancel()
      let words = (done + now).trimmingCharacters(in: .whitespacesAndNewlines)
      guard !words.isEmpty else {
        quiet()
        return close(.nothing)
      }
      await show(.init(phase: .sending))
      let name = await CaptureSend.send(words)
      if name == nil { await tellUnsent(words) }
      touch()
      quiet()
      close(name == nil ? .unsent : .sent, name)
    }
  }

  // Shows how it ended for a moment.
  private func close(_ phase: CaptureAttributes.Phase, _ name: String? = nil) {
    Task {
      await show(.init(phase: phase, name: name))
      try? await Task.sleep(for: .seconds(phase == .sent || phase == .nothing ? 3 : 4))
      await activity.end(nil, dismissalPolicy: .immediate)
      stopRunning()
    }
  }

  private func show(_ state: CaptureAttributes.ContentState) async {
    await activity.update(.init(state: state, staleDate: nil))
  }

  // With what the person said, so that it is not lost.
  private func tellUnsent(_ words: String) async {
    let content = UNMutableNotificationContent()
    content.title = CaptureSend.words("capture_unsent")
    content.body = words
    content.sound = .default
    try? await UNUserNotificationCenter.current().add(
      UNNotificationRequest(identifier: "capture-\(UUID().uuidString)", content: content, trigger: nil))
  }

  // Other sound, such as music, goes on.
  private func quiet() {
    guard Self.current == nil else { return }
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }

  // The system's short one, which needs no screen.
  private func touch() { AudioServicesPlaySystemSound(1519) }

  private func keepRunning() {
    let before = running
    running = UIApplication.shared.beginBackgroundTask { [weak self] in
      MainActor.assumeIsolated { self?.stopRunning() }
    }
    if before != .invalid { UIApplication.shared.endBackgroundTask(before) }
  }

  private func stopRunning() {
    guard running != .invalid else { return }
    UIApplication.shared.endBackgroundTask(running)
    running = .invalid
  }
}
