import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) @MainActor struct TourTests {
  @Test func appearanceWalkthroughPointsToThemeThenTerminalStyle() throws {
    let card = try #require(Tour.cards(.direct, offers: everything).first { $0.id == "look" })
    #expect(card.steps.map(\.place) == [.setting(.appearance, "Theme"), .setting(.appearance, "Style")])
    #expect(card.steps.map(\.text) == [
      "Point at a theme to see all of Fox in it. Click to keep it.",
      "Choose here how the steps of an agent are drawn. One choice looks like a terminal.",
    ])
  }

  @Test func styleHighlightDoesNotCoverLightAndDark() async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    for width: CGFloat in [500, 1203] {
      let fixture = try SettingsPagesFixture()
      fixture.settings.frame.size.width = width
      await fixture.open(.appearance)
      let rows = try fixture.rows
      let document = try #require(rows.documentView)
      let styles = try #require(fixture.views(SettingsLookCards.self).first)
      let colors = try #require(fixture.views(AppearanceModeCards.self).first)
      let highlight = try #require(rows.place(of: "Style"))
      #expect(highlight.contains(document.convert(styles.bounds, from: styles)))
      #expect(!highlight.intersects(document.convert(colors.bounds, from: colors)))
      let theme = try #require(fixture.views(FirstRunChoice.self).first { $0.title == "OLED" })
      let original = fixture.workspace.p.look
      let preview = try #require(theme.previewFocus)
      preview(true)
      #expect(fixture.settings.appearancePreviewActive)
      #expect(fixture.workspace.p.look == original)
      preview(false)
      #expect(!fixture.settings.appearancePreviewActive)
    }
  }

  @Test func searchWalkthroughNamesBothSearches() {
    #expect(Tour.find.text == "Press “Search” and type a word from a chat. Press ⌘K to find settings and guide pages.")
  }

  private let everything = Set(TourCard.Offer.allCases)
  private func defaults() throws -> UserDefaults { try #require(UserDefaults(suiteName: "tour-" + UUID().uuidString)) }
  private func all(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(all) }
  private func strings() throws -> [String: Any] {
    let catalog = try #require(AppResources.url("Localizable", "xcstrings"))
    return try #require((JSONSerialization.jsonObject(with: Data(contentsOf: catalog)) as? [String: Any])?["strings"] as? [String: Any])
  }
  private func press(_ title: String, in view: NSView) throws {
    let button = try #require(all(view).compactMap { $0 as? SoftButton }.first {
      ($0.title == title || $0.accessibilityLabel() == title) && !$0.isHiddenOrHasHiddenAncestor }, Comment(rawValue: title))
    #expect(button.isEnabled)
    button.run?()
  }
  private func tour(edition: TourEdition = .direct, _ store: UserDefaults? = nil) throws -> (Application, Tour) {
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 1100, height: 760), styleMask: [.titled], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let app = Application(server: FixtureServer(), live: false, window: window)
    app.workspace.update(.init(projects: [Project(id: "trail", name: "Trail", path: "/sample/trail")]))
    window.contentView = app.workspace
    app.workspace.permissions = ["filesystem:read", "terminal:operate", "orchestration:operate"]
    app.workspace.connected = true
    let tour = Tour(app, try store ?? defaults(), edition: edition)
    app.tour = tour
    tour.findOffers()
    return (app, tour)
  }

  @Test func eachEditionShowsOnlyWhatItHas() {
    let direct = Tour.cards(.direct, offers: everything).map(\.id)
    #expect(direct.count == Tour.all.count && direct.contains("super-agent"))
    for edition in [TourEdition.store, .storeWithEngine] {
      let cards = Tour.cards(edition, offers: everything)
      #expect(Set(cards.map(\.id)).isDisjoint(with: ["local-models", "terminals", "computer", "super-agent"]))
      #expect(cards.first?.id == "phone")
      #expect(cards.contains { ($0.needs ?? "").contains("an agent that is set up") } == (edition == .storeWithEngine))
      #expect(cards.first { $0.id == "race" }?.needs?.contains("connected") == true)
      let beside = cards.first { $0.id == "beside" }
      #expect(beside?.text.contains("terminal") == false && beside?.steps.contains { $0.text.contains("terminal") } == false)
    }
    let plain = Tour.cards(.store, offers: []).map(\.id)
    #expect(Set(plain).isDisjoint(with: ["race", "skills", "tasks", "learning", "decisions", "browser", "phone"]))
    #expect(direct.contains("commander") && !plain.contains("commander"))
    for missing in ["bots", "steps", "needs-you"] { #expect(!direct.contains(missing)) }
  }

  @Test func theWordsOfEveryCardAreTranslated() throws {
    let texts = TourEdition.allCases.flatMap { Tour.cards($0, offers: everything) }.flatMap {
      [$0.title, $0.text, $0.needs, $0.group.rawValue].compactMap { $0 } + $0.steps.map(\.text)
    } + [Tour.find.text, Tour.end.text, Tour.plans.text, TourExample.prompt, TourExample.answer]
    let strings = try strings()
    for text in Set(texts) {
      #expect(((strings[text] as? [String: Any])?["localizations"] as? [String: Any])?.count ?? 0 >= 10, "\(text)")
    }
  }

  @Test func theWordsInTheCodeAreTranslated() throws {
    let folder = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../Sources/FoxMac")
    let strings = try strings()
    let literal = try Regex(#""((?:[^"\\]|\\.)*)""#, as: (Substring, Substring).self)
    for file in ["TourPage", "TourExample", "TourGuide", "TourCoach", "Tour"] {
      for line in try String(contentsOf: folder.appending(path: file + ".swift"), encoding: .utf8).components(separatedBy: "\n")
      where ["NativeStrings", "said(", "button(\"", "title(\"", "case ."].contains(where: line.contains) {
        for match in line.matches(of: literal) {
          let text = String(match.output.1).replacing("\\\"", with: "\"")
          guard text.count > 2, text.contains(where: \.isUppercase) else { continue }
          let found = ((strings[text] as? [String: Any])?["localizations"] as? [String: Any])?.count ?? 0
          #expect(found >= 10, "\(file): \(text)")
        }
      }
    }
  }

  @Test func everySettingsPlaceIsReal() async throws {
    let fixture = try SettingsPagesFixture()
    let folder = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../Sources/FoxMac")
    for card in Tour.cards(.current, offers: everything) {
      for step in card.steps {
        guard case .setting(let page, let row) = step.place else { continue }
        #expect(fixture.settings.pageIsAvailable(page), "\(card.id)")
        if ["Super agent mode", "Connect a phone"].contains(row) {
          // The fixture has no such computer. The row or button is in the code of its page.
          let code = ["SettingsGeneralHost", "SettingsHostPlaces"].compactMap {
            try? String(contentsOf: folder.appending(path: $0 + ".swift"), encoding: .utf8) }.joined()
          #expect(code.contains("rows.item(\"\(row)\"") || code.contains("host.button(\"\(row)\""))
          continue
        }
        await fixture.open(page)
        let rows = try fixture.rows
        rows.layoutSubtreeIfNeeded()
        let place = rows.place(of: row)
        #expect((place?.height ?? 0) > 1, "\(card.id): \(page) \(row)")
      }
    }
  }

  @Test func theWalkStartsOnceAndASkipIsForGood() throws {
    let store = try defaults()
    let (app, tour) = try tour(store)
    tour.startAfterSetup()
    #expect(app.main.contentView === tour.page && tour.progress.walk == .ask)
    tour.page?.cancelOperation(nil)
    #expect(tour.progress.walk == .skipped && app.main.contentView === app.workspace)
    #expect(app.workspace.warning.contains("Help"))
    let (_, later) = try self.tour(store)
    later.startAfterSetup()
    #expect(later.page == nil)
    later.startWalk()
    #expect(later.page != nil)
  }

  @Test func theExampleNeedsNoAgentAndChangesNothing() async throws {
    let (app, tour) = try tour()
    let before = app.workspace.shell
    tour.startWalk()
    let page = try #require(tour.page), example = try #require(page.example)
    page.layoutSubtreeIfNeeded()
    #expect(all(page).compactMap { $0 as? SoftButton }.first { $0.title == "Next" }?.isEnabled == false)
    try press("Send", in: page)
    #expect(example.state == .working)
    let deadline = ContinuousClock.now + .seconds(5)
    while example.state == .working, ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(50)) }
    try press("Next", in: page)
    let second = try #require(tour.page?.example)
    try press("Changes  +1 −1", in: second)
    #expect(second.state == .open)
    try press("Undo this file", in: second)
    #expect(second.state == .undone)
    try press("Restore", in: second)
    #expect(second.state == .open)
    #expect(app.workspace.shell == before)
    try press("Next", in: try #require(tour.page))
    #expect(tour.progress.walk == .find && tour.guide?.step.place == .search && tour.page == nil)
    app.workspace.showCommandPalette()
    #expect(app.workspace.palette != nil)
    tour.guide?.tick()
    app.workspace.hidePalette()
    tour.guide?.tick()
    #expect(tour.progress.walk == .last && tour.page != nil)
    try press("See what else Fox can do", in: try #require(tour.page))
    #expect(tour.progress.walk == .done && tour.page?.content.isList == true)
  }

  @Test func everyStepCanBeLeft() throws {
    let (app, tour) = try tour()
    tour.startWalk()
    for _ in 0..<2 {
      #expect(all(try #require(tour.page)).contains { ($0 as? SoftButton)?.title == "Skip" })
      tour.walkOn()
    }
    #expect(tour.guide?.leave.title == "Skip")
    tour.escape()
    #expect(tour.progress.walk == .skipped && tour.guide == nil)
    tour.plan = "sample"
    for card in Tour.cards(.direct, offers: everything) {
      for index in card.steps.indices where !card.steps[index].place.isInSettings {
        tour.open(card, at: index)
        #expect(tour.guide != nil || tour.page != nil, "\(card.id)")
        tour.escape()
        #expect(tour.page?.content.isList == true && tour.guide == nil, "\(card.id)")
        #expect(!tour.progress.seen.contains(card.id))
      }
    }
    tour.escape()
    #expect(app.main.contentView === app.workspace)
  }

  @Test func theMarkedButtonStaysVisible() throws {
    let (app, tour) = try tour()
    app.workspace.permissions = ["filesystem:read", "terminal:operate", "orchestration:operate"]
    app.workspace.connected = true
    tour.open(try #require(tour.cards.first { $0.id == "beside" }))
    app.workspace.layoutSubtreeIfNeeded()
    app.workspace.needsLayout = true
    app.workspace.layoutSubtreeIfNeeded()
    tour.guide?.tick()
    tour.guide?.layoutSubtreeIfNeeded()
    #expect(tour.guide?.ringFrame != nil && app.workspace.split.alphaValue == 1)
  }

  @Test func onlyDoneGivesTheMarkAndTheStepStays() throws {
    let store = try defaults()
    let (_, tour) = try tour(store)
    let card = try #require(tour.cards.first { $0.id == "beside" })
    tour.openList()
    tour.open(card)
    #expect(tour.guide?.onward.title == "Next")
    tour.next()
    #expect(tour.guide?.onward.title == "Done" && tour.progress.seen.isEmpty)
    let (_, later) = try self.tour(store)
    later.openFromMenu()
    #expect(later.guide?.card?.id == "beside" && later.guide?.step == card.steps[1])
    later.next()
    #expect(later.progress.seen == ["beside"] && later.page?.content.isList == true)
    #expect(all(try #require(later.page)).compactMap { $0 as? TourTile }.first { $0.card.id == "beside" }?.mark != nil)
  }

  @Test func newIsOnlyForCardsOfAnUpdate() throws {
    let progress = TourProgress(try defaults())
    #expect(!Tour.all.contains(where: progress.isNew))
    var card = Tour.all[0]
    card.since = Tour.level + 1
    #expect(progress.isNew(card))
    progress.seen = [card.id]
    #expect(!progress.isNew(card))
  }

  @Test func theCardStaysAwayFromWhatMatters() {
    let size = NSSize(width: 340, height: 180)
    for room in [NSSize(width: 760, height: 640), NSSize(width: 1200, height: 800)] {
      let composer = NSRect(x: 120, y: room.height - 150, width: room.width - 240, height: 130)
      let mark = NSRect(x: 160, y: room.height - 50, width: 90, height: 24)
      let top = NSRect(x: 0, y: 0, width: room.width, height: 46)
      let point = TourGuide.spot(size, in: NSRect(origin: .zero, size: room).insetBy(dx: 12, dy: 12), avoid: [composer, mark, top], near: mark)
      let frame = NSRect(origin: point, size: size)
      for taken in [composer, mark, top] { #expect(!frame.intersects(taken)) }
    }
  }

  @Test func theWaysInAreThere() {
    let app = Application(server: FixtureServer(), live: false)
    let help = app.catalog().filter { $0.group == "Help" }.map(\.title)
    #expect(help.contains("Show the walkthrough") && help.contains("See what else Fox can do"))
  }
}
