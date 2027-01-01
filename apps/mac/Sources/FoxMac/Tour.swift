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
  case example, split, tabs, model, permission, race, memory, plans, plan, planTry, planOn, pulls, usage, search, end
  case setting(Settings.Page, String)

  var isInSamplePlan: Bool { [.plan, .planTry, .planOn].contains(self) }
  var isInPlans: Bool { self == .plans || isInSamplePlan }
  var isInSettings: Bool { if case .setting = self { true } else { false } }
}

struct TourStep: Equatable {
  let text: String
  let place: TourPlace
  /// The buttons and menu items that the text names. Their own words stand in the place of %1$@ and %2$@.
  var names: [String]
  /// A button of the step itself.
  var button: String?

  init(_ text: String, _ place: TourPlace, names: [String] = [], button: String? = nil) {
    self.button = button
    self.text = text
    self.place = place
    self.names = names
  }

  @MainActor var words: String { said(text, names.map { NativeStrings.text($0) }) }
}

struct TourCard: Identifiable {
  enum Group: String, CaseIterable {
    case work = "Work with agents"
    case know = "What agents know and do by themselves"
    case computer = "Your computer"
    case look = "Look and follow"
  }

  /// What this person has now: an agent, something to open beside a chat, or a feature that only some computers have.
  enum Offer: String, CaseIterable {
    case chat, agent, beside, terminal, race, skills, tasks, learning, decisions, browser, memory, phone, superAgent, commander
  }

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
  static let level = 2

  weak var app: Application?
  let progress: TourProgress
  let edition: TourEdition
  private(set) var offers: Set<TourCard.Offer> = []
  fileprivate(set) var page: TourPage?
  fileprivate(set) var guide: TourGuide?
  private var probe: Task<Void, Never>?
  private var awaited: (card: String, step: Int)?
  private var ownChat: (id: String, before: String?)?
  private var ownMemory = false
  /// The plan of the sample, once the computer has made it.
  var plan: String?
  var asking: Task<Void, Never>?
  /// The computers that have the sample. The empty name is this one.
  var samples = Set<String>()
  var hasSample: Bool { !samples.isEmpty }
  /// The card that opens when its sample is there.
  var preparing: String?
  private var ownPage: (kind: PageKind, before: PageKind?)?
  private var ownUsage = false
  /// What happened to the sample, for the page with all cards.
  var note: String?
  lazy var settings: (Settings.Page, String) -> Settings? = { [weak self] page, row in
    self?.app?.openSettings(page, target: row)
    return (self?.app?.preferences as? SettingsWindow)?.settings
  }

  /// Brings the main window forward when the person asks from another window.
  lazy var front: () -> Void = { [weak self] in
    if let app = self?.app, app.workspace.live { app.main.makeKeyAndOrderFront(nil) }
  }

  init(_ app: Application, _ defaults: UserDefaults = .standard, edition: TourEdition = .current) {
    self.app = app
    self.edition = edition
    progress = TourProgress(defaults)
    _ = progress.level
  }

  /// A card is here only while its place exists. Each step names what its button offers now.
  var cards: [TourCard] {
    let tabs = workspace?.usesWorkspaceTabs != false
    return Self.cards(edition, offers: offers).map { card in
      var card = card
      if card.id == "commander", workspace.flatMap(Self.planPlace)?.sample != true { card.steps = [Self.plans] }
      if !tabs { card.steps.removeAll { $0.place == .tabs } }
      return card
    }
  }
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
    guard app?.firstRun == nil else { return }
    front()
    stopWaiting()
    progress.walk = .ask
    show(.ask)
  }

  /// Fox was closed or started again in the middle. The walkthrough goes on where the person was.
  func resume() {
    guard app?.firstRun == nil, page == nil, guide == nil else { return }
    switch progress.walk {
    case .ask: show(.ask)
    case .changes: show(.changes)
    case .find: showFind()
    case .last: show(.last)
    case .fresh, .skipped, .done: if progress.open != nil { reopen() }
    }
  }

  private static let list = "list"

  private func reopen() {
    guard let open = progress.open, open.card != Self.list else { return openList() }
    awaited = open
    findOffers()
  }

  /// A card of a feature that the computer confirms later opens when the answer is here.
  private func openAwaited(last: Bool) {
    guard let open = awaited else { return }
    // A computer can confirm more steps later, so a step that is not here yet waits too.
    if let card = cards.first(where: { $0.id == open.card }), last || open.step < card.steps.count {
      awaited = nil
      self.open(card, at: open.step)
    } else if last {
      openList()
    }
  }

  /// A sample that is still being made opens nothing when the person goes on without it.
  private func stopWaiting() {
    asking?.cancel()
    asking = nil
    preparing = nil
    note = nil
  }

  func openList() {
    awaited = nil
    stopWaiting()
    progress.open = (Self.list, 0)
    show(.list)
    tidy()
    tidyPages()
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
    awaited = nil
    stopWaiting()
    removeGuide()
    progress.open = nil
    showWorkspace()
    tidy()
    tidyPages()
  }

  /// Takes back the page or the sheet that a card opened over the work of the person.
  private func tidyPages() {
    guard let workspace else { return }
    if ownUsage { workspace.usageSheet?.close() }
    ownUsage = false
    guard let (kind, before) = ownPage else { return }
    ownPage = nil
    guard workspace.pageKind == kind else { return }
    if let before { workspace.openPage(before) } else { workspace.closePage() }
  }
  private func openPage(_ kind: PageKind, _ open: () -> Void) {
    guard let workspace else { return }
    if workspace.pageKind != kind { ownPage = (kind, ownPage == nil ? workspace.pageKind : ownPage?.before) }
    open()
  }

  /// Takes back what a step opened, unless the person uses it.
  private func tidy() {
    guard let workspace else { return }
    if ownMemory {
      ownMemory = false
      if workspace.foxPanelOpen {
        if workspace.usesWorkspaceTabs { workspace.toggleWorkspaceSplit(.ready) } else { workspace.overlayInspector?.dismiss() }
      }
    }
    guard let (id, before) = ownChat else { return }
    ownChat = nil
    guard let draft = workspace.drafts[id], draft.newChat != nil, draft.text.isEmpty, draft.files.isEmpty,
      !draft.sending, !draft.pendingLaunch else { return }
    if let tab = workspace.tabs.containing(.chat(id)), workspace.tabs.layouts[tab] == .pane(.chat(id)) {
      workspace.close(tab)
      workspace.tabs.forgetClosedTab(tab)
    }
    if let before { workspace.open(before) }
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
      guide.step.place == .end ? finish() : guide.card == nil ? skip() : openList()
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
      showFind()
    default:
      progress.walk = .last
      show(.last)
    }
  }

  private func showFind() { guide(card: nil, step: Self.find, count: NativeStrings.format("%1$@ of %2$@", "3", "3")) }

  /// One step back, in the walk or in a card.
  func back() {
    switch progress.walk {
    case .changes:
      progress.walk = .ask
      show(.ask)
    case .find:
      progress.walk = .changes
      show(.changes)
    default:
      guard let open = progress.open, open.step > 0, let card = cards.first(where: { $0.id == open.card }) else { return }
      self.open(card, at: open.step - 1)
    }
  }

  /// The person chose something in the search. It stays, and the walk says its last words beside it.
  func found() {
    progress.walk = .last
    guide(card: nil, step: Self.end, count: "")
  }

  func seeTheRest() {
    progress.walk = .done
    openList()
  }

  func open(_ card: TourCard, at index: Int = 0) {
    stopWaiting()
    let index = min(max(0, index), card.steps.count - 1)
    progress.open = (card.id, index)
    let step = card.steps[index]
    if step.place == .example {
      show(.card(card, index))
      return
    }
    if step.place.isInSamplePlan, plan == nil || planIsGone { return makePlan(for: card, at: index) }
    place(card, at: index)
  }

  func place(_ card: TourCard, at index: Int) {
    let step = card.steps[index]
    let count = card.steps.count > 1
      ? NativeStrings.format("%1$@ of %2$@", String(index + 1), String(card.steps.count)) : ""
    guide(card: card, step: step, count: count, index: index)
  }

  /// "Files" needs a chat that has begun, so a new chat names what its menu has.
  private func named(_ step: TourStep) -> TourStep {
    guard step.place == .split, let workspace else { return step }
    let open = workspace.workspaceSplitSurfaces.map(\.title)
    guard let first = open.first, !step.names.dropFirst().allSatisfy(open.contains) else { return step }
    var step = step
    step.names[1] = first
    return step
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

  private func guide(card: TourCard?, step: TourStep, count: String, index: Int = 0) {
    guard let app else { return }
    removeGuide()
    showWorkspace()
    if step.place != .end { tidy() }
    let host: NSView
    if case .setting(let page, let row) = step.place {
      guard let found = settings(page, row) else { return }
      host = found
    } else {
      if step.place != .end {
        app.preferences?.close()
        prepare(step.place)
      }
      host = app.workspace
    }
    let view = TourGuide(self, style: app.workspace.s, card: card, step: named(step), count: count, index: index)
    guide = view
    view.attach(to: host)
  }

  func showPlaceAgain() {
    guard let guide else { return }
    guide.card.map { open($0, at: progress.open?.step ?? 0) }
  }

  private func prepare(_ place: TourPlace) {
    guard let workspace else { return }
    if place == .pulls { return openPage(.pulls) { workspace.openPage(.pulls) } }
    if place == .usage {
      ownUsage = ownUsage || workspace.usageSheet == nil
      return workspace.openUsage()
    }
    if place == .plans { return openPage(.commander) { workspace.openPage(.commander) } }
    if let plan, place.isInSamplePlan { return openPage(.commander) { workspace.openPlan(plan) } }
    if workspace.page != nil { workspace.closePage() }
    workspace.usageSheet?.close()
    guard place != .search else { return }
    let chat = workspace.focused
    let lacks = place == .race || place == .permission && chat?.permission.isHidden == true
    if chat == nil || lacks && chat?.draft.newChat == nil {
      let project = workspace.chromeProject ?? workspace.shell.projects.first { !workspace.isScratch($0) }
      let before = chat?.id
      workspace.newChat(project?.id)
      if let id = workspace.focused?.id { ownChat = (id, before) }
    }
    if place == .memory, !workspace.foxPanelOpen {
      ownMemory = true
      workspace.openWorkspaceSurface(.ready)
    }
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
    case .memory: workspace.foxPanelOpen ? workspace.inspector : nil
    case .search: workspace.sidebarQuery
    case .end: chat?.composer
    case .pulls: workspace.page
    case .usage: workspace.usageSheet?.card
    case .plans, .plan, .planTry, .planOn: planTarget(place)
    default: nil
    }
    if place == .split { view?.alphaValue = 1 }
    guard let view, view.window != nil || !workspace.live, view.superview != nil, !view.isHiddenOrHasHiddenAncestor,
      view.bounds.width > 1, view.bounds.height > 1 else { return nil }
    return view
  }

  /// The part of a control or a page that the ring goes around.
  func part(of view: NSView, for place: TourPlace) -> NSRect {
    let shown = view.shownPart
    switch place {
    case .search: return shown.insetBy(dx: -4, dy: -3)
    case .pulls, .plans: return NSRect(x: shown.minX + 8, y: shown.minY + 52, width: shown.width - 16, height: min(230, shown.height * 0.4))
    case .usage: return NSRect(x: shown.minX + 8, y: shown.minY + 48, width: shown.width - 16, height: min(230, shown.height * 0.4))
    case .memory, .plan where shown.width > (workspace?.bounds.width ?? 0) * 0.6:
      return NSRect(x: shown.minX, y: shown.minY, width: shown.width, height: min(230, shown.height * 0.4))
    default: return shown
    }
  }

  /// A step whose place is not on the screen marks where the way to it begins, and says so.
  func nearest(_ place: TourPlace) -> (view: NSView, words: String)? {
    guard let workspace else { return nil }
    func visible(_ view: NSView) -> Bool {
      view.superview != nil && !view.isHiddenOrHasHiddenAncestor && view.shownPart.width > 1 && view.shownPart.height > 1
    }
    if place.isInSamplePlan { return planFoot.map { ($0, NativeStrings.text(Self.noButton)) } }
    if place == .tabs, visible(workspace.compactTabs) {
      return (workspace.compactTabs, NativeStrings.text("Your tabs are in the marked menu. A wider window shows them side by side."))
    }
    if place == .search || !visible(workspace.newChatAction) {
      guard visible(workspace.toggle) else { return nil }
      return (workspace.toggle, NativeStrings.text("The side list is closed. Press the marked button to open it."))
    }
    return (workspace.newChatAction, said("First press “%1$@”. This step is in a chat.", NativeStrings.text("New chat")))
  }

  // MARK: What this computer has

  func findOffers() {
    guard let workspace else { return }
    offers = Self.local(workspace, edition)
    page?.refresh()
    guard let server = workspace.hereServer as? any ProjectSettingsHost else { return openAwaited(last: true) }
    openAwaited(last: false)
    probe?.cancel()
    probe = Task { [weak self] in
      await self?.askForSample()
      let found = await Self.ask(server)
      guard !Task.isCancelled, let self else { return }
      let remote = workspace.owner?.runsInTheAppSandbox == true ? found.subtracting([.skills, .tasks]) : found
      if !remote.isSubset(of: offers) {
        offers.formUnion(remote)
        page?.refresh()
      }
      openAwaited(last: true)
    }
  }

  static func local(_ workspace: Workspace, _ edition: TourEdition) -> Set<TourCard.Offer> {
    let here = workspace.here
    var offers = Set<TourCard.Offer>()
    let ownServer = workspace.owner?.runsInTheAppSandbox == true
    let started = workspace.contextChat != nil
    // A new chat shows its controls once it has a project.
    if started || workspace.shell.projects.contains(where: { !workspace.isScratch($0) }) { offers.insert(.chat) }
    if offers.contains(.chat), !(workspace.focused?.catalog ?? here.providers).isEmpty { offers.insert(.agent) }
    if !ownServer, offers.contains(.agent), here.permissions.isSuperset(of: ["orchestration:operate", "source-control:write"]) {
      offers.insert(.race)
    }
    // The same rules as the menu beside the chat, for a person who has no chat yet.
    let beside = workspace.usesWorkspaceTabs
    if beside, workspace.allowsWorkspaceOperation("terminal:operate") { offers.formUnion([.terminal, .beside]) }
    if beside, workspace.allowsWorkspaceOperation("preview:operate"),
      here.destination?.local != false || here.workspaceCapabilities?.serverBrowser == true { offers.formUnion([.browser, .beside]) }
    if workspace.canReadWorkspaceFiles {
      if beside, started { offers.insert(.beside) }
      if offers.contains(.chat) { offers.insert(.memory) }
    }
    if planPlace(workspace) != nil { offers.insert(.commander) }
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
    guard app?.firstRun == nil else { return }
    front()
    if page == nil, guide == nil, progress.open != nil { reopen() } else { openList() }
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
