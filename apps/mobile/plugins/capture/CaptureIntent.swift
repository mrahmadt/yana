import AppIntents

// What the person starts from outside the app. The widget extension has these too, for its buttons, but iOS runs them in
// the app, as both change a Live Activity: there `CaptureSession` is the real one.

// "Tell Yana", for the Action button, Siri, Shortcuts, the widget and the control: listens and sends what it heard, and
// does not open Yana. Run again while it listens, it ends and sends. Recording needs the first protocol, and starting a
// Live Activity while the app is closed the second.
@available(iOS 18.0, *)
struct TellYanaIntent: AudioRecordingIntent, LiveActivityIntent {
  static let title: LocalizedStringResource = "capture_tell"
  static let openAppWhenRun = false

  // Without one: whom the person chose in Yana's settings.
  @Parameter(title: "capture_to") var to: CaptureTarget?

  init() {}
  init(to: CaptureTarget?) { self.to = to }

  // iOS gives this 30 seconds, and a note may be longer: it goes on after this returns.
  @MainActor
  func perform() async throws -> some IntentResult {
    try await CaptureSession.toggle(to: to)
    return .result()
  }
}

// Cancel and Send, on the Live Activity.
@available(iOS 18.0, *)
struct EndNoteIntent: LiveActivityIntent {
  static let title: LocalizedStringResource = "capture_tell"
  static let isDiscoverable = false

  @Parameter(title: "capture_send") var send: Bool

  init() {}
  init(send: Bool) { self.send = send }

  @MainActor
  func perform() async throws -> some IntentResult {
    await CaptureSession.end(send: send)
    return .result()
  }
}
