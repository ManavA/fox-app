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
    case .terminal: .mint
    case .paper: .brown
    default: Color(red: 0.84, green: 0.34, blue: 0.12)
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
      .task(id: app.generation) { await app.listen() }
      .task { if CommandLine.arguments.contains("-sample") { app.switchTo(FixtureServer()) } }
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
        if !app.status.isEmpty { Text(app.status).foregroundStyle(.secondary) }
        ForEach(chats) { chat in
          NavigationLink(value: chat.id) {
            VStack(alignment: .leading, spacing: 6) {
              Text(chat.title).font(.headline).foregroundStyle(.primary)
              if let summary = chat.pendingSummary, chat.needsYou {
                Text(summary).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
              }
              HStack {
                Circle().fill(dot(chat.projectID)).frame(width: 9, height: 9).accessibilityHidden(
                  true)
                Text(app.state.projects.first { $0.id == chat.projectID }?.name ?? "Project")
                Spacer()
                Label(
                  chat.status.label,
                  systemImage: chat.needsYou
                    ? "hand.raised.fill"
                    : chat.status == .working
                      ? "waveform" : chat.status == .done ? "checkmark.circle" : "moon"
                )
                .foregroundStyle(chat.needsYou ? theme.accent : .secondary)
              }.font(.subheadline).foregroundStyle(.secondary)
            }.padding(.vertical, 6).accessibilityElement(children: .combine)
          }.listRowBackground(theme.background)
        }
      }
      .overlay {
        if app.ready && chats.isEmpty {
          ContentUnavailableView(
            search.isEmpty ? "No chats yet" : "No results",
            systemImage: "bubble.left.and.bubble.right")
        }
      }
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
            Picker("Theme", selection: $choice) {
              ForEach(Theme.allCases, id: \.self) { Text($0.rawValue).tag($0) }
            }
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
            Label(app.label, systemImage: "desktopcomputer").labelStyle(.titleAndIcon)
          }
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
      .onChange(of: app.state.chats.isEmpty, initial: true) {
        if !app.state.chats.isEmpty && app.sample && CommandLine.arguments.contains("-chat") {
          app.selection = CommandLine.arguments.contains("-approval") ? "chat-4" : "chat-0"
        }
      }
    } detail: {
      if let chat = app.state.chats.first(where: { $0.id == app.selection }) {
        Conversation(chat: chat, theme: theme).id(chat.id)
      } else {
        ContentUnavailableView("Select a chat", systemImage: "bubble.left.and.bubble.right")
      }
    }
    .navigationSplitViewStyle(.balanced)
  }
  func dot(_ id: String) -> Color {
    let palette: [Color] = [.blue, .teal, .purple, .orange, .indigo, .pink]
    return palette[id.utf8.reduce(0) { ($0 * 31 + Int($1)) % palette.count }]
  }
}
