import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

/// What an independent review of the walkthrough found.
@Suite(.serialized) @MainActor struct TourReviewTests {
  enum Person: CaseIterable { case nothing, project, chat }

  private let everything = Set(TourCard.Offer.allCases)
  private func defaults() throws -> UserDefaults { try #require(UserDefaults(suiteName: "tour-" + UUID().uuidString)) }
  private func stage(_ person: Person = .project, agent: Bool = true, store: UserDefaults? = nil, edition: TourEdition = .direct,
    permissions: Set<String> = ["filesystem:read", "terminal:operate", "orchestration:operate", "source-control:write", "preview:operate"],
    tabs: Bool = true) throws -> (Application, Tour)
  {
    let app = Application(server: FixtureServer(), live: false)
    app.main.setContentSize(NSSize(width: 1100, height: 760))
    let w = app.workspace
    w.p.showTabs = tabs
    w.update(.init(projects: person == .nothing ? [] : [Project(id: "trail", name: "Trail", path: "/sample/trail")],
      chats: person == .chat ? [Chat(id: "one", projectID: "trail", title: "One", status: .done, updatedAt: .now)] : []))
    w.permissions = permissions
    w.connected = true
    if agent { w.providers = [Provider(status: "ready", instanceId: "codex", driver: "codex", displayName: "Codex",
      models: [.init(slug: "sample", name: "Sample", capabilities: nil)])] }
    if person == .chat { w.open("one") }
    let tour = Tour(app, try store ?? defaults(), edition: edition)
    app.tour = tour
    w.layoutSubtreeIfNeeded()
    return (app, tour)
  }
  private func card(_ tour: Tour, _ id: String) throws -> TourCard {
    try #require(tour.cards.first { $0.id == id }, Comment(rawValue: id))
  }
  private func ticked(_ tour: Tour) -> TourGuide? {
    tour.app?.workspace.layoutSubtreeIfNeeded()
    for _ in 0..<2 { tour.guide?.tick(); tour.guide?.layoutSubtreeIfNeeded() }
    return tour.guide
  }
  private func search(_ w: Workspace, _ words: String) throws -> Palette {
    let palette = try #require(w.palette)
    palette.field.stringValue = words
    palette.search?(words)
    return palette
  }

  // 1 and 13
  @Test func whatThePersonFoundInTheSearchStays() throws {
    let (app, tour) = try stage(.chat)
    tour.progress.walk = .changes
    tour.walkOn()
    app.workspace.showCommandPalette()
    tour.guide?.tick()
    let palette = try #require(app.workspace.palette)
    var ran = false
    palette.showResults([Command("Actions", "Sample") { ran = true }])
    palette.table.selectRowIndexes([0], byExtendingSelection: false)
    palette.performSelection()
    tour.guide?.tick()
    #expect(ran && tour.page == nil && app.main.contentView === app.workspace)
    #expect(tour.progress.walk == .last && tour.guide?.onward.title == "See what else Fox can do")
    tour.guide?.leave.run?()
    #expect(tour.progress.walk == .done && tour.guide == nil)
  }

  @Test(arguments: [Person.project, .chat], [NSSize(width: 1280, height: 800), NSSize(width: 1100, height: 760), NSSize(width: 700, height: 560)])
  func theMemoryCardLeavesTheMessageFree(_ person: Person, _ size: NSSize) throws {
    let (app, tour) = try stage(person)
    app.main.setContentSize(size)
    tour.openList()
    tour.open(try card(tour, "memory"))
    let guide = try #require(ticked(tour))
    let composer = try #require((app.workspace.focused ?? app.workspace.primary)?.composer)
    let message = composer.isHiddenOrHasHiddenAncestor ? .zero : guide.convert(composer.bounds, from: composer)
    #expect(!guide.panelFrame.intersects(message), Comment(rawValue: "\(guide.panelFrame) over \(message)"))
  }

  // 2, 14 and 18
  @Test(arguments: [Person.project, .chat], [true, false]) func theMemoryCardShowsTheMemory(_ person: Person, _ tabs: Bool) throws {
    let (app, tour) = try stage(person, tabs: tabs)
    tour.openList()
    for _ in 0..<3 {
      tour.open(try card(tour, "memory"))
      #expect(app.workspace.foxPanelOpen && ticked(tour)?.ringFrame != nil)
      tour.openList()
    }
  }

  @Test func aPanelThatWasOpenStaysOpen() throws {
    for tabs in [true, false] {
      let (app, tour) = try stage(.chat, tabs: tabs)
      app.workspace.openWorkspaceSurface(.ready)
      #expect(app.workspace.foxPanelOpen)
      tour.openList()
      tour.open(try card(tour, "memory"))
      tour.close()
      #expect(app.workspace.foxPanelOpen, "\(tabs)")
    }
  }

  // 4, 5 and the rule for all cards
  @Test(arguments: Person.allCases, [true, false]) func everyOfferedCardMarksWhatItNames(_ person: Person, _ agent: Bool) throws {
    var lost = [String]()
    for edition in TourEdition.allCases {
      for tabs in [true, false] {
        let (app, tour) = try stage(person, agent: agent, edition: edition, tabs: tabs)
        tour.openList()
        let cards = tour.cards
        #expect(cards.contains { $0.id == "models" } == (agent && person != .nothing))
        #expect(cards.contains { $0.id == "memory" } == (person != .nothing))
        for card in cards {
          for (index, step) in card.steps.enumerated() where [.split, .tabs, .model, .permission, .race, .memory].contains(step.place) {
            tour.open(card, at: index)
            let guide = try #require(ticked(tour))
            if guide.ringFrame == nil { lost.append("\(card.id) \(index) \(edition) \(tabs)") }
            let named = guide.step.names
            if step.place == .split {
              let menu = app.workspace.workspaceSplitMenu().items.map(\.title)
              #expect(named.count == 2 && named.dropFirst().allSatisfy { menu.contains(NativeStrings.text($0)) }, "\(card.id) \(named) \(menu)")
            }
            if step.place == .race {
              #expect(app.workspace.focused?.composerToolsMenu().items.contains { $0.title == NativeStrings.text(named.last ?? "") } == true)
            }
          }
        }
        tour.close()
      }
    }
    #expect(lost == [])
  }

  @Test func withoutTheRightNothingBesideTheChatIsOffered() throws {
    let (app, tour) = try stage(.project, permissions: [])
    app.workspace.connected = false
    tour.openList()
    #expect(Set(tour.cards.map(\.id)).isDisjoint(with: ["beside", "terminals", "browser", "memory", "race"]))
  }

  // 3
  @Test func aPersonWithWorkGetsTheWalkToo() throws {
    let (app, tour) = try stage(.chat)
    let setup = FirstRunProgress(try defaults())
    app.openFirstRunIfFresh(setup, shell: app.workspace.shell)
    #expect(setup.isComplete && app.firstRun == nil)
    #expect(tour.progress.walk == .ask && tour.page != nil)
  }

  // 6 and 17
  @Test(arguments: [TourProgress.Walk.ask, .changes, .find, .last]) func theWalkGoesOnAfterAnotherStart(_ walk: TourProgress.Walk) throws {
    let store = try defaults()
    TourProgress(store).walk = walk
    let (app, tour) = try stage(.chat, store: store)
    let setup = FirstRunProgress(try defaults())
    setup.finish()
    app.offerFirstRun(progress: setup)
    #expect(tour.progress.walk == walk)
    switch (walk, tour.page?.content) {
    case (.ask, .ask), (.changes, .changes), (.last, .last): break
    case (.find, nil): #expect(tour.guide?.step.place == .search)
    default: Issue.record("\(walk): \(String(describing: tour.page?.content))")
    }
  }

  @Test(arguments: [TourProgress.Walk.fresh, .skipped, .done]) func nothingOpensByItselfOtherwise(_ walk: TourProgress.Walk) throws {
    let store = try defaults()
    if walk != .fresh { TourProgress(store).walk = walk }
    let (app, tour) = try stage(.chat, store: store)
    let setup = FirstRunProgress(try defaults())
    setup.finish()
    app.offerFirstRun(progress: setup)
    #expect(tour.page == nil && tour.guide == nil)
  }

  // 7
  @Test func aCardOfThisComputerOpensAgainAtItsStep() throws {
    let store = try defaults()
    let (_, first) = try stage(.project, store: store)
    first.openList()
    first.open(try card(first, "race"))
    for byItself in [true, false] {
      let (_, later) = try stage(.project, store: store)
      if byItself { later.resume() } else { later.openFromMenu() }
      #expect(later.guide?.card?.id == "race", "\(byItself)")
    }
    let (_, list) = try stage(.project, store: store)
    list.openList()
    let (_, last) = try stage(.project, store: store)
    last.resume()
    #expect(last.page?.content.isList == true)
    last.close()
    let (_, closed) = try stage(.project, store: store)
    closed.resume()
    #expect(closed.page == nil && closed.guide == nil)
  }

  // 8 and 15
  @Test func theMenuDuringTheSetupKeepsTheWalkForLater() throws {
    let (app, tour) = try stage(.project)
    let page = FirstRunPage(app, progress: FirstRunProgress(try defaults()), preview: true)
    app.firstRun = page
    app.main.contentView = page
    #expect(!app.menuState("Show the walkthrough").enabled && !app.menuState("See what else Fox can do").enabled)
    tour.startWalk()
    tour.openFromMenu()
    #expect(tour.page == nil && tour.progress.walk == .fresh)
    app.firstRun = nil
    app.main.contentView = app.workspace
    tour.startAfterSetup()
    #expect(tour.page != nil)
  }

  // 9
  @Test func theWalkthroughBringsItsWindowToTheFront() throws {
    let (_, tour) = try stage(.project)
    var fronts = 0
    tour.front = { fronts += 1 }
    tour.startWalk()
    #expect(fronts == 1)
    tour.close()
    tour.openFromMenu()
    #expect(fronts == 2)
    tour.open(try card(tour, "beside"))
    tour.openFromMenu()
    #expect(fronts == 3)
  }

  // 10
  @Test func theStoreEditionsHaveNoMicrophoneCard() {
    for edition in [TourEdition.store, .storeWithEngine] {
      #expect(!Tour.cards(edition, offers: everything).contains { $0.id == "voice" })
    }
  }

  // 16
  @Test func theExamplesForTheSearchFindSomething() throws {
    defer { NativeStrings.choice = nil }
    for language in ["en", "de", "es", "fr", "ja", "ko", "pl", "pt-BR", "ru", "sv", "zh"] {
      NativeStrings.choice = language
      let (app, _) = try stage(.chat)
      app.workspace.showCommandPalette()
      for name in Tour.find.names.prefix(1) {
        let word = NativeStrings.text(name)
        #expect(Tour.find.words.contains(word))
        let palette = try search(app.workspace, word)
        #expect(!palette.choices.isEmpty, "\(language): \(word)")
      }
    }
  }

  // 19
  @Test func theWalkthroughTidiesUp() throws {
    let (app, tour) = try stage(.chat)
    let w = app.workspace, tabs = w.tabs.ids, leaves = w.leaves
    tour.openList()
    for id in ["memory", "models", "race"] {
      tour.open(try card(tour, id))
      if id == "models" { #expect(w.focused?.id == "one" && w.tabs.ids == tabs) }
      tour.openList()
      #expect(w.tabs.ids == tabs && w.leaves == leaves && w.focused?.id == "one", "\(id)")
    }
    tour.open(try card(tour, "race"))
    let draft = try #require(w.focused)
    #expect(draft.id != "one")
    draft.editor.string = "Keep this"
    draft.draft.text = "Keep this"
    tour.close()
    #expect(w.focused?.draft.text == "Keep this" && w.tabs.ids.count == tabs.count + 1)
  }

  @Test func namesInTheWordsAreTheNamesOnTheButtons() {
    for card in Tour.cards(.direct, offers: everything) {
      for step in card.steps {
        #expect(step.names.allSatisfy { !$0.isEmpty } && step.text.contains("%1$@") == !step.names.isEmpty, "\(card.id)")
      }
    }
  }
}
