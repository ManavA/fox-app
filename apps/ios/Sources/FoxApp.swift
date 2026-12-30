import SwiftUI
import UserNotifications

enum Theme: String, CaseIterable {
  case automatic = "Fox"
  case light = "Fox Light"
  case dark = "Fox Dark"
  case oled = "OLED"
  case paper = "Paper"
  case terminal = "Terminal"
  var scheme: ColorScheme? {
    switch self {
    case .automatic: nil
    case .paper, .light: .light
    default: .dark
    }
  }
  var background: Color {
    switch self {
    case .paper: Color(red: 0.98, green: 0.95, blue: 0.87)
    case .oled: .black
    case .terminal: Color(red: 0.02, green: 0.07, blue: 0.05)
    default: Color(uiColor: .systemBackground)
    }
  }
  var accent: Color {
    switch self {
    case .terminal: Color(red: 0.46, green: 0.94, blue: 0.66)
    case .paper: Color(red: 0.48, green: 0.27, blue: 0.12)
    default:
      Color(
        uiColor: UIColor { traits in
          traits.userInterfaceStyle == .dark
            ? UIColor(red: 1, green: 0.58, blue: 0.35, alpha: 1)
            : UIColor(red: 0.69, green: 0.23, blue: 0.04, alpha: 1)
        })
    }
  }
}
final class NotificationDelegate: NSObject, UNUserNotificationCenterDelegate {
  func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification
  ) async -> UNNotificationPresentationOptions { [.banner, .sound] }
}
@main struct FoxApp: App {
  @State private var app = Workspace()
  @Environment(\.scenePhase) var phase
  @AppStorage("theme") var theme = Theme.automatic
  let delegate = NotificationDelegate()
  init() { UNUserNotificationCenter.current().delegate = delegate }
  var body: some Scene {
    WindowGroup {
      Group {
        if app.server == nil { Connect() } else { Inbox(theme: theme).id(app.generation) }
      }
      .environment(app).preferredColorScheme(theme.scheme).tint(theme.accent)
      .fontDesign(theme == .terminal ? .monospaced : .default)
      .foregroundStyle(theme == .terminal ? theme.accent : Color.primary)
      .onOpenURL { url in
        guard (try? PhonePair(url.absoluteString, "")) != nil else { return }
        app.incoming = url.absoluteString
      }
      .sheet(
        isPresented: Binding(
          get: { app.server != nil && !app.incoming.isEmpty }, set: { if !$0 { app.incoming = "" } }
        )
      ) {
        if let pair = try? PhonePair(app.incoming, "") {
          VStack(spacing: 18) {
            Text("Switch computer?").font(.title2.bold())
            Text(pair.base.absoluteString)
            Text("Switching clears unsent drafts. Only connect to a computer you trust.")
            if pair.base.scheme == "http" { Text("This connection is unencrypted.").bold() }
            Button("Connect") {
              app.incoming = ""
              app.connect(pair.base, .pairing(pair.token))
            }.buttonStyle(.borderedProminent)
            Button("Cancel") { app.incoming = "" }
          }.padding().presentationDetents([.medium, .large])
        }
      }
      .onChange(of: phase) {
        if phase != .inactive {
          Task { await app.remote?.notify(phase == .active ? .foreground : .background) }
        }
      }
      .task(id: app.generation) { await app.watch() }

      .alert(
        "FoxApp",
        isPresented: Binding(get: { app.problem != nil }, set: { if !$0 { app.problem = nil } })
      ) {
        Button("OK") { app.problem = nil }
      } message: {
        Text(app.problem ?? "")
      }
    }
  }
}

struct Inbox: View {
  @Environment(Workspace.self) var app
  let theme: Theme
  @Environment(\.horizontalSizeClass) var width
  @Environment(\.dynamicTypeSize) var size
  @State private var themes = CommandLine.arguments.contains("-themes")
  @State private var search = ""
  @State private var create = false
  @State private var visibility: NavigationSplitViewVisibility = .all
  @State private var searchShown = false
  @AppStorage("theme") var choice = Theme.automatic
  var chats: [Chat] {
    let names = Dictionary(
      app.state.projects.map { ($0.id, $0.name) }, uniquingKeysWith: { a, _ in a })
    return app.state.chats.filter {
      search.isEmpty || $0.title.localizedCaseInsensitiveContains(search)
        || names[$0.projectID]?.localizedCaseInsensitiveContains(search) == true
    }.sorted {
      if $0.status.rank != $1.status.rank { return $0.status.rank < $1.status.rank }
      return $0.updatedAt > $1.updatedAt
    }
  }
  var body: some View {
    @Bindable var app = app
    NavigationSplitView(columnVisibility: $visibility) {
      List(selection: $app.selection) {
        let visible = chats
        ForEach(ChatStatus.allCases.sorted { $0.rank < $1.rank }, id: \.self) { status in
          let rows = visible.filter { $0.status == status }
          if !rows.isEmpty {
            Section {
              ForEach(rows) { chat in
                NavigationLink(value: chat.id) {
                  VStack(alignment: .leading, spacing: 5) {
                    HStack(alignment: .firstTextBaseline) {
                      Text(chat.title).font(.headline).lineLimit(size.isAccessibilitySize ? nil : 2)
                      Spacer(minLength: 4)
                      if !size.isAccessibilitySize {
                        Text(chat.updatedAt, style: .time).font(.caption).foregroundStyle(
                          .secondary
                        ).fixedSize()
                      }
                    }
                    if chat.needsYou, let summary = chat.pendingSummary {
                      Text(summary).font(.subheadline.weight(.medium)).foregroundStyle(theme.accent)
                        .lineLimit(size.isAccessibilitySize ? nil : 1)
                    }
                    let layout =
                      size.isAccessibilitySize
                      ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout())
                    layout {
                      Text(app.state.projects.first { $0.id == chat.projectID }?.name ?? "Project")
                      if size.isAccessibilitySize { Text(chat.updatedAt, style: .time) }
                    }.font(.caption).foregroundStyle(.secondary)
                  }.padding(.vertical, 5).accessibilityElement(children: .combine)
                }.accessibilityIdentifier("row-" + chat.id)
                  .listRowBackground(chat.needsYou ? theme.accent.opacity(0.08) : theme.background)
              }
            } header: {
              Text(status.label).font(.subheadline.bold()).textCase(nil)
                .foregroundStyle(status == .needsYou ? theme.accent : Color.secondary)
            }
          }
        }
      }
      .safeAreaInset(edge: .top, spacing: 0) {
        if !app.status.isEmpty {
          Text(app.status).font(.footnote).foregroundStyle(.secondary)
            .padding(.horizontal).padding(.vertical, 5)
            .frame(maxWidth: .infinity, alignment: .leading).background(theme.background)
        }
      }
      .overlay {
        if app.ready && chats.isEmpty {
          ContentUnavailableView(
            search.isEmpty ? "No chats yet" : "No results",
            systemImage: "bubble.left.and.bubble.right")
        }
      }
      .environment(\.defaultMinListRowHeight, 44)
      .listStyle(.plain).scrollContentBackground(.hidden).background(theme.background)
      .refreshable {
        if let remote = app.remote {
          do { try await remote.link.reloadShell() } catch { await remote.notify(.networkChanged) }
        } else if let server = app.server {
          do {
            var feed = server.shell().makeAsyncIterator()
            if let value = try await feed.next() { app.state = value }
          } catch { app.problem = error.localizedDescription }
        }
      }
      .navigationTitle(app.sample ? "Sample chats" : "Chats")
      .searchable(text: $search, isPresented: $searchShown, prompt: "Chats and projects")
      .toolbar {
        ToolbarItem(placement: .topBarLeading) {
          Menu {
            Button("Themes", systemImage: "paintpalette") { themes = true }
            if !app.sample {
              Toggle(
                "Notify while connected",
                isOn: Binding(
                  get: { app.notifications },
                  set: { enabled in
                    Task {
                      app.notifications =
                        enabled
                        ? (try? await UNUserNotificationCenter.current().requestAuthorization(
                          options: [.alert, .sound])) == true : false
                    }
                  }))
            }
            Button(
              app.sample ? "Leave sample" : "Switch or add computer", systemImage: "desktopcomputer"
            ) { app.switchTo(nil) }
          } label: {
            Label(app.label, systemImage: "desktopcomputer")
          }.accessibilityIdentifier("computer")
        }
        ToolbarItemGroup(placement: .topBarTrailing) {
          Button("Search", systemImage: "magnifyingglass") { searchShown = true }.keyboardShortcut(
            "k")
          Button("New chat", systemImage: "square.and.pencil") { create = true }.keyboardShortcut(
            "n"
          ).disabled(!app.ready || app.state.projects.isEmpty)
        }
      }
      .sheet(isPresented: $create) { NewChat() }
      .sheet(isPresented: $themes) { ThemePicker(choice: $choice) }
      .onChange(of: app.state.chats.isEmpty, initial: true) {
        guard !app.state.chats.isEmpty else { return }
        guard app.selection == nil else { return }
        if app.sample && CommandLine.arguments.contains("-chat") {
          app.selection = CommandLine.arguments.contains("-approval") ? "chat-4" : "chat-0"
        } else if width == .regular {
          app.selection = chats.first(where: \.needsYou)?.id ?? chats.first?.id
        }
      }
    } detail: {
      if let chat = app.state.chats.first(where: { $0.id == app.selection }) {
        Conversation(chat: chat, theme: theme).id(chat.id)
      } else {
        ContentUnavailableView("Select a chat", systemImage: "bubble.left.and.bubble.right")
      }
    }
    .onChange(of: app.state.stale) {
      if !app.state.stale, width == .regular, let selected = app.selection,
        !app.state.chats.contains(where: { $0.id == selected })
      {
        app.selection = chats.first(where: \.needsYou)?.id ?? chats.first?.id
      }
    }
    .navigationSplitViewStyle(.balanced)
  }
}

struct ThemePicker: View {
  @Binding var choice: Theme
  @Environment(\.dismiss) var dismiss
  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(spacing: 12) {
          ForEach([Theme.automatic, .oled, .paper, .terminal], id: \.self) { theme in
            let selected =
              theme == .automatic
              ? [Theme.automatic, .light, .dark].contains(choice) : choice == theme
            Button {
              choice = theme
            } label: {
              HStack {
                Image(systemName: theme == .terminal ? "terminal" : "textformat")
                Text(theme.rawValue).font(.headline)
                Spacer()
                if selected { Image(systemName: "checkmark.circle.fill") }
              }.padding(20).foregroundStyle(theme.accent)
                .fontDesign(theme == .terminal ? .monospaced : .default)
                .background(theme.background)
                .environment(\.colorScheme, theme.scheme ?? systemScheme)
                .clipShape(RoundedRectangle(cornerRadius: theme == .terminal ? 0 : 16))
            }.buttonStyle(.plain).accessibilityIdentifier("theme-" + theme.rawValue)
              .accessibilityAddTraits(selected ? .isSelected : [])
            if theme == .automatic && selected {
              Picker("Appearance", selection: $choice) {
                Text("System").tag(Theme.automatic)
                Text("Light").tag(Theme.light)
                Text("Dark").tag(Theme.dark)
              }.pickerStyle(.segmented).padding(.bottom, 10)
            }
          }
        }.padding()
      }.background(Color(uiColor: .systemGroupedBackground))
        .navigationTitle("Themes")
        .toolbar { Button("Done") { dismiss() } }
    }.preferredColorScheme(choice.scheme)
  }
  @Environment(\.colorScheme) var systemScheme
}
