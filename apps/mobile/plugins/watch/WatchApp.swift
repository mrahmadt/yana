import SwiftUI

@main
struct YanaWatchApp: App {
  @StateObject private var session = WatchSession(store: WatchKeychain())
  @Environment(\.scenePhase) private var phase

  var body: some Scene {
    WindowGroup {
      WatchView(session: session)
        .onAppear { if phase != .active { session.listen() } }
        .onChange(of: phase, initial: true) {
          if phase == .active {
            session.listen()
            session.open()
          } else {
            session.pause()
          }
        }
    }
  }
}

private struct WatchView: View {
  private enum Page: Hashable {
    case note, confirm(WatchRoutine), review(WatchDecision), replies
  }

  private struct Draft {
    let target: WatchTarget
    let at = ISO8601DateFormatter().string(from: Date())
    var text: String
  }

  @ObservedObject var session: WatchSession
  @Environment(\.scenePhase) private var phase
  @Environment(\.isLuminanceReduced) private var dimmed
  @State private var page: Page?
  @State private var draft: Draft?
  @State private var deleting = false

  private var language: String {
    session.language ?? Bundle.preferredLocalizations(from: ["en", "ar", "es"]).first ?? "en"
  }
  private var locale: Locale {
    var parts = Locale.Components(locale: .current)
    parts.languageComponents = Locale.Language.Components(identifier: language)
    parts.numberingSystem = Locale.NumberingSystem("latn")
    parts.calendar = .gregorian
    parts.hourCycle = Locale.current.hourCycle
    return Locale(components: parts)
  }

  private func t(_ key: String, _ name: String? = nil) -> String {
    let text = WatchStyle.words[language]?[key] ?? WatchStyle.words["en"]![key]!
    guard let name else { return text }
    return text.replacingOccurrences(of: "{{name}}", with: "\u{2068}\(name)\u{2069}")
  }

  private func font(_ size: CGFloat) -> Font {
    .custom(language == "ar" ? "IBMPlexSansArabic-Regular" : "RethinkSans-Regular", size: size)
  }

  var body: some View {
    let hidden = phase != .active || dimmed
    NavigationStack {
      screen {
        if let result = session.result {
          outcome(result)
        } else if let home = session.home {
          dashboard(home)
        } else {
          unavailable
        }
      }
      .navigationTitle(Text(verbatim: t("title")))
      .navigationDestination(item: $page) { destination in
        screen {
          if let home = session.home {
            switch destination {
            case .note: waiting(home)
            case .confirm(let routine): confirm(routine, in: home)
            case .review(let request): review(request, in: home)
            case .replies: replies(home)
            }
          } else {
            unavailable
          }
        }
      }
    }
    .environment(\.layoutDirection, language == "ar" ? .rightToLeft : .leftToRight)
    .environment(\.locale, locale)
    // Replacing the stack while the saved link loads can give watchOS two bars for one navigation item.
    .onChange(of: session.link) {
      page = nil
      draft = nil
      deleting = false
    }
    .onChange(of: session.result) { if session.result != nil { page = nil } }
    // Keep the system text input alive during dictation, but never show private content at rest.
    .privacySensitive()
    .opacity(hidden ? 0 : 1)
    .accessibilityHidden(hidden)
    .allowsHitTesting(!hidden)
  }

  private func screen<Content: View>(@ViewBuilder content: () -> Content) -> some View {
    ScrollView {
      VStack(alignment: .leading, spacing: WatchStyle.gap) {
        if session.work != nil {
          ProgressView {
            Text(verbatim: t(session.refreshing ? "loading" : "sending"))
          }
          .frame(maxWidth: .infinity)
        }
        content()
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, WatchStyle.gutter)
      .padding(.vertical, WatchStyle.gap)
      .font(font(WatchStyle.size))
      .foregroundStyle(WatchStyle.ink)
      .disabled(session.work != nil)
    }
    .background(WatchStyle.canvas.ignoresSafeArea())
  }

  @ViewBuilder private var unavailable: some View {
    if session.locked {
      Text(verbatim: t("locked"))
      control(t("retry"), primary: true) { session.refresh() }
    } else if session.link == nil {
      Text(verbatim: t("setup"))
    } else if session.work == nil {
      Text(verbatim: t("offline"))
      control(t("retry"), primary: true) { session.refresh() }
    }
  }

  @ViewBuilder private func dashboard(_ home: WatchHome) -> some View {
    if let note = session.pending {
      control(t("pending"), detail: t("to", note.name), primary: true) { page = .note }
      if session.work == nil {
        supporting(home.target?.assistantId == note.capture.assistantId ? t("unknown") : t("targetChanged"))
      }
    } else if let target = draft?.target ?? home.target {
      supporting(t("to", target.name))
      TextField(t("tell"), text: input(for: target))
        .id(target)
        .frame(minHeight: WatchStyle.height)
    } else {
      supporting(t("noTarget"))
    }
    if let draft {
      Text(verbatim: draft.text)
      if draft.target == home.target {
        control(t("send"), primary: true) {
          session.capture(draft.text, at: draft.at, to: draft.target)
          if session.pending != nil {
            self.draft = nil
            page = .note
          }
        }
      } else {
        Text(verbatim: t("targetChanged"))
      }
      control(t("cancel")) { self.draft = nil }
    } else {
      if !home.pending.isEmpty {
        heading(t("needsYou"))
        ForEach(home.pending) { request in
          if request.reviewable {
            control(request.assistant, detail: t("review")) { page = .review(request) }
          } else {
            Text(verbatim: request.assistant)
            supporting(t("phone"))
          }
        }
      }
      control(t("replies")) { page = .replies }
      if !home.buttons.isEmpty {
        heading(t("routines"))
        ForEach(home.buttons) { routine in
          control(routine.name, detail: routine.assistant) {
            if routine.confirm { page = .confirm(routine) }
            else { session.run(routine, confirmed: false) }
          }
        }
      }
      control(t("refresh")) { session.refresh() }
    }
  }

  private func input(for target: WatchTarget) -> Binding<String> {
    let link = session.link
    return Binding(get: { draft?.text ?? "" }, set: { text in
      guard session.link == link else { return }
      if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { draft = nil }
      else if draft == nil { draft = Draft(target: target, text: text) }
      else { draft?.text = text }
    })
  }

  @ViewBuilder private func waiting(_ home: WatchHome) -> some View {
    if let note = session.pending {
      heading(t("to", note.name))
      Text(verbatim: note.capture.text)
      if session.work == nil && home.target?.assistantId == note.capture.assistantId {
        supporting(t("unknown"))
        control(t("retry"), primary: true) { session.retry() }
      } else if session.work == nil {
        supporting(t("targetChanged"))
      }
      control(t("discard"), destructive: true) { deleting = true }
        .confirmationDialog(t("discardTitle"), isPresented: $deleting, titleVisibility: .visible) {
          Button(t("discard"), role: .destructive) {
            session.discard()
            page = nil
          }
          Button(t("cancel"), role: .cancel) {}
        }
    }
  }

  @ViewBuilder private func confirm(_ routine: WatchRoutine, in home: WatchHome) -> some View {
    if home.buttons.contains(routine) {
      heading(t("confirm", routine.name))
      supporting(routine.assistant)
      control(t("run"), primary: true) { session.run(routine, confirmed: true) }
    } else {
      Text(verbatim: t("routineChanged"))
    }
    control(t("cancel")) { page = nil }
  }

  @ViewBuilder private func review(_ request: WatchDecision, in home: WatchHome) -> some View {
    if request.reviewable, let text = request.text, home.pending.contains(request) {
      heading(request.assistant)
      Text(verbatim: text)
        .lineLimit(nil)
        .fixedSize(horizontal: false, vertical: true)
      control(t("allow"), primary: true) { session.answer(request, with: .allow) }
      control(t("deny")) { session.answer(request, with: .deny) }
    } else {
      Text(verbatim: t("answerChanged"))
    }
  }

  @ViewBuilder private func replies(_ home: WatchHome) -> some View {
    heading(t("replies"))
    control(t("refresh")) { session.refresh() }
    if home.replies.isEmpty { supporting(t("noReplies")) }
    ForEach(home.replies) { reply in
      heading(reply.assistant)
      if let date = try? Date(reply.at, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)) {
        supporting(date.formatted(Date.FormatStyle(locale: locale).day().month(.abbreviated).hour().minute()))
      }
      Text(verbatim: reply.text)
    }
  }

  private func outcome(_ result: WatchResult) -> some View {
    let message = switch result {
    case .sent(let name): t("sent", name)
    case .started(let name): t("started", name)
    case .answered: t("answered")
    case .targetChanged: t("targetChanged")
    case .routineChanged: t("routineChanged")
    case .alreadyRunning: t("alreadyRunning")
    case .hourlyLimit: t("hourlyLimit")
    case .runEnded: t("runEnded")
    case .answerChanged: t("answerChanged")
    case .runUnknown: t("runUnknown")
    case .answerUnknown: t("answerUnknown")
    case .expired: t("expired")
    }
    return Group {
      Text(verbatim: message)
      control(t("done"), primary: true) {
        session.result = nil
        session.refresh()
      }
    }
  }

  private func heading(_ text: String) -> some View {
    Text(verbatim: text)
      .fontWeight(.semibold)
      .padding(.top, WatchStyle.gap)
      .accessibilityAddTraits(.isHeader)
  }

  private func supporting(_ text: String) -> some View {
    Text(verbatim: text)
      .font(font(WatchStyle.small))
      .foregroundStyle(WatchStyle.muted)
  }

  private func control(_ title: String, detail: String? = nil, primary: Bool = false, destructive: Bool = false,
                       action: @escaping () -> Void) -> some View {
    let shape = RoundedRectangle(cornerRadius: WatchStyle.radius)
    return Button(action: action) {
      VStack(spacing: WatchStyle.gap) {
        Text(verbatim: title)
          .fontWeight(.semibold)
          .foregroundStyle(primary ? WatchStyle.onAction : destructive ? WatchStyle.danger : WatchStyle.ink)
        if let detail {
          Text(verbatim: detail)
            .font(font(WatchStyle.small))
            .foregroundStyle(primary ? WatchStyle.onAction : WatchStyle.muted)
        }
      }
      .multilineTextAlignment(.center)
      .fixedSize(horizontal: false, vertical: true)
      .padding(WatchStyle.gap)
      .frame(maxWidth: .infinity, minHeight: WatchStyle.height)
      .background(primary ? WatchStyle.action : WatchStyle.panel, in: shape)
      .overlay {
        if !primary { shape.strokeBorder(destructive ? WatchStyle.danger : WatchStyle.border) }
      }
      .contentShape(shape)
    }
    .buttonStyle(.plain)
  }
}
