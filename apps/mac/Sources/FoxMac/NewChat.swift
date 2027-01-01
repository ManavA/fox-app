import AppKit
import FoxKit

struct BranchSwitch: Codable, Equatable {
  var ref, local, folder: String
}

protocol BranchSwitcher: AnyObject, Sendable {
  func checkout(_ cwd: String) async throws -> Checkout
  func switchChangeBranch(_ name: String, in directory: String) async throws
}
extension RemoteServer: BranchSwitcher {}

struct NewChatChoices: Codable, Equatable {
  var projectID: String?
  var folder: String? = nil
  var permission: String
  var branch: String? = nil
  var worktree = false
  var worktreePath: String?
  var switchTo: BranchSwitch?
  var startFromOrigin: Bool?
  var includeChanges: Bool?
  var repositories: [String]?
  var scratch: Bool?
  var commander: Bool?
  var group: NamedChatGroup?
  var triage: TriageDraft?
  var interactionMode: String?
  var balancesMachine: Bool?
  var selectedModels: [FoxModel]?
  var raceAgents: [DraftRaceAgent]?
  var pendingModelLaunches: [FirstMessage]?
  var rejectedModelSelections: [FoxModel]?
  var commandID = UUID().uuidString
  var messageID = UUID().uuidString

  mutating func pick(_ ref: Branch?) {
    switchTo = nil
    includeChanges = nil
    branch = ref?.current == true ? nil : ref?.name
    worktree = branch != nil
    worktreePath = worktree ? ref?.worktreePath : nil
    if !worktree || worktreePath != nil { startFromOrigin = nil }
  }

  /// The place for a new chat until the person picks one. With another agent in the folder it is
  /// a copy of the files as they are now.
  mutating func start(_ place: WorkPlace) {
    worktree = place != .folder
    includeChanges = place == .copyWhenTaken ? true : nil
    startFromOrigin = place == .copyWhenTaken ? false : nil
  }

  var preparesNewWorktree: Bool { selectedModels != nil || (worktree && worktreePath == nil) }

  func launchWorkspace(defaultBranch: String? = nil) -> FirstMessage.Workspace {
    .init(worktree: worktree, branch: branch ?? (worktree ? defaultBranch : nil),
      worktreePath: worktreePath, startFromOrigin: startFromOrigin, repositories: repositories,
      includeChanges: includeChanges)
  }

  static let permissions = ["approval-required", "auto-accept-edits", "auto", "full-access"]
  static let permissionNames = ["Supervised", "Auto-accept edits", "Auto", "Full access"]
  static let sandboxFullAccess = "Work in your chosen folders without asking."
  static let sandboxReason = "New chats ask first, because Codex cannot use its own sandbox inside an App Store app."
  static let superAgentSymbol = "bolt.fill"
  static let permissionSymbols = ["lock", "pencil", "checkmark.shield", "shield.slash"]
  static let permissionDescriptions = [
    "Ask before commands and file changes.",
    "Auto-approve edits, ask before other actions.",
    "Supported providers approve routine actions. ACP agents run without asking; others still ask.",
    "Allow commands and edits without prompts.",
  ]
  static let permissionLines = [
    "Ask before commands and file changes.",
    "Approve edits, ask before other actions.",
    "Approve routine actions, ask for the rest.",
    "Run commands and edits without asking.",
  ]
}

extension Checkout {
  var hasLocalChanges: Bool { hasWorkingTreeChanges ?? !workingTree.files.isEmpty }
}

enum DraftBranches {
  case loading
  case loadingMore([Branch])
  case ready([Branch])
  case failed(String)

  var loaded: [Branch] {
    switch self {
    case .ready(let refs), .loadingMore(let refs): refs
    default: []
    }
  }
}

extension Branch {
  var draftBadge: String { current ? "Current" : worktreePath != nil ? "Folder copy" : "Create folder copy" }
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

  @MainActor var detail: String {
    switch self {
    case .opening: ""
    case .failed(let error):
      [NativeStrings.text("The project is still available. Try opening the draft again."), error]
        .filter { !$0.isEmpty }.joined(separator: "\n")
    case .notice(let notice): notice
    case .link(_, let detail, _): detail
    }
  }
}

extension Workspace {
  func newChatPermission(_ project: Project?) -> String {
    let projectDefaults = facts(for: project?.id).projectDefaults
    let entry = project.map { ProjectSettingsValues.overrides($0.id, in: projectDefaults) } ?? [:]
    if let mode = (entry["defaultRuntimeMode"] ?? projectDefaults["defaultRuntimeMode"])?.string { return mode }
    #if FOX_STORE
      return p.lastDraftPermission ?? "full-access"
    #else
      return p.lastDraftPermission ?? p.threadPermissions ?? "full-access"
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
        menu.chatAction(name, enabled: here.permissions.contains("terminal:operate")) { [weak self] in
          self?.runProjectAction(action)
        }
      }
    }
    menu.chatAction("Add project") { [weak self] in self?.addProject() }
    menu.popUp(positioning: nil, at: .zero, in: projectMenu)
  }

  func chooseDraftFolder(_ chat: Conversation) {
    let presenter = chat.workspace ?? self
    guard presenter.window != nil else { return }
    if chat.server is RemoteServer, presenter.live {
      chat.closeDraftFloatingMenu(restoreFocus: false)
      presenter.showProjectPanel(for: chat)
      return
    }
    let add: (String) -> Void = { [weak self, weak chat] path in
      guard let self, let chat else { return }
      Task { await self.registerDraftFolder(path, for: chat) }
    }
    if let place = presenter.places.first(where: { $0.id == ComputerID.computer(chat.id) }), presenter.isThisMac(place) {
      presenter.chooseMacFolder(done: add)
      return
    }
    if let reader = chat.server as? any ServerFolderReader {
      let relativeTo = presenter === self ? chat.draftProject?.path : nil
      presenter.browseServerFolders(reader, register: add, allowCreation: true, relativeTo: relativeTo)
    } else {
      presenter.prompt("Local folder", "Enter a full folder path on the connected computer.", submit: "Add", done: add)
    }
  }

  func registerDraftFolder(_ path: String, for chat: Conversation) async {
    let place = chat.place, server = chat.server
    guard place.connected, place.permissions.contains("orchestration:operate"), chat.draft.newChat != nil else {
      chat.showDraftFailure(.notice("This connection cannot add projects."))
      return
    }
    let original = chat.draft.newChat
    do {
      let project = try await registerFolder(path, on: ComputerID.computer(chat.id), server: server)
      guard chat.draft.newChat == original, !chat.draft.sending else { return }
      let model = chat.draft.selection
      chat.setDraftFolder(project.path)
      chat.draft.selection = model
      chat.refresh()
    } catch {
      chat.showDraftFailure(.failed(error.localizedDescription)) { [weak self, weak chat] in
        guard let self, let chat else { return }
        Task { await self.registerDraftFolder(path, for: chat) }
      }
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
      || draftProject.map { workspace?.isScratch($0) == true } == true
  }

  var hasDraftProject: Bool { !isScratchChat && (draftProject != nil || draft.newChat?.folder != nil) }
  var canLaunchDraft: Bool { hasDraftProject || isScratchChat }
  var hasPickableDraftProject: Bool {
    guard let workspace else { return false }
    return workspace.shell.projects.contains { !workspace.isScratch($0) }
  }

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

  var offersScratch: Bool { place.scratchRoot != nil || online && server is RemoteServer }

  func startWithoutProject() {
    guard online, offersScratch, !draft.sending, let original = draft.newChat,
      !draft.pendingLaunch else { return }
    let ensureScratch: () async throws -> String
    if let draftLinkPort { ensureScratch = draftLinkPort.scratch }
    else if let remote = server as? RemoteServer { ensureScratch = { try await remote.ensureScratchProject() } }
    else { return }
    showDraftFailure(.opening)
    let request = Task { [weak self] in
      do {
        let id = try await ensureScratch()
        guard let self, !Task.isCancelled, draft.newChat == original, !draft.sending else { return }
        draft.newChat?.projectID = id
        draft.newChat?.scratch = true
        draft.newChat?.folder = nil
        draft.newChat?.pick(nil)
        draft.registeredFolder = false
        showDraftFailure(nil)
        workspace?.needsLayout = true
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
    draftCheckoutIsRepo = nil
    draftRepositories = []
    draftFolderChanged = false
    draftBranchTask?.cancel()
    draftBranches = .ready([])
    guard let current, let reader = server as? any ProjectReader else { return }
    draftBranches = .loading
    let project = draftProject?.id
    let preparingWorktree = draft.newChat?.worktree == true
    draftBranchTask = Task { [weak self] in
      do {
        let remote = reader as? RemoteServer
        let checkout = try await reader.checkout(current)
        let repositoryProject = preparingWorktree || !checkout.isRepo ? project : nil
        async let repositories = remote?.draftRepositories(repositoryProject)
        let branches = if checkout.isRepo, let remote {
          try await remote.branches(current, includeRemotes: true) { @MainActor [weak self] refs in
            guard let self, !Task.isCancelled, draftBranchPath == current else { return }
            draftBranchName = checkout.refName
            draftBranches = .loadingMore(refs)
            draftFloatingMenu?.updateBranchPicker(current: draftBranchName, state: draftBranches)
            refresh()
          }
        } else {
          [Branch]()
        }
        let found = (try? await repositories) ?? []
        guard let self, !Task.isCancelled, draftBranchPath == current else { return }
        draftCheckoutIsRepo = checkout.isRepo
        draftFolderChanged = checkout.hasLocalChanges
        draftRepositories = found
        draftBranchName = checkout.refName
        draftBranches = .ready(branches)
        draftFloatingMenu?.updateBranchPicker(current: draftBranchName, state: draftBranches)
        refresh()
      } catch {
        guard let self, !Task.isCancelled, draftBranchPath == current else { return }
        draftBranches = .failed(error.localizedDescription)
        draftFloatingMenu?.updateBranchPicker(current: draftBranchName, state: draftBranches)
        refresh()
      }
    }
  }

  func setDraftFolder(_ path: String) {
    guard let workspace, draft.newChat != nil, !draft.sending, !draft.pendingLaunch, !switchingDraftBranch else { return }
    let existing = workspace.project(at: path, on: ComputerID.computer(id))
    if let existing, existing.archivedAt != nil { workspace.runSidebarRequest { try await workspace.bringBack(existing.id) } }
    if draft.newChat?.folder == path || (existing != nil && draft.newChat?.projectID == existing?.id) { return }
    selectDraftProject(existing, id: existing?.id ?? ComputerID.join(ComputerID.computer(id), UUID().uuidString), folder: existing == nil ? path : nil)
    workspace.recentDraftFolders.removeAll { $0 == path }
    workspace.recentDraftFolders.insert(path, at: 0)
    workspace.recentDraftFolders = Array(workspace.recentDraftFolders.prefix(8))
  }

  func selectDraftProject(_ existing: Project?, id: String, folder: String? = nil) {
    guard let workspace else { return }
    draftFeedback = nil
    retryDraft = nil
    draft.registeredFolder = false
    draft.newChat?.projectID = id
    draft.newChat?.scratch = nil
    draft.newChat?.balancesMachine = nil
    draft.newChat?.folder = folder
    draft.newChat?.repositories = nil
    draft.newChat?.pick(nil)
    let defaults = workspace.newProjectChatDefaults(existing)
    draft.newChat?.start(defaults.place)
    draft.worktreeManuallyChosen = false
    workspace.loadWorkspaceDefault(for: draft, project: existing)
    if let model = defaults.model { draft.selection = model }
    workspace.needsLayout = true
    refresh()
  }

  func refreshDraftControls() {
    prepareDraftWorktreeDefault()
    updateDraftBranch()
    updateDraftPermissionLimits()
    if workspace?.live == true && draft.newChat != nil && window != nil {
      loadProjectTools()
      if online { loadDraftMachines() }
    }
    let empty = isHero
    refreshAwayChats()
    let triage = draft.newChat?.triage
    triageMachine.stringValue = triage?.label(connected: online) ?? ""
    triageMachine.isHidden = !empty || triage == nil
    triageCommand.isHidden = triageMachine.isHidden
    heroHeading.stringValue = NativeStrings.text(draft.newChat?.commander == true ? "What should Commander plan?"
      : hasDraftProject ? "What should we build?" : "Add a project to start")
    let title = draftProject?.name ?? draft.newChat?.folder.map { ($0 as NSString).lastPathComponent }
    heroProject.title = isScratchChat ? NativeStrings.text("No project") : title ?? NativeStrings.text("Open Folder…")
    scratchLink.isHidden = triage != nil || !empty || isScratchChat || !offersScratch
      || draft.newChat == nil || (!hasDraftProject && !hasPickableDraftProject)
    heroProject.setAccessibilityLabel(heroProject.title)
    let editable = !draft.sending && !draft.pendingLaunch
    heroProject.isEnabled = draft.newChat != nil && editable
    heroProject.setAccessibilityRole(hasPickableDraftProject || hasDraftProject ? .popUpButton : .button)
    let scratchShortcut = workspace.flatMap { workspace in
      workspace.sharedKeybindings.flatMap { config in
        KeyboardShortcutRows.resolved(config).last { rule in
          rule.command == "chat.newWithoutProject" && rule.whenAst?.matches(workspace.keybindingContext) != false
        }
      }
    }
    let scratchTip = scratchShortcut.flatMap { rule in
      rule.shortcut.binding.map { binding in
        NativeStrings.text("New chat without a project") + " " + KeyboardShortcutRows.marks(binding.key, flags: binding.flags).joined()
      }
    }
    scratchLink.toolTip = scratchTip
    draftStart.scratch.toolTip = scratchTip
    heroHeading.isHidden = !empty
    heroProject.isHidden = triage != nil || !empty || (draft.newChat == nil && title == nil)
    let new = draft.newChat != nil
    draftGroupLabel.stringValue = draft.newChat?.group.map { "In group \($0.name)" } ?? ""
    draftGroupLabel.isHidden = !empty || draftGroupLabel.stringValue.isEmpty
    let pending = draft.pendingMessage?.initialMessage
    let frozenPrompt = pending.map { message in
      let text = ChatMessage.words(message.text).promptText.trimmingCharacters(in: .whitespacesAndNewlines)
      let files = message.attachments.map(\.name).joined(separator: ", ")
      return [text, files].filter { !$0.isEmpty }.joined(separator: "\n")
    }
    draftFeedbackHeading.stringValue = NativeStrings.text(pending == nil ? draftFeedback?.heading ?? "" : "First message awaiting confirmation")
    draftFeedbackHeading.isHidden = !empty || draftFeedbackHeading.stringValue.isEmpty
    draftFeedbackDetail.stringValue = [frozenPrompt, draftFeedback?.detail].compactMap { $0 }.joined(separator: "\n")
    draftFeedbackDetail.isHidden = !empty || draftFeedbackDetail.stringValue.isEmpty
    draftRetry.title = NativeStrings.text(pending == nil ? draftFeedback?.action ?? "Try again" : "Retry first message")
    draftRetry.toolTip = frozenPrompt
    draftRetry.isEnabled = online && !draft.sending
    draftRetry.isHidden = !empty || (pending == nil && retryDraft == nil)
    draftRetry.imagePosition = .imageLeading
    permission.isHidden = !new && !empty && existingCheckout == nil
    checkout.isHidden = isScratchChat || !new && !empty
    branch.isHidden = isScratchChat || !new && !empty && existingCheckout?.branch == nil
    if let choices = draft.newChat {
      let savedIndex = NewChatChoices.permissions.firstIndex(of: choices.permission) ?? 0
      draftPermissionIndex = availableDraftPermissions.contains(savedIndex) ? savedIndex : availableDraftPermissions[0]
      let separateWorktrees = choices.selectedModels != nil
      let makesCopy = separateWorktrees || choices.worktreePath == nil && choices.worktree
      checkout.title = NativeStrings.text(makesCopy ? "New folder copy" : choices.worktreePath != nil ? "Previous folder copy" : "Project folder")
      let change = separateWorktrees ? nil : choices.switchTo
      let switches = change.map { choices.raceAgents == nil && !draftFolderChanged && !worksElsewhere(in: $0.folder) } == true
      checkoutExplanation.stringValue = if separateWorktrees { NativeStrings.text("Each model gets its own folder copy.") }
        else if switches, let change {
          said("Fox switches %1$@ to %2$@ when you send.", draftProject?.name ?? (change.folder as NSString).lastPathComponent, change.local)
        } else { NativeStrings.text("Fox creates a folder copy when you send.") }
      checkoutExplanation.isHidden = draftFeedback != nil
        || (!separateWorktrees && change == nil && (!choices.worktree || choices.worktreePath != nil))
      branch.title = change?.local ?? choices.branch ?? draftBranchName ?? NativeStrings.text("Current branch")
      branch.isEnabled = hasDraftProject && editable && online && !switchingDraftBranch
      checkout.isEnabled = canChooseDraftWorkspace
      permission.isEnabled = mayReply && editable && online
    } else {
      checkout.title = NativeStrings.text("Project folder")
      checkoutExplanation.isHidden = true
      checkout.isEnabled = false
      branch.title = existingCheckout?.branch ?? NativeStrings.text("Current branch")
      branch.isEnabled = false
      let savedIndex = NewChatChoices.permissions.firstIndex(of: existingCheckout?.runtimeMode ?? "") ?? 0
      draftPermissionIndex = availableDraftPermissions.contains(savedIndex) ? savedIndex : availableDraftPermissions[0]
      #if FOX_STORE
        permission.isEnabled = false
      #else
        permission.isEnabled = mayReply && existingCheckout != nil && online && !draft.sending
      #endif
    }
    if new && !offersDraftWorkspaceChoices {
      branch.isHidden = true
      checkout.isHidden = true
    }
    draftMachineButton.isHidden = !new || isScratchChat || (workspace?.draftComputers(for: id).count ?? 0) < 2
    draftMachineButton.isEnabled = editable && online && !switchingDraftBranch
    let runOn = NativeStrings.text("Run on")
    let machineStatus = runOn + (place.name.map { ": " + $0 } ?? "")
    let balancing = draft.newChat?.balancesMachine == true ? NativeStrings.text("Auto balance") : nil
    draftMachineButton.title = place.name ?? runOn
    draftMachineButton.toolTip = [machineStatus, balancing].compactMap { $0 }.joined(separator: " · ")
    draftMachineButton.setAccessibilityLabel(draftMachineButton.toolTip)
    updateDraftRepositoryControls()
    if new {
      checkout.image = checkout.title == NativeStrings.text("New folder copy") ? s.symbol("folder.badge.plus", size: 12)
        : ChromeGlyph.shared(.folder, size: Measures.disclosureSymbol, trailing: 3)
      draftFolder.image = s.symbol("folder", size: 12)
    }
    permission.title = NativeStrings.text(NewChatChoices.permissionNames[draftPermissionIndex])
    permission.imageHugsTitle = true
    permission.image = ChromeGlyph.spaced(
      s.symbol(NewChatChoices.permissionSymbols[draftPermissionIndex], size: new ? 11 : 12), trailing: 4)
    permission.toolTip = replyBlock ?? permission.title + " · " + NativeStrings.text(NewChatChoices.permissionDescriptions[draftPermissionIndex])
    permission.setAccessibilityHelp(NativeStrings.text(NewChatChoices.permissionDescriptions[draftPermissionIndex]))
    #if !FOX_STORE
      if superAgentFlow?.state.on == true {
        permission.title = NativeStrings.text("Super agent mode")
        permission.image = ChromeGlyph.spaced(s.symbol(NewChatChoices.superAgentSymbol, size: new ? 11 : 12), trailing: 4)
        permission.toolTip = NativeStrings.text("On for all chats. The choice above applies again when you turn this off.")
      }
    #endif
    permission.setAccessibilityValue(permission.title)
    hint.font = s.hintFont()
    hint.stringValue = NativeStrings.text("Ask anything. @ files, $ skills, / commands")
    #if !FOX_STORE
      chatActions.isHidden = new
    #endif
  }

  func showDraftProjects(anchor: NSView? = nil) {
    guard let workspace, draft.newChat != nil else { return }
    let computer = place.name ?? place.destination?.base.host ?? "This computer"
    let projects = workspace.shell.projects.filter { !workspace.isScratch($0) }
    var targets = [String: Project]()
    let rows = workspace.projectPickerGroups.flatMap { group -> [DraftProjectRow] in
      let heading = group.count > 1 ? group.first?.name : nil
      let last = group.lazy.compactMap(\.project.repositoryKey).first.flatMap { workspace.root.p.lastCopies?[$0] }
      return (group.filter { $0.project.id == last } + group.filter { $0.project.id != last }).compactMap { choice in
        let project = choice.project, facts = workspace.facts(for: project.id)
        guard facts.connected || ComputerID.computer(project.id) == ComputerID.computer(id) else { return nil }
        targets[project.id] = project
        return DraftProjectRow(id: project.id, title: heading == nil ? project.name : project.path,
          path: project.path, computer: facts.name ?? facts.destination?.base.host ?? "This computer",
          pinned: project.pinnedAt != nil, image: ProjectMark.image(project, style: s), group: heading)
      }
    }
    let recent = workspace.recentDraftFolders.filter { path in !projects.contains { $0.path == path } }.map {
      DraftProjectRow(id: $0, title: ($0 as NSString).lastPathComponent, path: $0, computer: computer, pinned: false)
    }
    let picker = DraftProjectPicker(s, rows: rows + recent, selected: draft.newChat?.projectID,
      select: { [weak self] row in
        guard let self else { return }
        closeDraftFloatingMenu()
        if let project = targets[row.id], ComputerID.computer(project.id) != ComputerID.computer(id) {
          moveComposer(to: ComputerID.computer(project.id), matching: project, exact: true)
        } else {
          if draft.newChat?.projectID != row.id { setDraftFolder(row.path) }
          window?.makeFirstResponder(editor)
        }
      }, pin: { [weak self] row in
        guard let self else { return nil }
        let members = row.memberIDs.isEmpty ? [row.id] : row.memberIDs
        let requests = members.compactMap { id -> (RemoteServer, String)? in
          guard targets[id] != nil, workspace.mayOperate(id), let remote = workspace.server as? RemoteServer else { return nil }
          return (remote, id)
        }
        guard requests.count == members.count else { return nil }
        Task {
          do {
            for (remote, id) in requests { try await remote.pinProject(id, pinned: !row.pinned) }
          } catch {
            closeDraftFloatingMenu()
            showDraftFailure(.notice(error.localizedDescription))
          }
        }
        return !row.pinned
      }, create: { [weak self] name in
        self?.showNewProject(named: name.isEmpty ? nil : name, backToMenu: true)
      }, open: { [weak self] in
        self?.closeDraftFloatingMenu()
        self?.openDraftFolder()
      }, scratch: !offersScratch ? nil : { [weak self] in
        self?.closeDraftFloatingMenu()
        self?.startWithoutProject()
      })
    showDraftFloatingMenu(picker, anchor: anchor ?? heroProject, placement: anchor == nil || anchor === draftStart.choose ? .project : .workspace)
  }

  func showDraftBranches() {
    showDraftContext(makeDraftBranchPicker(), anchor: branch, edge: .minY)
  }

  func draftBranchMenu() -> NSMenu {
    let menu = NSMenu()
    menu.appearance = appearance
    menu.autoenablesItems = false
    let current = draftBranchName ?? NativeStrings.text("Current branch")
    menu.chatAction("\(current)   Current") { [weak self] in self?.selectDraftBranch(nil) }
    switch draftBranches {
    case .loading:
      menu.chatAction("Loading…", enabled: false) {}
    case .failed(let error):
      let item = menu.addItem(withTitle: "Couldn’t load branches", action: nil, keyEquivalent: "")
      item.toolTip = error
      menu.chatAction("Try again") { [weak self] in self?.updateDraftBranch(force: true) }
    case .ready(let refs), .loadingMore(let refs):
      for ref in refs where !ref.current {
        menu.chatAction("\(ref.name)   \(ref.draftBadge)") { [weak self] in self?.selectDraftBranch(ref) }
        menu.items.last?.toolTip = ref.worktreePath
        menu.items.last?.state = draft.newChat?.branch == ref.name ? .on : .off
      }
    }
    return menu
  }

  func selectDraftBranch(_ ref: Branch?) {
    draft.worktreeManuallyChosen = true
    if draft.newChat?.worktree == true && (ref == nil || ref?.current == true) {
      draft.newChat?.branch = nil
      draft.newChat?.worktreePath = nil
    } else {
      draft.newChat?.pick(ref)
    }
    refresh()
  }

  var offersDraftWorkspaceChoices: Bool {
    draftCheckoutIsRepo != false || draftRepositories.contains { $0.state == "git" }
  }

  private var canChooseDraftWorkspace: Bool {
    hasDraftProject && offersDraftWorkspaceChoices && draft.newChat != nil
      && !draft.sending && !draft.pendingLaunch && !switchingDraftBranch && draft.newChat?.selectedModels == nil
  }

  func draftCheckoutMenu() -> NSMenu {
    let menu = NSMenu()
    menu.appearance = appearance
    menu.autoenablesItems = false
    guard offersDraftWorkspaceChoices else { return menu }
    menu.chatAction("Project folder", enabled: canChooseDraftWorkspace) { [weak self] in self?.selectCurrentDraftCheckout() }
    menu.items.last?.image = NSImage(systemSymbolName: "folder", accessibilityDescription: nil)
    if let branch = draftBranchName, let item = menu.items.last as? ChatMenuItem {
      item.detail = branch
      item.subtitle(branch)
    }
    menu.items.last?.state = draft.newChat?.worktree == true ? .off : .on
    menu.chatAction("New folder copy", enabled: canChooseDraftWorkspace) { [weak self] in self?.selectNewDraftWorktree() }
    menu.items.last?.image = NSImage(systemSymbolName: "folder.badge.plus", accessibilityDescription: nil)
    menu.items.last?.state = draft.newChat?.worktree == true && draft.newChat?.worktreePath == nil ? .on : .off
    let previous = workspace?.shell.chats.filter {
      $0.projectID == draft.newChat?.projectID && $0.archivedAt == nil
        && $0.worktreePath != nil && $0.worktreePath != draft.newChat?.worktreePath
    }.max { $0.updatedAt < $1.updatedAt }
    if let previous, let path = previous.worktreePath {
      let title = previous.branch.map { said("Previous folder copy (%1$@)", $0) } ?? "Previous folder copy"
      menu.chatAction(title, enabled: canChooseDraftWorkspace) { [weak self] in
        guard let self else { return }
        draft.worktreeManuallyChosen = true
        draft.newChat?.switchTo = nil
        draft.newChat?.branch = previous.branch
        draft.newChat?.worktreePath = path
        draft.newChat?.worktree = true
        draft.newChat?.startFromOrigin = nil
        refresh()
      }
      menu.items.last?.toolTip = path
    }
    return menu
  }

  func refreshStartPlace() { workspace?.refreshStartPlace(of: draft) }

  /// True where the setting makes a copy of the files as they are now.
  var copiesPresentFiles: Bool {
    guard draft.newChat?.selectedModels == nil, let workspace, let project = draftProject else { return false }
    return workspace.newProjectChatDefaults(project).place == .copyWhenTaken
  }

  func selectNewDraftWorktree() {
    draft.worktreeManuallyChosen = true
    if let change = draft.newChat?.switchTo {
      draft.newChat?.branch = change.ref
      draft.newChat?.switchTo = nil
    }
    draft.newChat?.worktree = true
    draft.newChat?.worktreePath = nil
    draft.newChat?.startFromOrigin = nil
    draft.newChat?.includeChanges = nil
    draftWorktreeDefaultTask?.cancel()
    draftWorktreeDefaultTask = nil
    updateDraftBranch(force: true)
    refresh()
  }

  private func prepareDraftWorktreeDefault() {
    guard let choices = draft.newChat, choices.preparesNewWorktree, choices.startFromOrigin == nil, online else {
      draftWorktreeDefaultTask?.cancel()
      draftWorktreeDefaultTask = nil
      return
    }
    guard draftWorktreeDefaultTask == nil else { return }
    let reader = server as? any DraftWorktreeSettingsReader
    let task = Task { try await reader?.draftWorktreesStartFromOrigin(project: choices.projectID) ?? true }
    draftWorktreeDefaultTask = task
    Task { [weak self] in
      guard let value = try? await task.value, !task.isCancelled, let self,
        draft.newChat?.projectID == choices.projectID, draft.newChat?.preparesNewWorktree == true,
        draft.newChat?.startFromOrigin == nil else { return }
      draft.newChat?.startFromOrigin = value
      draftFloatingMenu?.updateStartFromRemote(value)
      (draftContextPopover?.contentViewController as? DraftBranchPicker)?.updateStartFromRemote(value)
      refresh()
    }
  }

  private func draftWorktreeStartFromOrigin(_ choices: NewChatChoices) async throws -> Bool? {
    guard choices.preparesNewWorktree else { return nil }
    if let saved = choices.startFromOrigin { return saved }
    do {
      if let task = draftWorktreeDefaultTask { return try await task.value }
      return try await (server as? any DraftWorktreeSettingsReader)?
        .draftWorktreesStartFromOrigin(project: choices.projectID) ?? true
    } catch {
      draftWorktreeDefaultTask = nil
      throw error
    }
  }

  func worksElsewhere(in folder: String) -> Bool {
    guard let shell = workspace?.shell else { return false }
    return shell.chats.contains { chat in
      chat.id != id && chat.status == .working && ComputerID.computer(chat.id) == ComputerID.computer(id)
        && (chat.worktreePath ?? shell.projects.first { $0.id == chat.projectID }?.path) == folder
    }
  }

  func switchedBranch(_ choices: NewChatChoices, on server: any BranchSwitcher) async throws -> NewChatChoices {
    guard let change = choices.switchTo else { return choices }
    var next = choices
    next.switchTo = nil
    let changed = try await server.checkout(change.folder).hasLocalChanges
    if changed || choices.raceAgents != nil || worksElsewhere(in: change.folder) {
      next.worktree = true
      next.worktreePath = nil
      next.branch = change.ref
      next.startFromOrigin = false
    } else {
      try await server.switchChangeBranch(change.ref, in: change.folder)
      if next.worktreePath != nil { next.branch = change.local }
    }
    return next
  }

  func sendFirstMessage(
    _ choices: NewChatChoices, text: String, attachments: [FoxKit.Attachment], context: TerminalMessageContext? = nil,
    sendRace: ((DraftRaceLaunch) async throws -> Void)? = nil
  ) async throws {
    let pending = draft.pendingFirstMessage
    guard let workspace, let model = pending?.modelSelection ?? draft.selection,
      let project = pending?.projectId ?? choices.projectID else {
      throw FoxClientError.rejected("Choose a project and set up an agent to send a message.")
    }
    if !draft.pendingLaunch, let denial = draftManagedPermissionDenial(draftPermissionIndex) {
      throw FoxClientError.rejected(denial)
    }
    if let folder = choices.folder, !workspace.shell.projects.contains(where: { $0.id == project }),
      !draft.registeredFolder {
      try await server.send(.newProject(id: project, title: (folder as NSString).lastPathComponent, path: folder, commandID: project))
      draft.registeredFolder = true
    }
    if choices.selectedModels != nil {
      try await sendDraftToMultipleModels(choices, project: project, text: text, attachments: attachments, context: context)
      return
    }
    var choices = choices
    if draft.pendingFirstMessage == nil, choices.switchTo != nil, let server = server as? any BranchSwitcher {
      choices = try await switchedBranch(choices, on: server)
      draft.newChat = choices
    }
    workspace.pendingChats.insert(id)
    do {
      let message: FirstMessage
      if let pending = draft.pendingFirstMessage {
        message = pending
      } else {
        let branch: String?
        var plainFolder = false
        if choices.worktree && choices.worktreePath == nil && choices.branch == nil,
          let server = server as? RemoteServer, let cwd = draftProject?.path ?? choices.folder {
          let state = try await server.checkout(cwd)
          branch = state.isRepo ? state.refName : plainDraftWorktreeBase
          if !state.isRepo, choices.includeChanges == true { plainFolder = true }
        } else {
          branch = choices.branch
        }
        var launchChoices = choices
        if plainFolder { launchChoices.start(.folder) }
        launchChoices.startFromOrigin = try await draftWorktreeStartFromOrigin(choices)
        if choices.repositories != nil || rememberedDraftRepositories != nil {
          launchChoices.repositories = selectedDraftRepositories
        }
        message = FirstMessage(
          commandID: choices.commandID, chat: id, project: project, model: model,
          permission: NewChatChoices.permissions[draftPermissionIndex], workspace: launchChoices.launchWorkspace(defaultBranch: branch),
          messageID: choices.messageID, text: choices.commander == true ? Workspace.commanderPrompt + text : text,
        attachments: attachments, group: choices.group,
          interaction: choices.interactionMode ?? "default", context: context,
          registerCommander: choices.commander == true ? true : nil)
        draft.pendingFirstMessage = message
        workspace.owner?.root.save()
      }
      if let agents = choices.raceAgents {
        guard canConfigureDraftRace, (2...4).contains(agents.count) else {
          throw FoxClientError.rejected("Race requires two to four agents and source control access.")
        }
        let launch = DraftRaceLaunch(message, agents: agents)
        if let sendRace { try await sendRace(launch) }
        else if let remote = server as? RemoteServer { try await remote.startDraftRace(launch) }
        else { throw FoxClientError.rejected("This connection cannot start a race.") }
      } else {
        try await server.send(.firstMessage(message))
      }
      draft.pendingFirstMessage = nil
      draft.newChat = nil
      workspace.rememberPlace(message.projectId, of: id)
      workspace.nameCommander(id, sent: message.initialMessage.text)
      draft.visible?.showDraftFailure(nil)
      draft.launched = true
      let defaults = workspace.owner?.root.workspace ?? workspace
      if choices.commander != true { defaults.p.lastDraftPermission = message.runtimeMode }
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
        if choices.raceAgents == nil {
          draft.newChat?.commandID = UUID().uuidString
          draft.newChat?.messageID = UUID().uuidString
        }
      }
      workspace.pendingChats.remove(id)
      throw error
    }
  }

  private func sendDraftToMultipleModels(
    _ choices: NewChatChoices, project: String, text: String, attachments: [FoxKit.Attachment],
    context: TerminalMessageContext?
  ) async throws {
    guard let workspace, let models = choices.selectedModels else { return }
    if choices.pendingModelLaunches == nil {
      guard allowsMultipleDraftModels else {
        throw FoxClientError.rejected("Update this server before starting multiple models.")
      }
      guard draftCheckoutIsRepo == true, let branch = choices.branch ?? choices.switchTo?.ref ?? draftBranchName, !branch.isEmpty else {
        throw FoxClientError.rejected("Multiple models need a new chat in a Git project. Each gets its own folder copy.")
      }
      guard models.allSatisfy({ model in
        catalog.contains { $0.instanceId == model.instanceId && $0.models.contains { $0.slug == model.model } }
      }) else {
        throw FoxClientError.rejected("One of the selected models is unavailable on this computer.")
      }
      let startFromOrigin = try await draftWorktreeStartFromOrigin(choices)
      let strategy = FirstMessage.Workspace(worktree: true, branch: branch, startFromOrigin: startFromOrigin,
        repositories: choices.repositories == nil && rememberedDraftRepositories == nil ? nil : selectedDraftRepositories)
      draft.newChat?.pendingModelLaunches = models.map { model in
        FirstMessage(commandID: UUID().uuidString, chat: UUID().uuidString, project: project, model: model,
          permission: NewChatChoices.permissions[draftPermissionIndex], workspace: strategy,
          messageID: UUID().uuidString, text: text, attachments: attachments, group: choices.group,
          interaction: choices.interactionMode ?? "default", context: context)
      }
      workspace.owner?.root.save()
    }
    var lastRejection: FoxClientError?
    for message in draft.newChat?.pendingModelLaunches ?? [] {
      do {
        try await server.send(.firstMessage(message))
      } catch let error as FoxClientError {
        guard case .rejected = error else { throw error }
        lastRejection = error
        let rejected = draft.newChat?.rejectedModelSelections ?? []
        draft.newChat?.rejectedModelSelections = rejected + [message.modelSelection]
      }
      draft.newChat?.pendingModelLaunches?.removeFirst()
      workspace.owner?.root.save()
    }
    draft.newChat?.pendingModelLaunches = nil
    if let failures = draft.newChat?.rejectedModelSelections, let first = failures.first {
      draft.newChat?.rejectedModelSelections = nil
      draft.newChat?.selectedModels = failures
      configureModels(catalog, first)
      workspace.owner?.root.save()
      throw lastRejection ?? FoxClientError.rejected("Some models couldn’t start. Review the remaining models and try again.")
    }
    showDraftFailure(nil)
    refresh()
  }

}
