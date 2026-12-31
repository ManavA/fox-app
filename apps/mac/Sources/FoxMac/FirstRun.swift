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
  private weak var activeHeading: NSTextField?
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
    private var permissionPage = -1
    private var includesMicrophone = false
    private var permissionSystem = ProcessInfo.processInfo.operatingSystemVersion

    private var permissionRows: [EnginePermissions.Row] {
      EnginePermissions.rows(system: permissionSystem).filter { $0.id != "full-disk-access" }
    }

    func showPermissionPreview(system: OperatingSystemVersion? = nil, granted: Set<String> = [],
      permission: String? = nil, summary: Bool = false
    ) {
      guard preview else { return }
      if let system { permissionSystem = system }
      permissionState = Dictionary(uniqueKeysWithValues: granted.map { ($0, "Granted") })
      controlOn = granted.contains("accessibility")
      controlAvailable = true
      if let permission {
        includesMicrophone = permission == "microphone"
        permissionPage = guidedRows.firstIndex { $0.id == permission } ?? permissionPage
      } else if summary {
        permissionPage = guidedRows.count + 1
      }
      render()
    }

    private var guidedRows: [EnginePermissions.Row] {
      let rows = permissionRows
      let order = ["accessibility", "screen-recording"] + (includesMicrophone ? ["microphone"] : [])
        + ["notifications"]
      return order.compactMap { id in rows.first { $0.id == id } }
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
    heading = FirstRunHeading("", font: style.font(15, .semibold), color: style.text)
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
      includesMicrophone = progress.permission == "microphone"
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
    if window?.isKeyWindow == true {
      layoutSubtreeIfNeeded()
      let currentHeading = activeHeading ?? heading
      if window?.makeFirstResponder(currentHeading) == true {
        NSAccessibility.post(element: currentHeading, notification: .focusedUIElementChanged)
      }
    }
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

  private func button(_ text: String, accent: Bool = false, icon: String? = nil, compact: Bool = false, plain: Bool = false, _ action: @escaping () -> Void) -> ActionButton {
    let button = style.button(text, icon, action)
    button.font = style.font(-1, .medium)
    button.isBordered = false
    button.heightAnchor.constraint(equalToConstant: compact ? 27 : 36).isActive = true
    if !plain, icon == nil {
      button.widthAnchor.constraint(
        greaterThanOrEqualToConstant: ceil((button.title as NSString).size(withAttributes: [.font: button.font!]).width) + 28
      ).isActive = true
    }
    if accent {
      button.keyEquivalent = "\r"
      button.isBordered = false
      button.paint(style.accent, compact || step == .permissions ? 7 : 18)
      button.contentTintColor = style.onAccent
      button.widthAnchor.constraint(greaterThanOrEqualToConstant: compact ? 58 : step == .permissions ? 178 : 208).isActive = true
    }
    if !accent && !plain {
      button.paint(style.canvas, icon == nil ? 8 : 18, style.line)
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
      #if !FOX_STORE
        if step == .permissions { previousPermission(); return }
      #endif
      finish()
    }
    closeButton?.isEnabled = !importBusy
    closeButton?.isHidden = step != .permissions && !progress.hasRecord
    activeHeading = nil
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
      dot.paint(current == item ? style.accent : offset < marker ? style.accent.withAlphaComponent(0.45) : style.line.withAlphaComponent(0.38), 3)
      dot.widthAnchor.constraint(equalToConstant: current == item ? 28 : 12).isActive = true
      dot.heightAnchor.constraint(equalToConstant: 6).isActive = true
      track.addArrangedSubview(dot)
    }
    if index > 0 && step != .permissions {
      let back = button("Back", icon: "arrow.left") { [weak self] in
        guard let self else { return }
        move(to: step == .work ? .agents : steps[index - 1])
      }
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
    if let skipButton {
      skipButton.attributedTitle = NSAttributedString(string: skipButton.title,
        attributes: [.font: style.font(-1), .foregroundColor: style.muted])
    }
    skipButton?.isEnabled = !importBusy
    skipButton?.isHidden = (step == .agents && (readyAgentCount ?? 0) > 0)
      || (step == .work && importCandidates?.isEmpty == true)
    let next = button(
      step == .done ? (chosenProject == nil ? "Start" : "Start a new chat")
        : step == .work ? (importCandidates?.isEmpty == true ? "Start a new chat"
          : importCandidates == nil ? "Import projects and chats" : "Import chats") : "Continue",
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
      || !importSelection.isEmpty || (importCandidates == nil && app?.workspace.server is RemoteServer))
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
    let modes = AppearanceModeCards(prefs) { [weak self] mode in
      self?.applyLook { $0.mode = mode }
    }
    wide(modes)
    content.setCustomSpacing(23, after: modes)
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
    border.paint(style.canvas, 16, style.line.withAlphaComponent(0.62))
    border.addSubview(gallery)
    gallery.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      gallery.leadingAnchor.constraint(equalTo: border.leadingAnchor, constant: 1),
      gallery.trailingAnchor.constraint(equalTo: border.trailingAnchor, constant: -1),
      gallery.topAnchor.constraint(equalTo: border.topAnchor, constant: 1),
      gallery.bottomAnchor.constraint(equalTo: border.bottomAnchor, constant: -1),
    ])
    border.heightAnchor.constraint(equalToConstant: 316).isActive = true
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
            columns.hasReadyAgent = ready > 0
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
    #if FOX_STORE
      return hosted
    #else
      guard steps.contains(.permissions) else { return hosted }
      let tile = permissionsTile()
      let pair = OnboardingAgentColumns(hosted, tile)
      pair.paint(style.canvas, 16, style.line)
      pair.expanded = agentsExpanded
      pair.hasReadyAgent = (readyAgentCount ?? 0) > 0
      return pair
    #endif
  }

  #if !FOX_STORE
    private func permissionsTile() -> NSView {
      let tile = stack()
      tile.alignment = .centerX
      tile.spacing = 13
      tile.edgeInsets = NSEdgeInsets(top: 18, left: 16, bottom: 18, right: 16)
      tile.paint(style.panel, 16, style.line)
      let granted = permissionRows.filter { permissionState[$0.id] == "Granted" }.count
      let complete = granted == permissionRows.count && controlOn
      let state = complete ? "All \(granted) granted"
        : granted == 0 ? "None granted yet" : "\(granted) of \(permissionRows.count) granted"
      let symbol = complete ? "checkmark" : "hand.raised"
      let icon = NSImageView(image: NSImage(systemSymbolName: symbol,
        accessibilityDescription: nil)?.withSymbolConfiguration(.init(pointSize: 28, weight: .medium)) ?? NSImage())
      icon.contentTintColor = complete ? .white : style.accent
      icon.paint(complete ? style.green : style.accent.withAlphaComponent(0.12), 14)
      icon.widthAnchor.constraint(equalToConstant: 54).isActive = true
      icon.heightAnchor.constraint(equalToConstant: 54).isActive = true
      tile.addArrangedSubview(icon)
      tile.addArrangedSubview(style.label("Permissions of this Mac", 0, nil, .semibold))
      tile.addArrangedSubview(style.label(state, -1, style.muted))
      let purpose = NSTextField(wrappingLabelWithString: "Agents can then use your apps and read your folders without a question each time.")
      purpose.alignment = .center
      purpose.font = style.font(-2)
      purpose.textColor = style.muted
      tile.addArrangedSubview(purpose)
      purpose.widthAnchor.constraint(equalTo: tile.widthAnchor, constant: -32).isActive = true
      tile.addArrangedSubview(button(complete ? "Show" : "Grant", accent: !complete, compact: true, plain: complete) { [weak self] in
        guard let self else { return }
        permissionPage = complete ? guidedRows.count + 1 : controlOn
          ? guidedRows.firstIndex { permissionState[$0.id] != "Granted" } ?? guidedRows.count
          : -1
        move(to: .permissions)
      })
      return tile
    }
  #endif

  private func permissions() -> NSView {
    let content = stack()
    #if !FOX_STORE
      if let helper = permissionHelper as? EnginePermissions {
        helper.resumeFocus = progress.permission
        helper.advanceAutomatically = false
      }
      let rows = guidedRows
      if permissionPage > rows.count { return permissionSummary() }
      let row = rows.indices.contains(permissionPage) ? rows[permissionPage] : nil
      let isApproval = permissionPage < 0
      let total = rows.count + 2
      let marks = NSStackView(views: (0..<total).map { index in
        let dot = Surface()
        dot.paint(index == permissionPage + 1 ? style.text
          : index < permissionPage + 1 ? style.green : style.line.withAlphaComponent(0.45), 4)
        dot.widthAnchor.constraint(equalToConstant: 7).isActive = true
        dot.heightAnchor.constraint(equalToConstant: 7).isActive = true
        return dot
      })
      marks.spacing = 6
      let spacer = Surface()
      let progressRow = NSStackView(views: [
        style.label("Let Fox use your Mac", -2, style.muted),
        spacer,
        style.label("Step \(permissionPage + 2) of \(total)", -3, style.muted),
        marks,
      ])
      progressRow.alignment = .centerY
      content.addArrangedSubview(progressRow)
      progressRow.widthAnchor.constraint(equalTo: content.widthAnchor).isActive = true
      let title = FirstRunHeading(row?.name ?? (isApproval ? "Let agents control this Mac" : "See it work"),
        font: style.font(9, .semibold), color: style.text)
      content.addArrangedSubview(title)
      activeHeading = title
      let explanation = switch row?.id {
      case "screen-recording": "This lets agents take pictures of windows."
      case "accessibility": "This lets agents read windows, click and type."
      default: row?.purpose ?? (isApproval
        ? "Agents in chats with Full access can then see the screen and use your apps, without asking for each step. A window with a Stop button stays on the screen meanwhile."
        : "Fox opens a small window of its own and reads its title, the way agents read your windows. It clicks nothing and reads nothing else.")
      }
      func wrapped(_ text: String, size: CGFloat = 0) {
        let label = NSTextField(wrappingLabelWithString: text)
        label.font = style.font(size)
        label.textColor = style.muted
        content.addArrangedSubview(label)
        label.widthAnchor.constraint(equalTo: content.widthAnchor).isActive = true
      }
      wrapped(explanation)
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
          content.setCustomSpacing(64, after: drawing)
        }
        let state = permissionState[row.id] ?? "Not granted"
        let action = switch row.id {
        case "accessibility": "Allow screen control"
        case "screen-recording": "Allow screen recording"
        case "microphone": "Allow microphone"
        default: "Allow notifications"
        }
        let actions = NSStackView(views: [
          button(state == "Granted" ? "Continue" : action, accent: true) { [weak self] in
            guard let self else { return }
            if state == "Granted" { nextPermission() }
            else {
              progress.permission = row.id
              permissionHelper?.open(start: row.id)
            }
          },
          button("Skip", plain: true) { [weak self] in
            self?.nextPermission()
          },
        ])
        actions.spacing = 10
        content.addArrangedSubview(actions)
        switch row.id {
        case "screen-recording": wrapped("If you skip this, agents cannot see pictures and drawn content, only text and buttons.", size: -2)
        case "accessibility": wrapped("If you skip this, agents cannot read or control apps on this Mac.", size: -2)
        case "microphone": wrapped("If you skip this, you can still type in chat.", size: -2)
        default: wrapped("If you skip this, Fox will not send system notifications.", size: -2)
        }
      } else if isApproval {
        let allow = button(controlOn ? "Continue" : "Turn on", accent: true, compact: true) { [weak self] in
          guard let self else { return }
          if controlOn { nextPermission() }
          else { toggleControl(advance: true) }
        }
        allow.isEnabled = controlAvailable || preview
        if let description = content.arrangedSubviews.last { content.setCustomSpacing(52, after: description) }
        content.addArrangedSubview(NSStackView(views: [allow, button("Skip", plain: true) { [weak self] in
          self?.nextPermission()
        }]))
        wrapped("If you skip this, agents cannot see or use your apps.", size: -2)
      } else {
        if let testResult { wrapped(testResult, size: -1) }
        let test = button("Run the test", accent: true, compact: true) { [weak self] in self?.runPermissionTest() }
        test.isEnabled = (controlAvailable && controlOn || preview) && permissionTest == nil
        let skip = button(testResult == nil ? "Skip" : "Continue", plain: true) { [weak self] in
          self?.nextPermission()
        }
        if let description = content.arrangedSubviews.last { content.setCustomSpacing(52, after: description) }
        content.addArrangedSubview(NSStackView(views: [test, skip]))
      }
      if !isApproval {
        content.addArrangedSubview(button("Back", plain: true) { [weak self] in self?.previousPermission() })
      }
      checkPermissions()
    #endif
    return viewport(content)
  }

  #if !FOX_STORE
    private func permissionSummary() -> NSView {
      let content = stack()
      let missing = permissionRows.filter { permissionState[$0.id] != "Granted" }
      let canControl = controlOn && !missing.contains { ["accessibility", "screen-recording"].contains($0.id) }
      let complete = missing.isEmpty && canControl
      content.addArrangedSubview(style.label("Let Fox use your Mac", -2, style.muted))
      let title = FirstRunHeading(complete ? "All set" : "Done for now",
        font: style.font(9, .semibold), color: style.text)
      content.addArrangedSubview(title)
      activeHeading = title
      let description = NSTextField(wrappingLabelWithString: canControl
        ? "Agents can use this computer in chats with Full access."
        : "Agents can use your apps once the steps below are done. You can also grant these in Settings.")
      description.font = style.font()
      description.textColor = style.muted
      content.addArrangedSubview(description)
      description.widthAnchor.constraint(equalTo: content.widthAnchor).isActive = true
      func add(_ row: NSStackView) {
        row.alignment = .centerY
        row.edgeInsets = NSEdgeInsets(top: 6, left: 12, bottom: 6, right: 12)
        row.paint(style.panel, 8, style.line)
        content.addArrangedSubview(row)
        row.widthAnchor.constraint(equalTo: content.widthAnchor).isActive = true
      }
      if !controlOn {
        add(NSStackView(views: [style.label("Computer control", -1), Surface(),
          button("Set up", compact: true) { [weak self] in
            self?.permissionPage = -1
            self?.render()
          },
        ]))
      }
      for permission in missing {
        let setup = button("Set up", compact: true) { [weak self] in
          guard let self else { return }
          includesMicrophone = permission.id == "microphone"
          permissionPage = guidedRows.firstIndex { $0.id == permission.id } ?? guidedRows.count
          progress.permission = permission.id
          render()
        }
        setup.setAccessibilityLabel("Set up " + permission.name)
        add(NSStackView(views: [style.label(permission.name, -1), Surface(), setup]))
      }
      if canControl {
        let prompt = "Open the calculator, work out 18% of 240 and tell me the result."
        let tryIt = button("Open in a new chat", compact: true) { [weak self] in
          guard let self, let app else { return }
          finish()
          app.workspace.newChat(chosenProject)
          guard let chat = app.workspace.focused else { return }
          chat.editor.string = prompt
          chat.editor.didChangeText()
        }
        content.addArrangedSubview(style.label("Something to try first", -2, style.muted))
        content.addArrangedSubview(style.label(prompt, -1))
        content.addArrangedSubview(tryIt)
        content.addArrangedSubview(style.label("Choose Full access in that chat before you send it.", -2, style.muted))
      }
      content.addArrangedSubview(button("Done", accent: true, compact: true) { [weak self] in self?.move(to: .agents) })
      checkPermissions()
      return viewport(content)
    }

    private func previousPermission() {
      guard permissionPage >= 0 else { move(to: .agents); return }
      permissionPage -= 1
      progress.permission = guidedRows.indices.contains(permissionPage) ? guidedRows[permissionPage].id : nil
      render()
    }

    private func nextPermission() {
      permissionPage = min(permissionPage + 1, guidedRows.count)
      if permissionPage == guidedRows.count && !preview
        && (!controlOn || permissionState["accessibility"] != "Granted") {
        permissionPage += 1
      }
      progress.permission = guidedRows.indices.contains(permissionPage) ? guidedRows[permissionPage].id : nil
      render()
    }

    private func toggleControl(advance: Bool = false) {
      if preview && advance { nextPermission(); return }
      guard let server = app?.workspace.server as? RemoteServer else { return }
      Task {
        do {
          if controlOn { try await server.turnOffMacComputerControl() }
          else {
            let approved = try await server.turnOnMacComputerControl()
            if advance, approved, step == .permissions, permissionPage < 0 {
              controlOn = true
              nextPermission()
            }
          }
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
      border.paint(style.line)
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
      line("Older chats, and chats from the ChatGPT and Claude websites", control: button("Import more chats", compact: true) { [weak self] in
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

  private func viewport(_ content: NSStackView) -> NSView {
    let scroll = OverlayScroll()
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
    put(track, floor(bounds.midX - trackWidth / 2), 12, trackWidth, 20)
    if let closeButton { put(closeButton, bounds.width - 51, 17, 30, 28) }
    put(heading, x, y, width, 38)
    put(sentence, x, y + 46, width, 38)
    if let body {
      let top: CGFloat = step == .permissions ? 111 : y + (step == .agents ? 87 : 77)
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
  var hasReadyAgent = false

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
    let agentHeight: CGFloat = expanded ? 550 : hasReadyAgent ? 248 : 292
    let height = compact ? agentHeight + 14 + tileHeight : max(tileHeight, agentHeight)
    columns.setFrameSize(NSSize(width: width, height: height + 8))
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
    paint(selected ? style.accent : style.canvas, 4, selected ? nil : style.line)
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
