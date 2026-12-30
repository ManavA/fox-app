import AppKit
import FoxKit
#if !FOX_STORE
  import SwiftUI
#endif

@MainActor final class FirstRunProgress {
  enum Step: String, CaseIterable {
    case look, agents, permissions, work, done

    var progressTitle: String {
      switch self {
      case .look: "Look"
      case .agents: "Agents"
      case .permissions: "Permissions"
      case .work: "Work"
      case .done: "Done"
      }
    }

    var title: String {
      switch self {
      case .look: "Welcome to Fox"
      case .agents: "Set up an agent"
      case .permissions: "Permissions of this Mac"
      case .work: "Bring your work"
      case .done: "Bring your work"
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

  var step: Step {
    defaults.string(forKey: key).flatMap(Step.init(rawValue:)) ?? .look
  }

  func move(to step: Step) { defaults.set(step.rawValue, forKey: key) }

  func shouldOpen(for shell: ShellState) -> Bool {
    !isComplete && (hasRecord || (shell.projects.isEmpty && shell.chats.isEmpty))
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
    defaults.set("complete", forKey: key)
  }
}

@MainActor final class FirstRunPage: Surface {
  typealias Step = FirstRunProgress.Step
  weak var app: Application?
  let progress: FirstRunProgress
  var step: Step
  let steps: [Step]
  private var style: Style
  private var heading: NSTextField
  private var sentence: NSTextField
  private let track = NSStackView()
  private let footer = NSStackView()
  private var skipButton: ActionButton?
  private var closeButton: ActionButton?
  private var body: NSView?
  private var task: Task<Void, Never>?
  private var importedProject: String?
  private var readyAgentCount: Int?
  private var agentsExpanded = false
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
    private var permissionState = [String: String]()
    private var controlOn = false
    private var controlAvailable = false
    private lazy var ghostty = preview ? nil : GhosttyLook.local()
    private var permissionTest: Task<Void, Never>?
    private var testResult: String?
    private var permissionPage = 0
    private var guidedRows: [EnginePermissions.Row] {
      EnginePermissions.rows().filter { $0.id != "full-disk-access" }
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
    heading = style.label("", 15, nil, .semibold)
    sentence = NSTextField(wrappingLabelWithString: "")
    super.init(frame: .zero)
    appearance = app.workspace.appearance
    paint(style.canvas)
    heading.alignment = .center
    sentence.alignment = .center
    sentence.font = style.font(1)
    sentence.textColor = style.muted
    for stack in [track, footer] {
      stack.orientation = .horizontal
      stack.alignment = .centerY
      stack.spacing = 10
    }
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
    #if !FOX_STORE
      if let saved = progress.permission, let index = guidedRows.firstIndex(where: { $0.id == saved }) {
        permissionPage = index
      }
    #endif
    render()
  }

  required init?(coder: NSCoder) { fatalError() }

  func move(to target: Step) {
    guard steps.contains(target), !importBusy else { return }
    #if !FOX_STORE
        if step == .agents && target != step { nativeAgentSetup?.leaveFirstRunAgents() }
      if step == .permissions && target != step {
        permissionTest?.cancel()
        permissionTest = nil
        (permissionHelper as? EnginePermissions)?.advanceAutomatically = false
      }
    #endif
    step = target
    progress.move(to: target)
    render()
    if window?.isKeyWindow == true, !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion,
      let body {
      body.alphaValue = 0.65
      NSAnimationContext.runAnimationGroup { context in
        context.duration = 0.16
        body.animator().alphaValue = 1
      }
    }
  }

  private func finish() {
    #if !FOX_STORE
      nativeAgentSetup?.leaveFirstRunAgents()
      (permissionHelper as? EnginePermissions)?.advanceAutomatically = false
    #endif
    progress.finish()
    app?.closeFirstRun(project: chosenProject)
  }

  private func button(_ text: String, accent: Bool = false, icon: String? = nil, compact: Bool = false, _ action: @escaping () -> Void) -> ActionButton {
    let button = style.button(text, icon, action)
    button.font = style.font(-1, .medium)
    button.bezelStyle = .rounded
    button.isBordered = false
    button.heightAnchor.constraint(equalToConstant: compact ? 27 : 36).isActive = true
    if accent {
      button.keyEquivalent = "\r"
      button.isBordered = false
      button.paint(style.accent, 18)
      button.contentTintColor = style.onAccent
      button.widthAnchor.constraint(greaterThanOrEqualToConstant: compact ? 58 : 208).isActive = true
    }
    if !accent {
      button.paint(style.canvas, compact ? 7 : 8, style.line)
      button.widthAnchor.constraint(greaterThanOrEqualToConstant: icon == nil ? 76 : 36).isActive = true
    }
    return button
  }

  private var stepDescription: String {
    switch step {
    case .look: "Pick how it looks. You can change everything later in Settings."
    case .agents:
      if let readyAgentCount, readyAgentCount > 0 {
        readyAgentCount == 1 ? "1 agent is ready. You can add more now or later."
          : "\(readyAgentCount) agents are ready. You can add more now or later."
      } else { "This is the one step you need for chatting. Fox works with the agents you already pay for." }
    case .permissions: "Agents can use your apps once you allow it."
    case .work: "Continue the projects and chats you started in other apps."
    case .done: "Continue the projects and chats you started in other apps."
    }
  }

  func render() {
    #if !FOX_STORE
      permissionRefresh?.cancel()
    #endif
    skipButton?.removeFromSuperview()
    closeButton?.removeFromSuperview()
    skipButton = nil
    closeButton = style.button("Close setup", "xmark") { [weak self] in
      guard let self else { return }
      if step == .permissions { move(to: .agents) } else { finish() }
    }
    closeButton?.isEnabled = !importBusy
    closeButton?.isHidden = step != .permissions && !progress.hasRecord
    heading.stringValue = step == .agents && steps.contains(.permissions) ? "Agents and permissions" : step.title
    sentence.stringValue = stepDescription
    body?.removeFromSuperview()
    for stack in [track, footer] { for view in stack.arrangedSubviews { view.removeFromSuperview() } }
    let index = steps.firstIndex(of: step) ?? 0
    let milestones: [Step] = [.look, .agents, .work]
    let current = step == .permissions ? .agents : step == .done ? .work : step
    let marker = milestones.firstIndex(of: current) ?? 0
    for (offset, item) in milestones.enumerated() {
      let dot = style.button(item.progressTitle) { [weak self] in self?.move(to: item) }
      dot.title = ""
      dot.setAccessibilityLabel("\(item.progressTitle), step \(offset + 1) of \(milestones.count)")
      dot.setAccessibilityValue(current == item ? "Current step" : offset < marker ? "Previous step" : "Upcoming step")
      dot.isEnabled = !importBusy
      dot.paint(current == item ? style.accent : offset < marker ? style.accent.withAlphaComponent(0.45) : style.line, 3)
      dot.widthAnchor.constraint(equalToConstant: current == item ? 28 : 12).isActive = true
      dot.heightAnchor.constraint(equalToConstant: 6).isActive = true
      track.addArrangedSubview(dot)
    }
    if index > 0 && step != .permissions {
      let back = button("Back", icon: "arrow.left") { [weak self] in
        guard let self else { return }
        move(to: step == .work ? .agents : steps[index - 1])
      }
      back.paint(style.canvas, 18, style.line)
      footer.addArrangedSubview(back)
    }
    if step == .look {
      skipButton = style.button("Skip setup") { [weak self] in self?.finish() }
    } else if step != .done && step != .permissions {
      skipButton = style.button(step == .work ? "Start without importing" : "Skip this step") {
        [weak self] in
        guard let self else { return }
        if step == .work { finish() } else { move(to: .work) }
      }
    }
    skipButton?.isEnabled = !importBusy
    skipButton?.isHidden = step == .agents && (readyAgentCount ?? 0) > 0
    let next = button(
      step == .done ? (chosenProject == nil ? "Start" : "Start a new chat")
        : step == .work ? (importCandidates?.isEmpty == true ? "Start" : "Import chats") : "Continue",
      accent: true
    ) { [weak self] in
      guard let self else { return }
      switch step {
      case .done: finish()
      case .work: if importCandidates?.isEmpty == true { finish() } else { importWork() }
      case .agents: move(to: .work)
      default: move(to: steps[index + 1])
      }
    }
    next.isEnabled = !importBusy && (step != .agents || readyAgentCount != 0) && (step != .work || importCandidates?.isEmpty == true
      || (app?.workspace.server is RemoteServer && (importCandidates == nil || !importSelection.isEmpty)))
    if step != .permissions { footer.addArrangedSubview(next) }
    body = switch step {
    case .look: look()
    case .agents: agents()
    case .permissions: permissions()
    case .work: work()
    case .done: work()
    }
    needsLayout = true
  }

  private func stack() -> NSStackView {
    let view = NSStackView()
    view.orientation = .vertical
    view.alignment = .leading
    view.spacing = 14
    return view
  }

  private func look() -> NSView {
    guard let app else { return Surface() }
    let content = stack()
    let prefs = app.workspace.p
    func wide(_ child: NSView) {
      content.addArrangedSubview(child)
      child.widthAnchor.constraint(equalTo: content.widthAnchor).isActive = true
    }
    content.addArrangedSubview(style.label("Light or dark", -1, nil, .medium))
    wide(AppearanceModeCards(prefs) { [weak self] mode in
      self?.applyLook { $0.mode = mode }
    })
    if !prefs.look.hasModes {
      content.addArrangedSubview(style.label("This theme has one appearance.", -3, style.muted))
    }
    content.addArrangedSubview(style.label("Colors", -1, nil, .medium))
    #if !FOX_STORE
      if let ghostty {
        let active = prefs.importedTerminalLook == ghostty
        let sample = ghostty.apply(to: style.terminalTheme)
        let swatches = NSStackView(views: (sample.ansi ?? []).prefix(8).map { rgb in
          let view = Surface()
          view.paint(NSColor(rgb: Int(rgb)), 2)
          view.widthAnchor.constraint(equalToConstant: 8).isActive = true
          view.heightAnchor.constraint(equalToConstant: 12).isActive = true
          return view
        })
        swatches.spacing = 3
        let spacer = Surface()
        spacer.setContentHuggingPriority(.defaultLow, for: .horizontal)
        let row = NSStackView(views: [swatches, style.label("Ghostty · Terminal colors", -2), spacer,
          button(active ? "Undo" : "Use my Ghostty look") { [weak self] in
            self?.applyLook { $0.importedTerminalLook = active ? nil : ghostty }
          }])
        row.orientation = .horizontal
        row.alignment = .centerY
        row.spacing = 8
        wide(row)
      }
    #endif
    let gallery = AppearanceThemeCards(prefs) { [weak self] theme in
      self?.applyLook { $0.look = theme }
    }
    let border = Surface()
    border.paint(style.canvas, 16, style.line)
    border.addSubview(gallery)
    gallery.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      gallery.leadingAnchor.constraint(equalTo: border.leadingAnchor, constant: 1),
      gallery.trailingAnchor.constraint(equalTo: border.trailingAnchor, constant: -1),
      gallery.topAnchor.constraint(equalTo: border.topAnchor, constant: 1),
      gallery.bottomAnchor.constraint(equalTo: border.bottomAnchor, constant: -1),
    ])
    border.heightAnchor.constraint(equalToConstant: 320).isActive = true
    wide(border)
    let privacy = style.label("Fox sends no usage data from this computer.", -3, style.muted)
    privacy.alignment = .center
    wide(privacy)
    return viewport(content)
  }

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
    let focused = (window?.firstResponder as? AppearanceCard)?.accessibilityLabel()
    let offset = themeCards?.contentView.bounds.origin
    self.style = style
    appearance = style.appearance
    paint(style.canvas)
    heading.textColor = style.text
    heading.font = style.font(15, .semibold)
    sentence.textColor = style.muted
    sentence.font = style.font(1)
    render()
    layoutSubtreeIfNeeded()
    themeCards?.layoutSubtreeIfNeeded()
    if let offset, let themeCards {
      themeCards.contentView.scroll(to: offset)
      themeCards.reflectScrolledClipView(themeCards.contentView)
    }
    if let focused, let card = descendant(of: self, as: AppearanceCard.self, named: focused) {
      window?.makeFirstResponder(card)
    }
  }

  private var themeCards: AppearanceThemeCards? {
    body.flatMap { descendant(of: $0, as: AppearanceThemeCards.self) }
  }

  private func descendant<View: NSView>(
    of root: NSView, as type: View.Type, named name: String? = nil
  ) -> View? {
    if let match = root as? View, name == nil || match.accessibilityLabel() == name { return match }
    return root.subviews.lazy.compactMap { self.descendant(of: $0, as: type, named: name) }.first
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
      agentsExpanded = more
      previewAgents = model
      render()
    }
  #endif

  private func agents() -> NSView {
    #if !FOX_STORE
      checkPermissions()
      if let model = previewAgents {
        return agentColumns(NSHostingView(rootView: AgentSetupPage(model: model, embedded: true)))
      }
      if let setup = nativeAgentSetup {
        let host = setup.firstRunAgents(onSummary: { [weak self] ready, expanded in
          guard let self, step == .agents else { return }
          readyAgentCount = ready
          agentsExpanded = expanded
          sentence.stringValue = stepDescription
          skipButton?.isHidden = ready > 0
          footer.arrangedSubviews.last.flatMap { $0 as? NSButton }?.isEnabled = ready > 0
          if let columns = body as? OnboardingAgentColumns {
            columns.expanded = expanded
            columns.needsLayout = true
          }
          needsLayout = true
        }) { [weak self] view in
          guard let self, step == .agents else { return }
          setBody(agentColumns(view))
        }
        return agentColumns(host)
      }
    #endif
    let content = stack()
    content.edgeInsets = NSEdgeInsets(top: 12, left: 14, bottom: 12, right: 14)
    for provider in app?.workspace.providers ?? [] {
      let row = NSStackView(views: [
        ProviderLogo.view(provider.icon(style)),
        style.label(provider.title, -1, nil, .semibold),
        style.label(provider.acceptsMessages ? "Ready" : "Not set up", -3, style.muted),
      ])
      row.spacing = 12
      content.addArrangedSubview(row)
    }
    if content.arrangedSubviews.isEmpty {
      content.addArrangedSubview(style.label("No agents are configured on this computer.", -1))
    }
    return agentColumns(content)
  }

  private func setBody(_ view: NSView) {
    body?.removeFromSuperview()
    body = view
    needsLayout = true
  }

  private func agentColumns(_ hosted: NSView) -> NSView {
    hosted.paint(style.panel, 16, style.line)
    guard steps.contains(.permissions) else { return hosted }
    let tile = permissionsTile()
    let pair = OnboardingAgentColumns(hosted, tile)
    pair.expanded = agentsExpanded
    return pair
  }

  private func permissionsTile() -> NSView {
    let tile = stack()
    tile.alignment = .centerX
    tile.spacing = 10
    tile.edgeInsets = NSEdgeInsets(top: 18, left: 16, bottom: 18, right: 16)
    tile.paint(style.panel, 16, style.line)
    let icon = NSImageView(image: NSImage(systemSymbolName: "hand.raised",
      accessibilityDescription: nil) ?? NSImage())
    icon.contentTintColor = style.accent
    icon.paint(style.accent.withAlphaComponent(0.12), 14)
    icon.widthAnchor.constraint(equalToConstant: 54).isActive = true
    icon.heightAnchor.constraint(equalToConstant: 54).isActive = true
    tile.addArrangedSubview(icon)
    tile.addArrangedSubview(style.label("Permissions of this Mac", 0, nil, .semibold))
    let state: String
    #if FOX_STORE
      state = ""
    #else
      let granted = guidedRows.filter { permissionState[$0.id] == "Granted" }.count
      state = granted == 0 ? "None granted yet" : "\(granted) of \(guidedRows.count) granted"
    #endif
    tile.addArrangedSubview(style.label(state, -1, style.muted))
    let purpose = NSTextField(wrappingLabelWithString: "Agents can then use your apps and read your folders. You decide what to allow.")
    purpose.alignment = .center
    purpose.font = style.font(-2)
    purpose.textColor = style.muted
    tile.addArrangedSubview(purpose)
    purpose.widthAnchor.constraint(equalTo: tile.widthAnchor, constant: -32).isActive = true
    tile.addArrangedSubview(button("Grant", accent: true, compact: true) { [weak self] in
      guard let self else { return }
      #if !FOX_STORE
        permissionPage = guidedRows.firstIndex { permissionState[$0.id] != "Granted" } ?? guidedRows.count
      #endif
      move(to: .permissions)
    })
    return tile
  }

  private func permissions() -> NSView {
    let content = stack()
    #if !FOX_STORE
      if let helper = permissionHelper as? EnginePermissions {
        helper.resumeFocus = progress.permission
        helper.advanceAutomatically = false
      }
      let rows = guidedRows
      let row = rows.indices.contains(permissionPage) ? rows[permissionPage] : nil
      let progressRow = NSStackView(views: [
        style.label("Let Fox use your Mac", -2, style.muted),
        Surface(),
        style.label("Step \(min(permissionPage + 1, rows.count + 1)) of \(rows.count + 1)", -3, style.muted),
      ])
      content.addArrangedSubview(progressRow)
      progressRow.widthAnchor.constraint(equalTo: content.widthAnchor).isActive = true
      content.addArrangedSubview(style.label(row?.name ?? "See it work", 9, nil, .semibold))
      content.addArrangedSubview(style.label(row?.purpose ?? "Fox opens a small test window and tries to read its title.", 0, style.muted))
      if let row {
        let description = row.id == "microphone"
          ? "Open Microphone in System Settings and turn on Fox so you can dictate in chat."
          : row.source == "app" ? "Allow Fox when macOS asks, then return here."
          : "Fox shows a small card. Drag the Fox icon from it into the list."
        let instructions = NSTextField(wrappingLabelWithString: description)
        instructions.textColor = style.muted
        instructions.font = style.font()
        if row.id != "notifications" {
          content.addArrangedSubview(instructions)
          instructions.widthAnchor.constraint(equalTo: content.widthAnchor).isActive = true
        }
        let drawing = OnboardingPermissionDrawing(style: style, title: row.name, symbol: row.symbol,
          browserPrompt: false)
        if row.id != "notifications" {
          content.addArrangedSubview(drawing)
          drawing.widthAnchor.constraint(equalTo: content.widthAnchor).isActive = true
          content.setCustomSpacing(46, after: drawing)
        }
        let state = permissionState[row.id] ?? "Not granted"
        let actions = NSStackView(views: [
          button(state == "Granted" ? "Continue" : row.id == "accessibility" ? "Allow screen control" : "Grant", accent: true) { [weak self] in
            guard let self else { return }
            if state == "Granted" { nextPermission() }
            else {
              progress.permission = row.id
              permissionHelper?.open(start: row.id)
            }
          },
          button("Skip") { [weak self] in self?.nextPermission() },
          style.label(state, -2, state == "Granted" ? style.green : style.muted),
        ])
        actions.spacing = 10
        content.addArrangedSubview(actions)
      } else {
        if let testResult { content.addArrangedSubview(style.label(testResult, -1, style.muted)) }
        let control = button(controlOn ? "Turn off" : "Turn on") { [weak self] in self?.toggleControl() }
        control.isEnabled = controlAvailable
        let test = button("Run the test", accent: true, compact: true) { [weak self] in self?.runPermissionTest() }
        test.isEnabled = controlAvailable && controlOn && permissionTest == nil
        content.addArrangedSubview(NSStackView(views: [control, test]))
      }
      content.addArrangedSubview(button("Back") { [weak self] in
        guard let self else { return }
        if permissionPage == 0 { move(to: .agents) }
        else { permissionPage -= 1; progress.permission = rows[permissionPage].id; render() }
      })
      if row == nil {
        content.addArrangedSubview(button("Done") { [weak self] in self?.move(to: .agents) })
      }
      checkPermissions()
    #endif
    return viewport(content)
  }

  #if !FOX_STORE
    private func nextPermission() {
      permissionPage = min(permissionPage + 1, guidedRows.count)
      progress.permission = guidedRows.indices.contains(permissionPage) ? guidedRows[permissionPage].id : nil
      render()
    }

    private func toggleControl() {
      guard let server = app?.workspace.server as? RemoteServer else { return }
      Task {
        do {
          if controlOn { try await server.turnOffMacComputerControl() }
          else { _ = try await server.turnOnMacComputerControl() }
          checkPermissions()
        } catch { app?.workspace.report(error.localizedDescription) }
      }
    }

    private func runPermissionTest() {
      guard let server = app?.workspace.server as? RemoteServer, permissionTest == nil else { return }
      testResult = "Checking computer control…"
      permissionTest = Task { [weak self] in
        let reason: String
        do {
          let title = try await server.testMacComputerControl()
          reason = title.map { "Test passed. Fox can see \($0)." } ?? "Fox couldn’t see the test window."
        } catch { reason = error.localizedDescription }
        guard let self, !Task.isCancelled else { return }
        testResult = reason
        permissionTest = nil
        render()
      }
      render()
    }
  #endif

  #if !FOX_STORE
    func checkPermissions() {
      guard step == .permissions || step == .agents, let permissionHelper else { return }
      permissionRefresh?.cancel()
      permissionRefresh = Task { [weak self] in
        let state = await permissionHelper.states()
        let controls = try? await (self?.app?.workspace.server as? RemoteServer)?.macControlStatus()
        guard let self, !Task.isCancelled, step == .permissions || step == .agents else { return }
        let on = controls?.computerApproved == true
        let available = controls != nil && app?.localSetup?.hasComputerChannel == true
        guard state != permissionState || on != controlOn || available != controlAvailable else { return }
        permissionState = state
        controlOn = on
        controlAvailable = available
        render()
      }
    }
  #endif

  private func work() -> NSView {
    let content = stack()
    let card = stack()
    card.spacing = 6
    card.edgeInsets = NSEdgeInsets(top: 12, left: 14, bottom: 12, right: 14)
    card.paint(style.panel, 16, style.line)
    func line(_ title: String, control: NSView? = nil) {
      let label = NSTextField(wrappingLabelWithString: title)
      label.font = style.font(-1)
      label.textColor = style.muted
      let row = NSStackView(views: [label])
      row.spacing = 12
      row.alignment = .centerY
      if let control { row.addArrangedSubview(control) }
      card.addArrangedSubview(row)
      row.widthAnchor.constraint(equalTo: card.widthAnchor, constant: -28).isActive = true
    }
    func rule() {
      let border = Surface()
      border.paint(style.line)
      card.addArrangedSubview(border)
      border.heightAnchor.constraint(equalToConstant: 1).isActive = true
      border.widthAnchor.constraint(equalTo: card.widthAnchor, constant: -28).isActive = true
    }
    if step == .done || importBusy || importCandidates?.isEmpty == true || !importNote.isEmpty {
      if !importNote.isEmpty { line(importNote) }
      for entry in importSummary { line(entry) }
    } else if importCandidates == nil {
      let choose = button("Choose projects", compact: true) { [weak self] in self?.importWork() }
      choose.isEnabled = app?.workspace.server is RemoteServer
      line("Fox copies your Codex and Claude Code projects, with their chats of the last 30 days.", control: choose)
    }
    if let candidates = importCandidates, !candidates.isEmpty {
      let pickable = candidates.filter { !$0.alreadyImported }
      let all = importSelection.count == pickable.count
      line("\(importSelection.count) of \(pickable.count) selected",
        control: button(all ? "Select none" : "Select all", compact: true) { [weak self] in
          self?.importSelection = all ? [] : Set(pickable.map(\.path))
          self?.render()
        })
      for candidate in candidates {
        let choice = style.button(candidate.title) { [weak self] in
          guard let self else { return }
          if importSelection.remove(candidate.path) == nil { importSelection.insert(candidate.path) }
          render()
        }
        choice.setButtonType(.switch)
        choice.isBordered = true
        choice.state = importSelection.contains(candidate.path) ? .on : .off
        choice.isEnabled = !candidate.alreadyImported && !importBusy
        choice.setAccessibilityLabel(candidate.title + ", \(candidate.threadCount) chats")
        let path = style.label(candidate.path, -4, style.muted)
        path.lineBreakMode = .byTruncatingMiddle
        path.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        let count = style.label(candidate.alreadyImported ? "Imported" : "\(candidate.threadCount)", -2, style.muted)
        let row = NSStackView(views: [choice, path, count])
        row.spacing = 9
        card.addArrangedSubview(row)
        row.widthAnchor.constraint(equalTo: card.widthAnchor, constant: -28).isActive = true
      }
    }
    #if !FOX_STORE
      rule()
      line("Older chats and chats from other apps", control: button("Import more chats", compact: true) { [weak self] in
        guard let self, let app else { return }
        guard !importBusy else { return }
        app.workspace.openWorkLibrary(.importing)
      })
      if app?.destination?.local == true || preview {
        rule()
        line("Optional: use Fox in the browser of your phone", control: button("Pair a phone or tablet", compact: true) { [weak self] in
          self?.pairPhone()
        })
      }
    #endif
    content.addArrangedSubview(card)
    card.widthAnchor.constraint(equalTo: content.widthAnchor).isActive = true
    return viewport(content)
  }

  #if !FOX_STORE
    private func pairPhone() {
      guard let app, let server = app.workspace.server as? RemoteServer, app.main.attachedSheet == nil
      else { return }
      Task {
        do {
          let address = try await server.phonePairingAddress()
          guard app.firstRun === self, app.main.attachedSheet == nil else { return }
          let chooser = NSAlert()
          chooser.messageText = "Phone pairing"
          let routes = PhonePairingCard(style: style, tailscaleReady: address != nil)
          chooser.accessoryView = routes
          chooser.addButton(withTitle: "Continue")
          chooser.addButton(withTitle: "Cancel")
          let response = await chooser.beginSheetModal(for: app.main)
          guard response == .alertFirstButtonReturn, app.firstRun === self else { return }
          guard let address, routes.connection?.indexOfSelectedItem == 1 else {
            let alert = NSAlert()
            alert.messageText = "Pair a phone or tablet"
            alert.informativeText = "This Mac is listening only on its own address. A shared Tailscale address is needed to pair a phone."
            alert.addButton(withTitle: "Done")
            alert.beginSheetModal(for: app.main, completionHandler: nil)
            return
          }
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
          alert.beginSheetModal(for: app.main) { [weak self] answer in
            Task {
              try? await server.closePhonePairingLink(link.id)
              if answer == .alertSecondButtonReturn { self?.pairPhone() }
            }
          }
        } catch {
          importNote = error.localizedDescription
          render()
        }
      }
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
            let existing = candidate.projectId ?? app.workspace.shell.projects.first { $0.path == candidate.path }?.id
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

  private func viewport(_ content: NSStackView) -> NSView {
    let scroll = NSScrollView()
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    scroll.scrollerStyle = .overlay
    let document = Surface()
    document.addSubview(content)
    content.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      content.topAnchor.constraint(equalTo: document.topAnchor, constant: 12),
      content.leadingAnchor.constraint(equalTo: document.leadingAnchor, constant: 12),
      content.trailingAnchor.constraint(equalTo: document.trailingAnchor, constant: -12),
    ])
    scroll.documentView = document
    return scroll
  }

  override func layout() {
    super.layout()
    let width = min(step == .agents ? 720 : 552, bounds.width - 48)
    let x = floor((bounds.width - width) / 2)
    let vertical = switch step {
    case .look: 0.116
    case .work: 0.293
    case .agents: agentsExpanded ? 0.117 : 0.268
    default: 0.26
    }
    let y = max(48, floor(bounds.height * vertical))
    let trackWidth = track.fittingSize.width
    let footerWidth = footer.fittingSize.width
    track.isHidden = step == .permissions
    heading.isHidden = step == .permissions
    sentence.isHidden = step == .permissions
    put(track, floor(bounds.midX - trackWidth / 2), 21, trackWidth, 20)
    if let closeButton { put(closeButton, bounds.width - 51, 17, 30, 28) }
    put(heading, x, y, width, 38)
    put(sentence, x, y + 43, width, 38)
    if let body {
      let top: CGFloat = step == .permissions ? 100 : y + 77
      put(body, x, top, width, max(0, bounds.height - top - (step == .permissions ? 48 : 109)))
      if let scroll = body as? NSScrollView, let document = scroll.documentView,
        let stack = document.subviews.first as? NSStackView {
        document.setFrameSize(.init(width: scroll.contentSize.width,
          height: max(scroll.contentSize.height, stack.fittingSize.height + 24)))
      }
    }
    put(footer, floor(bounds.midX - footerWidth / 2), bounds.height - 100, footerWidth, 36)
    if let skipButton { put(skipButton, bounds.midX - 120, bounds.height - 59, 240, 25) }
  }

  override func cancelOperation(_ sender: Any?) {
    guard !importBusy, let index = steps.firstIndex(of: step), steps.indices.contains(index + 1),
      step != .work
    else { return }
    move(to: step == .permissions ? .agents : step == .agents ? .work : steps[index + 1])
  }
}

@MainActor private final class OnboardingAgentColumns: OverlayScroll {
  private let columns = Surface()
  private let agents: NSView
  private let permissions: NSView
  var expanded = false

  init(_ agents: NSView, _ permissions: NSView) {
    self.agents = agents
    self.permissions = permissions
    super.init(frame: .zero)
    drawsBackground = false
    hasVerticalScroller = true
    documentView = columns
    columns.addSubview(agents)
    columns.addSubview(permissions)
  }

  required init?(coder: NSCoder) { fatalError() }

  override func layout() {
    super.layout()
    let width = contentSize.width
    let compact = width < 520
    let tileWidth = compact ? width : floor(width * 0.355)
    let tileHeight: CGFloat = 260
    let agentHeight: CGFloat = expanded ? 525 : 272
    let height = compact ? agentHeight + 14 + tileHeight : max(tileHeight, agentHeight)
    columns.setFrameSize(NSSize(width: width, height: height))
    if compact {
      columns.put(agents, 0, 0, width, agentHeight)
      columns.put(permissions, 0, agentHeight + 14, tileWidth, tileHeight)
    } else {
      let left = width - tileWidth - 16
      columns.put(agents, 0, 0, left, agentHeight)
      columns.put(permissions, left + 16, 0, tileWidth, tileHeight)
    }
  }
}
