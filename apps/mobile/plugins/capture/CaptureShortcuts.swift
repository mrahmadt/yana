import AppIntents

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
