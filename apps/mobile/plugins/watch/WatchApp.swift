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
    case note, routines, confirm(WatchRoutine), requests, review(WatchDecision), replies

    var title: String {
      switch self {
      case .note: "pending"
      case .routines, .confirm: "routines"
      case .requests, .review: "reviewButton"
      case .replies: "repliesButton"
      }
    }
  }

  private struct Draft {
    let target: WatchTarget
    let at = ISO8601DateFormatter().string(from: Date())
    var text: String
  }

  @ObservedObject var session: WatchSession
  @Environment(\.scenePhase) private var phase
  @Environment(\.isLuminanceReduced) private var dimmed
  @State private var path: [Page] = []
  @State private var draft: Draft?
  @State private var deleting = false
  @State private var homePosition = ScrollPosition(edge: .top)
  @ScaledMetric private var rowTextWidth = WatchStyle.rowText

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
    NavigationStack(path: $path) {
      screen(topInset: 0) {
        if let result = session.result {
          outcome(result)
        } else if let home = session.home {
          dashboard(home)
        } else {
          unavailable
        }
      }
      .scrollPosition($homePosition)
      .navigationTitle(Text(verbatim: t("title")))
      .navigationDestination(for: Page.self) { destination in
        screen {
          if let home = session.home {
            switch destination {
            case .note: waiting(home)
            case .routines: routines(home)
            case .confirm(let routine): confirm(routine, in: home)
            case .requests: requests(home)
            case .review(let request): review(request, in: home)
            case .replies: replies(home)
            }
          } else {
            unavailable
          }
        }
        .navigationTitle(Text(verbatim: t(destination.title)))
      }
    }
    .environment(\.layoutDirection, language == "ar" ? .rightToLeft : .leftToRight)
    .environment(\.locale, locale)
    .onOpenURL { url in
      guard let scheme = Bundle.main.bundleIdentifier, url.absoluteString == "\(scheme)://tell" else { return }
      // Return to Home without replacing the stack or discarding a draft or delivery status.
      showHome()
    }
    // Replacing the stack while the saved link loads can give watchOS two bars for one navigation item.
    .onChange(of: session.link) {
      draft = nil
      showHome()
    }
    .onChange(of: session.result) { if session.result != nil { showHome() } }
    // Keep the system text input alive during dictation, but never show private content at rest.
    .privacySensitive()
    .opacity(hidden ? 0 : 1)
    .accessibilityHidden(hidden)
    .allowsHitTesting(!hidden)
  }

  private func showHome() {
    deleting = false
    path = []
    homePosition.scrollTo(edge: .top)
  }

  private func screen<Content: View>(topInset: CGFloat = WatchStyle.inset, @ViewBuilder content: () -> Content) -> some View {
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
      .padding(.top, topInset)
      .padding(.bottom, WatchStyle.gap)
      .font(font(WatchStyle.size))
      .foregroundStyle(WatchStyle.ink)
      .disabled(session.work != nil)
    }
    .background(WatchStyle.canvas.ignoresSafeArea())
  }

  @ViewBuilder private var unavailable: some View {
    if session.locked {
      status("LockKeyhole", WatchStyle.warning, t("locked"))
      control(t("retry"), icon: "RefreshCw", primary: true) { session.refresh() }
    } else if session.link == nil {
      status("Smartphone", WatchStyle.information, t("setup"))
    } else if session.work == nil {
      status("WifiOff", WatchStyle.warning, t("offline"))
      control(t("retry"), icon: "RefreshCw", primary: true) { session.refresh() }
    }
  }

  @ViewBuilder private func dashboard(_ home: WatchHome) -> some View {
    if let note = session.pending {
      control(t("pending"), icon: "Clock", primary: true) { path.append(.note) }
      supporting(t("to", note.name))
      if session.work == nil {
        supporting(home.target?.assistantId == note.capture.assistantId ? t("unknown") : t("targetChanged"))
      }
    } else if let draft {
      person(t("to", draft.target.name), kite: draft.target == home.target ? home.target?.kite : draft.target.kite)
      TextField(t("tell"), text: input(for: draft.target))
        .id(draft.target)
        .frame(minHeight: WatchStyle.height)
    } else if let target = home.target {
      microphone(target)
    } else {
      supporting(t("noTarget"))
    }
    if let draft {
      Text(verbatim: draft.text)
      if draft.target == home.target {
        control(t("send"), icon: "Send", primary: true) {
          session.capture(draft.text, at: draft.at, to: draft.target)
          if session.pending != nil {
            self.draft = nil
            path.append(.note)
          }
        }
      } else {
        status("CircleAlert", WatchStyle.warning, t("targetChanged"))
      }
      control(t("cancel"), icon: "X") { self.draft = nil }
    } else {
      ViewThatFits(in: .horizontal) {
        HStack(alignment: .top, spacing: WatchStyle.inset) { shortcuts(home, compact: true) }
        VStack(spacing: WatchStyle.gap) { shortcuts(home, compact: false) }
      }
      refresh
    }
  }

  @ViewBuilder private func shortcuts(_ home: WatchHome, compact: Bool) -> some View {
    shortcut("reviewButton", "ShieldQuestionMark", compact, WatchStyle.warning, WatchStyle.warningSoft,
             count: home.pending.count) {
      if home.pending.count == 1, let request = home.pending.first {
        path.append(.review(request))
      } else {
        path.append(.requests)
      }
    }
    shortcut("repliesButton", "MessagesSquare", compact, WatchStyle.information, WatchStyle.informationSoft) {
      path.append(.replies)
    }
    shortcut("routines", "Layers", compact, WatchStyle.ink, WatchStyle.tonal) { path.append(.routines) }
  }

  private func shortcut(_ key: String, _ icon: String, _ compact: Bool, _ ink: Color, _ fill: Color,
                        count: Int = 0, action: @escaping () -> Void) -> some View {
    let mark = symbol(icon).foregroundStyle(ink)
    let label = Text(verbatim: t(key)).fontWeight(.medium)
    let badge = Text(verbatim: String(count))
      .font(font(WatchStyle.metadata)).fontWeight(.bold)
      .foregroundStyle(WatchStyle.onAction)
      .padding(.horizontal, WatchStyle.inset)
      .frame(minWidth: WatchStyle.badge, minHeight: WatchStyle.badge)
      .background(WatchStyle.warning, in: Capsule())
      .fixedSize()
    return Button(action: action) {
      if compact {
        VStack(spacing: 0) {
          mark
            .frame(width: WatchStyle.touch, height: WatchStyle.touch)
            .background(fill, in: Circle())
            .overlay(alignment: .topTrailing) {
              if count > 0 { badge.offset(y: -WatchStyle.inset) }
            }
          label.font(font(WatchStyle.metadata)).fixedSize()
        }
        .frame(maxWidth: .infinity)
        .contentShape(Rectangle())
      } else {
        ViewThatFits(in: .horizontal) {
          HStack(spacing: WatchStyle.inset) {
            mark
            label.frame(maxWidth: .infinity, alignment: .leading)
            if count > 0 { badge }
          }
          VStack(spacing: WatchStyle.inset) {
            HStack(spacing: WatchStyle.gap) { mark; if count > 0 { badge } }
            label.multilineTextAlignment(.center)
          }
        }
        .font(font(WatchStyle.small))
        .fixedSize(horizontal: false, vertical: true)
        .padding(WatchStyle.gap)
        .frame(maxWidth: .infinity, minHeight: WatchStyle.height)
        .background(WatchStyle.tonal, in: RoundedRectangle(cornerRadius: WatchStyle.radius))
        .contentShape(Rectangle())
      }
    }
    .buttonStyle(.plain)
    .accessibilityLabel(Text(verbatim: t(key)))
    .accessibilityValue(Text(verbatim: count > 0 ? String(count) : ""))
  }

  private var refresh: some View {
    Button { session.refresh() } label: {
      symbol("RefreshCw")
        .foregroundStyle(WatchStyle.information)
        .frame(maxWidth: .infinity, minHeight: WatchStyle.height)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel(Text(verbatim: t("refresh")))
  }

  private func microphone(_ target: WatchTarget) -> some View {
    // Capture the binding (including the link) before presenting system input.
    let field = input(for: target)
    return TextFieldLink(prompt: Text(verbatim: t("tell"))) {
      VStack(spacing: 0) {
        symbol("Mic", size: WatchStyle.symbol)
          .foregroundStyle(WatchStyle.onAction)
          .frame(width: WatchStyle.mic, height: WatchStyle.mic)
          .background(WatchStyle.action, in: Circle())
          .padding(WatchStyle.inset)
          .overlay(Circle().stroke(WatchStyle.action))
        Text(verbatim: t("tell")).font(font(WatchStyle.heading)).fontWeight(.bold)
        supporting(t("to", target.name))
      }
      .fixedSize(horizontal: false, vertical: true)
      .multilineTextAlignment(.center)
      .frame(maxWidth: .infinity)
      .contentShape(Rectangle())
    } onSubmit: { text in
      field.wrappedValue = text
    }
    .id(target)
    .buttonStyle(.plain)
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
      person(t("to", note.name), kite: home.target?.assistantId == note.capture.assistantId ? home.target?.kite : nil)
      Text(verbatim: note.capture.text)
      if session.work == nil && home.target?.assistantId == note.capture.assistantId {
        status("Clock", WatchStyle.warning, t("unknown"))
        control(t("retry"), icon: "RefreshCw", primary: true) { session.retry() }
      } else if session.work == nil {
        status("CircleAlert", WatchStyle.warning, t("targetChanged"))
      }
      control(t("discard"), icon: "Trash2", destructive: true) { deleting = true }
        .confirmationDialog(t("discardTitle"), isPresented: $deleting, titleVisibility: .visible) {
          Button(t("discard"), role: .destructive) {
            session.discard()
            showHome()
          }
          Button(t("cancel"), role: .cancel) {}
        }
    }
  }

  @ViewBuilder private func routines(_ home: WatchHome) -> some View {
    if home.buttons.isEmpty { supporting(t("noRoutines")) }
    ForEach(home.buttons) { routine in
      row(routine.name, detail: routine.assistant, kite: routine.kite,
          icon: routine.confirm ? "ChevronRight" : "Play") {
        if routine.confirm { path.append(.confirm(routine)) }
        else { session.run(routine, confirmed: false) }
      }
      .accessibilityLabel(Text(verbatim: "\(routine.name), \(routine.assistant)"))
      .accessibilityValue(Text(verbatim: t(routine.confirm ? "confirmHint" : "runHint")))
    }
    refresh
  }

  private func row(_ title: String, detail: String, kite: String?, icon: String,
                   action: @escaping () -> Void) -> some View {
    let name = Text(verbatim: title).fontWeight(.semibold)
    let mark = symbol(icon, size: WatchStyle.heading).foregroundStyle(WatchStyle.information)
    return Button(action: action) {
      ViewThatFits(in: .horizontal) {
        HStack(spacing: WatchStyle.gap) {
          avatar(kite)
          VStack(alignment: .leading, spacing: WatchStyle.inset) {
            name
            supporting(detail)
          }
          .frame(idealWidth: rowTextWidth, maxWidth: .infinity, alignment: .leading)
          mark
        }
        // On a smaller Watch or with larger lettering give the title the whole row.
        VStack(alignment: .leading, spacing: WatchStyle.inset) {
          name
          HStack(spacing: WatchStyle.inset) {
            avatar(kite)
            supporting(detail).frame(maxWidth: .infinity, alignment: .leading)
            mark
          }
        }
      }
      .multilineTextAlignment(.leading)
      .fixedSize(horizontal: false, vertical: true)
      .padding(WatchStyle.gap)
      .frame(minHeight: WatchStyle.height)
      .background(WatchStyle.tonal, in: RoundedRectangle(cornerRadius: WatchStyle.radius))
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
  }

  @ViewBuilder private func confirm(_ routine: WatchRoutine, in home: WatchHome) -> some View {
    if let current = home.buttons.first(where: { $0 == routine }) {
      person(current.assistant, kite: current.kite)
      Text(verbatim: t("confirm", current.name))
      control(t("run"), icon: "Play", primary: true) { session.run(current, confirmed: true) }
    } else {
      status("CircleAlert", WatchStyle.warning, t("routineChanged"))
    }
    control(t("cancel"), icon: "X") { path = [.routines] }
  }

  @ViewBuilder private func requests(_ home: WatchHome) -> some View {
    if home.pending.isEmpty { supporting(t("noRequests")) }
    ForEach(home.pending) { request in
      if request.reviewable {
        row(request.assistant, detail: t("review"), kite: request.kite, icon: "ChevronRight") {
          path.append(.review(request))
        }
      } else {
        person(request.assistant, kite: request.kite)
        supporting(t("phone"))
      }
    }
    refresh
  }

  @ViewBuilder private func review(_ request: WatchDecision, in home: WatchHome) -> some View {
    if let current = home.pending.first(where: { $0 == request }) {
      person(current.assistant, kite: current.kite)
      if current.reviewable, let text = current.text {
        Text(verbatim: text)
          .lineLimit(nil)
          .fixedSize(horizontal: false, vertical: true)
        control(t("allow"), icon: "Check", primary: true) { session.answer(current, with: .allow) }
        control(t("deny"), icon: "X") { session.answer(current, with: .deny) }
      } else {
        supporting(t("phone"))
      }
    } else {
      status("CircleAlert", WatchStyle.warning, t("answerChanged"))
    }
  }

  @ViewBuilder private func replies(_ home: WatchHome) -> some View {
    if home.replies.isEmpty { supporting(t("noReplies")) }
    ForEach(home.replies) { reply in
      if reply.id != home.replies.first?.id { Divider().overlay(WatchStyle.separator) }
      person(reply.assistant, kite: reply.kite, at: reply.at)
      Text(verbatim: reply.text).fixedSize(horizontal: false, vertical: true)
    }
    refresh
  }

  private func outcome(_ result: WatchResult) -> some View {
    let (icon, color, message) = switch result {
    case .sent(let name): ("CircleCheck", WatchStyle.success, t("sent", name))
    case .started(let name): ("Play", WatchStyle.information, t("started", name))
    case .answered: ("CircleCheck", WatchStyle.success, t("answered"))
    case .targetChanged: ("CircleAlert", WatchStyle.warning, t("targetChanged"))
    case .routineChanged: ("CircleAlert", WatchStyle.warning, t("routineChanged"))
    case .alreadyRunning: ("Clock", WatchStyle.information, t("alreadyRunning"))
    case .hourlyLimit: ("Clock", WatchStyle.warning, t("hourlyLimit"))
    case .runEnded: ("CircleAlert", WatchStyle.danger, t("runEnded"))
    case .answerChanged: ("CircleAlert", WatchStyle.warning, t("answerChanged"))
    case .runUnknown: ("CircleAlert", WatchStyle.warning, t("runUnknown"))
    case .answerUnknown: ("CircleAlert", WatchStyle.warning, t("answerUnknown"))
    case .expired: ("LockKeyhole", WatchStyle.warning, t("expired"))
    }
    return Group {
      status(icon, color, message)
      control(t("done"), icon: "Check", primary: true) {
        session.result = nil
        session.refresh()
      }
    }
  }

  private func status(_ icon: String, _ color: Color, _ message: String) -> some View {
    VStack(spacing: WatchStyle.gap) {
      symbol(icon, size: WatchStyle.symbol).foregroundStyle(color)
      Text(verbatim: message).multilineTextAlignment(.center)
    }
    .frame(maxWidth: .infinity)
  }

  private func symbol(_ name: String, size: CGFloat = WatchStyle.icon) -> some View {
    Image(decorative: name)
      .renderingMode(.template)
      .resizable()
      .frame(width: size, height: size)
      .flipsForRightToLeftLayoutDirection(name == "ChevronRight" || name == "Send")
  }

  @ViewBuilder private func avatar(_ key: String?) -> some View {
    if let key, WatchStyle.kites.contains(key) {
      Image(decorative: "kite-\(key)")
        .renderingMode(.original)
        .resizable()
        .frame(width: WatchStyle.symbol, height: WatchStyle.symbol)
    }
  }

  private func person(_ name: String, kite: String?, at: String? = nil) -> some View {
    HStack(spacing: WatchStyle.gap) {
      avatar(kite)
      let title = Text(verbatim: name).fontWeight(.semibold).accessibilityAddTraits(.isHeader)
      if let at, let date = try? Date(at, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)) {
        let style = Date.FormatStyle(locale: locale).hour().minute()
        let stamp = date.formatted(Calendar.current.isDateInToday(date) ? style : style.day().month(.abbreviated))
        let time = Text(verbatim: stamp).font(font(WatchStyle.metadata)).foregroundStyle(WatchStyle.muted)
        ViewThatFits(in: .horizontal) {
          HStack(spacing: WatchStyle.inset) { title; Spacer(minLength: 0); time }
          VStack(alignment: .leading, spacing: WatchStyle.inset) { title; time }
        }
      } else {
        title
      }
    }
    .fixedSize(horizontal: false, vertical: true)
  }

  private func supporting(_ text: String) -> some View {
    Text(verbatim: text)
      .font(font(WatchStyle.small))
      .foregroundStyle(WatchStyle.muted)
  }

  private func control(_ title: String, icon: String, primary: Bool = false, destructive: Bool = false,
                       action: @escaping () -> Void) -> some View {
    let mark = symbol(icon, size: WatchStyle.heading)
    let label = Text(verbatim: title).fontWeight(.semibold)
    let shape = RoundedRectangle(cornerRadius: WatchStyle.height / 2)
    return Button(action: action) {
      ViewThatFits(in: .horizontal) {
        HStack(spacing: WatchStyle.gap) { mark; label }
        VStack(spacing: WatchStyle.inset) { mark; label }
      }
      .foregroundStyle(primary ? WatchStyle.onAction : destructive ? WatchStyle.danger : WatchStyle.ink)
      .multilineTextAlignment(.center)
      .fixedSize(horizontal: false, vertical: true)
      .padding(WatchStyle.gap)
      .frame(maxWidth: .infinity, minHeight: WatchStyle.height)
      .background(primary ? WatchStyle.action : WatchStyle.tonal, in: shape)
      .overlay { if destructive { shape.strokeBorder(WatchStyle.danger) } }
      .contentShape(shape)
    }
    .buttonStyle(.plain)
  }
}
