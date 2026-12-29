import ActivityKit
import AppIntents
import CryptoKit
import ImageIO
import Security
import SwiftUI
import WidgetKit

// Yana's widgets: what is newest in the chats that wait for the person, from their own server. The app and the
// notification extension ask iOS to draw them again when something changed, and so does the server from iOS 26 on
// (`Pushes`); else iOS does so when it likes.
@main
struct YanaWidgets: WidgetBundle {
  var body: some Widget {
    NewestWidget()
    ListWidget()
    CountWidget()
    if #available(iOS 18.0, *) {
      TellWidget()
      TellControl()
      CaptureLive()
    }
  }
}

struct NewestWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "newest", provider: Moments()) { Framed(moment: $0, design: .newest) }
      .configurationDisplayName(words("newest"))
      .description(words("newestText"))
      .supportedFamilies([.systemSmall, .systemMedium])
      .refreshedByPushes()
  }
}

struct ListWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "list", provider: Moments()) { Framed(moment: $0, design: .list) }
      .configurationDisplayName(words("list"))
      .description(words("listText"))
      .supportedFamilies([.systemSmall, .systemMedium])
      .refreshedByPushes()
  }
}

struct CountWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "count", provider: Moments()) { Framed(moment: $0, design: .count) }
      .configurationDisplayName(words("count"))
      .description(words("countText"))
      .supportedFamilies([.systemSmall, .systemMedium, .accessoryCircular, .accessoryInline])
      .refreshedByPushes()
  }
}

// MARK: - What it shows

// GET /api/phone/glance (`PhoneGlance` in packages/contracts).
struct Glance: Codable {
  struct Chat: Codable {
    let kind: String
    let name: String?
    let group: String?
    let text: String
    let path: String
    let assistantId: String?
    let at: String
  }
  let waiting: Int
  let chats: [Chat]
}

// The last answer, kept for when the server does not give one.
struct Kept: Codable {
  let server: String
  let at: Date
  let glance: Glance
  // By the assistant's id.
  let pictures: [String: Data]

  static let file = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
    .appendingPathComponent("glance.json")

  static func read(from server: String) -> Kept? {
    (try? Data(contentsOf: file))
      .flatMap { try? JSONDecoder().decode(Kept.self, from: $0) }
      .flatMap { $0.server == server ? $0 : nil }
  }

  func write() {
    try? JSONEncoder().encode(self).write(
      to: Kept.file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }

  static func forget() { try? FileManager.default.removeItem(at: file) }
}

struct Moment: TimelineEntry {
  enum State { case signedOut, unreachable, oldServer, news(Kept, stale: Bool) }
  let date: Date
  let state: State
  // Yana's own lock is on: no names and no messages.
  var locked = false
}

struct Moments: TimelineProvider {
  func placeholder(in context: Context) -> Moment { Moment(date: .now, state: .news(sample, stale: false)) }

  // In the list of widgets one without news would not show what it is for.
  func getSnapshot(in context: Context, completion: @escaping (Moment) -> Void) {
    if context.isPreview { return completion(placeholder(in: context)) }
    Task { completion(await now()) }
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<Moment>) -> Void) {
    Task {
      let moment = await now()
      if case .news(_, stale: false) = moment.state { await tellServer() }
      completion(Timeline(entries: [moment], policy: .after(.now.addingTimeInterval(15 * 60))))
    }
  }

  private func now() async -> Moment {
    guard let phone = Phone.saved() else {
      Kept.forget()
      return Moment(date: .now, state: .signedOut)
    }
    let locked = kept("yana.lock") != nil
    let (data, status) = await ask(phone, "glance")
    if status == 401 {
      Kept.forget()
      return Moment(date: .now, state: .signedOut)
    }
    // Without `glance`: from before the widgets.
    if status == 404 { return Moment(date: .now, state: .oldServer) }
    guard status == 200, let data, let glance = try? JSONDecoder().decode(Glance.self, from: data) else {
      let state = Kept.read(from: phone.server).map { Moment.State.news($0, stale: true) }
      return Moment(date: .now, state: state ?? .unreachable, locked: locked)
    }
    let pictures = await withTaskGroup(of: (String, Data?).self) { group in
      for id in Set(glance.chats.compactMap(\.assistantId)) {
        group.addTask { (id, await ask(phone, "assistants/\(id)/picture").data.flatMap(small)) }
      }
      return await group.reduce(into: [String: Data]()) { $0[$1.0] = $1.1 }
    }
    let news = Kept(server: phone.server, at: .now, glance: glance, pictures: pictures)
    news.write()
    return Moment(date: .now, state: .news(news, stale: false), locked: locked)
  }
}

// MARK: - Pushes that make them ask again

extension WidgetConfiguration {
  fileprivate func refreshedByPushes() -> some WidgetConfiguration {
    if #available(iOS 26.0, *) { return pushHandler(Pushes.self) }
    return self
  }
}

// iOS gives all widgets of the app one token, also a new one at times, and says when the last widget is removed.
@available(iOS 26.0, *)
struct Pushes: WidgetPushHandler {
  func pushTokenDidChange(_ pushInfo: WidgetPushInfo, widgets: [WidgetInfo]) {
    let token = widgets.isEmpty ? nil : pushInfo.token
    // iOS may stop the extension once this returns.
    let done = DispatchSemaphore(value: 0)
    Task.detached {
      await Telling.shared.tell(token)
      done.signal()
    }
    _ = done.wait(timeout: .now() + 16)
  }
}

// Also each time they are drawn: the person may have signed in since, or the server did not answer.
private func tellServer() async {
  guard #available(iOS 26.0, *), let info = await WidgetCenter.shared.currentPushInfo else { return }
  await Telling.shared.tell(info.token)
}

// Gives the Yana server Yana Cloud's name for the token, as the app does for its own (src/push.ts). One at a time: iOS
// draws all widgets at once.
private actor Telling {
  static let shared = Telling()
  private static let relay = "https://push.yana-assistants.com/v1/register"
  private var last: Task<Void, Never>?

  func tell(_ token: Data?) async {
    let before = last
    let task = Task {
      await before?.value
      await self.send(token.map { $0.map { String(format: "%02x", $0) }.joined() })
    }
    last = task
    await task.value
  }

  private func send(_ token: String?) async {
    guard let phone = Phone.saved() else { return }
    let mark = SHA256.hash(data: Data("\(phone.server) \(phone.secret) \(token ?? "")".utf8)).description
    guard UserDefaults.standard.string(forKey: "told") != mark else { return }
    var relayToken: String?
    if let token {
      let environment = Bundle.main.object(forInfoDictionaryKey: "YanaPushes") as? String ?? "production"
      let wanted = ["platform": "ios", "token": token, "environment": environment, "install": phone.server]
      let (data, _) = await write("POST", Telling.relay, wanted)
      relayToken = data.flatMap { try? JSONDecoder().decode([String: String].self, from: $0) }?["relayToken"]
      if relayToken == nil { return }
    }
    let (_, status) = await write(
      "PUT", "\(phone.server)/api/phone/widgets", ["relayToken": relayToken], secret: phone.secret)
    // 404: a server from before these pushes. It is told again once the app was opened, which changes the secret.
    if status == 204 || status == 404 { UserDefaults.standard.set(mark, forKey: "told") }
  }

  private func write(
    _ method: String, _ address: String, _ body: [String: String?], secret: String? = nil
  ) async -> (data: Data?, status: Int) {
    guard let url = URL(string: address) else { return (nil, 0) }
    var request = URLRequest(url: url, timeoutInterval: 7)
    request.httpMethod = method
    request.httpShouldHandleCookies = false
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    if let secret { request.setValue("Bearer \(secret)", forHTTPHeaderField: "Authorization") }
    request.httpBody = try? JSONEncoder().encode(body)
    guard let (data, response) = try? await URLSession.shared.data(for: request) else { return (nil, 0) }
    return (data, (response as? HTTPURLResponse)?.statusCode ?? 0)
  }
}

private func ask(_ phone: Phone, _ path: String) async -> (data: Data?, status: Int) {
  guard let url = URL(string: "\(phone.server)/api/phone/\(path)") else { return (nil, 0) }
  var get = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 8)
  get.httpShouldHandleCookies = false
  get.setValue("Bearer \(phone.secret)", forHTTPHeaderField: "Authorization")
  guard let (data, response) = try? await URLSession.shared.data(for: get) else { return (nil, 0) }
  let status = (response as? HTTPURLResponse)?.statusCode ?? 0
  return (status == 200 ? data : nil, status)
}

// iOS gives a widget little memory, and a person's photo may be large.
private func small(_ picture: Data) -> Data? {
  let options: [CFString: Any] = [
    kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
    kCGImageSourceThumbnailMaxPixelSize: 132,
  ]
  return CGImageSourceCreateWithData(picture as CFData, nil)
    .flatMap { CGImageSourceCreateThumbnailAtIndex($0, 0, options as CFDictionary) }
    .flatMap { UIImage(cgImage: $0).pngData() }
}

private let sample: Kept = {
  let ids = ["One", "Two", "Three"]
  let chats = ids.enumerated().map { index, id in
    Glance.Chat(
      kind: "replied", name: words("sampleName\(id)"), group: nil, text: words("sampleText\(id)"), path: "",
      assistantId: id, at: ISO8601DateFormatter().string(from: .now.addingTimeInterval(Double(index) * -1_500)))
  }
  let pictures = ids.reduce(into: [String: Data]()) { all, id in
    all[id] = Bundle.main.url(forResource: "sample\(id)", withExtension: "png").flatMap { try? Data(contentsOf: $0) }
  }
  return Kept(server: "", at: .now, glance: Glance(waiting: 3, chats: chats), pictures: pictures)
}()

// MARK: - How it looks

enum Design { case newest, list, count }

struct Framed: View {
  @Environment(\.widgetFamily) private var family
  @Environment(\.colorScheme) private var scheme
  let moment: Moment
  let design: Design

  var body: some View {
    let arabic = language == "ar"
    Group {
      if family == .accessoryCircular || family == .accessoryInline {
        OnLockScreen(count: waiting)
      } else {
        content.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
          .foregroundStyle(Clarity.ink(scheme))
      }
    }
    .environment(\.layoutDirection, arabic ? .rightToLeft : .leftToRight)
    .environment(\.locale, locale)
    .widgetURL(newest.flatMap(address))
    .background(scheme)
  }

  private var newest: Glance.Chat? {
    if case .news(let kept, _) = moment.state { kept.glance.chats.first } else { nil }
  }

  // Nil when nobody knows.
  private var waiting: Int? {
    if case .news(let kept, _) = moment.state { kept.glance.waiting } else { nil }
  }

  @ViewBuilder private var content: some View {
    switch moment.state {
    case .signedOut: Notice(title: "Yana", text: words("signIn"))
    case .unreachable: Notice(title: "Yana", text: words("unreachable"))
    case .oldServer: Notice(title: "Yana", text: words("oldServer"))
    case .news(let kept, let stale):
      let count = kept.glance.waiting
      let foot = stale ? words("updated", ["time": time(kept.at)]) : counted("waiting", count)
      if count == 0 {
        Notice(title: words("quiet"), text: words("updated", ["time": time(kept.at)]))
      } else if design == .count && family == .systemSmall {
        Number(kept: kept, links: false, foot: stale ? foot : nil)
      } else if moment.locked {
        VStack(alignment: .leading, spacing: 2) {
          Kites(kept: kept, links: false)
          Spacer(minLength: 0)
          Text(counted("waiting", count)).font(face(16, .semibold))
          Text(stale ? foot : words("locked")).font(face(12)).foregroundStyle(Clarity.muted(scheme))
        }
      } else if let first = kept.glance.chats.first {
        if design == .list {
          Rows(kept: kept, medium: family == .systemMedium)
        } else if design == .count && count > 1 {
          HStack(spacing: 14) {
            Number(kept: kept, links: true, foot: stale ? foot : nil).frame(width: 114, alignment: .leading)
            Rectangle().fill(Clarity.line(scheme)).frame(width: 1)
            Message(kept: kept, chat: first, kite: 24, size: 14, lines: 5, foot: nil)
          }
        } else if family == .systemMedium {
          Message(kept: kept, chat: first, kite: 36, size: 16, lines: 3, foot: foot)
        } else {
          Message(kept: kept, chat: first, kite: 28, size: 14, lines: 4, foot: foot)
        }
      } else {
        // Its message is gone, but Yana still marks the chat.
        Notice(title: counted("waiting", count), text: words("locked"))
      }
    }
  }
}

private struct Message: View {
  @Environment(\.colorScheme) private var scheme
  let kept: Kept
  let chat: Glance.Chat
  let kite: CGFloat
  let size: CGFloat
  let lines: Int
  let foot: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 8) {
        Kite(kept: kept, chat: chat, size: kite)
        Text(title(chat)).font(face(15, .semibold)).lineLimit(1).privacySensitive()
        Spacer(minLength: 0)
        Text(time(chat.at)).font(face(12)).foregroundStyle(Clarity.muted(scheme)).lineLimit(1).fixedSize()
      }
      Said(chat: chat, size: size, lines: lines).padding(.top, 5)
      Spacer(minLength: 0)
      if let foot { Text(foot).font(face(12.5, .medium)).lineLimit(1) }
    }
  }
}

// A message in its own direction, which may not be the one of Yana's language.
private struct Said: View {
  let chat: Glance.Chat
  let size: CGFloat
  let lines: Int

  var body: some View {
    let text = chat.text.isEmpty ? unsaid(chat) : chat.text
    let arabic = isArabic(text)
    Text(text).font(face(size, arabic: arabic)).lineLimit(lines).privacySensitive()
      .frame(maxWidth: .infinity, alignment: .leading)
      .environment(\.layoutDirection, arabic ? .rightToLeft : .leftToRight)
  }
}

private struct Rows: View {
  @Environment(\.colorScheme) private var scheme
  let kept: Kept
  let medium: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      ForEach(Array(kept.glance.chats.enumerated()), id: \.offset) { index, chat in
        if index > 0 { Spacer(minLength: 0) }
        if medium, let url = address(chat) { Link(destination: url) { row(chat) } } else { row(chat) }
      }
      if kept.glance.chats.count < 3 { Spacer(minLength: 0).layoutPriority(-1) }
    }
  }

  private func row(_ chat: Glance.Chat) -> some View {
    HStack(spacing: 10) {
      Kite(kept: kept, chat: chat, size: medium ? 34 : 30)
      VStack(alignment: .leading, spacing: 0) {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Text(title(chat)).font(face(medium ? 15 : 14, .semibold)).lineLimit(1).privacySensitive()
          if medium {
            Spacer(minLength: 0)
            Text(time(chat.at)).font(face(12)).foregroundStyle(Clarity.muted(scheme)).fixedSize()
          }
        }
        Said(chat: chat, size: 12, lines: 1).foregroundStyle(Clarity.muted(scheme))
      }
      Spacer(minLength: 0)
    }
  }
}

private struct Number: View {
  @Environment(\.colorScheme) private var scheme
  let kept: Kept
  let links: Bool
  let foot: String?

  var body: some View {
    let count = kept.glance.waiting
    VStack(alignment: .leading, spacing: 0) {
      VStack(alignment: .leading, spacing: 0) {
        Text(count > 99 ? "99+" : String(count)).font(drawn("Gabarito-Regular", 56, .extrabold))
          .minimumScaleFactor(0.5).lineLimit(1).frame(height: 54)
        Text(counted("label", count)).font(face(14, .medium)).lineLimit(1).minimumScaleFactor(0.8)
      }
      .accessibilityElement(children: .ignore).accessibilityLabel(counted("waiting", count))
      if let foot { Text(foot).font(face(12)).foregroundStyle(Clarity.muted(scheme)).lineLimit(1) }
      Spacer(minLength: 0)
      Kites(kept: kept, links: links)
    }
  }
}

private struct Kites: View {
  let kept: Kept
  let links: Bool

  var body: some View {
    HStack(spacing: 5) {
      ForEach(Array(kept.glance.chats.enumerated()), id: \.offset) { _, chat in
        let kite = Kite(kept: kept, chat: chat, size: 34)
        if links, let url = address(chat) {
          Link(destination: url) { kite }.accessibilityLabel(title(chat))
        } else {
          kite
        }
      }
    }
  }
}

private struct Kite: View {
  let kept: Kept
  let chat: Glance.Chat
  let size: CGFloat

  var body: some View {
    let picture = chat.assistantId.flatMap { kept.pictures[$0] }.flatMap { UIImage(data: $0) }
    Group {
      if let picture {
        Image(uiImage: picture).resizable().toned().scaledToFill()
      } else {
        YanaKite()
      }
    }
    .frame(width: size, height: size).clipShape(RoundedRectangle(cornerRadius: size * 0.22, style: .continuous))
    .accessibilityHidden(true)
  }
}

private struct YanaKite: View {
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    Image(uiImage: UIImage(named: scheme == .dark ? "kite-dark.png" : "kite-light.png") ?? UIImage())
      .resizable().toned().scaledToFit().accessibilityHidden(true)
  }
}

private struct Notice: View {
  @Environment(\.colorScheme) private var scheme
  let title: String
  let text: String

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      YanaKite().frame(width: 44, height: 44, alignment: .leading)
      Spacer(minLength: 0)
      Text(title).font(face(16, .semibold)).lineLimit(1)
      Text(text).font(face(12)).foregroundStyle(Clarity.muted(scheme)).lineLimit(3)
    }
  }
}

// Only ever the number.
private struct OnLockScreen: View {
  @Environment(\.widgetFamily) private var family
  let count: Int?

  var body: some View {
    if family == .accessoryInline {
      Text(count.map { $0 == 0 ? words("quiet") : counted("waiting", $0) } ?? "Yana")
    } else {
      ZStack {
        AccessoryWidgetBackground()
        VStack(spacing: 0) {
          Image(uiImage: UIImage(named: "kite-white.png") ?? UIImage()).resizable().scaledToFit().frame(height: 24)
          Text(count.map { $0 > 99 ? "99+" : String($0) } ?? "–").font(face(20, .semibold))
        }
      }
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(count.map { counted("waiting", $0) } ?? "Yana")
    }
  }
}

// MARK: - A note that the person speaks while Yana is closed (plugins/capture)

// iOS runs the intents of the buttons in the app, never here.
@available(iOS 18.0, *)
@MainActor
enum CaptureSession {
  static func toggle(to: CaptureTarget?) async throws {}
  static func end(send: Bool) async {}
  // For the list of a button's choices (CaptureTarget.swift).
  nonisolated static func words(_ key: String) -> String { YanaWidget.words(key) }
  nonisolated static func targets() async -> Data? {
    guard let phone = Phone.saved() else { return nil }
    return await ask(phone, "targets").data
  }
}

// What the person changes when they edit the widget, and the control.
@available(iOS 18.0, *)
struct TellConfiguration: WidgetConfigurationIntent {
  static let title = LocalizedStringResource("capture_tell", table: "YanaWidgetWords")

  @Parameter(title: LocalizedStringResource("capture_to", table: "YanaWidgetWords")) var to: CaptureTarget?
}

@available(iOS 18.0, *)
struct TellControlConfiguration: ControlConfigurationIntent {
  static let title = LocalizedStringResource("capture_tell", table: "YanaWidgetWords")

  @Parameter(title: LocalizedStringResource("capture_to", table: "YanaWidgetWords")) var to: CaptureTarget?
}

@available(iOS 18.0, *)
extension CaptureTarget {
  // The two lines of a button: "Tell Nora", or "Tell Yana" and the space. With Yana's own lock on, no names.
  var lines: (String, String?) {
    guard kept("yana.lock") == nil, let name else { return (words("capture_tell"), nil) }
    if space != nil { return (words("capture_tell"), name) }
    // Marks around the name keep its own order in an Arabic line, as in src/news-words.ts.
    return (words("capture_tellName", ["name": language == "ar" ? "\u{2068}\(name)\u{2069}" : name]), nil)
  }
}

// On the Home Screen: the whole widget is one button.
@available(iOS 18.0, *)
struct TellWidget: Widget {
  var body: some WidgetConfiguration {
    AppIntentConfiguration(kind: "tell", intent: TellConfiguration.self, provider: Chosen()) { Tell(to: $0.to) }
      .configurationDisplayName(words("capture_tell"))
      .description(words("capture_tellText"))
      .supportedFamilies([.systemSmall])
      // Its edges are the button too: elsewhere a tap opens Yana.
      .contentMarginsDisabled()
  }
}

// In Control Center, on the Lock Screen and for the Action button.
@available(iOS 18.0, *)
struct TellControl: ControlWidget {
  var body: some ControlWidgetConfiguration {
    AppIntentControlConfiguration(kind: "tell-control", intent: TellControlConfiguration.self) { chosen in
      ControlWidgetButton(action: TellYanaIntent(to: chosen.to)) {
        let (title, space) = (chosen.to ?? .account).lines
        Label {
          Text(title)
          if let space { Text(space) }
        } icon: {
          Image(systemName: "mic.fill")
        }
      }
    }
    .displayName(LocalizedStringResource("capture_tell", table: "YanaWidgetWords"))
    .description(LocalizedStringResource("capture_tellText", table: "YanaWidgetWords"))
  }
}

@available(iOS 18.0, *)
private struct Chosen: AppIntentTimelineProvider {
  struct Entry: TimelineEntry {
    let date = Date.now
    var to: CaptureTarget?
  }
  func placeholder(in context: Context) -> Entry { Entry() }
  func snapshot(for chosen: TellConfiguration, in context: Context) async -> Entry { Entry(to: chosen.to) }
  // The app has it drawn again when Yana's lock changes.
  func timeline(for chosen: TellConfiguration, in context: Context) async -> Timeline<Entry> {
    Timeline(entries: [Entry(to: chosen.to)], policy: .never)
  }
}

@available(iOS 18.0, *)
private struct Tell: View {
  let to: CaptureTarget?
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    let (title, space) = (to ?? .account).lines
    Button(intent: TellYanaIntent(to: to)) {
      VStack(alignment: .leading, spacing: 0) {
        HStack(alignment: .top) {
          YanaKite().frame(width: 36, height: 36)
          Spacer(minLength: 0)
          Image(systemName: "mic.fill").font(.system(size: 28)).foregroundStyle(Clarity.onAction(scheme))
            .frame(width: 64, height: 64)
            .background { Circle().fill(Clarity.action(scheme)).widgetAccentable() }
            .accessibilityHidden(true)
        }
        Spacer(minLength: 0)
        Text(title).font(face(16, .semibold)).lineLimit(space == nil ? 2 : 1)
        if let space { Text(space).font(face(14)).lineLimit(1).foregroundStyle(Clarity.muted(scheme)) }
      }
      .padding(16).frame(maxWidth: .infinity, maxHeight: .infinity).contentShape(Rectangle())
    }
    .buttonStyle(.plain).foregroundStyle(Clarity.ink(scheme))
    .environment(\.layoutDirection, language == "ar" ? .rightToLeft : .leftToRight)
    .background(scheme)
  }
}

@available(iOS 18.0, *)
struct CaptureLive: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: CaptureAttributes.self) { context in
      Captured(state: context.state, isStale: context.isStale)
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.center) { CaptureLine(state: context.state, isStale: context.isStale) }
        DynamicIslandExpandedRegion(.bottom) {
          // The island is always black, and its round corners would cut the buttons.
          if context.state.phase == .listening, !context.isStale {
            CaptureButtons(scheme: .dark).padding([.horizontal, .bottom], 8)
          }
        }
      } compactLeading: {
        IslandKite()
      } compactTrailing: {
        if !context.isStale { CaptureMark(phase: context.state.phase) }
      } minimal: {
        IslandKite()
      }
    }
  }
}

// On the Lock Screen.
@available(iOS 18.0, *)
private struct Captured: View {
  @Environment(\.colorScheme) private var scheme
  let state: CaptureAttributes.ContentState
  let isStale: Bool

  var body: some View {
    VStack(spacing: 12) {
      HStack(spacing: 10) {
        YanaKite().frame(width: 36, height: 36)
        CaptureLine(state: state, isStale: isStale).foregroundStyle(Clarity.ink(scheme))
        Spacer(minLength: 0)
        if !isStale { CaptureMark(phase: state.phase).foregroundStyle(Clarity.muted(scheme)) }
      }
      if state.phase == .listening, !isStale { CaptureButtons(scheme: scheme) }
    }
    .padding(16)
    .environment(\.layoutDirection, language == "ar" ? .rightToLeft : .leftToRight)
    .activityBackgroundTint(Clarity.canvas(scheme))
  }
}

@available(iOS 18.0, *)
private struct CaptureLine: View {
  let state: CaptureAttributes.ContentState
  // The app died before it could say how the note ended.
  let isStale: Bool

  var body: some View {
    // Marks around the name keep its own order in an Arabic line, as in src/news-words.ts.
    let name = state.name.map { language == "ar" ? "\u{2068}\($0)\u{2069}" : $0 } ?? ""
    let phase = isStale ? "tell" : state.phase.rawValue
    Text(phase == "signIn" ? words("signIn") : words("capture_\(phase)", ["name": name]))
      .font(face(16, .semibold)).lineLimit(2)
  }
}

@available(iOS 18.0, *)
private struct CaptureButtons: View {
  let scheme: ColorScheme

  var body: some View {
    HStack(spacing: 8) {
      button("capture_cancel", send: false, Clarity.ink(scheme), on: Clarity.tonal(scheme))
      button("capture_send", send: true, Clarity.onAction(scheme), on: Clarity.action(scheme))
    }
    .environment(\.layoutDirection, language == "ar" ? .rightToLeft : .leftToRight)
  }

  private func button(_ key: String, send: Bool, _ ink: Color, on fill: Color) -> some View {
    Button(intent: EndNoteIntent(send: send)) {
      Text(words(key)).font(face(16, .semibold)).lineLimit(1).foregroundStyle(ink)
        .frame(maxWidth: .infinity, minHeight: Clarity.target)
        .background(fill, in: RoundedRectangle(cornerRadius: Clarity.corner, style: .continuous))
    }
    .buttonStyle(.plain)
  }
}

@available(iOS 18.0, *)
private struct CaptureMark: View {
  let phase: CaptureAttributes.Phase

  var body: some View {
    switch phase {
    case .listening: Image(systemName: "mic.fill").symbolEffect(.pulse)
    case .sending: Image(systemName: "arrow.up")
    case .sent: Image(systemName: "checkmark")
    case .waiting: Image(systemName: "clock")
    case .unsent, .nothing, .allow, .failed, .signIn: Image(systemName: "exclamationmark")
    }
  }
}

// The island is always black.
private struct IslandKite: View {
  var body: some View {
    Image(uiImage: UIImage(named: "kite-dark.png") ?? UIImage()).resizable().scaledToFit().frame(height: 22)
      .accessibilityLabel("Yana")
  }
}

extension View {
  @ViewBuilder fileprivate func background(_ scheme: ColorScheme) -> some View {
    if #available(iOS 17.0, *) {
      containerBackground(Clarity.canvas(scheme), for: .widget)
    } else {
      padding().background(Clarity.canvas(scheme))
    }
  }
}

extension Image {
  // On a tinted or clear home screen iOS would paint a picture as one white square.
  @ViewBuilder fileprivate func toned() -> some View {
    if #available(iOS 18.0, *) { widgetAccentedRenderingMode(.desaturated) } else { self }
  }
}

// MARK: - Its words

private func title(_ chat: Glance.Chat) -> String { chat.group ?? chat.name ?? words("someone") }

// What a message without words is about.
private func unsaid(_ chat: Glance.Chat) -> String {
  words("\(chat.kind.replacingOccurrences(of: "-", with: "_"))_text")
}

// By its first letter.
private func isArabic(_ text: String) -> Bool {
  text.unicodeScalars.first(where: \.properties.isAlphabetic).map { (0x600...0x6FF).contains($0.value) } ?? false
}

// Read by the app in src/widget.ts.
private func address(_ chat: Glance.Chat) -> URL? {
  var url = URLComponents(string: "yana://open")
  url?.queryItems = [URLQueryItem(name: "path", value: chat.path)]
  return url?.url
}

// The language that the app shows (src/language.ts); without it, the phone's.
private var language: String {
  kept("yana.language").flatMap { String(data: $0, encoding: .utf8) }
    ?? Bundle.main.preferredLocalizations.first ?? "en"
}

// In that language, with the phone's own 12 or 24 hours, and digits as Yana writes them.
private var locale: Locale {
  var parts = Locale.Components(locale: .current)
  parts.languageComponents = Locale.Language.Components(identifier: language)
  parts.numberingSystem = Locale.NumberingSystem("latn")
  parts.hourCycle = Locale.current.hourCycle
  return Locale(components: parts)
}

private func time(_ at: String) -> String {
  let form = ISO8601DateFormatter()
  form.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
  return (form.date(from: at) ?? ISO8601DateFormatter().date(from: at)).map(time) ?? ""
}

// The day, once it is not today.
private func time(_ date: Date) -> String {
  let form = Date.FormatStyle(locale: locale)
  return date.formatted(
    Calendar.current.isDateInToday(date) ? form.hour().minute() : form.day().month(.abbreviated))
}

private enum Weight: Int { case regular = 400, medium = 500, semibold = 600, extrabold = 800 }

private func face(_ size: CGFloat, _ weight: Weight = .regular, arabic: Bool = language == "ar") -> Font {
  guard arabic else { return drawn("RethinkSans-Regular", size, weight) }
  let name = [.semibold: "SemiBold", .medium: "Medium"][weight] ?? "Regular"
  return .custom("IBMPlexSansArabic-\(name)", fixedSize: size)
}

// These fonts hold all their weights in one file, and iOS finds only the normal one by its name.
private func drawn(_ name: String, _ size: CGFloat, _ weight: Weight) -> Font {
  let axis = 0x7767_6874  // wght
  let variation = UIFontDescriptor.AttributeName(rawValue: kCTFontVariationAttribute as String)
  let font = UIFontDescriptor(fontAttributes: [.name: name, variation: [axis: weight.rawValue]])
  return Font(UIFont(descriptor: font, size: size))
}

private func words(_ key: String, _ values: [String: String] = [:]) -> String {
  let texts = Bundle.main.path(forResource: language, ofType: "lproj").flatMap { Bundle(path: $0) } ?? .main
  let text = NSLocalizedString(key, tableName: "YanaWidgetWords", bundle: texts, comment: "")
  return values.reduce(text) { $0.replacingOccurrences(of: "{{\($1.key)}}", with: $1.value) }
}

// The plural forms of docs/translating.md. Spanish has its third one only for millions.
private func counted(_ key: String, _ count: Int) -> String {
  let form: String
  if language == "ar" {
    switch (count, count % 100) {
    case (0, _): form = "zero"
    case (1, _): form = "one"
    case (2, _): form = "two"
    case (_, 3...10): form = "few"
    case (_, 11...99): form = "many"
    default: form = "other"
    }
  } else {
    form = count == 1 ? "one" : "other"
  }
  return words("\(key)_\(form)", ["count": String(count)])
}

// MARK: - What the app saved with expo-secure-store in the keychain group that both share

private func kept(_ key: String) -> Data? {
  let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "app:no-auth",
    kSecAttrAccount as String: Data(key.utf8),
    kSecReturnData as String: true,
    kSecMatchLimit as String: kSecMatchLimitOne,
  ]
  var found: CFTypeRef?
  guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess else { return nil }
  return found as? Data
}

// src/phone.ts.
private struct Phone: Decodable {
  let server: String
  let secret: String

  static func saved() -> Phone? {
    kept("yana.phone").flatMap { try? JSONDecoder().decode(Phone.self, from: $0) }
  }
}
