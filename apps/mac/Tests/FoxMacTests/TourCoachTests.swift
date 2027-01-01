import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

/// The marked place, the card beside it, and its keys.
@Suite(.serialized) @MainActor struct TourCoachTests {
  private nonisolated static let sizes = [NSSize(width: 1100, height: 780), NSSize(width: 1440, height: 900), NSSize(width: 700, height: 560)]
  private func defaults() throws -> UserDefaults { try #require(UserDefaults(suiteName: "tour-" + UUID().uuidString)) }
  private func all(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(all) }

  private func stage(_ size: NSSize = sizes[0], store: UserDefaults? = nil) throws -> (Application, Tour) {
    let app = Application(server: FixtureServer(), live: false)
    app.main.setContentSize(size)
    let w = app.workspace
    w.update(.init(projects: [Project(id: "trail", name: "Trail", path: "/sample/trail")],
      chats: [Chat(id: "one", projectID: "trail", title: "One", status: .done, updatedAt: .now)]))
    w.permissions = ["filesystem:read", "terminal:operate", "orchestration:operate", "source-control:write", "preview:operate"]
    w.connected = true
    w.providers = [Provider(status: "ready", instanceId: "codex", driver: "codex", displayName: "Codex",
      models: [.init(slug: "sample", name: "Sample", capabilities: nil)])]
    w.open("one")
    let tour = Tour(app, try store ?? defaults())
    app.tour = tour
    w.layoutSubtreeIfNeeded()
    return (app, tour)
  }
  private func ticked(_ tour: Tour) -> TourGuide? {
    tour.app?.workspace.layoutSubtreeIfNeeded()
    for _ in 0..<3 { tour.guide?.tick(); tour.guide?.layoutSubtreeIfNeeded() }
    return tour.guide
  }

  @Test(arguments: sizes) func everyStepMarksAPlaceAndTheCardLeavesItFree(_ size: NSSize) throws {
    let (app, tour) = try stage(size)
    tour.progress.walk = .changes
    tour.walkOn()
    func check(_ name: String) throws {
      let guide = try #require(ticked(tour))
      // A small window closes the side list, and the search step then marks nothing.
      if name == "search", size == Self.sizes[2] { #expect(guide.ringFrame == nil) } else {
        let mark = try #require(guide.ringFrame, Comment(rawValue: name))
        #expect(!guide.panelFrame.intersects(mark), "\(name): \(guide.panelFrame) over \(mark)")
      }
      #expect(guide.bounds.contains(guide.panelFrame), "\(name)")
      if let composer = app.workspace.focused?.composer, !composer.isHiddenOrHasHiddenAncestor, composer.isDescendant(of: app.workspace) {
        #expect(!guide.panelFrame.intersects(guide.convert(composer.bounds, from: composer)), "\(name)")
      }
    }
    try check("search")
    tour.openList()
    for card in tour.cards {
      for (index, step) in card.steps.enumerated() where !step.place.isInSettings && step.place != .example {
        tour.open(card, at: index)
        try check("\(card.id) \(index)")
      }
    }
    tour.close()
  }

  @Test(arguments: sizes) func theExampleMarksWhatToPress(_ size: NSSize) async throws {
    let (apptour, tour) = try stage(size)
    defer { withExtendedLifetime(apptour) {} }
    tour.startWalk()
    func check(_ name: String) throws {
      let page = try #require(tour.page), coach = try #require(page.coach), example = try #require(page.example)
      page.layoutSubtreeIfNeeded()
      coach.layoutSubtreeIfNeeded()
      let mark = try #require(coach.ringFrame, Comment(rawValue: name))
      #expect(coach.convert(example.target.bounds, from: example.target).intersects(mark), "\(name)")
      #expect(!coach.panelFrame.intersects(mark), "\(name)")
    }
    try check("ready")
    try #require(tour.page?.example).send.run?()
    try check("working")
    try await soon("the answer") { tour.page?.example?.state == .answered }
    try check("answered")
    tour.walkOn()
    try check("changes")
    #expect(tour.page?.coach?.words == "Press “Changes”. Green lines are new, red lines are gone.")
    try #require(tour.page?.example).changes.run?()
    try check("open")
  }

  @Test(arguments: sizes) func theCommanderCardLeavesItsPlaceFree(_ size: NSSize) async throws {
    let (app, tour, _) = try TourPlanTests.stage(SamplePlans([SamplePlans.plan()]), size: size)
    defer { withExtendedLifetime(app) {} }
    let card = try #require(tour.cards.first { $0.id == "commander" })
    for index in card.steps.indices {
      tour.open(card, at: index)
      try await soon("the step is marked") { ticked(tour)?.ringFrame != nil }
      let guide = try #require(ticked(tour)), mark = try #require(guide.ringFrame)
      #expect(guide.side != nil && !guide.panelFrame.intersects(mark), "\(index)")
    }
  }

  @Test(arguments: sizes) func theCardPointsAtSplit(_ size: NSSize) throws {
    let (app, tour) = try stage(size)
    defer { withExtendedLifetime(app) {} }
    tour.openList()
    tour.open(try #require(tour.cards.first { $0.id == "beside" }))
    #expect(ticked(tour)?.side != nil)
  }

  @Test func aCardWithOneStepHasNoWayBack() throws {
    let (apptour, tour) = try stage()
    defer { withExtendedLifetime(apptour) {} }
    tour.openList()
    tour.open(try #require(tour.cards.first { $0.id == "browser" }))
    #expect(tour.guide?.back == nil && tour.guide?.onward.title == "Done")
  }

  @Test func theDimmedPartStaysUsable() throws {
    let (app, tour) = try stage()
    let composer = try #require(app.workspace.focused?.composer), before = composer.convert(composer.bounds, to: nil)
    tour.openList()
    tour.open(try #require(tour.cards.first { $0.id == "models" }))
    let guide = try #require(ticked(tour)), mark = try #require(guide.ringFrame)
    #expect(guide.hitTest(NSPoint(x: mark.midX, y: mark.midY)) == nil)
    #expect(guide.hitTest(NSPoint(x: 20, y: guide.bounds.maxY - 20)) == nil)
    #expect(guide.hitTest(NSPoint(x: guide.panelFrame.midX, y: guide.panelFrame.midY)) != nil)
    #expect(composer.convert(composer.bounds, to: nil) == before)
  }

  @Test(arguments: [NSSize(width: 1080, height: 760), NSSize(width: 700, height: 560)]) func theCardInTheSettingsHasOneStrongButton(_ size: NSSize) async throws {
    let (app, tour) = try stage()
    defer { withExtendedLifetime(app) {} }
    let pages = try SettingsPagesFixture()
    pages.settings.frame.size = size
    tour.settings = { page, row in
      pages.settings.select(page, target: row)
      return pages.settings
    }
    for card in Tour.cards(.current, offers: Set(TourCard.Offer.allCases)) {
      for (index, step) in card.steps.enumerated() {
        guard case .setting(let page, let row) = step.place, !["Super agent mode", "Connect a phone"].contains(row) else { continue }
        await pages.open(page)
        tour.open(card, at: index)
        for _ in 0..<5 { pages.settings.layoutSubtreeIfNeeded(); tour.guide?.tick(); tour.guide?.layoutSubtreeIfNeeded() }
        let guide = try #require(tour.guide), mark = try #require(guide.ringFrame, Comment(rawValue: "\(card.id) \(index)"))
        #expect(!guide.panelFrame.intersects(mark) || mark.height > size.height / 2, "\(card.id) \(index): \(guide.panelFrame) over \(mark)")
        #expect(all(guide.panel).compactMap { $0 as? SoftButton }.filter { $0.kind == .primary && !$0.isHidden }.count == 1)
      }
    }
  }

  @Test func theKeysGoOnBackAndOut() throws {
    let (app, tour) = try stage()
    tour.openList()
    let card = try #require(tour.cards.first { $0.id == "beside" })
    tour.open(card)
    app.main.makeFirstResponder(nil)
    #expect(tour.guide?.back == nil && tour.guide?.key(123) == false)
    #expect(tour.guide?.key(124) == true && tour.guide?.step == card.steps[1])
    #expect(tour.guide?.key(123) == true && tour.guide?.step == card.steps[0])
    #expect(tour.guide?.key(36) == true && tour.guide?.step == card.steps[1])
    let editor = try #require(app.workspace.focused?.editor)
    app.main.makeFirstResponder(editor)
    editor.string = "Keep this"
    #expect(tour.guide?.key(36) == false && tour.guide?.key(123) == false)
    #expect(tour.guide?.key(53) == true && tour.guide == nil && tour.page?.content.isList == true)
  }

  @Test func theWalkGoesBackAndCounts() async throws {
    let (apptour, tour) = try stage()
    defer { withExtendedLifetime(apptour) {} }
    tour.startWalk()
    #expect(tour.page?.coach?.number.stringValue == "1 of 3" && tour.page?.coach?.back == nil)
    #expect(tour.page?.coach?.key(36) == true && tour.page?.example?.state == .working)
    try await soon("the answer") { tour.page?.example?.state == .answered }
    #expect(tour.page?.coach?.key(36) == true && tour.progress.walk == .changes)
    #expect(tour.page?.coach?.number.stringValue == "2 of 3")
    #expect(tour.page?.coach?.key(124) == true && tour.page?.example?.state == .open)
    #expect(tour.page?.coach?.key(124) == true && tour.progress.walk == .find)
    #expect(ticked(tour)?.number.stringValue == "3 of 3")
    tour.guide?.back?.run?()
    #expect(tour.progress.walk == .changes && tour.guide == nil)
    tour.page?.coach?.back?.run?()
    #expect(tour.progress.walk == .ask)
    #expect(tour.page?.coach?.key(53) == true && tour.progress.walk == .skipped)
  }

  @Test func theThirdStepStaysTheThirdAfterAnotherStart() throws {
    let store = try defaults()
    let (appfirst, first) = try stage(store: store)
    defer { withExtendedLifetime(appfirst) {} }
    first.progress.walk = .changes
    first.walkOn()
    let (applater, later) = try stage(store: store)
    defer { withExtendedLifetime(applater) {} }
    later.resume()
    #expect(ticked(later)?.step.place == .search && later.guide?.number.stringValue == "3 of 3")
  }

  @Test func aStepThatTheComputerConfirmsLaterIsNotLost() async throws {
    let (app, tour, _) = try TourPlanTests.stage(SamplePlans([SamplePlans.plan()]), sample: false)
    defer { withExtendedLifetime(app) {} }
    tour.progress.open = ("commander", 2)
    tour.resume()
    #expect(tour.guide == nil && tour.progress.open?.step == 2)
    app.workspace.workspaceCapabilities = try JSONDecoder().decode(WorkspaceCapabilities.self, from: Data(#"{"samplePlan":true}"#.utf8))
    try await soon("the step is here") { ticked(tour)?.step.place == .planOn }
    #expect(tour.progress.open?.step == 2)
  }

  @Test func aClosedSideListLeavesTheSearchStepWithoutAMark() throws {
    let (app, tour) = try stage()
    app.workspace.tabs.sidebar = false
    app.workspace.needsLayout = true
    tour.progress.walk = .changes
    tour.walkOn()
    let guide = try #require(ticked(tour))
    for _ in 0..<4 { guide.tick() }
    guide.layoutSubtreeIfNeeded()
    #expect(guide.lostWords == nil && guide.ringFrame == nil && guide.ring.isHidden && guide.again.isHidden)
    #expect(guide.words == "Press ⌘K and type what you want, for example “Theme”.")
    #expect(abs(guide.panelFrame.midX - guide.bounds.midX) < 30 && guide.panelFrame.midY > guide.bounds.midY)
  }

  @Test func theRingBeatsThreeTimesAndRestsWithLessMotion() throws {
    let before = (Motion.reduceMotion, Motion.style, Motion.starting)
    defer { (Motion.reduceMotion, Motion.style, Motion.starting) = before }
    (Motion.style, Motion.starting) = (.snappy, false)
    for less in [false, true] {
      Motion.reduceMotion = { less }
      let (app, tour) = try stage()
      defer { withExtendedLifetime(app) {} }
      tour.progress.walk = .changes
      tour.walkOn()
      let beat = ticked(tour)?.ring.layer?.animation(forKey: "tour.shadowOpacity")
      #expect(less ? beat == nil : beat?.repeatCount == 3)
    }
  }

  @Test func theRingAndTheWordsAreClearInEveryTheme() {
    for look in Look.allCases {
      for mode in [Mode.light, .dark] {
        for terminal in [false, true] {
          var preferences = Preferences()
          preferences.look = look
          preferences.mode = mode
          if terminal { preferences.appLook = .terminal }
          let style = Style(preferences), ink = TourCoach.ink(style)
          for ground in [style.canvas, style.panel, style.sidebar] { #expect(ink.contrast(with: ground) >= 2.95, "\(look) \(mode)") }
          #expect(style.text.contrast(with: style.panel) >= 4.5, "\(look) \(mode)")
        }
      }
    }
  }

  @Test func everyStepHasAtMostTwoSentences() {
    for edition in TourEdition.allCases {
      for step in Tour.cards(edition, offers: Set(TourCard.Offer.allCases)).flatMap(\.steps) + [Tour.find, Tour.end, Tour.plans] {
        #expect(step.text.components(separatedBy: ". ").count <= 2, "\(step.text)")
        #expect(!step.text.contains("marked button"), "\(step.text)")
      }
    }
  }

  @Test(arguments: [1100.0, 1080, 700]) func noDescriptionInTheGeneralSettingsIsCut(_ width: Double) async throws {
    let pages = try SettingsPagesFixture()
    pages.settings.frame.size = NSSize(width: width, height: 780)
    await pages.open(.general)
    let rows = try pages.rows
    for fold in all(rows).compactMap({ $0 as? SettingsFold }) { fold.performClick(nil) }
    rows.layoutSubtreeIfNeeded()
    let labels = all(rows).compactMap { $0 as? TranscriptLabel }.filter { !$0.isHiddenOrHasHiddenAncestor && !$0.stringValue.isEmpty }
    #expect(labels.contains { $0.stringValue.contains("stays quiet for 24 hours") })
    for label in labels {
      let need = label.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: label.frame.width, height: 2000)).height ?? 0
      #expect(need <= label.frame.height + 1, "\(label.stringValue)")
    }
  }
}
