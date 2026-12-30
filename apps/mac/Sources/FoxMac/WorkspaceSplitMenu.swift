import AppKit
import FoxKit

enum WorkspaceSplitSurface: String, CaseIterable {
  case terminal = "Terminal"
  case changes = "Changes"
  case files = "Files"
  case ready = "Ready check"
  case preview = "Preview"
  case output = "Live output"
  case plan = "Plan and tasks"

  var symbol: String {
    switch self {
    case .terminal: "terminal"
    case .changes: "arrow.triangle.branch"
    case .files: "folder"
    case .ready: "checklist"
    case .preview: "globe"
    case .output: "apple.terminal"
    case .plan: "doc.text"
    }
  }
}

extension Workspace {
  var workspaceLaunchProject: Project? {
    let draftProject = selected?.chatID.flatMap { drafts[$0]?.newChat?.projectID }
    return chromeProject ?? shell.projects.first { $0.id == draftProject }
      ?? shell.projects.first { $0.path != scratchRoot }
  }

  func workspaceLaunchMenu() -> NSMenu {
    let menu = NSMenu()
    menu.appearance = appearance
    let project = workspaceLaunchProject
    let canLaunch = project != nil && allowsWorkspaceOperation("terminal:operate")
    var choices: [(key: String, title: String, agent: NativeAgent?, model: FoxModel?, image: NSImage?)] = [
      ("chat", "Chat", nil, nil, nil)
    ]
    if canLaunch {
      choices.append(("terminal", "Terminal", nil, nil, nil))
      for agent in NativeAgent.allCases {
        guard let provider = providers.first(where: {
          $0.acceptsMessages && ($0.driver == agent.rawValue
            || (agent == .claude && $0.driver == "claudeAgent" && $0.vendor == nil)
            || (agent == .deepseek && $0.vendor == "deepseek"))
        }), let model = provider.models.first else { continue }
        let selection = defaultModel.flatMap { $0.instanceId == provider.instanceId ? $0 : nil }
          ?? FoxModel(instanceId: provider.instanceId, model: model.slug)
        choices.append((agent.rawValue, provider.title, agent, selection,
          ProviderLogo.image(provider.driver, name: provider.title, ink: s.text, dark: s.dark)))
      }
    }
    if let previous = choices.firstIndex(where: { $0.key == tabs.lastLaunch }) {
      choices.insert(choices.remove(at: previous), at: 0)
    }
    let worktreeMenu = NSMenu()
    worktreeMenu.appearance = appearance
    let branch = (focused ?? primary)?.existingCheckout?.branch ?? (focused ?? primary)?.draftBranchName
    for choice in choices {
      menu.chatAction(choice.title) { [weak self] in
        guard let self else { return }
        if choice.key == "chat" {
          tabs.lastLaunch = choice.key
          newChat(project?.id)
        } else if let project {
          launchWorkspaceTerminal(project, kind: choice.key, agent: choice.agent, model: choice.model)
        }
      }
      menu.items.last?.image = choice.image
      if choice.key != "chat", let project, let branch, server is RemoteServer,
        allowsWorkspaceOperation("source-control:write")
      {
        worktreeMenu.chatAction(choice.title) { [weak self] in
          self?.launchWorkspaceTerminal(project, kind: choice.key, agent: choice.agent,
            model: choice.model, worktreeFrom: branch)
        }
        worktreeMenu.items.last?.image = choice.image
      }
    }
    if !worktreeMenu.items.isEmpty {
      let item = NSMenuItem(title: "New worktree", action: nil, keyEquivalent: "")
      item.submenu = worktreeMenu
      menu.addItem(item)
    }
    return menu
  }

  func showWorkspaceLaunchMenu() {
    showWorkspaceMenu(workspaceLaunchMenu(), at: newTab, trailing: false)
  }

  @discardableResult
  func launchWorkspaceTerminal(_ project: Project, kind: String, agent: NativeAgent?,
    model: FoxModel?, worktreeFrom: String? = nil
  ) -> Task<Void, Never>? {
    guard allowsWorkspaceOperation("terminal:operate") else { return nil }
    let id = UUID().uuidString.lowercased()
    let ref = agent.map { TerminalRef(chatID: id, agent: $0) }
      ?? TerminalRef(chatID: id, terminalID: "term-1")
    return Task {
      var branch: String?
      var worktree: String?
      do {
        if let source = worktreeFrom, let remote = server as? RemoteServer {
          let name = "terminal/\(id)"
          worktree = try await remote.createWorktree(project.path, source, newRef: name)
          branch = name
        }
        try await server.send(.openTerminal(ref, cwd: worktree ?? project.path,
          size: .init(cols: 90, rows: 28), model: model, worktree: worktree))
      } catch {
        report(error.localizedDescription)
        if worktree == nil { return }
      }
      let draft = Draft(p)
      draft.newChat = NewChatChoices(projectID: project.id, permission: lastDraftPermission,
        branch: branch, worktree: worktree != nil, worktreePath: worktree)
      draft.selection = model
      drafts[id] = draft
      owner?.root.workspace.drafts[id] = draft
      let pane = Pane.terminal(id, ref.terminalID)
      tabs.lastLaunch = kind
      tabs.insert(.pane(pane))
      zoomed = nil
      displayTab()
      focus(pane)
    }
  }

  @discardableResult
  func splitWorkspaceTerminal() -> Task<Void, Never>? {
    let focused = selected.flatMap { pane -> Pane? in
      if case .terminal = pane { return pane }
      return nil
    }
    guard allowsWorkspaceOperation("terminal:operate"), leaves.count < 4,
      case .terminal(let chat, let terminal) = focused ?? leaves.first,
      let tab = tabs.active
    else { return nil }
    let draft = drafts[chat]?.newChat
    let cwd = terminals.first { $0.threadId == chat && $0.terminalId == terminal }?.cwd
      ?? draft?.worktreePath ?? workspaceLaunchProject?.path
    let ref = TerminalRef(chatID: chat, terminalID: UUID().uuidString)
    return Task {
      do {
        let directory = if let cwd { cwd }
          else if let remote = server as? RemoteServer { await remote.directory(chat) }
          else { nil as String? }
        guard let directory else { report("Checkout unavailable."); return }
        try await server.send(.openTerminal(ref, cwd: directory, size: .init(cols: 90, rows: 28),
          worktree: draft?.worktreePath))
        let pane = Pane.terminal(chat, ref.terminalID)
        if tabs.active == tab, leaves.count < 4 {
          showPanel(pane)
        } else {
          tabs.insert(.pane(pane))
          zoomed = nil
          displayTab()
          focus(pane)
        }
      } catch { report(error.localizedDescription) }
    }
  }

  var workspaceCommandOutput: ChatMessage? {
    (focused ?? primary)?.transcript.items.last { $0.isCommand == true }
  }

  var workspacePlan: ChatMessage? {
    (focused ?? primary)?.transcript.items.last { $0.proposedPlan == true }
  }

  var workspaceSplitSurfaces: [WorkspaceSplitSurface] {
    guard tabs.active != nil else { return [] }
    let standalone = leaves.first.map { if case .terminal = $0 { true } else { false } } ?? false
    let hasTerminal = leaves.contains { if case .terminal = $0 { true } else { false } }
    let canRead = contextChat != nil && allowsWorkspaceOperation("filesystem:read")
    return WorkspaceSplitSurface.allCases.filter { surface in
      switch surface {
      case .terminal:
        return !standalone && (hasTerminal || (contextChat != nil && allowsWorkspaceOperation("terminal:operate")))
      case .changes, .ready: return canRead && (server is any ProjectReader || !live)
      case .files: return canRead && (server is any ProjectFilesReader || !live)
      case .preview:
        #if FOX_STORE
          return leaves.contains(where: \.isBrowser)
        #else
          return connected && selected != nil || leaves.contains(where: \.isBrowser)
        #endif
      case .output: return isWorkspaceSplitOpen(surface) || (connected && workspaceCommandOutput != nil)
      case .plan: return isWorkspaceSplitOpen(surface) || (connected && workspacePlan != nil)
      }
    }
  }

  func workspaceSplitMenu() -> NSMenu {
    let menu = NSMenu()
    menu.appearance = appearance
    for surface in workspaceSplitSurfaces {
      menu.chatAction(surface.rawValue) { [weak self] in self?.toggleWorkspaceSplit(surface) }
      let item = menu.items.last
      item?.state = isWorkspaceSplitOpen(surface) ? .on : .off
      item?.image = NSImage(systemSymbolName: surface.symbol, accessibilityDescription: nil)?
        .withSymbolConfiguration(.init(pointSize: 14, weight: .regular))
    }
    if case .terminal = leaves.first, allowsWorkspaceOperation("terminal:operate") {
      if !menu.items.isEmpty { menu.addItem(.separator()) }
      menu.chatAction("Split Terminal", enabled: leaves.count < 4) { [weak self] in
        self?.splitWorkspaceTerminal()
      }
      menu.chatAction("New Terminal") { [weak self] in
        guard let self, let project = workspaceLaunchProject else { return }
        launchWorkspaceTerminal(project, kind: "terminal", agent: nil, model: nil)
      }
    }
    if zoomed != nil {
      menu.chatAction("Restore panel size") { [weak self] in self?.toggleZoom(self?.selected) }
    }
    return menu
  }

  func showWorkspaceSplitMenu() {
    showWorkspaceMenu(workspaceSplitMenu(), at: split, trailing: true)
  }

  func showWorkspaceMenu(_ menu: NSMenu, at anchor: NSView, trailing: Bool, width: CGFloat = 164,
    offset: NSPoint = .zero
  ) {
    guard !menu.items.isEmpty else { return }
    workspaceMenu?.dismiss()
    let menuView = WorkspaceMenuView(menu, workspace: self, width: width)
    let target = anchor.convert(anchor.bounds, to: self)
    let x = (trailing ? target.maxX - width : target.minX) + offset.x
    let y = min(target.maxY + 2 + offset.y, bounds.maxY - menuView.frame.height - 4)
    put(menuView, min(bounds.maxX - width - 4, max(4, x)), max(4, y), width, menuView.frame.height)
    workspaceMenu = menuView
    window?.makeFirstResponder(menuView)
  }

  func isWorkspaceSplitOpen(_ surface: WorkspaceSplitSurface) -> Bool {
    switch surface {
    case .terminal: return leaves.contains { if case .terminal = $0 { true } else { false } }
    case .preview: return leaves.contains(where: \.isBrowser)
    case .changes: return inspector?.showingChanges == true
    case .files: return inspector?.files != nil
    case .ready: return inspector?.titleLabel.stringValue.hasPrefix("FoxDB") == true
    default:
      guard let title = inspector?.titleLabel.stringValue else { return false }
      return title == surface.rawValue || title.hasPrefix(surface.rawValue + " for ")
    }
  }

  func toggleWorkspaceSplit(_ surface: WorkspaceSplitSurface) {
    if isWorkspaceSplitOpen(surface) {
      switch surface {
      case .terminal:
        guard let id = tabs.active, let layout = tabs.layout else { return }
        let terminals = layout.leaves.filter { if case .terminal = $0 { true } else { false } }
        if let remaining = terminals.reduce(Optional(layout), { tree, pane in tree?.removing(pane) }) {
          tabs.hiddenTerminalLayouts[id] = layout
          arrangePanes(remaining)
        }
      case .preview:
        if let pane = leaves.first(where: \.isBrowser) { closePane(pane) }
      default: inspector?.dismiss()
      }
      return
    }
    guard workspaceSplitSurfaces.contains(surface) else { return }
    switch surface {
    case .terminal:
      if let id = tabs.active, let saved = tabs.hiddenTerminalLayouts.removeValue(forKey: id),
        var remaining = tabs.layout
      {
        let shells = saved.leaves.filter { if case .terminal = $0 { true } else { false } }
        let original = saved.leaves.filter { !shells.contains($0) }
        if original == remaining.leaves, shells.allSatisfy({ tabs.containing($0) == nil }) {
          arrangePanes(saved)
        } else if let target = selected {
          for shell in shells where tabs.containing(shell) == nil {
            remaining = remaining.adding(shell, beside: target, down: false)
          }
          arrangePanes(remaining)
        }
      } else if let chat = contextChat, let pane = drawerPanes[chat.id] {
        showPanel(pane)
      } else {
        addTerminal()
      }
    case .changes: inspectChanges()
    case .files: inspectFiles()
    case .ready: inspectDatabase()
    case .preview: showBrowser()
    case .output:
      if let item = workspaceCommandOutput { inspectWorkspaceItem(item, surface: surface) }
    case .plan:
      if let item = workspacePlan { inspectWorkspaceItem(item, surface: surface) }
    }
  }

  private func inspectWorkspaceItem(_ item: ChatMessage, surface: WorkspaceSplitSurface) {
    guard let panel = inspector(surface.rawValue) else { return }
    panel.refresh.isHidden = true
    let chat = panel.chat
    let fetch = (focused ?? primary)?.transcript.fetch
    func render(_ item: ChatMessage, in panel: Inspector) {
      let output: String
      if case .tool(_, let text, _) = item.detail { output = text ?? "" }
      else { output = item.text }
      panel.status.stringValue = item.streaming || item.state == .running ? "Running…" : ""
      panel.show(output)
    }
    render(item, in: panel)
    panel.loadTask = Task { [weak panel] in
      do {
        for try await update in server.chat(chat) {
          guard !Task.isCancelled, let panel else { return }
          let updated: ChatMessage?
          switch update {
          case .snapshot(let rows): updated = rows.last { $0.id == item.id }
          case .upsert(let row): updated = row.id == item.id ? row : nil
          default: updated = nil
          }
          if let updated {
            if updated.needsBody, let fetch {
              panel.status.stringValue = "Loading…"
              let detail = try await fetch(updated.id)
              guard !Task.isCancelled else { return }
              if let detail { render(detail, in: panel) }
              else { panel.status.stringValue = "No output available." }
            } else {
              render(updated, in: panel)
            }
          }
        }
      } catch {
        guard !Task.isCancelled else { return }
        panel?.status.stringValue = error.localizedDescription
      }
    }
  }
}

final class WorkspaceMenuView: Surface {
  weak var workspace: Workspace?
  private weak var previousResponder: NSResponder?
  private var rows: [(item: NSMenuItem, button: ActionButton)] = []
  private var index: Int?
  private let style: Style

  override var acceptsFirstResponder: Bool { true }

  init(_ menu: NSMenu, workspace: Workspace, width: CGFloat) {
    self.workspace = workspace
    style = workspace.s
    previousResponder = workspace.window?.firstResponder
    super.init(frame: .zero)
    appearance = workspace.appearance
    paint(style.panel, 12, style.line)
    layer?.zPosition = 10
    layer?.shadowColor = NSColor.black.cgColor
    layer?.shadowOpacity = style.dark ? 0.65 : 0.36
    layer?.shadowOffset = CGSize(width: 0, height: -8)
    layer?.shadowRadius = 16
    setAccessibilityRole(.menu)
    var y: CGFloat = 4
    for item in menu.items {
      if item.isSeparatorItem {
        let separator = Surface()
        separator.paint(style.line)
        put(separator, 12, y + 4, width - 24, 0.5)
        y += 9
        continue
      }
      let row = WorkspaceMenuButton()
      row.isBordered = false
      row.target = row
      row.action = #selector(ActionButton.invoke)
      row.font = style.font(-1)
      row.contentTintColor = style.text
      row.isEnabled = item.isEnabled
      row.title = ""
      row.setAccessibilityLabel(item.title)
      row.setAccessibilityRole(.menuItem)
      row.setInteraction(hover: style.hover, pressed: style.pressed)
      let label = style.label(item.title, -1, item.isEnabled ? style.text : style.muted)
      label.setAccessibilityElement(false)
      let leading: CGFloat = item.image == nil ? 8 : 32
      let trailing: CGFloat = item.state == .on || item.submenu != nil ? 30 : 8
      row.put(label, leading, 5, width - leading - trailing - 8, 18)
      if let image = item.image {
        let icon = NSImageView(image: image)
        icon.contentTintColor = style.text
        row.put(icon, 8, 6, 16, 16)
      }
      if item.submenu != nil, let image = NSImage(systemSymbolName: "chevron.right", accessibilityDescription: nil) {
        let chevron = NSImageView(image: image)
        chevron.contentTintColor = style.muted
        row.put(chevron, width - 26, 6, 12, 16)
      }
      if item.state == .on {
        row.setAccessibilityValue(true)
        if let image = NSImage(systemSymbolName: "checkmark", accessibilityDescription: nil) {
          let check = NSImageView(image: image)
          check.contentTintColor = style.text
          row.put(check, width - 29, 6, 14, 16)
        }
      }
      row.run = { [weak self, weak item] in
        guard let self, let item else { return }
        perform(item)
      }
      put(row, 4, y, width - 8, 28)
      rows.append((item, row))
      y += 28
    }
    frame.size = NSSize(width: width, height: y + 4)
  }

  required init?(coder: NSCoder) { fatalError() }

  func dismiss(restoreFocus: Bool = true) {
    let window = window
    if restoreFocus && window?.firstResponder === self { window?.makeFirstResponder(previousResponder) }
    removeFromSuperview()
    workspace?.workspaceMenu = nil
  }

  private func perform(_ item: NSMenuItem) {
    if let workspace, let submenu = item.submenu {
      dismiss()
      workspace.showWorkspaceMenu(submenu, at: workspace.newTab, trailing: false)
    } else {
      dismiss()
      if let action = item.action { NSApp.sendAction(action, to: item.target, from: item) }
    }
  }

  override func keyDown(with event: NSEvent) {
    switch event.keyCode {
    case 53: dismiss()
    case 36, 49, 124:
      if let index, event.keyCode != 124 || rows[index].item.submenu != nil { perform(rows[index].item) }
    case 125, 126:
      let enabled = rows.indices.filter { rows[$0].item.isEnabled }
      guard !enabled.isEmpty else { return }
      let step = event.keyCode == 125 ? 1 : -1
      let current = index.flatMap { enabled.firstIndex(of: $0) } ?? (step == 1 ? -1 : 0)
      if let index { rows[index].button.paint(.clear, 4) }
      let next = enabled[(current + step + enabled.count) % enabled.count]
      index = next
      rows[next].button.paint(style.hover, 4)
    default: super.keyDown(with: event)
    }
  }
}


private final class WorkspaceMenuButton: ActionButton {
  override func hitTest(_ point: NSPoint) -> NSView? {
    super.hitTest(point) == nil ? nil : self
  }
}
