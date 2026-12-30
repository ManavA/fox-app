import AppKit
import FoxKit

@MainActor
struct DraftProjectDialogActions {
  let root: () async throws -> String?
  let create: (String) async throws -> (Project, String?)
  let clone: (String, String) async throws -> Project
  let pick: (Project, String?) -> Void
  let folder: () -> Void
  var importWork: (() -> Void)?
  var loadForges: (() async throws -> ([DraftForge], Bool))?
  var lookup: ((String, String) async throws -> DraftForgeRepository)?
  var publish: ((String, String, String) async throws -> Void)?
}

final class DraftProjectDialog: Surface, NSTextFieldDelegate {
  enum Step: Equatable {
    case newProject, existing, repository, forge(DraftForge), destination(String)

    var placeholder: String {
      switch self {
      case .newProject: "Project name"
      case .existing: "Add existing project"
      case .repository: "Git clone URL"
      case .forge(let forge): forge.label + " repository"
      case .destination: "Clone destination"
      }
    }

    var submit: String {
      switch self {
      case .newProject: "Create"
      case .existing, .repository, .forge: "Continue"
      case .destination: "Clone"
      }
    }
  }

  let field = NSTextField()
  private let style: Style
  private let actions: DraftProjectDialogActions
  private let card: Surface
  private let cardShadow = DraftProjectDialogShadow()
  private let rows = Surface()
  private let footer = Surface()
  private let status: NSTextField
  private var submit: ActionButton!
  private var back: ActionButton!
  private var root: String?
  private var name = ""
  private var repository = ""
  private var error: String?
  private var busy = false
  private var loadRoot: Task<Void, Never>?
  private var loadForges: Task<Void, Never>?
  private var forges: [DraftForge] = []
  private var ghqCloneLayout = false
  private var publishForge: DraftForge?
  private var selectedForge: DraftForge?
  private var forgeInput = ""
  private var choices: [SidebarAction] = []
  private var selected: Int?
  private(set) var step: Step = .newProject
  var dismiss: (() -> Void)?
  var statusText: String { status.stringValue }

  init(style: Style, actions: DraftProjectDialogActions, root: String? = nil) {
    self.style = style
    self.actions = actions
    self.root = root
    status = style.label("", -1, style.muted)
    card = draftMenuSurface(style, width: 574, height: 194)
    card.paintChrome(style.dark ? style.panel.mixed(toward: NSColor(rgb: 0), amount: 0.86)
      : style.panel.mixed(toward: style.canvas, amount: 0.5), radius: 16, edge: style.windowLine)
    cardShadow.dark = style.dark
    super.init(frame: .zero)
    appearance = style.appearance
    autoresizingMask = [.width, .height]
    let blur = NSVisualEffectView()
    blur.blendingMode = .withinWindow
    blur.material = style.dark ? .hudWindow : .underWindowBackground
    blur.state = .active
    blur.autoresizingMask = [.width, .height]
    addSubview(blur)
    blur.frame = bounds
    let shade = Surface(frame: bounds)
    shade.autoresizingMask = [.width, .height]
    shade.paint((style.dark ? NSColor.black : NSColor.white).withAlphaComponent(style.dark ? 0.80 : 0.22))
    addSubview(shade)
    addSubview(cardShadow)
    addSubview(card)
    field.isBezeled = false
    field.drawsBackground = false
    field.focusRingType = .none
    field.font = style.font(-1)
    field.textColor = style.text
    field.delegate = self
    submit = style.button("Create") { [weak self] in self?.runPrimary() }
    submit.setChromeFocus(style.accent)
    back = style.button("Back", "arrow.left") { [weak self] in self?.goBack() }
    back.setChromeFocus(style.accent)
    open(.newProject)
    if let load = actions.loadForges {
      loadForges = Task { [weak self] in
        guard let (forges, ghq) = try? await load(), !Task.isCancelled, let self else { return }
        self.forges = forges
        self.ghqCloneLayout = ghq
        rebuildRows()
      }
    }
    if root == nil {
      loadRoot = Task { [weak self] in
        do {
          let root = try await actions.root()
          guard let self, !Task.isCancelled else { return }
          self.root = root
          if root == nil && step == .newProject { open(.existing) }
          else { rebuildRows() }
        } catch {
          guard let self, !Task.isCancelled else { return }
          self.error = error.localizedDescription
          rebuildRows()
        }
      }
    }
  }

  required init?(coder: NSCoder) { fatalError() }
  deinit { loadRoot?.cancel(); loadForges?.cancel() }

  override func layout() {
    super.layout()
    let width = min(574, max(300, bounds.width - 24))
    let contentHeight: CGFloat = switch step {
    case .existing: CGFloat(94 + choices.count * 37)
    case .repository, .forge: 190
    case .newProject: choices.count > 2 ? 234 : 194
    default: 194
    }
    let height = contentHeight + (error == nil ? 0 : 26)
    put(cardShadow, 0, 0, bounds.width, bounds.height)
    put(card, (bounds.width - width) / 2, floor(bounds.height * 0.25), width, height)
    cardShadow.cardRect = card.frame
    card.put(back, 8, 10, 32, 28)
    card.put(field, 41, 14, width - 170, 24)
    let submitWidth: CGFloat = step == .newProject ? 96 : 110
    card.put(submit, width - submitWidth - 12, 12, submitWidth, 25)
    card.put(rows, 8, 49, width - 16, height - 90)
    card.put(footer, 1, height - 41, width - 2, 40)
    if status.superview === rows {
      rows.put(status, 8, choices.isEmpty ? 38 : CGFloat(choices.count * 37), width - 32, 24)
    }
    for (index, choice) in choices.enumerated() {
      let inline = step == .newProject && index == choices.count - 1
      let y = step == .newProject ? (index == 0 ? 12 : CGFloat(22 + index * 40)) : CGFloat(index * 37)
      rows.put(choice, 0, y, width - 16, 36)
      if let subtitle = choice.subviews.compactMap({ $0 as? NSTextField }).first(where: { $0 !== choice.label }) {
        let x: CGFloat = inline ? 172 : 33
        choice.put(subtitle, x, inline ? 10 : 20, width - x - 32, 16)
      }
      if inline, let chevron = choice.subviews.compactMap({ $0 as? NSImageView }).first(where: { $0 !== choice.icon }) {
        choice.put(chevron, width - 43, 11, 12, 13)
      }
    }
  }

  override func mouseDown(with event: NSEvent) {
    if !card.frame.contains(convert(event.locationInWindow, from: nil)), !busy { dismiss?() }
  }

  func open(_ step: Step, input: String? = nil) {
    self.step = step
    error = nil
    selected = nil
    field.placeholderString = step.placeholder
    field.setAccessibilityLabel(step.placeholder)
    field.stringValue = input ?? (step == .newProject ? name : step == .repository ? repository : "")
    if case .forge(let forge) = step { selectedForge = forge }
    if step == .repository { selectedForge = nil }
    field.isEditable = true
    rebuildRows()
    window?.makeFirstResponder(field)
  }

  private func addRow(_ title: String, detail: String, icon: String, inline: Bool = false, enabled: Bool = true, action: @escaping () -> Void) {
    let row = SidebarAction(title, icon, style, action)
    row.label.font = style.font(-1)
    row.isEnabled = enabled
    row.labelVerticalOffset = inline ? 0 : -7
    if inline { row.trailingInset = 385 }
    row.setAccessibilityHelp(detail)
    row.addSubview(style.label(detail, -3, style.muted))
    if inline, let image = style.symbol("chevron.right", size: 11) {
      let chevron = NSImageView(image: image)
      chevron.contentTintColor = style.muted
      row.addSubview(chevron)
    }
    choices.append(row)
    rows.addSubview(row)
  }

  private func rebuildRows() {
    rows.subviews = []
    choices = []
    if !busy {
      switch step {
      case .newProject:
        let target = root ?? "…"
        addRow("New project", detail: "Goes in \(target)", icon: "folder.badge.gearshape") { [weak self] in self?.runPrimary() }
        let targets = forges.filter(\.canPublish)
        if actions.publish != nil, let target = publishForge ?? targets.first {
          let title = "Create private repository on " + target.label
          let checked = publishForge != nil
          addRow(title, detail: target.auth.account?.value ?? "Your account",
            icon: checked ? "checkmark.square" : "square") { [weak self] in
            self?.selectPublishForge(checked ? nil : target)
          }
          if targets.count > 1, let row = choices.last {
            let menu = NSMenu()
            for forge in targets {
              menu.chatAction(forge.label) { [weak self] in self?.selectPublishForge(forge) }
            }
            row.menu = menu
            row.toolTip = "Open the menu to choose a repository host."
          }
        }
        addRow("Add existing project", detail: "Open a folder or clone a repository", icon: "folder.badge.plus", inline: true) { [weak self] in
          guard let self else { return }
          name = input
          open(.existing)
        }
      case .existing:
        if root != nil {
          addRow("New project", detail: "Start a new Git repository from a name", icon: "folder.badge.gearshape") { [weak self] in
            self?.open(.newProject)
          }
        }
        addRow("Local folder", detail: "Open a folder that already exists", icon: "folder.badge.plus") { [weak self] in
          guard let self else { return }
          dismiss?()
          actions.folder()
        }
        if let importWork = actions.importWork {
          addRow("Import", detail: "Projects and chats from Codex, Claude and ChatGPT", icon: "square.and.arrow.down") { [weak self] in
            self?.dismiss?()
            importWork()
          }
        }
        addRow("Git URL", detail: "Clone from a remote URL", icon: "link") { [weak self] in
          self?.selectedForge = nil
          self?.open(.repository)
        }
        for forge in forges {
          addRow(forge.label + " repository", detail: forge.canRead ? "Clone a repository" : "Sign in to " + forge.label,
            icon: "folder", enabled: forge.canRead && actions.lookup != nil) { [weak self] in self?.open(.forge(forge)) }
        }
      case .repository, .forge, .destination:
        break
      }
    }
    if step == .existing && !input.isEmpty {
      let shown = choices.filter { row in
        row.label.stringValue.localizedStandardContains(input)
          || row.accessibilityHelp()?.localizedStandardContains(input) == true
      }
      choices.filter { row in !shown.contains { $0 === row } }.forEach { $0.removeFromSuperview() }
      choices = shown
    }
    let message = if busy {
      switch step {
      case .newProject: "Creating project…"
      case .forge: "Looking up repository…"
      default: "Cloning repository…"
      }
    } else if let error {
      error
    } else {
      switch step {
      case .existing where choices.isEmpty: "No matching results."
      case .repository: "Enter a Git clone URL and press Enter to continue."
      case .forge: "Enter a repository path and press Enter to look it up."
      case .destination: "Choose a destination path and press Enter to clone."
      default: ""
      }
    }
    status.stringValue = message
    status.alignment = choices.isEmpty ? .center : .left
    if !message.isEmpty { rows.addSubview(status) }
    let rule = Surface()
    rule.paint(style.windowLine)
    footer.subviews = []
    footer.put(rule, 0, 0, 574, 1)
    footer.paint(style.dark ? style.panel.mixed(toward: NSColor(rgb: 0), amount: 0.79)
      : style.panel.mixed(toward: style.canvas, amount: 0.58), 9)
    var x: CGFloat = 16
    for (text, key) in [("↑", true), ("↓", true), ("Navigate", false), ("Enter", true), (step.submit, false), ("Esc", true), ("Back", false)] {
      let label = style.label(text, key ? -3 : -1, style.muted)
      label.alignment = .center
      let width = ceil(label.intrinsicContentSize.width) + (key ? 8 : 4)
      if key { label.paint(style.panel.mixed(toward: style.text, amount: 0.11), 4) }
      footer.put(label, x, 11, width, 19)
      x += width + 5
    }
    updateSubmit()
    needsLayout = true
  }

  private var input: String { field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines) }

  private func updateSubmit() {
    submit.title = step.submit + "  Enter"
    submit.setAccessibilityLabel(step.submit)
    submit.isHidden = step == .existing
    submit.isEnabled = !busy && !input.isEmpty && (step != .newProject || root != nil)
    submit.paint(.clear, 7, submit.isEnabled ? style.muted : style.windowLine)
    back.isEnabled = !busy
    field.isEditable = !busy
  }

  func controlTextDidChange(_ notification: Notification) {
    if step == .existing {
      selected = nil
      rebuildRows()
    } else {
      updateSubmit()
    }
  }

  func control(_ control: NSControl, textView: NSTextView, doCommandBy command: Selector) -> Bool {
    guard !textView.hasMarkedText() else { return false }
    switch command {
    case #selector(NSResponder.cancelOperation(_:)): goBack()
    case #selector(NSResponder.insertNewline(_:)):
      if let selected, choices.indices.contains(selected) { choices[selected].invoke() } else { runPrimary() }
    case #selector(NSResponder.moveDown(_:)), #selector(NSResponder.moveUp(_:)):
      guard !choices.isEmpty else { return false }
      let forward = command == #selector(NSResponder.moveDown(_:))
      let index = ((selected ?? (forward ? -1 : 0)) + choices.count + (forward ? 1 : -1)) % choices.count
      selected = index
      for (index, row) in choices.enumerated() { row.paint(index == selected ? style.hover : .clear, 5) }
    default: return false
    }
    return true
  }

  func goBack() {
    guard !busy else { return }
    switch step {
    case .newProject: dismiss?()
    case .existing:
      if root == nil { dismiss?() } else { open(.newProject) }
    case .repository, .forge: open(.existing)
    case .destination:
      if let selectedForge { open(.forge(selectedForge), input: forgeInput) }
      else { open(.repository) }
    }
  }

  static func repositoryName(_ source: String) -> String? {
    let path: String
    if let components = URLComponents(string: source), let scheme = components.scheme,
      ["https", "http", "ssh"].contains(scheme), components.host?.isEmpty == false {
      path = components.path
    } else if let separator = source.firstIndex(of: ":"),
      source[..<separator].range(of: #"^(?:[^@/\s]+@)?[^:/\s]+$"#, options: .regularExpression) != nil,
      !source[source.index(after: separator)...].hasPrefix("//"), !source.contains("::") {
      path = String(source[source.index(after: separator)...])
    } else {
      return nil
    }
    guard var leaf = path.split(separator: "/").last.map(String.init) else { return nil }
    if leaf.hasSuffix(".git") { leaf.removeLast(4) }
    guard !leaf.isEmpty, leaf != ".", leaf != "..",
      leaf.rangeOfCharacter(from: CharacterSet(charactersIn: "\\:*?\"<>|").union(.controlCharacters)) == nil else { return nil }
    return leaf
  }

  func selectPublishForge(_ forge: DraftForge?) {
    publishForge = forge
    rebuildRows()
  }

  private func cloneDestination(_ remote: String, repository: String? = nil) -> String {
    guard let root, let name = Self.repositoryName(remote) else { return "" }
    guard ghqCloneLayout else { return (root as NSString).appendingPathComponent(name) }
    let host: String?
    let path: String?
    if let parts = URLComponents(string: remote), parts.host != nil {
      host = parts.host
      path = parts.path
    } else if let separator = remote.firstIndex(of: ":") {
      host = remote[..<separator].split(separator: "@").last.map(String.init)
      path = String(remote[remote.index(after: separator)...])
    } else {
      host = nil
      path = nil
    }
    let relative = repository ?? path?.trimmingCharacters(in: CharacterSet(charactersIn: "/")) ?? ""
    var components = relative.split(separator: "/").map(String.init)
    if !components.isEmpty { components[components.count - 1] = name }
    let unsafe = CharacterSet(charactersIn: "\\:*?\"<>|").union(.controlCharacters)
    guard let host, !components.isEmpty, ([host] + components).allSatisfy({
      !$0.isEmpty && $0 != "." && $0 != ".." && $0.rangeOfCharacter(from: unsafe) == nil
    }) else { return (root as NSString).appendingPathComponent(name) }
    return (root as NSString).appendingPathComponent(([host] + components).joined(separator: "/"))
  }

  @discardableResult
  func runPrimary() -> Task<Void, Never>? {
    guard !busy, !input.isEmpty else { return nil }
    let value = input
    switch step {
    case .existing:
      if Self.repositoryName(value) != nil {
        open(.repository, input: value)
        return runPrimary()
      }
      choices.first?.invoke()
      return nil
    case .repository:
      guard Self.repositoryName(value) != nil else {
        error = "Enter a valid Git clone URL."
        rebuildRows()
        return nil
      }
      repository = value
      open(.destination(value), input: cloneDestination(value))
      return nil
    case .forge(let forge):
      guard let lookup = actions.lookup else { return nil }
      forgeInput = value
      busy = true
      error = nil
      rebuildRows()
      return Task { [self] in
        do {
          let result = try await lookup(forge.kind, value)
          busy = false
          open(.destination(result.cloneURL), input: cloneDestination(result.cloneURL, repository: result.nameWithOwner))
        } catch {
          busy = false
          self.error = error.localizedDescription
          rebuildRows()
        }
      }
    case .newProject, .destination:
      guard step != .newProject || root != nil else { return nil }
      busy = true
      error = nil
      rebuildRows()
      let step = self.step
      return Task { [self] in
        do {
          let result: (Project, String?)
          if case .destination(let url) = step {
            result = (try await actions.clone(url, value), nil)
          } else {
            result = try await actions.create(value)
          }
          var notice = result.1
          if step == .newProject, let forge = publishForge, let publish = actions.publish {
            let owner = forge.auth.account?.value
            let folder = result.0.path.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? value
            let repository = owner.map { $0 + "/" + folder } ?? folder
            do { try await publish(forge.kind, result.0.path, repository) }
            catch { notice = "Could not create the " + forge.label + " repository. " + error.localizedDescription }
          }
          actions.pick(result.0, notice)
          dismiss?()
        } catch {
          self.error = error.localizedDescription
        }
        busy = false
        rebuildRows()
        window?.makeFirstResponder(field)
      }
    }
  }
}

private final class DraftProjectDialogShadow: Surface {
  var cardRect = NSRect.zero { didSet { if oldValue != cardRect { needsDisplay = true } } }
  var dark = false

  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  override func draw(_ dirtyRect: NSRect) {
    super.draw(dirtyRect)
    NSGraphicsContext.saveGraphicsState()
    let shadow = NSShadow()
    shadow.shadowBlurRadius = 34
    shadow.shadowColor = .black.withAlphaComponent(dark ? 0.54 : 0.39)
    shadow.shadowOffset = NSSize(width: 0, height: 19)
    shadow.set()
    NSColor.black.setFill()
    NSBezierPath(roundedRect: cardRect.insetBy(dx: 2, dy: 2), xRadius: 14, yRadius: 14).fill()
    NSGraphicsContext.restoreGraphicsState()
  }
}

extension Conversation {
  func openDraftProjectDialog() {
    guard let workspace, workspace.connected, let remote = server as? RemoteServer else {
      showDraftFailure(.notice("The computer is disconnected."))
      return
    }
    guard workspace.permissions.contains("orchestration:operate") else {
      showDraftFailure(.notice("You don’t have permission to add projects on this computer."))
      return
    }
    let findProject: (String) async throws -> Project = { [weak workspace] id in
      if let project = workspace?.shell.projects.first(where: { $0.id == id }) { return project }
      var stream = remote.shell().makeAsyncIterator()
      if let shell = try await stream.next(), let project = shell.projects.first(where: { $0.id == id }) {
        return project
      }
      throw FoxClientError.rejected("The project is unavailable.")
    }
    #if FOX_STORE
      let importWork: (() -> Void)? = nil
    #else
      let importWork: (() -> Void)? = { [weak workspace] in workspace?.openWorkLibrary(.importing) }
    #endif
    let canWriteSourceControl = workspace.permissions.contains("source-control:write")
    let loadForges: (() async throws -> ([DraftForge], Bool))? = canWriteSourceControl ? {
      let result = try await remote.draftForges()
      return (result.forges, result.ghq)
    } : nil
    let lookup: ((String, String) async throws -> DraftForgeRepository)? = canWriteSourceControl ? {
      try await remote.draftLookupRepository($0, repository: $1)
    } : nil
    let publish: ((String, String, String) async throws -> Void)? = canWriteSourceControl ? {
      try await remote.draftPublishRepository($0, cwd: $1, repository: $2)
    } : nil
    let actions = DraftProjectDialogActions(root: { try await remote.draftProjectsRoot() },
      create: { name in
        let result = try await remote.createPaletteProject(named: name)
        return (try await findProject(result.id), result.commitError)
      }, clone: { [weak self] url, destination in
        guard let self else { throw CancellationError() }
        let id = try await remote.clonePaletteProject(remoteURL: url, to: destination)
        try await waitForLinkedClone(id, remote: remote)
        return try await findProject(id)
      }, pick: { [weak self, weak workspace] project, commitError in
        guard let self, let workspace, draft.newChat != nil else { return }
        if !workspace.shell.projects.contains(where: { $0.id == project.id }) {
          workspace.shell.projects.append(project)
        }
        setDraftFolder(project.path)
        if let commitError { showDraftFailure(.notice(commitError)) }
      }, folder: { [weak self, weak workspace] in
        guard let self else { return }
        workspace?.chooseDraftFolder(self)
      }, importWork: importWork, loadForges: loadForges, lookup: lookup, publish: publish)
    let dialog = DraftProjectDialog(style: s, actions: actions)
    workspace.addSubview(dialog)
    dialog.frame = workspace.bounds
    dialog.dismiss = { [weak self, weak dialog] in
      dialog?.removeFromSuperview()
      if let self { window?.makeFirstResponder(editor) }
    }
    window?.makeFirstResponder(dialog.field)
  }
}
