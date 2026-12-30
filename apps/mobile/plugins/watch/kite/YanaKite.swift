import SwiftUI
import WidgetKit

// The face is only a launcher. It can draw the same kite before and after setup.
private struct KiteEntry: TimelineEntry {
  let date = Date()
}

private struct KiteProvider: TimelineProvider {
  func placeholder(in context: Context) -> KiteEntry { KiteEntry() }

  func getSnapshot(in context: Context, completion: @escaping (KiteEntry) -> Void) {
    completion(KiteEntry())
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<KiteEntry>) -> Void) {
    completion(Timeline(entries: [KiteEntry()], policy: .never))
  }
}

private struct KiteView: View {
  @Environment(\.widgetRenderingMode) private var mode

  var body: some View {
    Image(mode == .fullColor ? "FaceColor" : "FaceMono")
      .resizable()
      .scaledToFit()
      .accessibilityLabel(Text("tell", tableName: "Kite"))
      .containerBackground(for: .widget) { AccessoryWidgetBackground() }
      .widgetURL((Bundle.main.object(forInfoDictionaryKey: "TellURL") as? String).flatMap(URL.init(string:)))
  }
}

@main
struct YanaKite: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "YanaKite", provider: KiteProvider()) { _ in KiteView() }
      .configurationDisplayName(Text("tell", tableName: "Kite"))
      .description(Text("shortcut", tableName: "Kite"))
      .supportedFamilies([.accessoryCircular])
  }
}
