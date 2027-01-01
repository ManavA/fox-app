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
    for (size, mode, terminal) in [(NSSize(width: 1100, height: 780), Mode.light, false), (NSSize(width: 1100, height: 780), .dark, false),
      (NSSize(width: 1100, height: 780), .dark, true), (NSSize(width: 1440, height: 900), .light, false), (NSSize(width: 1440, height: 900), .dark, false),
      (NSSize(width: 700, height: 560), .light, false), (NSSize(width: 700, height: 560), .dark, false)] {
      let tone = terminal ? "terminal" : "\(mode)"
      var preferences = Preferences()
      preferences.mode = mode
      if terminal { preferences.appLook = .terminal }
      preferences.language = NativeStrings.choice
      let window = NSWindow(contentRect: NSRect(origin: .zero, size: size),
        styleMask: [.titled, .fullSizeContentView, .closable, .resizable], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      defer { window.close() }
      let fixture = FixtureServer(sample: true)
      let app = Application(server: fixture, live: false, window: window)
      app.workspace.apply(preferences)
      app.workspace.providers = await fixture.providers()
      app.workspace.permissions = ["filesystem:read", "orchestration:operate", "source-control:write", "terminal:operate", "preview:operate"]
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
        for _ in 0..<4 {
          tour.guide?.tick()
          view.layoutSubtreeIfNeeded()
          try await Task.sleep(for: .milliseconds(60))
        }
        let rep = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
        view.cacheDisplay(in: view.bounds, to: rep)
        try #require(rep.representation(using: .png, properties: [:]))
          .write(to: root.appending(path: "\(Int(size.width))-\(tone)-\(name).png"))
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
      let cards = Tour.cards(.current, offers: Set(TourCard.Offer.allCases)).filter { $0.id != "commander" }
      for card in cards {
        for (index, step) in card.steps.enumerated() where !step.place.isInSettings && step.place != .example {
          tour.open(card, at: index)
          try await shot("9-\(card.id)-\(index + 1)", app.workspace)
        }
      }
      tour.settings = { page, row in
        pages.settings.select(page, target: row)
        return pages.settings
      }
      for card in cards {
        for (index, step) in card.steps.enumerated() {
          guard case .setting(let page, _) = step.place else { continue }
          await pages.open(page)
          tour.open(card, at: index)
          try await shot("10-\(card.id)-\(index + 1)", pages.settings)
        }
      }
      tour.escape()
      pages.workspace.owner = app
      await pages.open(.about)
      try await shot("11-about", pages.settings)
      await pages.open(.general)
      try await shot("12-general", pages.settings)
      let plans = SamplePlans([SamplePlans.plan(title: "Bring new prices into the shop")])
      let (planned, walk, _) = try TourPlanTests.stage(plans, size: size, look: preferences)
      let commander = try #require(walk.cards.first { $0.id == "commander" })
      for index in commander.steps.indices {
        walk.open(commander, at: index)
        try await soon("the step") {
          planned.workspace.layoutSubtreeIfNeeded()
          walk.guide?.tick()
          return walk.guide?.ringFrame != nil
        }
        for _ in 0..<3 { walk.guide?.tick(); planned.workspace.layoutSubtreeIfNeeded() }
        let rep = try #require(planned.workspace.bitmapImageRepForCachingDisplay(in: planned.workspace.bounds))
        planned.workspace.cacheDisplay(in: planned.workspace.bounds, to: rep)
        try #require(rep.representation(using: .png, properties: [:]))
          .write(to: root.appending(path: "\(Int(size.width))-\(tone)-13-commander-\(index + 1).png"))
      }
      walk.close()
    }
  }
}
