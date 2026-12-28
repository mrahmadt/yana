import ExpoModulesCore
import UIKit

public final class SpokenNotesModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SpokenNotes")

    AsyncFunction("count") { @MainActor in SpokenNotes.shared.count }
    AsyncFunction("forget") { @MainActor in await SpokenNotes.shared.forget() }
    // The phone is known to its server again, with a new secret.
    AsyncFunction("sendNow") { @MainActor in await SpokenNotes.shared.sendNow() }
  }
}

public final class SpokenNotesDelegate: ExpoAppDelegateSubscriber {
  // Also without its screens, as when the phone comes to a saved place.
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    Task { await SpokenNotes.shared.resume() }
    return true
  }

  public func applicationDidBecomeActive(_ application: UIApplication) {
    Task { await SpokenNotes.shared.sendNow() }
  }

  public func application(
    _ application: UIApplication, handleEventsForBackgroundURLSession identifier: String,
    completionHandler: @escaping () -> Void
  ) {
    guard identifier == SpokenNotes.session else { return completionHandler() }
    SpokenNotes.shared.wake(completionHandler)
  }
}
