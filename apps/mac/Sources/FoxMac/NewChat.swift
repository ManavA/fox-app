import AppKit
import FoxKit

struct NewChatChoices: Codable, Equatable {
  var projectID: String?
  var folder: String? = nil
  var permission: String
  var branch: String? = nil
  var worktree = false
  var scratch: Bool?
  var commandID = UUID().uuidString
  var messageID = UUID().uuidString

  static let permissions = ["approval-required", "auto-accept-edits", "auto", "full-access"]
  static let permissionNames = ["Supervised", "Auto-accept edits", "Auto", "Full access"]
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
    if let project = chromeProject {
      menu.chatAction("Project settings") { [weak self] in
        self?.owner?.openSettings(.projects, project: project.id)
      }
      for action in projectActionsForWorkspace(project) {
        guard let name = action.fields["name"]?.string else { continue }
        menu.chatAction(name, enabled: permissions.contains("terminal:operate")) { [weak self] in
          self?.runProjectAction(action)
        }
      }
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

  func startWithoutProject() {
    guard let remote = server as? RemoteServer, workspace?.scratchRoot != nil,
      !draft.sending, let original = draft.newChat, draft.pendingFirstMessage == nil else { return }
    let request = Task { [weak self] in
      do {
        let id = try await remote.ensureScratchProject()
        guard let self, !Task.isCancelled, draft.newChat == original, !draft.sending else { return }
        draft.newChat?.projectID = id
        draft.newChat?.scratch = true
        draft.newChat?.folder = nil
        draft.newChat?.branch = nil
        draft.newChat?.worktree = false
        draft.registeredFolder = false
        refresh()
        window?.makeFirstResponder(editor)
      } catch { self?.report?(error.localizedDescription) }
    }
    scratchTask?.cancel()
    scratchTask = request
  }

  func updateDraftBranch() {
    let current = hasDraftProject && draft.newChat != nil ? draftProject?.path ?? draft.newChat?.folder : nil
    guard draftBranchPath != current else { return }
    draftBranchPath = current
    draftBranchName = nil
    draftBranchTask?.cancel()
    guard let current, let reader = server as? any ProjectReader else { return }
    draftBranchTask = Task { [weak self] in
      let checkout = try? await reader.checkout(current)
      guard let self, !Task.isCancelled, draftBranchPath == current else { return }
      draftBranchName = checkout?.refName
      refresh()
    }
  }

  func setDraftFolder(_ path: String) {
    guard let workspace, draft.newChat != nil, !draft.sending else { return }
    let existing = workspace.shell.projects.first { $0.path == path && $0.archivedAt == nil }
    if draft.newChat?.folder == path || (existing != nil && draft.newChat?.projectID == existing?.id) { return }
    draft.registeredFolder = false
    draft.newChat?.projectID = existing?.id ?? UUID().uuidString
    draft.newChat?.scratch = nil
    draft.newChat?.folder = existing == nil ? path : nil
    draft.newChat?.branch = nil
    let defaults = workspace.newProjectChatDefaults(existing)
    draft.newChat?.worktree = defaults.worktree
    draft.worktreeManuallyChosen = false
    workspace.loadWorkspaceDefault(for: draft, project: existing)
    if let model = defaults.model { draft.selection = model }
    workspace.recentDraftFolders.removeAll { $0 == path }
    workspace.recentDraftFolders.insert(path, at: 0)
    workspace.recentDraftFolders = Array(workspace.recentDraftFolders.prefix(8))
    refresh()
  }

  func refreshDraftControls() {
    updateDraftBranch()
    let empty = isHero
    heroHeading.stringValue = hasDraftProject ? "What should we build?" : "Add a project to start"
    let title = draftProject?.name ?? draft.newChat?.folder.map { ($0 as NSString).lastPathComponent }
    heroProject.title = isScratchChat ? "No project" : title ?? "Open Folder…"
    scratchLink.isHidden = !empty || isScratchChat || workspace?.scratchRoot == nil || draft.newChat == nil
    heroProject.setAccessibilityLabel(heroProject.title)
    let editable = !draft.sending && draft.pendingFirstMessage == nil
    heroProject.isEnabled = draft.newChat != nil && editable
    heroHeading.isHidden = !empty
    heroProject.isHidden = !empty || (draft.newChat == nil && title == nil)
    let new = draft.newChat != nil
    permission.isHidden = !new && !empty
    checkout.isHidden = isScratchChat || !new && !empty
    branch.isHidden = isScratchChat || !new && !empty && existingCheckout?.branch == nil
    if let choices = draft.newChat {
      permission.selectItem(at: NewChatChoices.permissions.firstIndex(of: choices.permission) ?? 0)
      checkout.selectItem(at: choices.worktree ? 1 : 0)
      branch.title = choices.branch ?? draftBranchName ?? "Current branch"
      branch.isEnabled = hasDraftProject && editable
      checkout.isEnabled = hasDraftProject && editable
      permission.isEnabled = editable
    } else {
      checkout.selectItem(at: existingCheckout?.worktreePath == nil ? 0 : 1)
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
    if workspace.projectPickerGroups.isEmpty && workspace.recentDraftFolders.isEmpty && workspace.scratchRoot == nil {
      workspace.chooseDraftFolder(self)
      return
    }
    let menu = NSMenu()
    menu.appearance = appearance
    for group in workspace.projectPickerGroups {
      guard let first = group.first else { continue }
      if group.count == 1 {
        menu.chatAction(first.name) { [weak self] in self?.selectProjectChoice(first) }
      } else {
        let root = menu.addItem(withTitle: first.name, action: nil, keyEquivalent: "")
        let checkouts = NSMenu()
        for project in group {
          checkouts.chatAction(project.title) { [weak self] in self?.selectProjectChoice(project) }
        }
        root.submenu = checkouts
      }
    }
    let recent = workspace.recentDraftFolders.filter { path in
      !workspace.shell.projects.contains { $0.path == path }
    }
    if !recent.isEmpty {
      if menu.numberOfItems > 0 { menu.addItem(.separator()) }
      for folder in recent {
        let item = menu.addItem(withTitle: folder, action: #selector(selectDraftProject), keyEquivalent: "")
        item.representedObject = folder
        item.target = self
      }
    }
    if menu.numberOfItems > 0 { menu.addItem(.separator()) }
    if workspace.scratchRoot != nil {
      menu.chatAction("Start without a project") { [weak self] in self?.startWithoutProject() }
    }
    menu.addItem(withTitle: "Open Folder…", action: #selector(openDraftFolder), keyEquivalent: "").target = self
    menu.popUp(positioning: nil, at: .zero, in: anchor ?? heroProject)
  }

  private func selectProjectChoice(_ choice: Workspace.ProjectChoice) {
    if choice.destination == nil { setDraftFolder(choice.project.path) }
    else { workspace?.newChat(in: choice) }
  }

  @objc private func openDraftFolder() { workspace?.chooseDraftFolder(self) }

  @objc private func selectDraftProject(_ item: NSMenuItem) {
    if let path = item.representedObject as? String { setDraftFolder(path) }
  }

  func showDraftBranches() {
    guard let path = draftProject?.path ?? draft.newChat?.folder else { return }
    #if !FOX_STORE
      if workspace?.owner?.root.localSetup != nil {
        branch.isEnabled = false
        Task { [weak self] in
          let names = await Task.detached { try? LocalGitIndex.branchNames(in: path) }.value
          guard let self, (draftProject?.path ?? draft.newChat?.folder) == path else { return }
          refresh()
          if window?.isKeyWindow == true { draftBranchMenu(names ?? []) }
        }
        return
      }
    #endif
    draftBranchMenu([])
  }

  private func draftBranchMenu(_ names: [String]) {
    let menu = NSMenu()
    menu.appearance = appearance
    menu.addItem(withTitle: draftBranchName.map { "Current branch (\($0))" } ?? "Current branch", action: #selector(selectDraftBranch), keyEquivalent: "").target = self
    for name in names {
      let item = menu.addItem(withTitle: name, action: #selector(selectDraftBranch), keyEquivalent: "")
      item.target = self
      item.representedObject = name
      item.state = draft.newChat?.branch == name ? .on : .off
    }
    if names.isEmpty {
      menu.chatAction("Choose branch…") { [weak self] in
        guard let self else { return }
        prompt("Branch", "Enter a branch on the connected computer.",
          draft.newChat?.branch ?? "", submit: "Choose") { [weak self] value in
          self?.draft.newChat?.branch = value
          self?.refresh()
        }
      }
    }
    menu.popUp(positioning: nil, at: .zero, in: branch)
  }

  @objc private func selectDraftBranch(_ item: NSMenuItem) {
    draft.newChat?.branch = item.representedObject as? String
    refresh()
  }

  func sendFirstMessage(
    _ choices: NewChatChoices, text: String, attachments: [FoxKit.Attachment]
  ) async throws {
    guard let workspace, let model = draft.selection, let project = choices.projectID else {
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
        let branch = if choices.worktree && choices.branch == nil, let server = server as? RemoteServer,
          let cwd = draftProject?.path ?? choices.folder {
          try await server.checkout(cwd).refName
        } else { choices.branch }
        message = FirstMessage(
          commandID: choices.commandID, chat: id, project: project, model: model,
          permission: choices.permission, workspace: .init(worktree: choices.worktree, branch: branch),
          messageID: choices.messageID, text: text, attachments: attachments)
        draft.pendingFirstMessage = message
        workspace.owner?.root.save()
      }
      try await server.send(.firstMessage(message))
      draft.pendingFirstMessage = nil
      draft.newChat = nil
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
