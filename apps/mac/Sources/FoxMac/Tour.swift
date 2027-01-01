import AppKit
import FoxKit

enum TourEdition: CaseIterable {
  case direct, store, storeWithEngine

  static var current: Self {
    #if FOX_STORE_ENGINE
      .storeWithEngine
    #elseif FOX_STORE
      .store
    #else
      .direct
    #endif
  }
}

/// Where a step of the walkthrough happens in the app.
enum TourPlace: Equatable {
  case example, split, tabs, model, permission, race, memory, pulls, usage, search
  case setting(Settings.Page, String)

  var isInSettings: Bool { if case .setting = self { true } else { false } }
}

struct TourStep: Equatable {
  let text: String
  let place: TourPlace

  init(_ text: String, _ place: TourPlace) {
    self.text = text
    self.place = place
  }
}

struct TourCard: Identifiable {
  enum Group: String, CaseIterable {
    case work = "Work with agents"
    case know = "What agents know and do by themselves"
    case computer = "Your computer"
    case look = "Look and follow"
  }

  /// A feature that only some computers have.
  enum Offer: String, CaseIterable { case race, skills, tasks, learning, decisions, browser, memory, phone, superAgent }

  let id: String
  let group: Group
  let symbol: String
  let hue: SoftHue
  let title: String
  var text: String
  var needs: String?
  var offer: Offer?
  /// Raise this together with `Tour.level` for a card that an update adds.
  var since = 1
  var steps: [TourStep]
}

@MainActor final class TourProgress {
  enum Walk: String { case fresh, ask, changes, find, last, skipped, done }

  private let defaults: UserDefaults
  private let key = "nativeTour"

  init(_ defaults: UserDefaults) { self.defaults = defaults }

  var walk: Walk {
    get { defaults.string(forKey: key + ".walk").flatMap(Walk.init) ?? .fresh }
    set { defaults.set(newValue.rawValue, forKey: key + ".walk") }
  }
  var seen: Set<String> {
    get { Set(defaults.stringArray(forKey: key + ".seen") ?? []) }
    set { defaults.set(newValue.sorted(), forKey: key + ".seen") }
  }
  var open: (card: String, step: Int)? {
    get { defaults.string(forKey: key + ".open").map { ($0, defaults.integer(forKey: key + ".step")) } }
    set {
      defaults.set(newValue?.card, forKey: key + ".open")
      defaults.set(newValue?.step ?? 0, forKey: key + ".step")
    }
  }
  /// The level of the version that this person had first. Cards above it are new to them.
  var level: Int {
    guard defaults.object(forKey: key + ".level") != nil else {
      defaults.set(Tour.level, forKey: key + ".level")
      return Tour.level
    }
    return defaults.integer(forKey: key + ".level")
  }

  func isNew(_ card: TourCard) -> Bool { card.since > level && !seen.contains(card.id) }
}

/// The walkthrough: a short walk after the first start, and a page with a card for each feature.
@MainActor final class Tour {
  static let level = 1

  weak var app: Application?
  let progress: TourProgress
  let edition: TourEdition
  private(set) var offers: Set<TourCard.Offer> = []
  fileprivate(set) var page: TourPage?
  fileprivate(set) var guide: TourGuide?
  private var probe: Task<Void, Never>?
  lazy var settings: (Settings.Page, String) -> Settings? = { [weak self] page, row in
    self?.app?.openSettings(page, target: row)
    return (self?.app?.preferences as? SettingsWindow)?.settings
  }

  init(_ app: Application, _ defaults: UserDefaults = .standard, edition: TourEdition = .current) {
    self.app = app
    self.edition = edition
    progress = TourProgress(defaults)
    _ = progress.level
  }

  var cards: [TourCard] { Self.cards(edition, offers: offers) }
  var groups: [(TourCard.Group, [TourCard])] {
    let cards = cards
    let order: [TourCard.Group] = edition == .direct ? TourCard.Group.allCases : [.computer, .work, .know, .look]
    return order.compactMap { group in
      let found = cards.filter { $0.group == group }
      return found.isEmpty ? nil : (group, found)
    }
  }
  private var workspace: Workspace? { app?.workspace }

  // MARK: Pages

  /// Starts once, after the first start has ended. A skipped or finished walk stays away.
  func startAfterSetup() {
    guard progress.walk == .fresh else { return }
    startWalk()
  }

  func startWalk() {
    progress.walk = .ask
    show(.ask)
  }

  func openList() {
    progress.open = nil
    show(.list)
    findOffers()
  }

  func show(_ content: TourPage.Content) {
    guard let app, app.firstRun == nil else { return }
    removeGuide()
    app.preferences?.close()
    if app.workspace.palette != nil { app.workspace.hidePalette() }
    let next = TourPage(self, style: app.workspace.s, content: content)
    page = next
    app.main.contentView = next
    app.main.tintTitleBar(app.workspace.s.canvas)
    next.takeFocus()
  }

  func updateAppearance(_ style: Style) {
    page?.update(style)
    guide?.update(style)
  }

  func close() {
    removeGuide()
    progress.open = nil
    showWorkspace()
  }

  /// Ends the walk early, from any step. It opens again only when the person asks for it.
  func skip() {
    progress.walk = .skipped
    close()
    let words = NativeStrings.text("Walkthrough skipped") + ". " + NativeStrings.text("You find it again in Help.")
    workspace?.reportConnection(words, actions: [])
  }

  func escape() {
    if let page {
      switch page.content {
      case .list: close()
      case .card: openList()
      case .last: finish()
      case .ask, .changes: skip()
      }
    } else if let guide {
      guide.card == nil ? skip() : openList()
    }
  }

  func finish() {
    progress.walk = .done
    close()
  }

  private func showWorkspace() {
    guard let app, page != nil else { return }
    page = nil
    app.main.contentView = app.workspace
    app.workspace.focus(app.workspace.selected)
  }

  // MARK: Steps

  func walkOn() {
    switch progress.walk {
    case .ask:
      progress.walk = .changes
      show(.changes)
    case .changes:
      progress.walk = .find
      guide(card: nil, step: .init(Self.findText, .search), count: "")
    default:
      progress.walk = .last
      show(.last)
    }
  }

  func open(_ card: TourCard, at index: Int = 0) {
    let index = min(max(0, index), card.steps.count - 1)
    progress.open = (card.id, index)
    let step = card.steps[index]
    if step.place == .example {
      show(.card(card, index))
      return
    }
    let count = card.steps.count > 1
      ? NativeStrings.format("%1$@ of %2$@", String(index + 1), String(card.steps.count)) : ""
    guide(card: card, step: step, count: count)
  }

  func next() {
    guard let open = progress.open, let card = cards.first(where: { $0.id == open.card }) else { return }
    if open.step + 1 < card.steps.count { return self.open(card, at: open.step + 1) }
    progress.seen.insert(card.id)
    openList()
  }

  private func removeGuide() {
    guide?.stop()
    guide = nil
    workspace?.needsLayout = true
  }

  private func guide(card: TourCard?, step: TourStep, count: String) {
    guard let app else { return }
    removeGuide()
    showWorkspace()
    let host: NSView
    if case .setting(let page, let row) = step.place {
      guard let found = settings(page, row) else { return }
      host = found
    } else {
      app.preferences?.close()
      prepare(step.place)
      host = app.workspace
    }
    let view = TourGuide(self, style: app.workspace.s, card: card, step: step, count: count)
    guide = view
    view.attach(to: host)
  }

  func showPlaceAgain() {
    guard let guide else { return }
    guide.card.map { open($0, at: progress.open?.step ?? 0) }
  }

  private func prepare(_ place: TourPlace) {
    guard let workspace else { return }
    if place == .pulls { return workspace.openPage(.pulls) }
    if place == .usage { return workspace.openUsage() }
    if workspace.page != nil { workspace.closePage() }
    workspace.usageSheet?.close()
    guard place != .search else { return }
    let chat = workspace.focused
    if chat == nil || place == .race && chat?.draft.newChat == nil {
      let project = workspace.chromeProject ?? workspace.shell.projects.first { !workspace.isScratch($0) }
      workspace.newChat(project?.id)
    }
    if place == .memory, !workspace.isWorkspaceSplitOpen(.ready) { workspace.toggleFoxPanel() }
  }

  /// The control that a step talks about, or nil when it is not on the screen now.
  func target(_ place: TourPlace) -> NSView? {
    guard let workspace else { return nil }
    let chat = workspace.focused
    let view: NSView? = switch place {
    case .split: workspace.split
    case .tabs: workspace.strip
    case .model: chat?.modelControl
    case .permission: chat?.permission
    case .race: chat?.composerOverflow
    default: nil
    }
    if place == .split { view?.alphaValue = 1 }
    guard let view, view.window != nil || !workspace.live, view.superview != nil, !view.isHiddenOrHasHiddenAncestor,
      view.bounds.width > 1, view.bounds.height > 1 else { return nil }
    return view
  }

  // MARK: What this computer has

  func findOffers() {
    guard let workspace else { return }
    offers = Self.local(workspace, edition)
    page?.refresh()
    guard let server = workspace.hereServer as? any ProjectSettingsHost else { return }
    probe?.cancel()
    probe = Task { [weak self] in
      let found = await Self.ask(server)
      guard !Task.isCancelled, let self else { return }
      let remote = workspace.owner?.runsInTheAppSandbox == true ? found.subtracting([.skills, .tasks]) : found
      guard !remote.isSubset(of: offers) else { return }
      offers.formUnion(remote)
      page?.refresh()
    }
  }

  static func local(_ workspace: Workspace, _ edition: TourEdition) -> Set<TourCard.Offer> {
    let here = workspace.here
    var offers = Set<TourCard.Offer>()
    let ownServer = workspace.owner?.runsInTheAppSandbox == true
    if !ownServer, here.permissions.isSuperset(of: ["orchestration:operate", "source-control:write"]) { offers.insert(.race) }
    if here.permissions.contains("preview:operate"), edition == .direct || here.workspaceCapabilities?.serverBrowser == true {
      offers.insert(.browser)
    }
    if workspace.canReadWorkspaceFiles { offers.insert(.memory) }
    if workspace.server is any PhonePairingHost { offers.insert(.phone) }
    #if !FOX_STORE
      if workspace.owner?.root.localSetup != nil { offers.insert(.superAgent) }
    #endif
    return offers
  }

  private nonisolated static func ask(_ server: any ProjectSettingsHost) async -> Set<TourCard.Offer> {
    var found = Set<TourCard.Offer>()
    for (offer, method) in [(TourCard.Offer.skills, "savedSkills.list"), (.tasks, "scheduledTasks.subscribe"),
      (.learning, "skillLearning.view"), (.decisions, "decisionEngine.status")] {
      if (try? await server.projectSettingsRequest(method, [:])) != nil { found.insert(offer) }
    }
    return found
  }
}

// MARK: Ways in and out

extension Tour {
  /// From the menu, the search and About. A card that was open when Fox quit opens at its step.
  func openFromMenu() {
    if page == nil, guide == nil, let open = progress.open, let card = cards.first(where: { $0.id == open.card }) {
      return self.open(card, at: open.step)
    }
    openList()
  }

  /// The setup takes the window. The walkthrough leaves without a word.
  func makeRoom() {
    guide?.stop()
    guide = nil
    page = nil
  }

  var settingsClosed: Bool { app?.workspace.live == true && app?.preferences?.isVisible != true }

  var needsAgent: Bool {
    app?.workspace.here.providers.contains { $0.enabled != false && $0.acceptsMessages && $0.status == "ready" } != true
  }

  func connectAgent() {
    finish()
    app?.openSettings(.agents)
  }

  func startWork(_ run: (Conversation) -> Void) {
    finish()
    guard let workspace = app?.workspace else { return }
    if workspace.focused?.draft.newChat == nil { workspace.newChat() }
    workspace.layoutSubtreeIfNeeded()
    workspace.focused.map(run)
  }
}
