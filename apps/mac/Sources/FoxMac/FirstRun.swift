import AppKit
import FoxKit
#if !FOX_STORE
  import SwiftUI
#endif

@MainActor final class FirstRunProgress {
  enum Step: String, CaseIterable {
    case welcome, look, agents, permissions, work, done

    var title: String {
      switch self {
      case .welcome: "Welcome to Fox"
      case .look: "Make it yours"
      case .agents: "Connect your agents"
      case .permissions: "Let Fox use your Mac"
      case .work: "Bring your work"
      case .done: "Your work is here"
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
  static let agentRow: CGFloat = 44, permissionRow: CGFloat = 52, foot: CGFloat = 44
  static let top: CGFloat = 40, bottom: CGFloat = 56, dot: CGFloat = 6, dotGap: CGFloat = 8, dotRoom: CGFloat = 42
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
  private var importSelection = Set<String>()
  private var importBusy = false
  private var importNote = ""
  private var importSummary = [String]()
  private let preview: Bool
  #if !FOX_STORE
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
    private var controlAvailable = false
    private var controlBusy = false
    private var permissionCard: FirstRunPermissionCard?
    private lazy var ghostty = preview ? nil : GhosttyLook.local()
    private var permissionTest: Task<Void, Never>?
    private var testResult: String?
    private var permissionSystem = ProcessInfo.processInfo.operatingSystemVersion

    private var permissionRows: [EnginePermissions.Row] {
      let rows = EnginePermissions.rows(system: permissionSystem)
      return FirstRunPermissionCard.order.compactMap { id in rows.first { $0.id == id } }
    }
    private var missingPermissions: [EnginePermissions.Row] {
      permissionRows.filter { permissionState[$0.id] != "Granted" }
    }

    func showPermissionPreview(system: OperatingSystemVersion? = nil, granted: Set<String> = [],
      control: Bool? = nil, result: String? = nil
    ) {
      guard preview else { return }
      if let system { permissionSystem = system }
      permissionState = Dictionary(uniqueKeysWithValues: granted.map { ($0, "Granted") })
      permissionsRead = true
      controlOn = control ?? granted.contains("accessibility")
      controlAvailable = true
      testResult = result
      if permissionCard?.rows.map(\.name) == permissionRows.map(\.name) { refreshPermissions() } else { render() }
    }
  #endif

  init(_ app: Application, progress: FirstRunProgress, step: Step? = nil, preview: Bool = false) {
    self.app = app
    self.progress = progress
    self.preview = preview
    let hasPermissions: Bool
    #if FOX_STORE
      hasPermissions = false
    #else
      hasPermissions = app.localSetup != nil || preview
      permissionHelper = preview ? nil : app.localSetup?.permissions
    #endif
    steps = Step.allCases.filter { $0 != .permissions || hasPermissions }
    let target = step ?? progress.step
    self.step = steps.contains(target) ? target : .agents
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
        helper.onFinished = { [weak self] in self?.app?.main.makeKeyAndOrderFront(nil) }
        helper.onFocus = { [weak self] id in
          guard let self, self.step == .permissions else { return }
          self.progress.permission = id
        }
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
      if step == .permissions {
        permissionTest?.cancel()
        permissionTest = nil
        permissionRefresh?.cancel()
        permissionHelper?.leave()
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
      guard let readyAgentCount else { return text("Fox works with the agents you already pay for.") }
      return switch readyAgentCount {
      case 0: text("Fox works with the agents you already pay for. One is enough.")
      case 1: text("1 agent is ready.")
      default: text("%d agents are ready.").replacingOccurrences(of: "%d", with: "\(readyAgentCount)")
      }
    case .permissions: return text("Agents can then use your apps. A Stop button stays on the screen.")
    case .work: return text("Continue the projects and chats you started in other apps.")
    case .done: return text("Imported chats are in the sidebar.")
    }
  }

  private var picture: SoftPicture {
    switch step {
    case .welcome: .fox(M.fox, style: style)
    case .look: .tiles(("macwindow", .graphite), ("paintpalette.fill", .pink), style: style)
    case .agents: .tile("sparkles", .purple, style: style)
    case .permissions: .tile("hand.raised.fill", .blue, style: style)
    case .work: .tile("tray.and.arrow.down.fill", .orange, style: style)
    case .done: .tile("checkmark", .green, style: style)
    }
  }

  private var pageWidth: CGFloat { step == .look ? M.lookWidth : M.width }

  func render() { render(turning: 0) }

  private func render(turning direction: CGFloat) {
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
    let beside = step == .permissions ? link : nil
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
      page.topAnchor.constraint(greaterThanOrEqualTo: document.topAnchor, constant: M.top),
      page.bottomAnchor.constraint(lessThanOrEqualTo: document.bottomAnchor, constant: -M.bottom),
    ])

    let pages = steps.filter { $0 != .done }
    dots.subviews.forEach { $0.removeFromSuperview() }
    for (index, item) in pages.enumerated() {
      let dot = Surface()
      let here = item == step || step == .done && item == pages.last
      dot.paint(style.text.withAlphaComponent(here ? 0.8 : 0.2), style.corner(M.dot / 2))
      dots.put(dot, CGFloat(index) * (M.dot + M.dotGap), 0, M.dot, M.dot)
    }
    dots.setAccessibilityElement(true)
    dots.setAccessibilityRole(.staticText)
    dots.setAccessibilityLabel("\((pages.firstIndex(of: step) ?? pages.count - 1) + 1) / \(pages.count)")

    closeButton?.removeFromSuperview()
    let close = style.button(text("Close setup"), "xmark") { [weak self] in self?.close() }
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
    case .work, .done: work()
    }
  }

  private func mainButtons() -> [NSView] {
    let index = steps.firstIndex(of: step) ?? 0
    var views = [NSView]()
    if index > 0, step != .done {
      let back = SoftBackButton(style, label: text("Back")) { [weak self] in
        guard let self else { return }
        move(to: steps[index - 1])
      }
      back.isEnabled = !importBusy
      views.append(back)
    }
    let searched = importCandidates != nil
    let next: SoftButton
    switch step {
    case .welcome:
      next = button("Continue", .primary, arrow: true, height: SoftButton.large) { [weak self] in
        guard let self else { return }
        move(to: steps[index + 1])
      }
    case .look, .agents, .permissions:
      next = button("Continue", .primary, arrow: true) { [weak self] in
        guard let self else { return }
        move(to: steps[index + 1])
      }
    case .work where searched && !importSelection.isEmpty:
      next = button("Bring them in", .primary) { [weak self] in self?.importWork() }
    case .work, .done:
      next = button("Start using Fox", .primary) { [weak self] in self?.finish() }
    }
    next.isEnabled = !importBusy
    views.append(next)
    return views
  }

  private func quietButton() -> NSView? {
    switch step {
    case .welcome: return button("Skip for now", .plain) { [weak self] in self?.finish() }
    case .permissions:
      #if FOX_STORE
        return nil
      #else
        let later = button("Not now", .plain) { [weak self] in self?.move(to: .work) }
        later.isHidden = permissionsRead && controlOn && missingPermissions.isEmpty
        return later
      #endif
    case .work where importCandidates != nil && !importSelection.isEmpty:
      return button("Not now", .plain) { [weak self] in self?.finish() }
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
        render()
      })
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
      let row = NSStackView(views: [swatches, style.softLabel(text("Terminal colors from Ghostty"), 13), space,
        button(active ? "Undo" : "Use my Ghostty look", height: 24) { [weak self] in
          self?.applyLook { $0.importedTerminalLook = active ? nil : ghostty }
        }])
      row.alignment = .centerY
      return row
    }
  #endif

  func showImportPreview(_ candidates: [AgentImportCandidate], summary: [String] = []) {
    guard preview else { return }
    importCandidates = candidates
    importSelection = Set(candidates.filter { !$0.alreadyImported }.map(\.path))
    importSummary = summary
    importNote = summary.isEmpty ? (candidates.isEmpty ? "No importable chats found." : "")
      : "Imported chats are ready in the sidebar."
    render()
  }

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
    app.workspace.apply(value)
    app.save()
  }

  #if !FOX_STORE
    func showAgentPreview(_ rows: [SetupAgent], more: Bool = false) {
      guard preview else { return }
      let model = AgentSetupModel(server: nil)
      model.style = style
      model.agents = rows.map(SetupRow.init)
      model.loaded = true
      model.expandMoreAgents = more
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
      card.add(hosted, height: terminal ? 340 : nil)
      if terminal { card.layer?.masksToBounds = true }
      agentCard = card
      return card
    }

    private func permissions() -> NSView {
      let card = FirstRunPermissionCard(style, rows: permissionRows, allow: { [weak self] id in
        self?.allow(id)
      }, control: { [weak self] on in
        self?.setControl(on)
      }, allowAll: { [weak self] in
        self?.allowAll()
      }, test: { [weak self] in
        self?.runPermissionTest()
      })
      permissionCard = card
      showPermissions(popping: false)
      return card
    }

    private func showPermissions(popping: Bool) {
      permissionCard?.show(states: permissionState, control: controlOn,
        controlReady: preview || controlAvailable && !controlBusy,
        controlHint: permissionsRead && !controlAvailable
          ? text("Quit Fox, choose Stop everything, then open it again.") : nil,
        testing: permissionTest != nil, result: testResult, popping: popping)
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
    }

    private func allowAll() {
      if !controlOn { setControl(true) }
      guard let first = missingPermissions.first else { return }
      progress.permission = first.id
      permissionHelper?.allow(first.id, onward: true)
    }

    private func setControl(_ on: Bool) {
      if preview {
        controlOn = on
        refreshPermissions()
        return
      }
      guard let server = app?.workspace.server as? RemoteServer, !controlBusy else { return }
      controlBusy = true
      Task {
        do {
          if on {
            app?.localSetup?.allowControlFromPage?()
            controlOn = try await server.turnOnMacComputerControl()
          } else {
            try await server.turnOffMacComputerControl()
            controlOn = false
          }
        } catch { app?.workspace.report(error.localizedDescription) }
        controlBusy = false
        if step == .permissions { refreshPermissions() }
        checkPermissions()
      }
    }

    private func runPermissionTest() {
      guard let server = app?.workspace.server as? RemoteServer, permissionTest == nil else { return }
      testResult = text("Checking…")
      permissionTest = Task { [weak self] in
        let reason: String
        do {
          let title = try await server.testMacComputerControl()
          reason = title.map { "It works. Fox can see \($0)." } ?? "Fox couldn’t see the test window."
        } catch { reason = error.localizedDescription }
        guard let self, !Task.isCancelled else { return }
        testResult = reason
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
        let controls = try? await (self?.app?.workspace.server as? RemoteServer)?.macControlStatus()
        guard let self, !Task.isCancelled, step == .permissions else { return }
        let first = !permissionsRead
        permissionsRead = true
        permissionState = state
        if !preview, !controlBusy {
          controlOn = controls?.computerApproved == true
          controlAvailable = controls != nil && app?.localSetup?.hasComputerChannel == true
        }
        if first { showPermissions(popping: false) }
        refreshPermissions()
      }
    }
  #endif

  private func work() -> NSView {
    let card = NSStackView()
    card.orientation = .vertical
    card.alignment = .leading
    card.spacing = 6
    card.edgeInsets = NSEdgeInsets(top: 12, left: 14, bottom: 12, right: 14)
    card.paint(style.softFill, style.corner(SoftCard.corner))
    func line(_ title: String, control: NSView? = nil) {
      let label = NSTextField(wrappingLabelWithString: title)
      label.font = style.font(-1)
      label.textColor = style.muted
      let row = NSStackView(views: [label])
      row.spacing = 12
      row.distribution = .fill
      row.alignment = .centerY
      if let control {
        label.setContentHuggingPriority(.defaultLow - 1, for: .horizontal)
        control.setContentHuggingPriority(.required, for: .horizontal)
        control.setContentCompressionResistancePriority(.required, for: .horizontal)
        row.addArrangedSubview(control)
      }
      card.addArrangedSubview(row)
      row.widthAnchor.constraint(equalTo: card.widthAnchor, constant: -28).isActive = true
      if let control { row.trailingAnchor.constraint(equalTo: control.trailingAnchor).isActive = true }
    }
    func rule() {
      let border = Surface()
      border.paint(style.softLine)
      card.addArrangedSubview(border)
      border.heightAnchor.constraint(equalToConstant: 1).isActive = true
      border.widthAnchor.constraint(equalTo: card.widthAnchor, constant: -28).isActive = true
    }
    if step == .done || importBusy || importCandidates?.isEmpty == true || !importNote.isEmpty {
      if !importNote.isEmpty { line(importNote) }
      else if step == .work && importCandidates?.isEmpty == true {
        line("No projects found in your Claude Code and Codex history.")
      }
      for entry in importSummary { line(entry) }
    } else if importCandidates == nil {
      let choose = button("Choose projects", height: 24) { [weak self] in self?.importWork() }
      choose.isEnabled = app?.workspace.server is RemoteServer
      line("Fox copies your Codex and Claude Code projects, with their chats of the last 30 days.", control: choose)
    }
    if let candidates = importCandidates, !candidates.isEmpty {
      let pickable = candidates.filter { !$0.alreadyImported }
      let all = importSelection.count == pickable.count
      line("\(importSelection.count) of \(pickable.count) selected",
        control: button(all ? "Select none" : "Select all", height: 24) { [weak self] in
          self?.importSelection = all ? [] : Set(pickable.map(\.path))
          self?.render()
        })
      for candidate in candidates {
        let selected = importSelection.contains(candidate.path)
        let choice = ImportProjectCheck(title: candidate.title, selected: selected, style: style) { [weak self] in
          guard let self else { return }
          if importSelection.remove(candidate.path) == nil { importSelection.insert(candidate.path) }
          render()
        }
        choice.isEnabled = !candidate.alreadyImported && !importBusy
        choice.setAccessibilityLabel(candidate.title + ", \(candidate.threadCount) chats")
        let name = style.label(candidate.title, -2, nil, .medium)
        name.widthAnchor.constraint(equalToConstant: 96).isActive = true
        let path = style.label(candidate.path, -4, style.muted)
        path.font = .monospacedSystemFont(ofSize: style.font(-4).pointSize, weight: .regular)
        path.lineBreakMode = .byTruncatingMiddle
        path.setContentHuggingPriority(.defaultLow, for: .horizontal)
        path.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        let marks = NSStackView(views: candidate.sources.map { driver in
          ProviderLogo.view(style.providerIcon(driver: driver, name: driver), standaloneName: driver)
        })
        marks.spacing = 2
        marks.widthAnchor.constraint(equalToConstant: 46).isActive = true
        let count = style.label(candidate.alreadyImported ? "Imported" : "\(candidate.threadCount)", -3, style.muted)
        count.alignment = .right
        count.widthAnchor.constraint(equalToConstant: 50).isActive = true
        let date = candidate.lastActiveAt.flatMap {
          (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse($0))
            ?? (try? Date.ISO8601FormatStyle().parse($0))
        }
        let age = style.label(date.map(SourceList.age) ?? "", -3, style.muted)
        age.alignment = .right
        age.widthAnchor.constraint(equalToConstant: 44).isActive = true
        let row = NSStackView(views: [choice, name, path, marks, count, age])
        row.alignment = .centerY
        row.spacing = 8
        row.heightAnchor.constraint(greaterThanOrEqualToConstant: 27).isActive = true
        card.addArrangedSubview(row)
        row.widthAnchor.constraint(equalTo: card.widthAnchor, constant: -28).isActive = true
      }
    }
    #if !FOX_STORE
      rule()
      line("Older chats, and chats from the ChatGPT and Claude websites", control: button("Import more chats", height: 24) { [weak self] in
        guard let self, let app else { return }
        guard !importBusy else { return }
        app.workspace.openWorkLibrary(.importing)
      })
      if app?.destination?.local == true || preview {
        rule()
        line("Optional: use Fox in the browser of your phone", control: button("Pair a phone or tablet", height: 24) { [weak self] in
          self?.pairPhone()
        })
      }
    #endif
    return card
  }

  #if !FOX_STORE
    func pairPhone(showRoutes: Bool = false) {
      guard let app, let server = app.workspace.server as? RemoteServer, app.main.attachedSheet == nil
      else { return }
      Task {
        do {
          let local = app.phoneNetworkURL?()
          if let local, !showRoutes {
            try await showPhoneCode(server, address: local)
            return
          }
          let tailscale = try? await server.phonePairingAddress()
          guard app.firstRun === self, app.main.attachedSheet == nil else { return }
          let sheet = NSPanel(contentRect: .zero, styleMask: [.titled],
            backing: .buffered, defer: false)
          sheet.titleVisibility = .hidden
          sheet.appearance = appearance
          let parentWindow = app.main
          let routes = PhonePairingCard(style: style, tailscaleReady: tailscale != nil,
            localReady: local != nil, canEnableLocal: app.allowPhoneNetwork != nil,
            accept: { [weak parentWindow, weak sheet] route in
              if let sheet { parentWindow?.endSheet(sheet, returnCode: route == .local ? .OK : .continue) }
            }, close: { [weak parentWindow, weak sheet] in
              if let sheet { parentWindow?.endSheet(sheet, returnCode: .cancel) }
            })
          let size = routes.frame.size
          sheet.contentView = routes
          sheet.setContentSize(size)
          let answer = await app.main.beginSheet(sheet)
          guard app.firstRun === self else { return }
          if answer == .OK {
            if let local { try await showPhoneCode(server, address: local) }
            else { try await app.allowPhoneNetwork?() }
          } else if answer == .continue, let tailscale {
            try await showPhoneCode(server, address: tailscale)
          }
        } catch { showPhoneError(error) }
      }
    }

    private func showPhoneCode(_ server: RemoteServer, address: URL) async throws {
      guard let app, app.firstRun === self, app.main.attachedSheet == nil else { return }
      let link = try await server.phonePairingLink(at: address)
      guard app.firstRun === self, app.main.attachedSheet == nil else {
        try? await server.closePhonePairingLink(link.id)
        return
      }
      let alert = NSAlert()
      alert.messageText = "Phone pairing"
      alert.addButton(withTitle: "Done")
      alert.addButton(withTitle: "Back")
      alert.accessoryView = PhonePairingCard(style: style, url: link.url)
      let answer = await alert.beginSheetModal(for: app.main)
      try? await server.closePhonePairingLink(link.id)
      if answer == .alertSecondButtonReturn { pairPhone(showRoutes: true) }
    }

    private func showPhoneError(_ error: Error) {
      guard let app, app.firstRun === self, app.main.attachedSheet == nil else { return }
      let alert = NSAlert(error: error)
      alert.beginSheetModal(for: app.main, completionHandler: nil)
    }

  #endif

  private func importWork() {
    guard let app, let server = app.workspace.server as? RemoteServer, !importBusy else { return }
    let oldCandidates = importCandidates
    importBusy = true
    importNote = oldCandidates == nil ? "Looking for projects and chats…" : "Importing…"
    render()
    task = Task { [weak self] in
      guard let self else { return }
      defer { importBusy = false; render() }
      do {
        if let candidates = oldCandidates {
          let chosen = candidates.filter { importSelection.contains($0.path) }
          guard !chosen.isEmpty else { importNote = "Choose projects to import."; return }
          var count = 0
          for candidate in chosen {
            let existing = candidate.projectId ?? app.workspace.ownShell.projects.first { $0.path == candidate.path }?.id
            let id = existing ?? UUID().uuidString
            if existing == nil {
              try await server.send(.newProject(id: id, title: candidate.title, path: candidate.path))
            }
            let result = try await server.importAgentChats(project: id, root: candidate.path)
            count += result.importedCount
            importSummary.append("\(candidate.title) · \(result.importedCount) chats imported")
            importedProject = importedProject ?? id
            progress.project = importedProject
            importSelection.remove(candidate.path)
          }
          importCandidates = []
          importNote = "Imported \(count) chats."
          step = .done
          progress.move(to: .done)
        } else {
          let found = try await server.agentImportCandidates()
          importCandidates = found
          importSelection = Set(found.filter { !$0.alreadyImported }.map(\.path))
          importNote = found.isEmpty ? "No importable chats found." : "Choose the projects you want to import."
        }
      } catch { importNote = error.localizedDescription }
    }
  }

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
    super.layout()
    dots.isHidden = (group?.fittingSize.height ?? 0) + 2 * M.dotRoom > bounds.height
  }

  override func cancelOperation(_ sender: Any?) {}
}

@MainActor private final class ImportProjectCheck: ActionButton {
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

@MainActor private final class FirstRunHeading: NSTextField {
  init(_ title: String, font: NSFont, color: NSColor) {
    super.init(frame: .zero)
    stringValue = title
    self.font = font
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
