import AppIntents

// "Tell Yana", for the Action button, Siri and Shortcuts: listens and sends what it heard, and does not open Yana. Run
// again while it listens, it ends and sends. Recording needs the first protocol, and starting a Live Activity while the
// app is closed the second.
@available(iOS 18.0, *)
struct TellYanaIntent: AudioRecordingIntent, LiveActivityIntent {
  static let title: LocalizedStringResource = "capture_tell"
  static let openAppWhenRun = false

  // iOS gives this 30 seconds, and a note may be longer: it goes on after this returns.
  @MainActor
  func perform() async throws -> some IntentResult {
    try await CaptureSession.toggle()
    return .result()
  }
}

// iOS shows this one by itself when no Live Activity can.
@available(iOS 18.0, *)
struct NoLiveActivity: Error, CustomLocalizedStringResourceConvertible {
  var localizedStringResource: LocalizedStringResource { "capture_liveActivities" }
}

// The phrase in the other languages: AppShortcuts.strings, which plugins/capture.ts writes.
@available(iOS 18.0, *)
struct YanaShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: TellYanaIntent(), phrases: ["Tell \(.applicationName)"], shortTitle: "capture_tell",
      systemImageName: "mic")
  }
}
