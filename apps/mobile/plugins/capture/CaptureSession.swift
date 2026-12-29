import ActivityKit
import AVFoundation
import AudioToolbox
import Speech
internal import SpokenNotes
import UIKit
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
  private static let patience: TimeInterval = 4
  // Longer than any phase takes: iOS then shows that nothing listens, should the app have died.
  private static let stale: TimeInterval = 90
  private static let log = Logger(subsystem: "app.yana", category: "capture")

  // The one that listens now.
  private static var current: CaptureSession?

  // The one of the Live Activity, until that is gone.
  private static var shown: CaptureSession?

  // While one waits for the microphone, a second press changes nothing.
  private static var starting = false

  static func toggle(to target: CaptureTarget?) async throws {
    if let current { return current.finish() }
    guard !starting else { return }
    starting = true
    defer { starting = false }
    let session = try CaptureSession(to: target)
    shown = session
    await session.start()
  }

  static func end(send: Bool) async {
    if let current { return current.finish(sending: send) }
    // It waits for the microphone, or for the last words.
    if let shown {
      if !send { shown.cancelled = true }
      return
    }
    // One whose app died while it listened.
    for old in Activity<CaptureAttributes>.activities { await old.end(nil, dismissalPolicy: .immediate) }
  }

  // For the list of a button's choices (CaptureTarget.swift).
  nonisolated static func words(_ key: String) -> String { CaptureSend.words(key) }
  nonisolated static func targets() async -> Data? { await CaptureSend.targets() }

  private let target: CaptureTarget?
  private let activity: Activity<CaptureAttributes>
  private var engine = AVAudioEngine()
  private let request = SFSpeechAudioBufferRecognitionRequest()
  private var task: SFSpeechRecognitionTask?
  private var clock: Task<Void, Never>?
  private var interrupted: NSObjectProtocol?
  // iOS lets the app run on for a while once the microphone stopped.
  private var running = UIBackgroundTaskIdentifier.invalid

  private var began = Date.now
  private var heardAt: Date?
  // Finished pieces, and the last one while it may still change.
  private var done = ""
  private var now = ""
  private var ended = false
  private var cancelled = false
  // The speech service stopped by itself, other than for silence.
  private var broke = false

  // The Live Activity comes before the microphone: without one, iOS ends an app that records.
  private init(to target: CaptureTarget?) throws {
    self.target = target
    for old in Activity<CaptureAttributes>.activities {
      Task { await old.end(nil, dismissalPolicy: .immediate) }
    }
    do {
      activity = try Activity.request(
        attributes: CaptureAttributes(), content: .init(state: .init(phase: .listening), staleDate: .now + Self.stale))
    } catch {
      Self.log.error("No Live Activity: \(error, privacy: .public)")
      throw NoLiveActivity()
    }
  }

  private func start() async {
    keepRunning()
    guard CaptureSend.signedIn else { return close(.signIn) }
    // iOS asks for these only while the app is open.
    guard AVAudioApplication.shared.recordPermission == .granted,
      SFSpeechRecognizer.authorizationStatus() == .authorized
    else { return close(.allow) }
    do {
      try await listen()
    } catch {
      Self.log.error("No microphone: \(error, privacy: .public)")
      quiet()
      return close(.failed)
    }
    Self.current = self
    if cancelled { return finish(sending: false) }
    began = .now
    touch()
    // Such as a phone call: what was said until then counts.
    interrupted = NotificationCenter.default.addObserver(
      forName: AVAudioSession.interruptionNotification, object: nil, queue: .main
    ) { [weak self] notice in
      // iOS also tells of its end, and can tell late of one from when the app last slept.
      let told = notice.userInfo ?? [:]
      guard told[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.began.rawValue,
        told[AVAudioSessionInterruptionReasonKey] as? UInt != Self.slept
      else { return }
      MainActor.assumeIsolated { self?.finish() }
    }
    clock = Task { [weak self] in
      while let self, !self.isOver {
        guard (try? await Task.sleep(for: .milliseconds(200))) != nil else { return }
      }
      self?.finish()
    }
  }

  // `AVAudioSession.InterruptionReason.appWasSuspended`, by its number as Swift calls it deprecated.
  private nonisolated static let slept: UInt = 1

  private var isOver: Bool {
    if ended || -began.timeIntervalSinceNow > Self.longest { return true }
    guard let heardAt else { return -began.timeIntervalSinceNow > Self.silence }
    return -heardAt.timeIntervalSinceNow > Self.pause
  }

  private func listen() async throws {
    guard let recognizer = Self.recognizer(), recognizer.isAvailable else { throw CocoaError(.featureUnsupported) }
    request.shouldReportPartialResults = true
    request.addsPunctuation = true
    request.requiresOnDeviceRecognition = recognizer.supportsOnDeviceRecognition
    // Mixed with other sound: iOS lets no app in the background interrupt it, and gives it no microphone otherwise.
    let audio = AVAudioSession.sharedInstance()
    try audio.setCategory(
      .playAndRecord, mode: .default, options: [.mixWithOthers, .allowBluetoothHFP, .defaultToSpeaker])
    try? audio.setAllowHapticsAndSystemSoundsDuringRecording(true)
    try await turnOn(audio)
    task = recognizer.recognitionTask(with: request) { [weak self] result, error in
      let text = result?.bestTranscription.formattedString ?? ""
      let piece = (result?.speechRecognitionMetadata?.speechDuration ?? 0) > 0
      let final = result?.isFinal == true
      Task { @MainActor in
        self?.hear(text, piece: piece, final: final)
        if let error { self?.stopped(error as NSError) }
      }
    }
  }

  // iOS can refuse the microphone for a moment when the button has just started the app. Each try has an engine of its
  // own, as one that failed keeps failing.
  private func turnOn(_ audio: AVAudioSession) async throws {
    let limit = Date.now.addingTimeInterval(Self.patience)
    while true {
      do {
        try audio.setActive(true)
        Self.feed(request, from: engine)
        engine.prepare()
        return try engine.start()
      } catch {
        guard Date.now < limit else { throw error }
        engine = AVAudioEngine()
        try await Task.sleep(for: .milliseconds(150))
      }
    }
  }

  // Outside the main actor, as the sound comes on a thread of its own.
  private nonisolated static func feed(_ request: SFSpeechAudioBufferRecognitionRequest, from engine: AVAudioEngine) {
    let microphone = engine.inputNode
    microphone.installTap(onBus: 0, bufferSize: 1024, format: microphone.outputFormat(forBus: 0)) { sound, _ in
      request.append(sound)
    }
  }

  // Yana's language, as the person's phone has it (en-GB), or the nearest one that Apple has, as in
  // src/speech-words.ts. Never another language: its words would make no sense.
  private static func recognizer() -> SFSpeechRecognizer? {
    let language = CaptureSend.language
    let offered = SFSpeechRecognizer.supportedLocales().map { $0.identifier(.bcp47) }
      .filter { $0.split(separator: "-").first.map(String.init) == language }.sorted()
    let own = Locale.preferredLanguages.first { offered.contains($0) }
    return (own ?? offered.first { $0 == "en-US" } ?? offered.first)
      .flatMap { SFSpeechRecognizer(locale: Locale(identifier: $0)) }
  }

  // `piece`: after a pause the phone starts anew, without what it heard before.
  private func hear(_ text: String, piece: Bool, final: Bool) {
    Self.log.info("Heard \(text.count) letters, piece \(piece), final \(final)")
    // The very last result can repeat the piece before it.
    if !text.isEmpty, !(final && now.isEmpty && done.hasSuffix(text + " ")) {
      if text != now { heardAt = .now }
      now = text
    }
    if piece || final {
      if !now.isEmpty { done += now + " " }
      now = ""
    }
    if final { ended = true }
  }

  private func stopped(_ error: NSError) {
    Self.log.error("Speech stopped: \(error, privacy: .public)")
    // 1110: it heard no speech.
    if Self.current === self, error.code != 1110 { broke = true }
    ended = true
  }

  // Stops listening, and sends what was heard, unless the person cancels.
  private func finish(sending: Bool = true) {
    guard Self.current === self else { return }
    Self.current = nil
    clock?.cancel()
    if let interrupted { NotificationCenter.default.removeObserver(interrupted) }
    // Anew: the time that iOS gives counts from here.
    keepRunning()
    engine.stop()
    engine.inputNode.removeTap(onBus: 0)
    request.endAudio()
    guard sending else {
      task?.cancel()
      quiet()
      return dismiss()
    }
    Task {
      let limit = Date.now.addingTimeInterval(Self.lastWords)
      while !ended, Date.now < limit { try? await Task.sleep(for: .milliseconds(50)) }
      task?.cancel()
      guard !cancelled else {
        quiet()
        return dismiss()
      }
      let words = (done + now).trimmingCharacters(in: .whitespacesAndNewlines)
      guard !words.isEmpty else {
        quiet()
        return close(broke ? .failed : .nothing)
      }
      await show(.init(phase: .sending))
      let outcome = await SpokenNotes.shared.send(words, assistant: target?.assistant, space: target?.space)
      touch()
      quiet()
      switch outcome {
      // With Yana's own lock on, no names.
      case .sent(let name): close(.sent, CaptureSend.locked ? "Yana" : name)
      case .waiting: close(.waiting)
      case .refused: close(.unsent)
      }
    }
  }

  // Shows how it ended for a moment.
  private func close(_ phase: CaptureAttributes.Phase, _ name: String? = nil) {
    Task {
      await show(.init(phase: phase, name: name))
      try? await Task.sleep(for: .seconds(phase == .sent || phase == .nothing ? 3 : 4))
      dismiss()
    }
  }

  private func dismiss() {
    if Self.shown === self { Self.shown = nil }
    Task {
      await activity.end(nil, dismissalPolicy: .immediate)
      stopRunning()
    }
  }

  private func show(_ state: CaptureAttributes.ContentState) async {
    await activity.update(.init(state: state, staleDate: .now + Self.stale))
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
