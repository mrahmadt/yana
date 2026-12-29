import ActivityKit

// The Live Activity of a note that the person speaks while Yana stays closed. The app starts and changes it
// (CaptureSession.swift); the widget extension draws it (plugins/widget/YanaWidget.swift).
@available(iOS 18.0, *)
struct CaptureAttributes: ActivityAttributes {
  // By the names of its words, after `capture_`; `signIn` has the widget's own.
  enum Phase: String, Codable { case listening, sending, sent, waiting, unsent, nothing, allow, failed, signIn }

  struct ContentState: Codable, Hashable {
    var phase: Phase
    // The assistant that got it.
    var name: String?
  }
}
