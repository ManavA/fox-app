import AppKit
import FoxKit

struct NewChatChoices: Codable, Equatable {
  var projectID: String?
  var folder: String? = nil
  var permission: String
  var branch: String? = nil
  var worktree = false
  var worktreePath: String?
  var scratch: Bool?
  var group: NamedChatGroup?
  var triage: TriageDraft?
  var interactionMode: String?
  var commandID = UUID().uuidString
  var messageID = UUID().uuidString

  mutating func pick(_ ref: Branch?) {
    branch = ref?.current == true ? nil : ref?.name
    worktree = branch != nil
    worktreePath = worktree ? ref?.worktreePath : nil
  }

  func launchWorkspace(defaultBranch: String? = nil) -> FirstMessage.Workspace {
    .init(worktree: worktree, branch: branch ?? (worktree ? defaultBranch : nil), worktreePath: worktreePath)
  }

  static let permissions = ["approval-required", "auto-accept-edits", "auto", "full-access"]
  static let permissionNames = ["Supervised", "Auto-accept edits", "Auto", "Full access"]
  static let permissionDescriptions = [
    "Ask before running actions that require approval.",
    "Accept edits automatically and ask before other protected actions.",
    "Let the agent decide when it needs approval.",
    "Allow the agent to act without asking for approval.",
  ]
}

enum DraftBranches {
  case loading
  case ready([Branch])
  case failed(String)
}

extension Branch {
  var draftBadge: String { current ? "Current" : worktreePath != nil ? "Worktree" : "Create worktree" }
}

enum DraftFeedback: Equatable {
  case opening
  case failed(String)
  case notice(String)
  case link(String, String, String?)

  var heading: String {
    switch self {
    case .opening: "Opening draft…"
    case .failed: "Couldn’t start a new chat"
    case .notice: ""
    case .link(let title, _, _): title
    }
  }

  var action: String? {
    if case .link(_, _, let action) = self { return action }
    return "Try again"
  }

  var detail: String {
    switch self {
    case .opening: ""
    case .failed(let error):
      ["The project is still available. Try opening the draft again.", error]
        .filter { !$0.isEmpty }.joined(separator: "\n")
    case .notice(let notice): notice
    case .link(_, let detail, _): detail
    }
  }
}

extension Workspace {
  var lastDraftPermission: String {
    #if FOX_STORE
      p.lastDraftPermission ?? "full-access"
    #else
      p.lastDraftPermission ?? p.threadPermissions ?? "full-access"
    #endif
  }

  func openProjectMenu() {
    if let focused, focused.draft.newChat != nil {
      focused.showDraftProjects(anchor: projectMenu)
      return
    }
    let menu = NSMenu()
    menu.appearance = appearance
    if let project = chromeProject?.id {
      menu.chatAction("New chat in this project") { [weak self] in self?.newChat(project) }
    }
    menu.chatAction("Add project") { [weak self] in self?.addProject() }
    menu.popUp(positioning: nil, at: .zero, in: projectMenu)
  }

  func chooseDraftFolder(_ chat: Conversation) {
    guard let window else { return }
    #if !FOX_STORE
      if owner?.root.localSetup != nil {
        let panel = NSOpenPanel()
        panel.title = "Open Folder"
        panel.prompt = "Open"
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.beginSheetModal(for: window) { [weak chat] result in
          if result == .OK, let path = panel.url?.path { chat?.setDraftFolder(path) }
        }
        return
      }
    #endif
    prompt("Open Folder", "Enter an existing folder on the connected computer.", submit: "Open") {
      [weak chat] path in chat?.setDraftFolder(path)
    }
  }
}

extension Conversation {
  var draftProject: Project? {
    let id = draft.newChat?.projectID ?? workspace?.shell.chats.first { $0.id == self.id }?.projectID
    return workspace?.shell.projects.first { $0.id == id }
  }

  var isScratchChat: Bool {
    draft.newChat?.scratch == true
      || draftProject.map { $0.path == workspace?.scratchRoot } == true
  }

  var hasDraftProject: Bool { !isScratchChat && (draftProject != nil || draft.newChat?.folder != nil) }
  var canLaunchDraft: Bool { hasDraftProject || isScratchChat }

  func showDraftFailure(_ feedback: DraftFeedback?, retry: (() -> Void)? = nil) {
    draftFeedback = feedback
    showLinkAlternative(nil)
    retryDraft = retry
    refresh()
  }

  func showLinkAlternative(_ title: String?, action: (() -> Void)? = nil) {
    draftLinkAlternative.title = title ?? ""
    draftLinkAlternative.run = action
    draftLinkAlternative.isHidden = title == nil
    needsLayout = true
  }

  func startWithoutProject() {
    guard let remote = server as? RemoteServer, workspace?.scratchRoot != nil,
      !draft.sending, let original = draft.newChat, draft.pendingFirstMessage == nil else { return }
    showDraftFailure(.opening)
    let request = Task { [weak self] in
      do {
        let id = try await remote.ensureScratchProject()
        guard let self, !Task.isCancelled, draft.newChat == original, !draft.sending else { return }
        draft.newChat?.projectID = id
        draft.newChat?.scratch = true
        draft.newChat?.folder = nil
        draft.newChat?.pick(nil)
        draft.registeredFolder = false
        showDraftFailure(nil)
        window?.makeFirstResponder(editor)
      } catch {
        guard let self, !Task.isCancelled, draft.newChat == original else { return }
        showDraftFailure(.failed(error.localizedDescription)) { [weak self] in self?.startWithoutProject() }
      }
    }
    scratchTask?.cancel()
    scratchTask = request
  }

  func updateDraftBranch(force: Bool = false) {
    let current = hasDraftProject && draft.newChat != nil ? draftProject?.path ?? draft.newChat?.folder : nil
    guard force || draftBranchPath != current else { return }
    draftBranchPath = current
    draftBranchName = nil
    draftBranchTask?.cancel()
    draftBranches = .ready([])
    guard let current, let reader = server as? any ProjectReader else { return }
    draftBranches = .loading
    draftBranchTask = Task { [weak self] in
      do {
        let checkout = try await reader.checkout(current)
        let branches = if checkout.isRepo, let remote = reader as? RemoteServer {
          try await remote.branches(current)
        } else {
          [Branch]()
        }
        guard let self, !Task.isCancelled, draftBranchPath == current else { return }
        draftBranchName = checkout.refName
        draftBranches = .ready(branches)
        refresh()
      } catch {
        guard let self, !Task.isCancelled, draftBranchPath == current else { return }
        draftBranches = .failed(error.localizedDescription)
        refresh()
      }
    }
  }

  func setDraftFolder(_ path: String) {
    guard let workspace, draft.newChat != nil, !draft.sending else { return }
    let existing = workspace.shell.projects.first { $0.path == path }
    if draft.newChat?.folder == path || (existing != nil && draft.newChat?.projectID == existing?.id) { return }
    draftFeedback = nil
    retryDraft = nil
    draft.registeredFolder = false
    draft.newChat?.projectID = existing?.id ?? UUID().uuidString
    draft.newChat?.scratch = nil
    draft.newChat?.folder = existing == nil ? path : nil
    draft.newChat?.pick(nil)
    workspace.recentDraftFolders.removeAll { $0 == path }
    workspace.recentDraftFolders.insert(path, at: 0)
    workspace.recentDraftFolders = Array(workspace.recentDraftFolders.prefix(8))
    refresh()
  }

  func refreshDraftControls() {
    updateDraftBranch()
    if workspace?.live == true && draft.newChat != nil && window != nil { loadProjectTools() }
    let empty = isHero
    refreshAwayChats()
    let triage = draft.newChat?.triage
    triageMachine.stringValue = triage?.label(connected: online) ?? ""
    triageMachine.isHidden = !empty || triage == nil
    triageCommand.isHidden = triageMachine.isHidden
    heroHeading.stringValue = hasDraftProject ? "What should we build?" : "Add a project to start"
    let title = draftProject?.name ?? draft.newChat?.folder.map { ($0 as NSString).lastPathComponent }
    heroProject.title = isScratchChat ? "No project" : title ?? "Open Folder…"
    scratchLink.isHidden = triage != nil || !empty || isScratchChat || workspace?.scratchRoot == nil || draft.newChat == nil
    heroProject.setAccessibilityLabel(heroProject.title)
    let editable = !draft.sending && draft.pendingFirstMessage == nil
    heroProject.isEnabled = draft.newChat != nil && editable
    heroHeading.isHidden = !empty
    heroProject.isHidden = triage != nil || !empty || (draft.newChat == nil && title == nil)
    let new = draft.newChat != nil
    draftGroupLabel.stringValue = draft.newChat?.group.map { "In group \($0.name)" } ?? ""
    draftGroupLabel.isHidden = !empty || draftGroupLabel.stringValue.isEmpty
    let pending = draft.pendingFirstMessage?.initialMessage
    let frozenPrompt = pending.map { message in
      let text = message.text.trimmingCharacters(in: .whitespacesAndNewlines)
      let files = message.attachments.map(\.name).joined(separator: ", ")
      return [text, files].filter { !$0.isEmpty }.joined(separator: "\n")
    }
    draftFeedbackHeading.stringValue = pending == nil ? draftFeedback?.heading ?? "" : "First message awaiting confirmation"
    draftFeedbackHeading.isHidden = !empty || draftFeedbackHeading.stringValue.isEmpty
    draftFeedbackDetail.stringValue = [frozenPrompt, draftFeedback?.detail].compactMap { $0 }.joined(separator: "\n")
    draftFeedbackDetail.isHidden = !empty || draftFeedbackDetail.stringValue.isEmpty
    draftRetry.title = pending == nil ? draftFeedback?.action ?? "Try again" : "Retry first message"
    draftRetry.toolTip = frozenPrompt
    draftRetry.isEnabled = online && !draft.sending
    draftRetry.isHidden = !empty || (pending == nil && retryDraft == nil)
    draftRetry.imagePosition = .imageLeading
    permission.isHidden = !new && !empty
    checkout.isHidden = isScratchChat || !new && !empty
    branch.isHidden = isScratchChat || !new && !empty && existingCheckout?.branch == nil
    if let choices = draft.newChat {
      permission.selectItem(at: NewChatChoices.permissions.firstIndex(of: choices.permission) ?? 0)
      checkout.title = choices.worktreePath != nil ? "Previous worktree" : choices.worktree ? "New worktree" : "Current checkout"
      checkoutExplanation.isHidden = !choices.worktree || choices.worktreePath != nil || draftFeedback != nil
      branch.title = choices.branch ?? draftBranchName ?? "Current branch"
      branch.isEnabled = hasDraftProject && editable
      checkout.isEnabled = hasDraftProject && editable
      permission.isEnabled = editable
    } else {
      checkout.title = "Current checkout"
      checkoutExplanation.isHidden = true
      checkout.isEnabled = false
      branch.title = existingCheckout?.branch ?? "Current branch"
      branch.isEnabled = false
      permission.selectItem(at: NewChatChoices.permissions.firstIndex(of: existingCheckout?.runtimeMode ?? "") ?? 0)
      #if FOX_STORE
        permission.isEnabled = false
      #else
        permission.isEnabled = existingCheckout != nil && online && !draft.sending
      #endif
    }
    let permissionIndex = permission.indexOfSelectedItem
    if NewChatChoices.permissionDescriptions.indices.contains(permissionIndex) {
      permission.toolTip = NewChatChoices.permissionNames[permissionIndex] + " · " + NewChatChoices.permissionDescriptions[permissionIndex]
      permission.setAccessibilityHelp(NewChatChoices.permissionDescriptions[permissionIndex])
    }
    #if !FOX_STORE
      if workspace?.owner?.root.localSetup != nil && permission.item(withTitle: "Super agent mode…") == nil {
        permission.menu?.addItem(.separator())
        permission.menu?.chatAction("Super agent mode…") { [weak self] in self?.toggleComposerSuperAgent() }
      }
    #endif
    hint.stringValue = if new && !canLaunchDraft {
      "Choose a project above to start a chat"
    } else {
      s.terminal ? "" : "Ask anything. @ files, $ skills, / commands"
    }
    #if !FOX_STORE
      chatActions.isHidden = new
    #endif
  }

  func showDraftProjects(anchor: NSView? = nil) {
    guard let workspace, draft.newChat != nil else { return }
    let popover = NSPopover()
    popover.appearance = appearance
    popover.behavior = .transient
    let computer = workspace.serverInfo?.name ?? workspace.owner?.destination?.base.host ?? "This machine"
    let projects = workspace.shell.projects.filter { $0.path != workspace.scratchRoot }
    let home = workspace.owner?.root.composerHome ?? workspace.owner?.root
    let other = ([home].compactMap { $0 } + (home?.composerPeers.values.map { $0 } ?? []))
      .map(\.workspace).filter { $0 !== workspace && $0.connected && $0.hasShell }
    var targets = [String: (Workspace, Project)]()
    var paired = [String: Workspace.ProjectChoice]()
    let hosts = Dictionary(other.compactMap { host in
      host.serverInfo.map { ($0.environmentID, host) }
    }, uniquingKeysWith: { first, _ in first })
    var seen = Set<String>()
    func row(_ project: Project, id: String, computer: String, group: String? = nil) -> DraftProjectRow {
      seen.insert(id)
      return DraftProjectRow(id: id, title: group == nil ? project.name : project.path,
        path: project.path, computer: computer, pinned: project.pinnedAt != nil,
        image: ProjectMark.image(project, style: s), group: group)
    }
    var rows = workspace.projectPickerGroups.flatMap { group -> [DraftProjectRow] in
      let heading = group.count > 1 ? group.first?.name : nil
      return group.map { choice in
        let project = choice.project
        if let destination = choice.destination {
          let key = destination.environmentID + ":" + project.id
          if let target = hosts[destination.environmentID] {
            targets[key] = (target, project)
          } else {
            paired[key] = choice
          }
          return row(project, id: key, computer: hosts[destination.environmentID]?.serverInfo?.name
            ?? destination.base.host ?? "Connected computer", group: heading)
        }
        targets[project.id] = (workspace, project)
        return row(project, id: project.id, computer: computer, group: heading)
      }
    }
    for host in other {
      for project in host.shell.projects where project.path != host.scratchRoot {
        let key = (host.serverInfo?.environmentID ?? "") + ":" + project.id
        guard !seen.contains(key) else { continue }
        targets[key] = (host, project)
        rows.append(row(project, id: key, computer: host.serverInfo?.name ?? "Connected computer"))
      }
    }
    let recent = workspace.recentDraftFolders.filter { path in !projects.contains { $0.path == path } }.map {
      DraftProjectRow(id: $0, title: ($0 as NSString).lastPathComponent, path: $0, computer: computer, pinned: false)
    }
    let picker = DraftProjectPicker(s, rows: rows + recent, selected: draft.newChat?.projectID,
      select: { [weak self, weak popover] row in
        popover?.close()
        guard let self else { return }
        if let (target, project) = targets[row.id], target !== workspace {
          moveComposer(to: target, matching: project, exact: true)
        } else if let choice = paired[row.id] {
          workspace.newChat(in: choice)
        } else {
          setDraftFolder(row.path)
          window?.makeFirstResponder(editor)
        }
      }, pin: { [weak self] row in
        guard let self, let (target, project) = targets[row.id],
          target.permissions.contains("orchestration:operate"), let remote = target.server as? RemoteServer else { return nil }
        Task {
          do { try await remote.pinProject(project.id, pinned: !row.pinned) }
          catch {
            draftProjectPopover?.close()
            showDraftFailure(.notice(error.localizedDescription))
          }
        }
        return !row.pinned
      }, add: { [weak self, weak popover] in
        popover?.close()
        if let self { workspace.chooseDraftFolder(self) }
      }, scratch: workspace.scratchRoot == nil ? nil : { [weak self, weak popover] in
        popover?.close()
        self?.startWithoutProject()
      })
    popover.contentSize = NSSize(width: 288, height: picker.preferredHeight)
    popover.contentViewController = picker
    draftProjectPopover = popover
    let trigger = anchor ?? heroProject
    popover.show(relativeTo: trigger.bounds, of: trigger, preferredEdge: .maxY)
  }

  func showDraftBranches() {
    draftBranchMenu().popUp(positioning: nil, at: .zero, in: branch)
  }

  func draftBranchMenu() -> NSMenu {
    let menu = NSMenu()
    menu.appearance = appearance
    menu.autoenablesItems = false
    let current = draftBranchName ?? "Current branch"
    menu.chatAction("\(current)   Current") { [weak self] in self?.selectDraftBranch(nil) }
    switch draftBranches {
    case .loading:
      menu.chatAction("Loading…", enabled: false) {}
    case .failed(let error):
      let item = menu.addItem(withTitle: "Couldn’t load branches", action: nil, keyEquivalent: "")
      item.toolTip = error
      menu.chatAction("Try again") { [weak self] in self?.updateDraftBranch(force: true) }
    case .ready(let refs):
      for ref in refs where !ref.current {
        menu.chatAction("\(ref.name)   \(ref.draftBadge)") { [weak self] in self?.selectDraftBranch(ref) }
        menu.items.last?.toolTip = ref.worktreePath
        menu.items.last?.state = draft.newChat?.branch == ref.name ? .on : .off
      }
    }
    return menu
  }

  func selectDraftBranch(_ ref: Branch?) {
    draft.newChat?.pick(ref)
    refresh()
  }

  func draftCheckoutMenu() -> NSMenu {
    let menu = NSMenu()
    menu.appearance = appearance
    menu.autoenablesItems = false
    menu.chatAction("Current checkout") { [weak self] in self?.selectDraftBranch(nil) }
    menu.items.last?.state = draft.newChat?.worktree == true ? .off : .on
    menu.chatAction("New worktree") { [weak self] in
      self?.draft.newChat?.worktree = true
      self?.draft.newChat?.worktreePath = nil
      self?.refresh()
    }
    if case .ready(let refs) = draftBranches {
      for ref in refs where !ref.current && ref.worktreePath != nil {
        menu.chatAction("Previous worktree · \(ref.name)") { [weak self] in self?.selectDraftBranch(ref) }
        menu.items.last?.toolTip = ref.worktreePath
        menu.items.last?.state = draft.newChat?.worktreePath == ref.worktreePath ? .on : .off
      }
    }
    addCheckoutActions(to: menu)
    return menu
  }

  func sendFirstMessage(
    _ choices: NewChatChoices, text: String, attachments: [FoxKit.Attachment]
  ) async throws {
    let pending = draft.pendingFirstMessage
    guard let workspace, let model = pending?.modelSelection ?? draft.selection,
      let project = pending?.projectId ?? choices.projectID else {
      throw FoxClientError.rejected("Choose a project and set up an agent to send a message.")
    }
    if let folder = choices.folder, !workspace.shell.projects.contains(where: { $0.id == project }),
      !draft.registeredFolder {
      try await server.send(.newProject(id: project, title: (folder as NSString).lastPathComponent, path: folder, commandID: project))
      draft.registeredFolder = true
    }
    workspace.pendingChats.insert(id)
    do {
      let message: FirstMessage
      if let pending = draft.pendingFirstMessage {
        message = pending
      } else {
        let branch = if choices.worktree && choices.worktreePath == nil && choices.branch == nil, let server = server as? RemoteServer,
          let cwd = draftProject?.path ?? choices.folder {
          try await server.checkout(cwd).refName
        } else { choices.branch }
        message = FirstMessage(
          commandID: choices.commandID, chat: id, project: project, model: model,
          permission: choices.permission, workspace: choices.launchWorkspace(defaultBranch: branch),
          messageID: choices.messageID, text: text, attachments: attachments, group: choices.group,
          interaction: choices.interactionMode ?? "default")
        draft.pendingFirstMessage = message
        workspace.owner?.root.save()
      }
      try await server.send(.firstMessage(message))
      draft.pendingFirstMessage = nil
      draft.newChat = nil
      draft.visible?.showDraftFailure(nil)
      draft.launched = true
      let defaults = workspace.owner?.root.workspace ?? workspace
      defaults.p.lastDraftPermission = choices.permission
      defaults.p.agent = model.instanceId
      defaults.p.model = model.model
      defaults.changed?()
      if workspace.shell.chats.contains(where: { $0.id == id }) { workspace.pendingChats.remove(id) }
      draft.visible?.finishDraftLaunch(
        text: message.initialMessage.text, messageID: message.initialMessage.messageId,
        attachments: message.initialMessage.attachments)
    } catch {
      if case FoxClientError.rejected = error {
        draft.pendingFirstMessage = nil
        draft.newChat?.commandID = UUID().uuidString
        draft.newChat?.messageID = UUID().uuidString
      }
      workspace.pendingChats.remove(id)
      throw error
    }
  }
}
