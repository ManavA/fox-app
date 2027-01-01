import AppKit
import FoxKit
#if !FOX_STORE
  import SwiftUI
#endif

@MainActor final class FirstRunProgress {
  enum Step: String, CaseIterable {
    case welcome, look, agents, permissions, work, phone, done

    var title: String {
      switch self {
      case .welcome: "Welcome to Fox"
      case .look: "Make it yours"
      case .agents: "Connect your agents"
      case .permissions: "Let Fox use your Mac"
      case .work: "Bring your work"
      case .phone: "On your phone"
      case .done: "All set"
      }
    }
  }

  private let defaults: UserDefaults
  private let key = "nativeFirstRun"
  private let legacyComplete: Bool

  init(_ defaults: UserDefaults, upgraded: Bool = false) {
    self.defaults = defaults
    legacyComplete = upgraded
  }

  var isComplete: Bool { legacyComplete || defaults.string(forKey: key) == "complete" }
  var hasRecord: Bool { defaults.object(forKey: key) != nil }
  /// The person closed the setup before its end.
  var isPaused: Bool { !isComplete && hasRecord && defaults.bool(forKey: key + ".paused") }

  var step: Step {
    defaults.string(forKey: key).flatMap(Step.init(rawValue:)) ?? .welcome
  }

  func move(to step: Step) {
    defaults.removeObject(forKey: key + ".paused")
    defaults.set(step.rawValue, forKey: key)
  }

  func pause(at step: Step) {
    move(to: step)
    defaults.set(true, forKey: key + ".paused")
  }

  func shouldOpen(for shell: ShellState) -> Bool {
    !isComplete && !isPaused && (hasRecord || (shell.projects.isEmpty && shell.chats.isEmpty))
  }
  var project: String? {
    get { defaults.string(forKey: key + ".project") }
    set { defaults.set(newValue, forKey: key + ".project") }
  }
  var permission: String? {
    get { defaults.string(forKey: key + ".permission") }
    set { defaults.set(newValue, forKey: key + ".permission") }
  }
  func finish() {
    permission = nil
    defaults.removeObject(forKey: key + ".paused")
    defaults.set("complete", forKey: key)
  }
}

/// Every measure of the first start.
enum FirstRunMeasures {
  static let width: CGFloat = 520, lookWidth: CGFloat = 600, sideRoom: CGFloat = 48
  static let fox: CGFloat = 176
  static let title: CGFloat = 25, largeTitle: CGFloat = 34, line: CGFloat = 15
  static let underPicture: CGFloat = 13, underFox: CGFloat = 16, underTitle: CGFloat = 10
  static let aboveCard: CGFloat = 20, aboveButtons: CGFloat = 24, underButtons: CGFloat = 10
  static let agentRow: CGFloat = 44, keyRow: CGFloat = 40, permissionRow: CGFloat = 52, foot: CGFloat = 44
  static let edge: CGFloat = 20, appTile: CGFloat = 104, terminal: CGFloat = 340, dot: CGFloat = 6, dotGap: CGFloat = 8, dotRoom: CGFloat = 42
  static let travel: CGFloat = 24
}

@MainActor final class FirstRunPage: Surface {
  private typealias M = FirstRunMeasures
  typealias Step = FirstRunProgress.Step
  weak var app: Application?
  let progress: FirstRunProgress
  private(set) var step: Step
  let steps: [Step]
  private var style: Style
  private let scroll = OverlayScroll()
  private let document = Surface()
  private var group: NSStackView?
  private weak var topPicture: NSView?
  private weak var phonePicture: FirstRunDevices?
  private var groupWidth: NSLayoutConstraint?
  private weak var heading: NSTextField?
  private weak var sentence: NSTextField?
  private var closeButton: ActionButton?
  private let dots = Surface()
  private var task: Task<Void, Never>?
  private var importedProject: String?
  private var readyAgentCount: Int?
  private var showsAllThemes = false
  private var themeOffset: CGFloat?
  var chosenProject: String? { importedProject ?? progress.project }
  private var importCandidates: [AgentImportCandidate]?
  private var workOpen = false
  private var workOffset: CGFloat = 0
  private var importFailed = false
  private var workSearch: Task<Void, Never>?
  /// Replaces the search of the server in a test.
  var searchWork: (() async throws -> AgentImportScan?)?
  private var list: FirstRunScroll? {
    didSet { list?.changed = { [weak self] in self?.needsLayout = true } }
  }
  private var terminalHeight: NSLayoutConstraint?
  private var importSelection = Set<String>()
  private var choseImportProjects = false
  private var importBusy = false
  private var importNote = ""
  private let preview: Bool
  #if !FOX_STORE
    private(set) var phones: [PhoneDevices.Device] = []
    private var phoneWatch: Task<Void, Never>?
    private lazy var nativeAgentSetup: EngineSetup? = {
      guard let app else { return nil }
      if let setup = app.localSetup { return setup }
      guard let server = app.workspace.server as? RemoteServer else { return nil }
      return EngineSetup(app, server: server, local: false)
    }()
    var permissionHelper: (any FirstRunPermissionHelping)?
    private var permissionRefresh: Task<Void, Never>?
    private var previewAgents: AgentSetupModel?
    private var agentCard: SoftCard?
    private var permissionState = [String: String]()
    private var permissionsRead = false
    private var controlOn = false
    private var permissionWaiting: String?
    var superAgentFlow: SuperAgentFlow?
    private var superAgentPreview = SuperAgentState(available: true, here: true)
    private var cameBack = false
    private var controlAvailable = false
    private var controlBusy = false
    private var controlProblem: String?
    private var controlStatusProblem: String?
    private var controlHint: String? {
      if let controlProblem { return controlProblem }
      guard permissionsRead, !controlAvailable else { return nil }
      if let controlStatusProblem { return controlStatusProblem }
      return text("Quit Fox, choose Stop everything, then open it again.")
    }
    private var controlYes: ControlYes?
    /// Computer control on the server. A test replaces it.
    struct MacControl {
      var hasChannel: () -> Bool
      var status: () async throws -> RemoteServer.MacControlStatus
      var turn: (Bool) async throws -> Bool
      var test: () async throws -> String?
    }
    lazy var macControl: MacControl? = (app?.workspace.server as? RemoteServer).map { server in
      MacControl(hasChannel: { [weak self] in self?.app?.localSetup?.hasComputerChannel == true },
        status: { try await server.macControlStatus() },
        turn: { on in
          if on { return try await server.turnOnMacComputerControl() }
          try await server.turnOffMacComputerControl()
          return false
        }, test: { try await server.testMacComputerControl() })
    }
    private var permissionCard: FirstRunPermissionCard?
    /// The terminal look that the Ghostty look replaced. Undo brings it back.
    private var undoLook: (() -> Void)?
    lazy var ghostty = preview ? nil : GhosttyLook.local()
    private var permissionTest: Task<Void, Never>?
    private var testResult: String?
    private var testFailed = false
    private var trouble = PermissionTrouble()
    private var trial = FirstRunPermissionCard.Trial.none
    /// Nil in a preview, so that no test shows a notification or a window.
    var sendNotification: (() async -> Bool)?
    var revealFox: () -> Void = {}
    var openPage: (URL) -> Void = { Outside.open($0) }
    var appMove: AppMove?
    var restartMoved: ((AppMove.Ready, @escaping (Bool) -> Void) -> Void)?
    private weak var moveCard: AppMoveCard?
    private var moving = false
    private var importFailures = [(title: String, reason: String)]()
    private var importTruncated = false
    /// Replaces the import of one project in a test.
    var bringProject: ((AgentImportCandidate) async throws -> (imported: Int, skipped: Int))?
    private var permissionSystem = ProcessInfo.processInfo.operatingSystemVersion

    private var permissionRows: [EnginePermissions.Row] {
      let rows = EnginePermissions.rows(system: permissionSystem)
      return (FirstRunPermissionCard.order + FirstRunPermissionCard.extra).compactMap { id in rows.first { $0.id == id } }
    }
    private var missingPermissions: [EnginePermissions.Row] {
      permissionRows.filter { FirstRunPermissionCard.order.contains($0.id) && permissionState[$0.id] != "Granted" }
    }

    func showPermissionPreview(system: OperatingSystemVersion? = nil, granted: Set<String> = [],
      control: Bool? = nil, result: String? = nil, waiting: String? = nil, superAgent: SuperAgentState? = nil,
      notes: [String: String] = [:], trouble: PermissionTrouble = PermissionTrouble()
    ) {
      guard preview else { return }
      if let system { permissionSystem = system }
      permissionState = Dictionary(uniqueKeysWithValues: granted.map { ($0, "Granted") }).merging(notes) { $1 }
      permissionsRead = true
      permissionWaiting = waiting
      self.trouble = trouble
      controlOn = control ?? granted.contains("accessibility")
      controlAvailable = true
      testResult = result
      if let superAgent { superAgentPreview = superAgent }
      if permissionCard?.rows.map(\.name) == permissionRows.map(\.name) { refreshPermissions() } else { render() }
    }
  #endif
  #if FOX_STORE_ENGINE
    private var storeAgentSetup: StoreSignIn?
  #endif


  init(_ app: Application, progress: FirstRunProgress, step: Step? = nil, preview: Bool = false) {
    self.app = app
    self.progress = progress
    self.preview = preview
    #if !FOX_STORE
      let hasPermissions = app.localSetup != nil || preview
      permissionHelper = preview ? nil : app.localSetup?.permissions
      superAgentFlow = preview ? nil : app.localSetup?.superAgent
      if !preview, app.localSetup != nil {
        appMove = AppMove.live
        restartMoved = app.restartMoved
        sendNotification = { [weak app] in await app?.attention.postTest() == true }
        revealFox = { Outside.showInFinder([Bundle.main.bundleURL]) }
      }
    #endif
    #if FOX_STORE
      #if FOX_STORE_ENGINE
        steps = app.destination?.local == true ? [.look, .agents, .done] : [.look, .done]
      #else
        steps = [.look, .done]
      #endif
    #else
      let hasPhone = app.destination?.local == true || preview
      steps = Step.allCases.filter { ($0 != .permissions || hasPermissions) && ($0 != .phone || hasPhone) }
    #endif
    let target = step ?? progress.step
    self.step = steps.contains(target) ? target : steps[0]
    style = app.workspace.s
    super.init(frame: .zero)
    appearance = app.workspace.appearance
    paint(style.canvas)
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    scroll.automaticallyAdjustsContentInsets = false
    scroll.documentView = document
    document.wantsLayer = true
    document.translatesAutoresizingMaskIntoConstraints = false
    let clip = scroll.contentView
    let fits = document.heightAnchor.constraint(equalTo: clip.heightAnchor)
    fits.priority = .defaultLow
    NSLayoutConstraint.activate([
      document.topAnchor.constraint(equalTo: clip.topAnchor),
      document.leadingAnchor.constraint(equalTo: clip.leadingAnchor),
      document.widthAnchor.constraint(equalTo: clip.widthAnchor),
      document.heightAnchor.constraint(greaterThanOrEqualTo: clip.heightAnchor),
      fits,
    ])
    addSubview(scroll)
    addSubview(dots)
    #if !FOX_STORE
      if let helper = permissionHelper as? EnginePermissions {
        helper.onChange = { [weak self] in self?.checkPermissions() }
        helper.onFocus = { [weak self] id in
          guard let self, self.step == .permissions else { return }
          self.progress.permission = id
          self.wait(for: id)
        }
        helper.onEnd = { [weak self] in self?.permissionWaitEnded() }
      }
      superAgentFlow?.observe(self) { page in
        if page.step == .permissions { page.showPermissions(popping: false) }
      }
    #endif
    render()
  }

  required init?(coder: NSCoder) { fatalError() }

  func move(to target: Step) {
    guard steps.contains(target), !importBusy else { return }
    let direction: CGFloat = (steps.firstIndex(of: target) ?? 0) < (steps.firstIndex(of: step) ?? 0) ? -1 : 1
    leave(for: target)
    step = target
    progress.move(to: target)
    render(turning: direction)
    if window?.isKeyWindow == true, let heading, window?.makeFirstResponder(heading) == true {
      NSAccessibility.post(element: heading, notification: .focusedUIElementChanged)
    }
  }

  private func leave(for target: Step?) {
    guard target != step else { return }
    #if !FOX_STORE
      if step == .agents { nativeAgentSetup?.leaveFirstRunAgents() }
      phoneWatch?.cancel()
      phoneWatch = nil
      if step == .permissions {
        permissionTest?.cancel()
        permissionTest = nil
        permissionRefresh?.cancel()
        superAgentFlow?.cancel()
        permissionHelper?.leave()
        (cameBack, permissionWaiting) = (false, nil)
        controlYes = nil
      }
    #endif
  }

  private func finish() {
    leave(for: nil)
    progress.finish()
    app?.closeFirstRun(project: chosenProject)
  }

  private func close() {
    guard !importBusy else { return }
    leave(for: nil)
    if progress.isComplete { progress.finish() } else { progress.pause(at: step) }
    app?.closeFirstRun(project: chosenProject)
  }

  private func text(_ source: String) -> String { NativeStrings.text(source) }

  private func button(
    _ title: String, _ kind: SoftButton.Kind = .second, arrow: Bool = false,
    height: CGFloat = SoftButton.height, _ action: @escaping () -> Void
  ) -> SoftButton {
    SoftButton(text(title), kind, style: style, arrow: arrow, height: height, action: action)
  }

  private var stepDescription: String {
    switch step {
    case .welcome: return text("Pick a look, connect your agents and bring your work.\nIt takes about a minute.")
    case .look: return text("Choose light or dark, a style and a theme.")
    case .agents:
      return switch readyAgentCount ?? 0 {
      case 0: text("One agent is enough to start a chat.")
      case 1: text("1 agent is ready.")
      case let count: text("%d agents are ready.").replacingOccurrences(of: "%d", with: "\(count)")
      }
    case .permissions:
      let use = text("Agents can then use your apps. A Stop button stays on the screen.")
      #if !FOX_STORE
        if EnginePermissions.listNeedsPlus(permissionSystem) {
          return use + "\n" + text("In System Settings: press +, then choose Fox.")
        }
      #endif
      return use
    case .work: return text("Continue the projects and chats you started in other apps.")
    case .phone: return text("Follow your agents and answer them from your phone or tablet.")
    case .done:
      let keys = text(app?.offersTerminals == false ? "Two keys worth knowing." : "Three keys worth knowing.")
      #if !FOX_STORE
        if controlOn, missingPermissions.isEmpty {
          return text("Agents can use this Mac in chats with Full access.") + "\n" + keys
        }
      #endif
      return keys
    }
  }

  private var picture: SoftPicture {
    switch step {
    case .welcome: .fox(M.fox, style: style)
    case .look: .tiles(("macwindow", .graphite), ("paintpalette.fill", .pink), style: style)
    case .agents: .tile("sparkles", .purple, style: style)
    case .permissions: .tile("hand.raised.fill", .blue, style: style)
    case .work: .tile("tray.and.arrow.down.fill", .orange, style: style)
    case .phone: .tile("iphone", .teal, style: style)
    case .done: .app(M.appTile, style: style)
    }
  }

  private var pageWidth: CGFloat { step == .look ? M.lookWidth : M.width }

  func render() { render(turning: 0) }

  private func render(turning direction: CGFloat) {
    if step == .work, direction == 0 { workOffset = list?.offset ?? workOffset }
    list = nil
    terminalHeight = nil
    #if !FOX_STORE
      permissionCard = nil
      agentCard = nil
    #endif
    let focused = direction == 0 ? (window?.firstResponder as? NSView)?.accessibilityLabel() : nil
    let page = NSStackView()
    page.orientation = .vertical
    page.alignment = .centerX
    page.spacing = 0
    page.wantsLayer = true
    page.translatesAutoresizingMaskIntoConstraints = false
    let large = step == .welcome

    let picture = picture
    page.addArrangedSubview(picture)
    topPicture = picture
    page.setCustomSpacing(large ? M.underFox : M.underPicture, after: picture)
    let heading = FirstRunHeading(text(step.title), font: style.soft(large ? M.largeTitle : M.title, .bold), color: style.text)
    page.addArrangedSubview(heading)
    page.setCustomSpacing(M.underTitle, after: heading)
    let sentence = style.softLabel(stepDescription, M.line, muted: true, wraps: true)
    sentence.alignment = .center
    page.addArrangedSubview(sentence)
    sentence.widthAnchor.constraint(lessThanOrEqualTo: page.widthAnchor, constant: large ? -80 : 0).isActive = true
    self.heading = heading
    self.sentence = sentence

    let card = pageCard()
    if let card {
      page.setCustomSpacing(M.aboveCard, after: sentence)
      page.addArrangedSubview(card)
      card.widthAnchor.constraint(equalTo: page.widthAnchor).isActive = true
    }
    page.setCustomSpacing(M.aboveButtons, after: card ?? sentence)
    let link = quietButton()
    let beside = step == .welcome ? nil : link
    let actions = NSStackView(views: mainButtons() + [beside].compactMap { $0 })
    actions.setHuggingPriority(.required, for: .horizontal)
    actions.spacing = 10
    page.addArrangedSubview(actions)
    if let link, beside == nil {
      page.setCustomSpacing(M.underButtons, after: actions)
      page.addArrangedSubview(link)
    }

    let old = group
    group = page
    document.addSubview(page)
    let width = page.widthAnchor.constraint(equalToConstant: pageWidth)
    groupWidth = width
    let middle = page.centerYAnchor.constraint(equalTo: document.centerYAnchor)
    middle.priority = .defaultHigh
    NSLayoutConstraint.activate([
      width, middle,
      page.centerXAnchor.constraint(equalTo: document.centerXAnchor),
      page.topAnchor.constraint(greaterThanOrEqualTo: document.topAnchor, constant: M.edge),
      page.bottomAnchor.constraint(lessThanOrEqualTo: document.bottomAnchor, constant: -M.edge),
    ])

    #if FOX_STORE
      let ahead = 2
    #else
      let ahead = 0
    #endif
    let here = ahead + (steps.firstIndex(of: step) ?? 0), pages = ahead + steps.count
    dots.subviews.forEach { $0.removeFromSuperview() }
    for index in 0..<pages {
      let dot = Surface()
      dot.paint(style.text.withAlphaComponent(index == here ? 0.8 : 0.2), style.corner(M.dot / 2))
      dots.put(dot, CGFloat(index) * (M.dot + M.dotGap), 0, M.dot, M.dot)
    }
    dots.setAccessibilityElement(true)
    dots.setAccessibilityRole(.staticText)
    dots.setAccessibilityLabel("\(here + 1) / \(pages)")

    closeButton?.removeFromSuperview()
    let close = FirstRunCloseButton(text("Close setup"), style: style) { [weak self] in self?.close() }
    close.isEnabled = !importBusy
    close.isHidden = large && !progress.hasRecord
    closeButton = close
    addSubview(close)
    needsLayout = true
    fitWidth()
    if direction != 0 { scroll.contentView.scroll(to: .zero) }
    if let old {
      layoutSubtreeIfNeeded()
      FirstRunMotion.turn(from: old, to: page, by: direction * M.travel)
    }
    if let focused, !focused.isEmpty, let view = descendant(of: page, labelled: focused) {
      window?.makeFirstResponder(view)
    }
    window?.recalculateKeyViewLoop()
    #if !FOX_STORE
      if step == .permissions { checkPermissions() }
      watchPhones()
      if steps.contains(.work) { findWork() }
    #endif
  }

  private func pageCard() -> NSView? {
    switch step {
    case .welcome: nil
    case .look: look()
    case .agents: agents()
    case .permissions:
      #if FOX_STORE
        nil
      #else
        permissions()
      #endif
    case .work:
      #if FOX_STORE
        nil
      #else
        work()
      #endif
    case .phone:
      #if FOX_STORE
        nil
      #else
        phone()
      #endif
    case .done: keys()
    }
  }

  private func mainButtons() -> [NSView] {
    let index = steps.firstIndex(of: step) ?? 0
    var views = [NSView]()
    if index > 0 {
      let back = SoftBackButton(style, label: text("Back")) { [weak self] in
        guard let self else { return }
        move(to: steps[index - 1])
      }
      back.isEnabled = !importBusy
      views.append(back)
    }
    let next: SoftButton
    if step == .work, let title = importActionTitle {
      next = button(title, .primary) { [weak self] in self?.importWork() }
    } else if step == .done {
      next = button("Start using Fox", .primary) { [weak self] in self?.finish() }
    } else {
      next = button("Continue", waitsForPhone ? .second : .primary, arrow: true,
        height: step == .welcome ? SoftButton.large : SoftButton.height) { [weak self] in self?.goOn() }
    }
    next.isEnabled = !importBusy
    views.append(next)
    return views
  }

  private var importActionTitle: String? {
    if importBusy { return "Importing…" }
    let chosen = selectedImportProjects
    guard !chosen.isEmpty else { return nil }
    let new = chosen.filter { importProjectID($0) == nil }.count
    if new == 0 { return "Import chats" }
    return text(new == 1 ? "Import 1 project" : "Import %d projects").replacingOccurrences(of: "%d", with: String(new))
  }

  private var selectedImportProjects: [AgentImportCandidate] {
    (importCandidates ?? []).filter { !$0.alreadyImported && importSelection.contains($0.path) }
  }

  private func importProjectID(_ candidate: AgentImportCandidate) -> String? {
    candidate.projectId ?? app?.workspace.ownShell.projects.first { $0.path == candidate.path }?.id
  }

  private var waitsForPhone: Bool {
    #if FOX_STORE
      false
    #else
      step == .phone && phones.isEmpty
    #endif
  }

  private func goOn() {
    guard let index = steps.firstIndex(of: step), steps.indices.contains(index + 1) else { return finish() }
    move(to: steps[index + 1])
  }

  private func quietButton() -> NSView? {
    switch step {
    case .welcome, .look: return button("Skip for now", .plain) { [weak self] in self?.finish() }
    case .permissions:
      #if FOX_STORE
        return nil
      #else
        let later = button("Not now", .plain) { [weak self] in self?.goOn() }
        later.isHidden = permissionsRead && controlOn && missingPermissions.isEmpty
        return later
      #endif
    case .work where !selectedImportProjects.isEmpty && !importBusy:
      return button("Not now", .plain) { [weak self] in self?.goOn() }
    default: return nil
    }
  }

  private func look() -> NSView? {
    guard let app else { return nil }
    #if FOX_STORE
      let ghostty: (() -> NSView)? = nil
    #else
      let ghostty: (() -> NSView)? = ghostty.map { found in
        { [weak self] in self?.ghosttyRow(found) ?? Surface() }
      }
    #endif
    let card = FirstRunLookCard(app.workspace.p, style: style, showsAll: showsAllThemes, offset: themeOffset,
      footer: ghostty?(), change: { [weak self] change in
        guard let self else { return }
        themeOffset = lookCard?.themeOffset
        applyLook(change)
      }, toggleAll: { [weak self] in
        guard let self else { return }
        showsAllThemes.toggle()
        themeOffset = nil
        render()
      })
    list = card.list
    return card
  }

  private var lookCard: FirstRunLookCard? {
    group?.arrangedSubviews.lazy.compactMap { $0 as? FirstRunLookCard }.first
  }

  #if !FOX_STORE
    private func ghosttyRow(_ ghostty: GhosttyLook) -> NSView {
      let active = app?.workspace.p.importedTerminalLook == ghostty
      let sample = ghostty.apply(to: style.terminalTheme)
      let swatches = NSStackView(views: (sample.ansi ?? []).prefix(8).map { rgb in
        let view = Surface()
        view.paint(NSColor(rgb: Int(rgb)), style.corner(2))
        view.widthAnchor.constraint(equalToConstant: 8).isActive = true
        view.heightAnchor.constraint(equalToConstant: 12).isActive = true
        return view
      })
      swatches.spacing = 3
      let space = Surface()
      space.setContentHuggingPriority(.init(1), for: .horizontal)
      let row = NSStackView(views: [swatches, style.softLabel(text("Terminal colors from Ghostty"), 13), space])
      if active, let undoLook {
        row.addArrangedSubview(button("Undo", height: 24) { [weak self] in
          self?.undoLook = nil
          undoLook()
        })
      } else if !active {
        row.addArrangedSubview(button("Use my Ghostty look", height: 24) { [weak self] in
          guard let self else { return }
          let before = app?.workspace.p.importedTerminalLook
          undoLook = { [weak self] in self?.applyLook { $0.importedTerminalLook = before } }
          applyLook { $0.importedTerminalLook = ghostty }
        })
      }
      row.alignment = .centerY
      return row
    }
  #endif

  #if !FOX_STORE
    func showImportPreview(_ candidates: [AgentImportCandidate], open: Bool = true, note: String = "", truncated: Bool = false) {
      guard preview else { return }
      importCandidates = candidates
      importTruncated = truncated
      workOpen = open
      choseImportProjects = open
      importSelection = open ? Set(candidates.filter { !$0.alreadyImported }.map(\.path)) : []
      importNote = note
      render()
    }
  #endif

  func updateAppearance(_ style: Style) {
    self.style = style
    appearance = style.appearance
    paint(style.canvas)
    render()
    layoutSubtreeIfNeeded()
  }

  private func descendant(of root: NSView, labelled name: String) -> NSView? {
    if root is NSControl, root.acceptsFirstResponder, root.accessibilityLabel() == name { return root }
    return root.subviews.lazy.compactMap { self.descendant(of: $0, labelled: name) }.first
  }

  private func applyLook(_ change: (inout Preferences) -> Void) {
    guard let app else { return }
    var value = app.workspace.p
    change(&value)
    if value.mode != app.workspace.p.mode { themeOffset = nil }
    app.workspace.apply(value)
    app.save()
  }

  #if !FOX_STORE
    func showAgentPreview(_ rows: [SetupAgent], more: Bool = false, prepare: (AgentSetupModel) -> Void = { _ in }) {
      guard preview else { return }
      let model = AgentSetupModel(server: nil)
      model.style = style
      model.hidePrivateDetails = app?.workspace.p.broadcastMode == true
      model.agents = rows.map(SetupRow.init)
      model.loaded = true
      model.expandMoreAgents = more
      prepare(model)
      readyAgentCount = model.agents.filter(\.ready).count
      previewAgents = model
      render()
    }
  #endif

  private func agents() -> NSView {
    #if !FOX_STORE
      if let model = previewAgents {
        model.style = style
        return agentsIn(NSHostingView(rootView: AgentSetupPage(model: model, embedded: true)))
      }
      if let setup = nativeAgentSetup {
        return agentsIn(setup.firstRunAgents(onSummary: { [weak self] ready, _ in
          guard let self, step == .agents else { return }
          readyAgentCount = ready
          sentence?.stringValue = stepDescription
        }) { [weak self] view in
          guard let self, step == .agents, let old = agentCard else { return }
          let card = agentsIn(view)
          group?.insertArrangedSubview(card, at: group?.arrangedSubviews.firstIndex(of: old) ?? 0)
          group?.setCustomSpacing(M.aboveButtons, after: card)
          old.removeFromSuperview()
          if let group { card.widthAnchor.constraint(equalTo: group.widthAnchor).isActive = true }
        })
      }
    #endif
    let card = SoftCard(style)
    #if FOX_STORE_ENGINE
      if app?.destination?.local == true {
        let hidden = app?.workspace.p.broadcastMode == true
        let signIn = storeAgentSetup ?? StoreSignIn(style, server: app?.workspace.server as? RemoteServer,
          hidePrivateDetails: hidden)
        storeAgentSetup = signIn
        signIn.configure(hidePrivateDetails: hidden, canEdit: true)
        signIn.changed = { [weak self] signedIn in
          guard let self, step == .agents else { return }
          readyAgentCount = signedIn ? 1 : 0
          sentence?.stringValue = stepDescription
        }
        card.add(signIn)
        return card
      }
    #endif
    for provider in app?.workspace.providers ?? [] {
      let space = Surface()
      space.setContentHuggingPriority(.init(1), for: .horizontal)
      let row = NSStackView(views: [
        ProviderLogo.view(provider.icon(style)), style.softLabel(provider.title, 13, .medium), space,
        style.softLabel(text(provider.acceptsMessages ? "Ready" : "Not set up"), 12, .medium, muted: true),
      ])
      row.spacing = 12
      card.add(row, height: M.agentRow)
    }
    if (app?.workspace.providers ?? []).isEmpty {
      card.add(style.softLabel(text("No agents are configured on this computer."), 13, muted: true), height: M.agentRow)
    }
    return card
  }

  #if !FOX_STORE
    private func agentsIn(_ hosted: NSView) -> SoftCard {
      let terminal = hosted is SetupTerminalContent
      let card = SoftCard(style, inset: terminal ? 0 : 14)
      if terminal {
        list = nil
        card.add(hosted)
        terminalHeight = hosted.heightAnchor.constraint(equalToConstant: M.terminal)
        terminalHeight?.isActive = true
        card.layer?.masksToBounds = true
      } else {
        let scroll = FirstRunScroll(hosted)
        card.add(scroll)
        list = scroll
      }
      needsLayout = true
      agentCard = card
      return card
    }

    private func permissions() -> NSView {
      if let move = appMove, move.needed {
        let card = AppMoveCard(style, move: move, start: { [weak self] in self?.askToMove() }, stay: { [weak self] in
          self?.appMove = nil
          self?.render()
        })
        moveCard = card
        let scroll = FirstRunScroll(card)
        list = scroll
        return scroll
      }
      let card = FirstRunPermissionCard(style, rows: permissionRows, allow: { [weak self] id in
        self?.allow(id)
      }, control: { [weak self] on in
        self?.setControl(on)
      }, allowAll: { [weak self] in
        self?.allowAll()
      }, superAgent: { [weak self] on in
        self?.setSuperAgent(on)
      }, test: { [weak self] in
        self?.runPermissionTest()
      }, reveal: { [weak self] in
        self?.revealFox()
      }, tryNotification: { [weak self] in
        self?.tryNotification()
      }, saw: { [weak self] seen in
        self?.trial = seen ? .seen : .unseen
        self?.showPermissions(popping: false)
      })
      permissionCard = card
      showPermissions(popping: false)
      let scroll = FirstRunScroll(card)
      list = scroll
      return scroll
    }

    private func showPermissions(popping: Bool) {
      permissionCard?.show(states: permissionState, control: controlOn,
        controlReady: macControl == nil && preview || controlAvailable && !controlBusy,
        controlHint: controlHint,
        waiting: permissionWaiting, plus: EnginePermissions.listNeedsPlus(permissionSystem), trouble: trouble, trial: trial,
        superAgent: superAgentFlow?.state ?? superAgentPreview, testing: permissionTest != nil, result: testResult, failed: testFailed, popping: popping)
    }

    /// Nothing moves before the person says yes here.
    private func askToMove() {
      guard let move = appMove, !moving else { return }
      guard move.canMove else { return render() }
      confirmMove(move) { [weak self] in self?.moveApp(move) }
    }

    /// A test replaces it, so that no window opens.
    lazy var confirmMove: (AppMove, @escaping () -> Void) -> Void = { [weak self] move, yes in
      guard let self, let window else { return }
      GeneralDialog.ask(style, title: text("Move Fox to Applications?"), message: move.outcome, symbol: "folder.fill",
        buttons: [(text("Cancel"), .cancel), (text("Move to Applications"), .primary)]) { answer in
        if answer == 1 { yes() }
      }.present(on: window)
    }

    func moveApp(_ move: AppMove) {
      guard !moving else { return }
      moving = true
      moveCard?.show(moving: true, failed: false)
      Task { [weak self] in
        let ready = await Task.detached { try? move.prepare() }.value
        guard let self, let restartMoved else { ready?.discard(); self?.moveEnded(failed: true); return }
        guard let ready else { return moveEnded(failed: true) }
        restartMoved(ready) { [weak self] failed in self?.moveEnded(failed: failed) }
      }
    }

    /// Fox still runs: the person kept it open, or the move did not work.
    private func moveEnded(failed: Bool) {
      moving = false
      moveCard?.show(moving: false, failed: failed)
      needsLayout = true
    }

    private func tryNotification() {
      if trial == .unseen {
        trial = .again
        if let row = permissionRows.first(where: { $0.id == "notifications" }), let page = URL(string: row.page) { openPage(page) }
        return showPermissions(popping: false)
      }
      guard let sendNotification, trial != .sending else { return }
      trial = .sending
      showPermissions(popping: false)
      Task { [weak self] in
        let sent = await sendNotification()
        self?.trial = sent ? .asked : .unseen
        if self?.step == .permissions { self?.showPermissions(popping: false) }
      }
    }

    private func refreshPermissions() {
      let done = controlOn && missingPermissions.isEmpty
      showPermissions(popping: true)
      let actions = group?.arrangedSubviews.last as? NSStackView
      (actions?.arrangedSubviews.last as? SoftButton).map { if $0.kind == .plain { $0.isHidden = done } }
    }

    private func allow(_ id: String) {
      progress.permission = id
      permissionHelper?.allow(id, onward: false)
      wait(for: id)
    }

    private func allowAll() {
      if !controlOn { setControl(true) }
      guard let first = missingPermissions.first else { return }
      progress.permission = first.id
      permissionHelper?.allow(first.id, onward: true)
      wait(for: first.id)
    }

    private func setSuperAgent(_ on: Bool) {
      if let superAgentFlow { superAgentFlow.set(on) } else { superAgentPreview.on = on }
      showPermissions(popping: false)
    }

    private func wait(for id: String) {
      cameBack = false
      permissionWaiting = permissionHelper?.opensSettings(id, state: permissionState[id]) == true ? id : nil
      showPermissions(popping: false)
    }

    private func permissionWaitEnded() {
      permissionWaiting = nil
      if step == .permissions { showPermissions(popping: false) }
    }

    /// The person is in Fox again. A row without a grant offers its first button once macOS has answered.
    func returnedToFox() {
      cameBack = permissionWaiting != nil
      if step == .permissions, !moving, let moveCard, let move = appMove, moveCard.outcome != move.outcome { render() }
      checkPermissions()
    }

    private func setControl(_ on: Bool) {
      guard let macControl else {
        if preview { controlOn = on }
        refreshPermissions()
        return
      }
      guard controlAvailable, !controlBusy else { return }
      controlBusy = true
      controlProblem = nil
      Task {
        do {
          if on {
            let yes = ControlYes()
            controlYes = yes
            defer { if controlYes === yes { controlYes = nil } }
            app?.localSetup?.allowControlFromPage?(yes)
            controlOn = try await macControl.turn(true)
          } else {
            controlOn = try await macControl.turn(false)
          }
        } catch { controlProblem = (on ? text("Could not turn it on.") + " " : "") + error.localizedDescription }
        controlBusy = false
        if step == .permissions { refreshPermissions() }
        checkPermissions()
      }
    }

    private func runPermissionTest() {
      guard let macControl, permissionTest == nil else { return }
      testResult = text("Checking…")
      permissionTest = Task { [weak self] in
        let title = try? await macControl.test()
        guard let self, !Task.isCancelled else { return }
        testFailed = title == nil
        testResult = title.map { NativeStrings.format("Fox read “%@”. It works.", $0) }
          ?? text("Fox could not read its window. Try again, or restart Fox first.")
        permissionTest = nil
        showPermissions(popping: false)
      }
      showPermissions(popping: false)
    }

    func checkPermissions() {
      guard step == .permissions, let permissionHelper else { return }
      permissionRefresh?.cancel()
      permissionRefresh = Task { [weak self] in
        let state = await permissionHelper.states()
        let controls: RemoteServer.MacControlStatus?
        let statusProblem: String?
        do {
          controls = try await self?.macControl?.status()
          statusProblem = nil
        } catch {
          controls = nil
          statusProblem = error.localizedDescription
        }
        guard let self, !Task.isCancelled, step == .permissions else { return }
        let first = !permissionsRead
        permissionsRead = true
        permissionState = state
        if state["notifications"] != "Granted" { trial = .none }
        if cameBack { (cameBack, permissionWaiting) = (false, nil) }
        if let macControl, !controlBusy {
          let availability = controls?.availability
          controlAvailable = macControl.hasChannel() && controls != nil && (availability == nil || availability == "ready")
          controlOn = controlAvailable && controls?.computerApproved == true
          if let statusProblem {
            controlStatusProblem = text("Could not check permissions") + ". " + statusProblem
          } else {
            controlStatusProblem = switch availability {
            case "no-helper": text("The computer control helper is missing.")
            case "no-desktop-app": text("Computer control needs the desktop app.")
            default: nil
            }
          }
        }
        if first { showPermissions(popping: false) }
        refreshPermissions()
        let now = await permissionHelper.trouble()
        guard !Task.isCancelled, step == .permissions, now != trouble else { return }
        trouble = now
        showPermissions(popping: false)
      }
    }
  #endif

  private func keys() -> NSView {
    let card = SoftCard(style)
    let commands = app?.workspace.commands ?? []
    for (title, name) in [("Command Palette…", "Search and commands"), ("New Chat…", "New chat"),
      ("Toggle Terminal", "Show the terminal")] {
      guard let keys = commands.first(where: { $0.title == title })?.shortcutKeys, !keys.isEmpty else { continue }
      card.add(FirstRunKeyCap.row(text(name), keys: keys, style: style), height: M.keyRow)
    }
    let note = style.softLabel(text("Fox sends no usage data unless you set that up."), 11, muted: true)
    #if FOX_STORE
      let page = "Privacy Policy"
    #else
      let page = "Usage data guide"
    #endif
    let policy = button(page, .plain, height: 24) { [weak self] in self?.showPrivacy() }
    let privacy = NSStackView(views: [note, policy])
    privacy.spacing = 8
    let stack = NSStackView(views: [card, privacy])
    stack.orientation = .vertical
    stack.spacing = 12
    card.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
    return stack
  }

  private func showPrivacy() {
    #if FOX_STORE
      StoreWelcome.privacy(style)
    #else
      openPage(telemetryGuide)
    #endif
  }

  #if !FOX_STORE
    private func phone() -> NSView {
      let card = SoftCard(style)
      let connect = button(phones.isEmpty ? "Connect a phone" : "Connect another", phones.isEmpty ? .primary : .second) {
        [weak self] in self?.pairPhone()
      }
      let marks = NSStackView(views: phones.prefix(3).map { phone in
        let mark = PhoneMark(phone, style: style)
        mark.heightAnchor.constraint(equalToConstant: 36).isActive = true
        mark.widthAnchor.constraint(equalToConstant: 230).isActive = true
        return mark
      })
      marks.orientation = .vertical
      marks.spacing = 6
      let picture = FirstRunDevices(style)
      phonePicture = picture
      let stack = NSStackView(views: [picture] + (phones.isEmpty ? [] : [marks]) + [connect])
      stack.orientation = .vertical
      stack.spacing = 16
      stack.edgeInsets = NSEdgeInsets(top: 20, left: 0, bottom: 18, right: 0)
      stack.arrangedSubviews[0].widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
      card.add(stack)
      return card
    }

    private func watchPhones() {
      guard step == .phone, phoneWatch == nil else { return }
      phoneWatch = Task { [weak self] in
        while !Task.isCancelled {
          guard let read = self?.readPhones else { return }
          let list = await read()
          guard let self, !Task.isCancelled else { return }
          if let list { showPhones(list) }
          try? await Task.sleep(for: .seconds(1.5))
        }
      }
    }

    private func showPhones(_ list: PhoneDevices) {
      let next = list.devices.filter { app?.workspace.isPhone($0) ?? ($0.kind != .other) }.sorted { $0.added > $1.added }
      guard next != phones else { return }
      let fresh = next.first { phone in phone.connected && !phones.contains { $0.id == phone.id && $0.connected } }
      phones = next
      guard step == .phone else { return }
      render()
      if let fresh, let window {
        NSAccessibility.post(element: window, notification: .announcementRequested, userInfo: [
          .announcement: text(fresh.phoneState), .priority: NSAccessibilityPriorityLevel.high.rawValue])
      }
    }

    private var needsImportAgent: Bool {
      let agents = previewAgents?.agents ?? nativeAgentSetup?.model.agents ?? []
      return !agents.isEmpty && !agents.contains { ["codex", "claudeAgent"].contains($0.driver) && $0.enabled }
    }

    private var workState: String {
      if !importNote.isEmpty { return text(importNote) }
      guard let importCandidates else { return text("Looking for Codex and Claude Code projects…") }
      func count(_ number: Int, _ one: String, _ many: String) -> String {
        text(number == 1 ? one : many).replacingOccurrences(of: "%d", with: "\(number)")
      }
      if !importCandidates.isEmpty, workOpen || !selectedImportProjects.isEmpty {
        return NativeStrings.format("%1$@ of %2$@ projects selected", String(selectedImportProjects.count),
          String(importCandidates.filter { !$0.alreadyImported }.count))
      }
      if importCandidates.isEmpty, needsImportAgent {
        return text("Turn on Codex or Claude Code under Settings → Agents & accounts to import from it.")
      }
      return importCandidates.isEmpty ? text("No projects found in Codex or Claude Code history.")
        : count(importCandidates.count, "1 project found", "%d projects found")
    }

    private func work() -> NSView {
      let card = SoftCard(style)
      let candidates = importCandidates ?? []
      let choose = button(importFailed && importCandidates == nil ? "Try again" : workOpen ? "Close list" : "Choose", height: 24) { [weak self] in
        guard let self else { return }
        importNote = ""
        importFailures = []
        importFailed = false
        if importCandidates != nil {
          workOpen.toggle()
          if workOpen, !choseImportProjects {
            choseImportProjects = true
            importSelection = Set(candidates.filter { !$0.alreadyImported }.map(\.path))
          }
        }
        render()
      }
      choose.isEnabled = !importBusy && (importCandidates == nil ? importFailed : !candidates.isEmpty)
      choose.setAccessibilityValue(workOpen ? "Expanded" : "Collapsed")
      let projects = FirstRunRow(style, symbol: "folder.fill", hue: .blue,
        name: text("Codex and Claude Code projects"), reason: "", trailing: choose)
      projects.hint = workState
      projects.waits = importBusy || (importCandidates == nil && !importFailed)
      card.add(projects, height: M.permissionRow)
      for failure in importFailures {
        let label = style.softLabel(failure.title + ": " + failure.reason, 11, wraps: true)
        label.maximumNumberOfLines = 3
        label.toolTip = failure.reason
        card.add(centered(label), height: 44)
      }
      if importTruncated {
        card.add(centered(style.softLabel(text("Search limit reached. Some projects or chats may be missing."), 11, muted: true, wraps: true)), height: 36)
      }
      if workOpen, !candidates.isEmpty {
        let pickable = candidates.filter { !$0.alreadyImported }
        let all = importSelection.count == pickable.count
        let space = Surface()
        space.setContentHuggingPriority(.init(1), for: .horizontal)
        let head = NSStackView(views: [
          style.softLabel(text("Fox copies the last 30 days. The originals stay."), 11, muted: true), space,
          button(all ? "Select none" : "Select all", .plain, height: 24) { [weak self] in
            self?.importSelection = all ? [] : Set(pickable.map(\.path))
            self?.render()
          }])
        head.alignment = .centerY
        card.add(head, height: 36)
        let rows = NSStackView(views: candidates.map(projectRow))
        rows.orientation = .vertical
        rows.spacing = 0
        for row in rows.arrangedSubviews { row.widthAnchor.constraint(equalTo: rows.widthAnchor).isActive = true }
        let scroll = FirstRunScroll(rows, offset: workOffset)
        card.add(scroll, line: false)
        list = scroll
      }
      let older = button("Open", height: 24) { [weak self] in
        guard let self, !importBusy else { return }
        openImport(window)
      }
      older.isEnabled = !importBusy
      older.setAccessibilityLabel(text("Open") + ": " + text("Older chats and website exports"))
      card.add(FirstRunRow(style, symbol: "archivebox.fill", hue: .graphite,
        name: text("Older chats and website exports"), reason: text("Also from the ChatGPT and Claude websites."),
        trailing: older), height: M.permissionRow)
      return card
    }

    private func centered(_ label: NSTextField) -> NSView {
      let row = NSStackView(views: [label])
      row.alignment = .centerY
      return row
    }

    private func projectRow(_ candidate: AgentImportCandidate) -> NSView {
      let choice = ImportProjectCheck(title: candidate.path, selected: importSelection.contains(candidate.path), style: style) { [weak self] in
        guard let self else { return }
        if importSelection.remove(candidate.path) == nil { importSelection.insert(candidate.path) }
        render()
      }
      choice.isEnabled = !candidate.alreadyImported && !importBusy
      choice.setAccessibilityLabel(candidate.title + ", "
        + text(candidate.threadCount == 1 ? "1 chat" : "%d chats").replacingOccurrences(of: "%d", with: "\(candidate.threadCount)"))
      let name = style.softLabel(candidate.title, 12, .medium)
      name.setContentCompressionResistancePriority(.init(600), for: .horizontal)
      let path = style.softLabel(candidate.path, 11, muted: true)
      path.lineBreakMode = .byTruncatingMiddle
      path.toolTip = candidate.path
      path.setContentHuggingPriority(.init(1), for: .horizontal)
      path.setContentCompressionResistancePriority(.init(200), for: .horizontal)
      let marks = NSStackView(views: candidate.sources.map { driver in
        ProviderLogo.view(style.providerIcon(driver: driver, name: driver), standaloneName: driver)
      })
      marks.spacing = 4
      let date = candidate.lastActiveAt.flatMap {
        (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse($0))
          ?? (try? Date.ISO8601FormatStyle().parse($0))
      }
      let age = style.softLabel(candidate.alreadyImported ? text("Imported") : date.map(SourceList.age) ?? "", 11, muted: true)
      age.alignment = .right
      age.widthAnchor.constraint(greaterThanOrEqualToConstant: 34).isActive = true
      let row = NSStackView(views: [choice, name, path, marks, age])
      row.alignment = .centerY
      row.spacing = 10
      row.edgeInsets.right = 10
      row.heightAnchor.constraint(equalToConstant: 30).isActive = true
      return row
    }

    private func findWork() {
      guard importCandidates == nil, !importBusy, !importFailed, workSearch == nil else { return }
      let server = app?.workspace.server as? RemoteServer
      guard server != nil || searchWork != nil else { return }
      workSearch = Task { [weak self] in
        let found: AgentImportScan?
        let detail: String?
        do {
          found = if let search = self?.searchWork { try await search() } else { try await server?.agentImportScan() }
          detail = nil
        } catch {
          found = nil
          detail = error.localizedDescription
        }
        guard let self else { return }
        workSearch = nil
        guard importCandidates == nil else { return }
        importCandidates = found?.candidates
        importTruncated = found?.truncated == true
        if found == nil, step == .work {
          importFailed = true
          importNote = [text("Couldn’t look for projects."), detail].compactMap { $0 }.joined(separator: " ")
        }
        if step == .work { render() }
      }
    }
  #endif

  #if !FOX_STORE
    func pairPhone() {
      let previous = app?.workspace.phoneSheet
      openPhone(window)
      guard let sheet = app?.workspace.phoneSheet, sheet !== previous else { return }
      sheet.onDone = { [weak self] in
        guard let self, step == .phone else { return }
        goOn()
      }
    }

    /// A test replaces it.
    lazy var readPhones: () async -> PhoneDevices? = { [weak self] in
      try? await (self?.app?.workspace.server as? any PhonePairingHost)?.phoneDevices()
    }

    /// A test replaces it.
    lazy var openImport: (NSWindow?) -> Void = { [weak self] in self?.app?.workspace.showImport(over: $0) }

    /// The workspace has no window yet, so the sheet belongs to the window of this page. A test replaces it.
    lazy var openPhone: (NSWindow?) -> Void = { [weak self] in self?.app?.workspace.openOnDevice(over: $0) }

  #endif

  func importWork() {
    #if !FOX_STORE
      guard !importBusy, let candidates = importCandidates, let bring = bringProject ?? liveImport() else { return }
      let chosen = selectedImportProjects
      let left = candidates.filter { !$0.alreadyImported }.count - chosen.count
      guard !chosen.isEmpty else { return }
      importBusy = true
      importFailed = false
      importFailures = []
      importNote = "Bringing them in…"
      workOpen = false
      render()
      task = Task { [weak self] in
        guard let self else { return }
        var count = 0
        var skipped = 0
        for candidate in chosen {
          do {
            let result = try await bring(candidate)
            count += result.imported
            skipped += result.skipped
            importSelection.remove(candidate.path)
          } catch { importFailures.append((candidate.title, error.localizedDescription)) }
        }
        let failed = importFailures.count
        var words = failed < chosen.count ? [text(count == 1 ? "1 chat is in the sidebar now." : "%d chats are in the sidebar now.")
          .replacingOccurrences(of: "%d", with: "\(count)")] : []
        if skipped > 0 {
          words.append(text(skipped == 1 ? "1 chat was skipped." : "%d chats were skipped.")
            .replacingOccurrences(of: "%d", with: "\(skipped)"))
        }
        if failed > 0 {
          words.append(text(failed == 1 ? "1 project did not come in." : "%d projects did not come in.").replacingOccurrences(of: "%d", with: "\(failed)"))
        } else if left > 0 {
          words.append(text(left == 1 ? "1 other project was found and not chosen." : "%d other projects were found and not chosen.")
            .replacingOccurrences(of: "%d", with: "\(left)"))
        }
        importNote = words.joined(separator: " ")
        if bringProject == nil, let scan = try? await (app?.workspace.server as? RemoteServer)?.agentImportScan() {
          importCandidates = scan.candidates
          importTruncated = scan.truncated == true
        }
        importBusy = false
        task = nil
        render()
      }
    #endif
  }

  #if !FOX_STORE
    private func liveImport() -> ((AgentImportCandidate) async throws -> (imported: Int, skipped: Int))? {
      guard let app, let server = app.workspace.server as? RemoteServer else { return nil }
      return { [weak self] candidate in
        let existing = self?.importProjectID(candidate) ?? candidate.projectId
        let id = existing ?? UUID().uuidString
        if existing == nil { try await server.send(.newProject(id: id, title: candidate.title, path: candidate.path)) }
        let result = try await server.importAgentChats(project: id, root: candidate.path)
        try await app.workspace.bringBack(id)
        if let self, importedProject == nil {
          importedProject = id
          progress.project = id
        }
        return (result.importedCount, result.skippedCount)
      }
    }
  #endif

  private func fitWidth() {
    let width = min(pageWidth, max(300, bounds.width - M.sideRoom))
    groupWidth?.constant = width
    #if !FOX_STORE
      previewAgents?.width = width - 28
      if previewAgents == nil, step == .agents { nativeAgentSetup?.setFirstRunWidth(width - 28) }
    #endif
  }

  override func layout() {
    put(scroll, 0, 0, bounds.width, bounds.height)
    let width = CGFloat(dots.subviews.count) * (M.dot + M.dotGap) - M.dotGap
    put(dots, floor(bounds.midX - width / 2), bounds.height - 26, width, M.dot)
    if let closeButton { put(closeButton, bounds.width - 46, 14, 30, 28) }
    if bounds.width > 0 { fitWidth() }
    if let group, bounds.height > 0 {
      // The buttons matter more than the picture when the window is low.
      let room = bounds.height - 2 * (step == .permissions ? M.edge : M.dotRoom)
      if step == .permissions || step == .agents, let topPicture {
        topPicture.isHidden = false
        topPicture.isHidden = group.fittingSize.height + (list?.hiddenHeight ?? 0) > room
      }
      func rest(_ part: CGFloat) -> CGFloat { room - group.fittingSize.height + part }
      if let list { list.fit(rest(list.shownHeight)) }
      if let height = terminalHeight { height.constant = min(M.terminal, max(160, rest(height.constant))) }
      if step == .phone, let picture = phonePicture {
        picture.height = min(FirstRunDevices.height, max(0, rest(picture.height)))
      }
      dots.isHidden = group.fittingSize.height + 2 * M.dotRoom > bounds.height + 1
    }
    super.layout()
  }

  override func cancelOperation(_ sender: Any?) {}
}

@MainActor private final class ImportProjectCheck: ActionButton {
  override var alignmentRectInsets: NSEdgeInsets { NSEdgeInsets() }
  override var canBecomeKeyView: Bool { isEnabled && !isHiddenOrHasHiddenAncestor }

  init(title: String, selected: Bool, style: Style, action: @escaping () -> Void) {
    super.init(frame: .zero)
    self.title = ""
    isBordered = false
    target = self
    self.action = #selector(invoke)
    run = action
    setAccessibilityRole(.checkBox)
    setAccessibilityValue(selected ? 1 : 0)
    toolTip = title
    widthAnchor.constraint(equalToConstant: 16).isActive = true
    heightAnchor.constraint(equalToConstant: 16).isActive = true
    paint(selected ? style.accent : style.canvas, style.corner(4), selected ? nil : style.line)
    if selected {
      image = NSImage(systemSymbolName: "checkmark", accessibilityDescription: nil)?
        .withSymbolConfiguration(.init(pointSize: 9, weight: .semibold))
      imagePosition = .imageOnly
      contentTintColor = style.onAccent
    }
  }

  required init?(coder: NSCoder) { fatalError() }
}

@MainActor private final class FirstRunCloseButton: ActionButton {
  init(_ label: String, style: Style, action: @escaping () -> Void) {
    super.init(frame: .zero)
    title = ""
    isBordered = false
    squareCorners = style.terminal
    image = style.symbol("xmark", label: label)
    imagePosition = .imageOnly
    contentTintColor = style.muted
    toolTip = label
    setAccessibilityLabel(label)
    run = action
    target = self
    self.action = #selector(ActionButton.invoke)
  }

  required init?(coder: NSCoder) { fatalError() }
  override var canBecomeKeyView: Bool { isEnabled && !isHiddenOrHasHiddenAncestor }
}

@MainActor private final class FirstRunHeading: NSTextField {
  init(_ title: String, font: NSFont, color: NSColor) {
    super.init(frame: .zero)
    stringValue = title
    self.font = font
    alignment = .center
    textColor = color
    isEditable = false
    isSelectable = false
    isBordered = false
    drawsBackground = false
    focusRingType = .none
    setAccessibilityElement(true)
    setAccessibilityRole(.staticText)
    setAccessibilityIdentifier("Setup heading")
  }

  required init?(coder: NSCoder) { fatalError() }
  override var acceptsFirstResponder: Bool { true }
  override func becomeFirstResponder() -> Bool { true }
}
