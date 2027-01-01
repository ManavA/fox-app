import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_GUI24_PICTURES"] != nil))
@MainActor func guiRound24Pictures() async throws {
  let root = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_GUI24_PICTURES"]))
  try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
  _ = NSApplication.shared.setActivationPolicy(.prohibited)
  func save(_ name: String, _ view: NSView) throws {
    view.layoutSubtreeIfNeeded()
    let bitmap = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
    view.cacheDisplay(in: view.bounds, to: bitmap)
    try #require(bitmap.representation(using: .png, properties: [:])).write(to: root.appending(path: name + ".png"))
  }
  let project = Project(id: "trail", name: "trail-map", path: "/sample/trail-map")
  for (name, mode, terminal, language) in [
    ("light", Mode.light, false, "en"), ("dark", .dark, false, "en"), ("terminal", .dark, true, "en"), ("german", .dark, false, "de"),
  ] {
    var preferences = Preferences()
    preferences.mode = mode
    preferences.language = language
    NativeStrings.choice = language
    defer { NativeStrings.choice = nil }
    if terminal { preferences.appLook = .terminal }
    for width in [CGFloat(1180), 720] {
      let window = LookFixture.Window(contentRect: NSRect(x: 0, y: 0, width: width, height: 560),
        styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      defer { window.close() }
      let app = Application(server: FixtureServer(sample: true), live: false, window: window)
      let w = app.workspace
      w.apply(preferences)
      window.appearance = w.s.appearance
      w.connected = true
      w.update(.init(projects: [project], chats: [Chat(id: "a", projectID: "trail", title: "Shop order button", status: .idle, updatedAt: .now)]))
      w.open("a")
      let chat = try #require(w.focused)
      chat.transcript.accept(.snapshot((0..<14).map {
        ChatMessage(id: "\($0)", role: $0 % 2 == 0 ? .user : .assistant, text: "Line \($0) of the conversation about the order button.", createdAt: .now)
      }))
      let browser = try #require(w.showBrowser())
      w.setFrameSize(window.contentRect(forFrameRect: window.frame).size)
      w.layoutSubtreeIfNeeded()
      #if !FOX_STORE
        browser.address.stringValue = "http://localhost:8788/"
        browser.wanted = URL(string: "http://localhost:8788/")
        browser.unanswered(browser.wanted, off: true)
        browser.tryAgain.isHidden = false
        browser.serverWatch?.cancel()
      #endif
      chat.transcript.contentView.scroll(to: NSPoint(x: 0, y: 131))
      chat.transcript.reflectScrolledClipView(chat.transcript.contentView)
      chat.transcript.needsLayout = true
      try save("panes-\(name)-\(Int(width))", w)
      if width > 1000 {
        try save("quit-\(name)", try #require(quitDialog(w.s, work: QuitWork(agents: ["Shop order button"])) { _, _ in }.panel.contentView))
      }
    }
    let fixture = try SourceSettingsFixture()
    for (label, open, size) in [("closed", false, NSSize(width: 1078, height: 900)), ("open", true, NSSize(width: 700, height: 900))] {
      let host = Workspace(fixture.host, preferences, Tabs(), live: false)
      host.update(fixture.shell)
      host.connected = true
      host.permissions = ["settings:write"]
      let settings = Settings(host)
      settings.appearance = host.s.appearance
      settings.frame.size = size
      settings.select(.sourceControl)
      await settings.hostTask?.value
      if open, let id = settings.projectTargets.first?.id {
        settings.toggleSourceDisclosure(id + ":more-services", rows: try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first))
      }
      settings.layoutSubtreeIfNeeded()
      let rows = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
      rows.contentView.scroll(to: NSPoint(x: 0, y: 260))
      rows.reflectScrolledClipView(rows.contentView)
      try save("git-\(name)-\(label)", settings)
    }
  }
}
