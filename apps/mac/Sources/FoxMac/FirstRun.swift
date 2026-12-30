import AppKit
import FoxKit
#if !FOX_STORE
  import CoreImage.CIFilterBuiltins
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
  let style: Style
  private var heading: NSTextField
  private var sentence: NSTextField
  private let track = NSStackView()
  private let footer = NSStackView()
  private var skipButton: ActionButton?
  private var closeButton: ActionButton?
  private var body: NSView?
  private var task: Task<Void, Never>?
  private var importedProject: String?
  var chosenProject: String? { importedProject ?? progress.project }
  private var importCandidates: [AgentImportCandidate]?
  private var importSelection = Set<String>()
  private var importBusy = false
  private var importNote = ""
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
    private var permissionState = [String: String]()
    private var controlOn = false
    private var controlAvailable = false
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
    heading = style.label("", 15)
    sentence = NSTextField(wrappingLabelWithString: "")
    super.init(frame: .zero)
    appearance = app.workspace.appearance
    paint(style.canvas)
    heading.alignment = .center
    sentence.alignment = .center
    sentence.font = style.font(-1)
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
    render()
  }

  required init?(coder: NSCoder) { fatalError() }

  func move(to target: Step) {
    guard steps.contains(target), !importBusy else { return }
    #if !FOX_STORE
        if step == .agents && target != step { nativeAgentSetup?.leaveFirstRunAgents() }
      if step == .permissions && target != step {
        (permissionHelper as? EnginePermissions)?.advanceAutomatically = false
      }
    #endif
    step = target
    progress.move(to: target)
    render()
  }

  private func finish() {
    #if !FOX_STORE
      nativeAgentSetup?.leaveFirstRunAgents()
      (permissionHelper as? EnginePermissions)?.advanceAutomatically = false
    #endif
    progress.finish()
    app?.closeFirstRun(project: chosenProject)
  }

  private func button(_ text: String, accent: Bool = false, _ action: @escaping () -> Void) -> ActionButton {
    let button = style.button(text, nil, action)
    button.font = style.font(-1, .medium)
    button.bezelStyle = .rounded
    button.isBordered = true
    if accent {
      button.keyEquivalent = "\r"
      button.isBordered = false
      button.paint(style.accent, 16)
      button.contentTintColor = style.onAccent
      button.widthAnchor.constraint(greaterThanOrEqualToConstant: 208).isActive = true
      button.heightAnchor.constraint(equalToConstant: 32).isActive = true
    }
    button.widthAnchor.constraint(greaterThanOrEqualToConstant: 76).isActive = true
    return button
  }

  private var stepDescription: String {
    switch step {
    case .look: "Pick how it looks. You can change everything later in Settings."
    case .agents: "This is the one step you need for chatting. Fox works with the agents you already pay for."
    case .permissions: "Agents can use your apps once you allow it."
    case .work: "Continue the projects and chats you started in other apps."
    case .done: ""
    }
  }

  func render() {
    task?.cancel()
    #if !FOX_STORE
      permissionRefresh?.cancel()
    #endif
    skipButton?.removeFromSuperview()
    closeButton?.removeFromSuperview()
    skipButton = nil
    closeButton = style.button("Close setup", "xmark") { [weak self] in self?.finish() }
    closeButton?.isEnabled = !importBusy
    heading.stringValue = step == .agents && steps.contains(.permissions) ? "Agents and permissions" : step.title
    sentence.stringValue = stepDescription
    body?.removeFromSuperview()
    for stack in [track, footer] { for view in stack.arrangedSubviews { view.removeFromSuperview() } }
    let index = steps.firstIndex(of: step) ?? 0
    for (offset, item) in steps.enumerated() where item != .done {
      let dot = style.button(item.progressTitle) { [weak self] in self?.move(to: item) }
      dot.title = ""
      dot.setAccessibilityLabel("\(item.progressTitle), step \(offset + 1) of \(steps.count - 1)")
      dot.setAccessibilityValue(step == item ? "Current step" : offset < index ? "Previous step" : "Upcoming step")
      dot.isEnabled = !importBusy
      dot.paint(step == item ? style.accent : offset < index ? style.muted : style.line, 3)
      dot.widthAnchor.constraint(equalToConstant: step == item ? 28 : 12).isActive = true
      dot.heightAnchor.constraint(equalToConstant: 6).isActive = true
      track.addArrangedSubview(dot)
    }
    if index > 0 {
      footer.addArrangedSubview(button("Back") { [weak self] in
        guard let self else { return }
        move(to: steps[index - 1])
      })
    }
    if step == .look {
      skipButton = style.button("Skip setup") { [weak self] in self?.finish() }
    } else if step != .done {
      skipButton = style.button(step == .work ? "Start without importing" : "Skip this step") {
        [weak self] in
        guard let self else { return }
        if step == .work { finish() } else { move(to: steps[index + 1]) }
      }
    }
    skipButton?.isEnabled = !importBusy
    let next = button(
      step == .done ? "Start a new chat" : step == .work ? "Import projects and chats" : "Continue",
      accent: true
    ) { [weak self] in
      guard let self else { return }
      switch step {
      case .done: finish()
      case .work: importWork()
      default: move(to: steps[index + 1])
      }
    }
    next.isEnabled = !importBusy && (step != .work || (app?.workspace.server is RemoteServer))
    footer.addArrangedSubview(next)
    body = switch step {
    case .look: look()
    case .agents: agents()
    case .permissions: permissions()
    case .work: work()
    case .done: nil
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
    content.addArrangedSubview(style.label("Light or dark", 0, nil, .medium))
    let modes = NSStackView()
    modes.spacing = 12
    for mode in Mode.allCases {
      var sample = prefs
      sample.mode = mode
      let colors = Style(sample, offscreen: true)
      let tile = button(mode.rawValue) { [weak self] in
        self?.applyLook { $0.mode = mode }
      }
      tile.isBordered = false
      tile.paint(colors.panel, 8, prefs.mode == mode ? colors.accent : colors.line)
      tile.contentTintColor = colors.text
      tile.widthAnchor.constraint(equalToConstant: 114).isActive = true
      tile.heightAnchor.constraint(equalToConstant: 58).isActive = true
      tile.isEnabled = prefs.look.hasModes
      modes.addArrangedSubview(tile)
    }
    content.addArrangedSubview(modes)
    content.addArrangedSubview(style.label("Colors", 0, nil, .medium))
    content.addArrangedSubview(ThemePicker(prefs) { [weak self] theme in
      self?.applyLook { $0.look = theme }
    })
    return viewport(content)
  }

  private func applyLook(_ change: (inout Preferences) -> Void) {
    guard let app else { return }
    var value = app.workspace.p
    change(&value)
    app.workspace.apply(value)
    app.save()
  }

  private func agents() -> NSView {
    #if !FOX_STORE
      if let setup = nativeAgentSetup {
        let hosted = setup.firstRunAgents { [weak self] view in
          guard let self, step == .agents else { return }
          body?.removeFromSuperview()
          body = view
          needsLayout = true
        }
        guard steps.contains(.permissions) else { return hosted }
        let split = NSStackView(views: [hosted, permissionsTile()])
        split.orientation = .horizontal
        split.alignment = .top
        split.spacing = 18
        return split
      }
    #endif
    let content = stack()
    if let app {
      for provider in app.workspace.providers {
        let row = style.button(provider.title + "  ·  " + (provider.status ?? "Available")) {}
        row.image = provider.icon(style)
        row.imagePosition = .imageLeading
        content.addArrangedSubview(row)
      }
    }
    if content.arrangedSubviews.isEmpty {
      content.addArrangedSubview(style.label("No agents are configured on this computer.", -1))
    }
    if steps.contains(.permissions) { content.addArrangedSubview(permissionsTile()) }
    content.addArrangedSubview(button("Open Agents settings") { [weak self] in self?.app?.openSettings(.agents) })
    return viewport(content)
  }

  private func permissionsTile() -> NSView {
    let tile = stack()
    tile.edgeInsets = NSEdgeInsets(top: 14, left: 14, bottom: 14, right: 14)
    tile.paint(style.panel, 12, style.line)
    tile.addArrangedSubview(style.label("Permissions of this Mac", -1, nil, .semibold))
    tile.addArrangedSubview(button("Set up") { [weak self] in self?.move(to: .permissions) })
    return tile
  }

  private func permissions() -> NSView {
    let content = stack()
    #if !FOX_STORE
      if let helper = permissionHelper as? EnginePermissions {
        helper.resumeFocus = progress.permission
        helper.advanceAutomatically = true
      }
      for row in EnginePermissions.rows() {
        let title = row.name + "  ·  " + (permissionState[row.id] ?? "Not granted")
        let line = NSStackView(views: [
          style.label(title, -1, nil, .semibold),
        ])
        if permissionState[row.id] != "Granted" {
          line.addArrangedSubview(button("Grant") { [weak self] in
            self?.permissionHelper?.open(start: row.id)
          })
        }
        line.spacing = 12
        content.addArrangedSubview(line)
        content.addArrangedSubview(style.label(row.purpose, -2, style.muted))
      }
      let control = button(controlOn ? "Turn off" : "Turn on") { [weak self] in
        guard let self, let server = app?.workspace.server as? RemoteServer else { return }
        Task {
          do {
            if controlOn { try await server.turnOffMacComputerControl() }
            else { _ = try await server.turnOnMacComputerControl() }
            checkPermissions()
          } catch { app?.workspace.report(error.localizedDescription) }
        }
      }
      control.isEnabled = controlAvailable
      content.addArrangedSubview(NSStackView(views: [
        style.label("Let agents control this Mac", -1, nil, .semibold), control,
      ]))
      content.addArrangedSubview(button("Set up") { [weak self] in self?.permissionHelper?.open(start: nil) })
      checkPermissions()
    #endif
    return viewport(content)
  }

  #if !FOX_STORE
    func checkPermissions() {
      guard step == .permissions, let permissionHelper else { return }
      permissionRefresh?.cancel()
      permissionRefresh = Task { [weak self] in
        let state = await permissionHelper.states()
        let controls = try? await (self?.app?.workspace.server as? RemoteServer)?.macControlStatus()
        guard let self, !Task.isCancelled, step == .permissions else { return }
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
    if !importNote.isEmpty { content.addArrangedSubview(style.label(importNote, -1)) }
    else {
      content.addArrangedSubview(style.label("Fox copies your Codex and Claude Code projects, with their chats of the last 30 days.", -1))
    }
    for candidate in importCandidates ?? [] {
      let title = candidate.title + " · \(candidate.threadCount) chats"
      let choice = button(title) { [weak self] in
        guard let self else { return }
        if importSelection.remove(candidate.path) == nil { importSelection.insert(candidate.path) }
        render()
      }
      choice.state = importSelection.contains(candidate.path) ? .on : .off
      content.addArrangedSubview(choice)
    }
    #if !FOX_STORE
      if app?.destination?.local == true || preview {
        content.addArrangedSubview(button("Pair a phone or tablet") { [weak self] in
          self?.pairPhone()
        })
      }
    #endif
    return viewport(content)
  }

  #if !FOX_STORE
    private func pairPhone() {
      guard let app, let server = app.workspace.server as? RemoteServer, app.main.attachedSheet == nil
      else { return }
      Task {
        do {
          guard let address = try await server.phonePairingAddress() else {
            let alert = NSAlert()
            alert.messageText = "Pair a phone or tablet"
            alert.informativeText = "Only this computer can open Fox now. A shared Tailscale address is needed to show a pairing code here."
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
          alert.messageText = "Open Fox on the phone"
          alert.informativeText = "With Tailscale on, scan this with the camera. Fox opens in the browser."
          alert.addButton(withTitle: "Done")
          let filter = CIFilter.qrCodeGenerator()
          filter.message = Data(link.url.absoluteString.utf8)
          if let output = filter.outputImage?.transformed(by: .init(scaleX: 5, y: 5)),
            let qr = CIContext().createCGImage(output, from: output.extent) {
            let image = NSImageView(frame: NSRect(x: 0, y: 0, width: 220, height: 220))
            image.image = NSImage(cgImage: qr, size: output.extent.size)
            image.setAccessibilityLabel("Pairing link for the phone")
            alert.accessoryView = image
          }
          alert.beginSheetModal(for: app.main) { _ in
            Task { try? await server.closePhonePairingLink(link.id) }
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
            count += try await server.importAgentChats(project: id, root: candidate.path).importedCount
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
    let document = Surface()
    document.addSubview(content)
    content.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      content.topAnchor.constraint(equalTo: document.topAnchor, constant: 12),
      content.leadingAnchor.constraint(equalTo: document.leadingAnchor, constant: 12),
      content.trailingAnchor.constraint(lessThanOrEqualTo: document.trailingAnchor, constant: -12),
    ])
    scroll.documentView = document
    return scroll
  }

  override func layout() {
    super.layout()
    let width = min(650, bounds.width - 48)
    let x = floor((bounds.width - width) / 2)
    let contentHeight: CGFloat = step == .look ? 370 : step == .done ? 100 : 530
    let y = max(48, floor((bounds.height - contentHeight - 72) / 2))
    let trackWidth = track.fittingSize.width
    let footerWidth = footer.fittingSize.width
    put(track, floor(bounds.midX - trackWidth / 2), 21, trackWidth, 20)
    if let closeButton { put(closeButton, bounds.width - 51, 17, 30, 28) }
    put(heading, x, y, width, 38)
    put(sentence, x, y + 47, width, 42)
    if let body {
      put(body, x, y + 91, width, bounds.height - y - 173)
      if let scroll = body as? NSScrollView, let document = scroll.documentView,
        let stack = document.subviews.first as? NSStackView {
        document.setFrameSize(.init(width: scroll.contentSize.width,
          height: max(scroll.contentSize.height, stack.fittingSize.height + 24)))
      }
    }
    put(footer, floor(bounds.midX - footerWidth / 2), bounds.height - 75, footerWidth, 32)
    if let skipButton { put(skipButton, bounds.midX - 120, bounds.height - 37, 240, 25) }
  }

  override func cancelOperation(_ sender: Any?) {
    guard !importBusy, let index = steps.firstIndex(of: step), steps.indices.contains(index + 1),
      step != .work
    else { return }
    move(to: steps[index + 1])
  }
}
