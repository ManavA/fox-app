import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

/// Draws the walkthrough into files. No window is shown.
@Suite(.serialized) struct TourPictures {
  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_TOUR_PICTURES"] != nil))
  @MainActor func pictures() async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let env = ProcessInfo.processInfo.environment
    let root = URL(filePath: try #require(env["FOX_TOUR_PICTURES"]))
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    NativeStrings.choice = env["FOX_TOUR_LANGUAGE"]
    defer { NativeStrings.choice = nil }
    for (size, mode) in [(NSSize(width: 760, height: 640), Mode.light), (NSSize(width: 760, height: 640), .dark),
      (NSSize(width: 1200, height: 800), .light), (NSSize(width: 1200, height: 800), .dark)] {
      var preferences = Preferences()
      preferences.mode = mode
      preferences.language = NativeStrings.choice
      let window = NSWindow(contentRect: NSRect(origin: .zero, size: size),
        styleMask: [.titled, .fullSizeContentView, .closable, .resizable], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      defer { window.close() }
      let fixture = FixtureServer(sample: true)
      let app = Application(server: fixture, live: false, window: window)
      app.workspace.apply(preferences)
      app.workspace.providers = await fixture.providers()
      app.workspace.permissions = ["filesystem:read", "orchestration:operate", "source-control:write", "terminal:operate"]
      app.workspace.connected = true
      var feed = fixture.shell().makeAsyncIterator()
      app.workspace.update(try #require(try await feed.next()))
      let tour = Tour(app, try #require(UserDefaults(suiteName: UUID().uuidString)))
      app.tour = tour
      let pages = try SettingsPagesFixture(preferences)
      window.contentView = app.workspace
      app.workspace.newChat("trail")
      func shot(_ name: String, _ view: NSView) async throws {
        window.contentView = view
        window.setContentSize(size)
        view.frame = NSRect(origin: .zero, size: size)
        for _ in 0..<3 {
          tour.guide?.tick()
          view.layoutSubtreeIfNeeded()
          try await Task.sleep(for: .milliseconds(60))
        }
        let rep = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
        view.cacheDisplay(in: view.bounds, to: rep)
        try #require(rep.representation(using: .png, properties: [:]))
          .write(to: root.appending(path: "\(Int(size.width))-\(mode)-\(name).png"))
      }
      func press(_ title: String) throws {
        let page = try #require(tour.page)
        func all(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(all) }
        try #require(all(page).compactMap { $0 as? SoftButton }.first { $0.accessibilityLabel()?.hasPrefix(NativeStrings.text(title)) == true }).run?()
      }
      tour.startWalk()
      try await shot("1-ask", try #require(tour.page))
      try press("Send")
      try await Task.sleep(for: .milliseconds(1600))
      try await shot("2-answer", try #require(tour.page))
      tour.walkOn()
      try await shot("3-change", try #require(tour.page))
      try press("Changes")
      try await shot("4-open", try #require(tour.page))
      try press("Undo this file")
      try await shot("5-undone", try #require(tour.page))
      tour.walkOn()
      try await shot("6-find", app.workspace)
      tour.found()
      try await shot("6-found", app.workspace)
      tour.progress.walk = .find
      tour.walkOn()
      try await shot("7-last", try #require(tour.page))
      tour.progress.seen = ["beside", "look"]
      tour.openList()
      try await shot("8-list", try #require(tour.page))
      for id in ["beside", "models", "permissions", "race", "memory"] {
        guard let card = Tour.cards(.current, offers: Set(TourCard.Offer.allCases)).first(where: { $0.id == id }) else { continue }
        tour.open(card)
        try await shot("9-" + id, app.workspace)
      }
      tour.settings = { page, row in
        pages.settings.select(page, target: row)
        return pages.settings
      }
      for (id, step) in [("look", 0), ("permissions", 1), ("tasks", 0), ("detail", 0)] {
        let card = try #require(Tour.cards(.current, offers: Set(TourCard.Offer.allCases)).first { $0.id == id })
        guard case .setting(let page, _) = card.steps[step].place else { continue }
        await pages.open(page)
        tour.open(card, at: step)
        try await shot("10-" + id, pages.settings)
      }
      tour.escape()
      pages.workspace.owner = app
      await pages.open(.about)
      try await shot("11-about", pages.settings)
    }
  }
}
