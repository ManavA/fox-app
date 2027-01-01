import AppKit
import FoxKit

struct StashedPrompt: Codable, Equatable, Identifiable {
  let id: UUID
  let text: String
  let files: [Attachment]
  let fresh: Bool
  var date: Date?
  var referenceEnvironment: String?

  init(text: String, files: [Attachment], fresh: Bool, referenceEnvironment: String? = nil) {
    id = UUID()
    self.text = text
    self.files = files
    self.fresh = fresh
    date = .now
    self.referenceEnvironment = referenceEnvironment
  }

  @MainActor var title: String {
    text.split(whereSeparator: \.isNewline).first.map { String($0.prefix(85)) }
      ?? files.first?.name ?? NativeStrings.text("Fresh session")
  }

  /// When it was put away, and how many files wait with it.
  @MainActor var detail: String? {
    let parts = [
      date?.formatted(.relative(presentation: .named)),
      files.isEmpty ? nil : files.count == 1 ? NativeStrings.text("1 file") : said("%1$@ files", String(files.count)),
    ].compactMap { $0 }
    return parts.isEmpty ? nil : parts.joined(separator: " · ")
  }
}

struct QueuedPromptEdit: Codable, Equatable {
  let run: String
  let previousText: String
  let text: String
  /// Only in a saved edit, where `text` has the new words: the words of the message when the edit began.
  var original: String? = nil
  /// The files of the message when the edit began.
  var files: [FoxKit.Attachment]? = nil
  /// Additions in edits saved by older versions.
  var added: [Attachment]? = nil
  /// The exact file list in a saved edit, including removals and order.
  var contents: [Attachment]? = nil
}

enum ComposerAvailability: Equatable {
  case disconnected, readOnly, waiting, preparingWorktree, sending, stopping

  @MainActor var title: String {
    switch self {
    case .disconnected: "Computer disconnected"
    case .readOnly: "This device may only read here."
    case .waiting: "Sending when ready"
    case .preparingWorktree: "Preparing folder copy"
    case .sending: "Submitting message"
    case .stopping: "Stopping…"
    }
  }
}

extension Conversation {
  var replyBlock: String? { workspace?.chatWriteBlock(id) }
  var mayReply: Bool { replyBlock == nil }
  var workspaceWriteBlock: String? { workspace?.chatWriteBlock(id, permission: "filesystem:write") }

  func chatWriteAction(in menu: NSMenu, _ title: String, enabled: Bool = true, run: @escaping () -> Void) {
    let reason = replyBlock
    menu.chatAction(title, enabled: enabled, reason: reason) { [weak self] in
      guard self?.mayReply == true else { return }
      run()
    }
    if let reason { menu.items.last?.subtitle(reason) }
  }

  var composerAvailability: ComposerAvailability? {
    if !online { return .disconnected }
    if !mayReply { return .readOnly }
    if stoppingRun { return .stopping }
    if draft.sendHeld || draft.heldAttachmentSend != nil { return .waiting }
    if draft.sending && draft.newChat?.preparesNewWorktree == true { return .preparingWorktree }
    if draft.sending { return .sending }
    return nil
  }

  var composerStatus: String? {
    if online, let replyBlock { return replyBlock }
    guard let availability = composerAvailability else { return nil }
    guard availability == .disconnected, let name = workspace?.markStyle(for: id)?.name else { return NativeStrings.text(availability.title) }
    return awayNotice.isHidden ? name + " is not connected" : nil
  }

  func composerToolsMenu() -> NSMenu {
    let menu = NSMenu()
    menu.appearance = appearance
    if draft.newChat != nil {
      chatWriteAction(in: menu, "Plan first", enabled: online && !draft.sending && !draft.pendingLaunch) { [weak self] in
        self?.selectComposerMode(self?.draft.newChat?.interactionMode == "plan" ? "default" : "plan")
      }
      menu.items.last?.state = draft.newChat?.interactionMode == "plan" ? .on : .off
      menu.chatAction("Stash prompt", enabled: canStashPrompt) { [weak self] in self?.stashPrompt() }
      menu.chatAction("Show stash", enabled: workspace != nil) { [weak self] in self?.showStash() }
      if canConfigureDraftRace {
        let count = draft.newChat?.raceAgents?.count ?? 0
        menu.chatAction(count > 0 ? "Race this task (\(count))" : "Race this task",
          enabled: !draft.sending && !draft.pendingLaunch) { [weak self] in self?.showDraftRace() }
      }
      return menu
    }
    let mode = draft.newChat?.interactionMode ?? existingCheckout?.interactionMode ?? "default"
    for (title, value) in [("Normal mode", "default"), ("Plan mode", "plan")] {
      chatWriteAction(in: menu, title, enabled: online && !working && !draft.sending) { [weak self] in
        self?.selectComposerMode(value)
      }
      menu.items.last?.state = value == mode ? .on : .off
    }
    menu.addItem(.separator())
    menu.chatAction("Fresh session", enabled: draft.newChat == nil && !working && !draft.sending, reason: replyBlock) { [weak self] in
      self?.draft.freshContext = true
      self?.refresh()
    }
    chatWriteAction(in: menu, "Compact and send", enabled: draft.newChat == nil && !working && send.isEnabled
      && !draft.freshContext && draft.queueEdit == nil) { [weak self] in
        self?.compactAndSend()
      }
    menu.chatAction("Keep full history", reason: replyBlock) { [weak self] in
      self?.toggleComposerFullHistory()
    }
    menu.items.last?.state = draft.keepFullHistory ? .on : .off
    menu.addItem(.separator())
    if draft.heldAttachmentSend != nil {
      menu.chatAction("Cancel pending send") { [weak self] in self?.cancelHeldAttachmentSend() }
    }
    menu.chatAction("Stash prompt", enabled: canStashPrompt) { [weak self] in self?.stashPrompt() }
    menu.chatAction("Show stash", enabled: workspace != nil) { [weak self] in self?.showStash() }
    if transcript.speech.message != nil {
      menu.chatAction("Stop reading") { [weak self] in self?.transcript.speech.stop() }
    }
    #if !FOX_STORE
      if microphone.isHidden { menu.chatAction(NativeStrings.text("Dictate"), enabled: microphone.isEnabled) { [weak self] in self?.toggleDictation() } }
      if workspace?.owner?.root.localSetup != nil, ComputerID.computer(id) == nil {
        menu.chatAction("Super agent mode…") { [weak self] in self?.toggleComposerSuperAgent() }
        menu.items.last?.state = superAgentFlow?.state.on == true ? .on : .off
      }
      if draft.newChat == nil {
        menu.chatAction("More chat actions…") { [weak self] in self?.showChatActions() }
      }
    #endif
    return menu
  }

  #if !FOX_STORE
    /// Only for chats of this Mac whose server this app runs.
    var superAgentFlow: SuperAgentFlow? {
      ComputerID.computer(id) == nil ? workspace?.owner?.root.localSetup?.superAgent : nil
    }

    func toggleComposerSuperAgent() {
      guard let flow = superAgentFlow else { return }
      guard flow.state.usable || flow.state.waiting else {
        workspace?.owner?.openSettings(.permissions)
        return
      }
      flow.set(!flow.state.switched)
    }
  #endif

  func showComposerTools() {
    composerToolsMenu().popUp(positioning: nil, at: .zero, in: composerOverflow)
  }

  func selectComposerMode(_ mode: String) {
    guard mayReply, ["default", "plan"].contains(mode), online, !working, !draft.sending else { return }
    if draft.newChat != nil {
      draft.newChat?.interactionMode = mode
      refresh()
      return
    }
    guard let remote = server as? RemoteServer else { return }
    Task {
      do {
        try await remote.configureChat(id, interaction: mode)
        existingCheckout = try await remote.composerCheckout(id)
        refresh()
      } catch { report?(error.localizedDescription) }
    }
  }

  /// A long Claude history is no longer cached after about an hour, so each token counts in full again.
  var compactOffer: Int? {
    guard !isHero, draft.newChat == nil, !working, !draft.freshContext, !draft.keepFullHistory, draft.queueEdit == nil,
      !composerRequest.questionActive, !draft.text.hasPrefix("/"), let provider, provider.driver == "claudeAgent",
      let usage = contextUsage, usage.providerInstanceId == nil || usage.providerInstanceId == provider.instanceId,
      usage.usedTokens >= 200_000, let last = usage.updatedAt,
      Date.now.timeIntervalSince(last) >= usage.promptCacheLifetime else { return nil }
    return usage.usedTokens
  }

  func refreshCompactOffer() {
    let offer = compactOffer
    compactButton.isHidden = offer == nil
    guard let offer else { return }
    let size = offer.formatted(.number.notation(.compactName))
    compactButton.title = said("Compact %1$@ tokens and send", size)
    compactButton.setAccessibilityLabel(compactButton.title)
    compactButton.toolTip = NativeStrings.text("Shortens the long history of this chat first, then sends your message.")
    compactButton.isEnabled = send.isEnabled
  }

  func compactAndSend() {
    guard online, !working, send.isEnabled, draft.newChat == nil, !draft.freshContext,
      draft.queueEdit == nil else { return }
    if draft.keepFullHistory { submit(); return }
    draft.sendHeld = true
    refresh()
    Task {
      do {
        try await server.send(.deliver(id, text: "/compact", attachments: [], mode: .immediate))
        draft.sendHeld = false
        guard let view = draft.visible else { return }
        view.refresh()
        view.submit(queue: true)
      } catch {
        draft.sendHeld = false
        draft.visible?.refresh()
        report?(error.localizedDescription)
      }
    }
  }

  func cancelHeldAttachmentSend() {
    draft.heldAttachmentSend = nil
    refresh()
  }

  func finishComposerIntake(success: Bool, of target: Draft) {
    guard target !== draft else { finishComposerIntake(success: success); return }
    target.loadingFiles = max(0, target.loadingFiles - 1)
    draft.visible?.refresh()
  }

  func finishComposerIntake(success: Bool) {
    draft.loadingFiles = max(0, draft.loadingFiles - 1)
    if !success { draft.heldAttachmentSend = nil }
    let pending = draft.loadingFiles == 0 ? draft.heldAttachmentSend : nil
    if pending != nil { draft.heldAttachmentSend = nil }
    guard let view = draft.visible else { return }
    view.refresh()
    if let pending, view.id == pending.chat, view.composerRequest.message?.id == pending.request,
      !view.composerRequest.questionActive, !view.composerRequest.canDecline, draft.queueEdit == nil {
      view.submit(delivery: pending.delivery, afterSend: pending.afterSend)
    }
  }

  var canStashPrompt: Bool {
    workspace != nil && !draft.pendingLaunch && !draft.sending && !draft.sendHeld && draft.loadingFiles == 0
      && draft.queueEdit == nil && (!draft.text.isEmpty || !draft.files.isEmpty || draft.freshContext)
  }

  func toggleComposerFullHistory() {
    draft.keepFullHistory.toggle()
    refresh()
  }

  private var referenceEnvironment: String? { place.destination?.environmentID ?? place.serverInfo?.environmentID }

  func stashedPrompt(text: String, files: [Attachment], fresh: Bool) -> StashedPrompt {
    StashedPrompt(text: text, files: files, fresh: fresh,
      referenceEnvironment: Editor.hasSecretReference(text) ? referenceEnvironment : nil)
  }

  private func stashRestoreBlock(_ item: StashedPrompt) -> String? {
    guard Editor.hasSecretReference(item.text),
      item.referenceEnvironment == nil || item.referenceEnvironment != referenceEnvironment else { return nil }
    return NativeStrings.text("Restore this prompt on the computer where you attached its secret.")
  }

  func stashPrompt() {
    guard canStashPrompt, let workspace else { return }
    #if !FOX_STORE
      if speech.active { discardDictation() }
    #endif
    guard canStashPrompt else { return }
    workspace.composerStash.insert(stashedPrompt(text: draft.text, files: draft.files, fresh: draft.freshContext), at: 0)
    draft.freshContext = false
    clearFiles()
    replaceComposerPrompt("")
  }

  private var canRestoreStash: Bool {
    !draft.pendingLaunch && !draft.sending && !draft.sendHeld && draft.loadingFiles == 0 && draft.queueEdit == nil
  }

  /// One stashed message comes back at once. With more, the person picks.
  func takeFromStash() {
    guard let items = workspace?.composerStash else { return }
    if items.count == 1 { restoreStash(items[0].id) } else { showStash() }
  }

  func refreshStash() {
    let items = workspace?.composerStash ?? []
    stashButton.isHidden = items.isEmpty || isMovedAway
    guard !stashButton.isHidden else { return }
    stashButton.title = said("Stash %1$@", String(items.count))
    let reason = items.count == 1 ? items.first.flatMap(stashRestoreBlock) : nil
    stashButton.isEnabled = canRestoreStash && reason == nil
    stashButton.toolTip = reason ?? (items.count == 1 ? said("Bring back “%1$@”", items[0].title) : NativeStrings.text("Show stash"))
    stashButton.setAccessibilityLabel(stashButton.title + ", " + ScreenMask.plain(stashButton.toolTip ?? ""))
  }

  func restoreStash(_ id: UUID) {
    guard let workspace, canRestoreStash, let index = workspace.composerStash.firstIndex(where: { $0.id == id }) else { return }
    if let reason = stashRestoreBlock(workspace.composerStash[index]) { report?(reason); return }
    let recovered = workspace.composerStash.remove(at: index)
    if canStashPrompt { stashPrompt() }
    draft.files = recovered.files
    draft.freshContext = recovered.fresh
    replaceComposerPrompt(recovered.text)
    workspace.changed?()
  }

  func deleteStash(_ id: UUID) {
    workspace?.composerStash.removeAll { $0.id == id }
    workspace?.changed?()
    refresh()
  }

  func stashMenu() -> NSMenu {
    let menu = NSMenu()
    menu.appearance = appearance
    let items = workspace?.composerStash ?? []
    if items.isEmpty { menu.chatAction("No stashed prompts", enabled: false) {} }
    for item in items {
      let reason = stashRestoreBlock(item)
      menu.chatAction(item.title, enabled: canRestoreStash && reason == nil) { [weak self] in self?.restoreStash(item.id) }
      if let detail = reason ?? item.detail { menu.items.last?.subtitle(detail) }
      menu.chatAction(NativeStrings.text("Delete") + " · " + item.title) { [weak self] in self?.deleteStash(item.id) }
      menu.items.last?.isAlternate = true
      menu.items.last?.keyEquivalentModifierMask = .option
      menu.items.last?.image = NSImage(systemSymbolName: "trash", accessibilityDescription: nil)
    }
    guard !items.isEmpty else { return menu }
    menu.addItem(.separator())
    let gone = NSMenu()
    for item in items { gone.chatAction(item.title) { [weak self] in self?.deleteStash(item.id) } }
    menu.addItem(withTitle: NativeStrings.text("Delete from stash"), action: nil, keyEquivalent: "").submenu = gone
    return menu
  }

  func showStash() {
    stashMenu().popUp(positioning: nil, at: .zero, in: stashButton.isHidden ? composerOverflow : stashButton)
  }

  func replaceComposerPrompt(_ text: String) {
    #if !FOX_STORE
      if speech.active { discardDictation() }
    #endif
    editor.setPrompt(text, style: s)
    editor.edits.removeAllActions()
    textDidChange(Notification(name: NSText.didChangeNotification))
  }

  func beginQueueEdit(_ entry: ChatMessage) {
    guard mayReply, online, !draft.sending, !draft.sendHeld, let run = entry.runID, entry.state == .queued else { return }
    #if !FOX_STORE
      if speech.active { discardDictation() }
    #endif
    guard draft.queueEdit?.run != run else { return }
    cancelQueueEdit(preserveChanges: true)
    openQueueEdit(entry)
    taskProgressLine.reveal()
    replaceComposerPrompt(entry.text)
    window?.makeFirstResponder(editor)
  }

  /// The box shows the files of the waiting message. Those of the next message wait behind them.
  func openQueueEdit(_ entry: ChatMessage) {
    guard let run = entry.runID else { return }
    let environment = place.destination?.environmentID ?? place.serverInfo?.environmentID
    let holder = Draft(Preferences())
    for (index, file) in entry.attachments.enumerated() {
      holder.files.append(Attachment(name: file.name, legacyFile: .init(upload: file, environmentID: environment)))
      holder.uploadedFiles[index] = file
    }
    draft.queueFiles = holder
    draft.queueEdit = QueuedPromptEdit(run: run, previousText: draft.text, text: entry.text, files: entry.attachments)
  }

  func cancelQueueEdit(preserveChanges: Bool = false) {
    guard let edit = draft.queueEdit else { return }
    let files = draft.queueFiles?.files ?? []
    let added = files.filter { $0.legacyFile == nil }
    let removed = files.compactMap { $0.legacyFile?.upload?.id } != (edit.files ?? []).map(\.id)
    if preserveChanges, draft.text != edit.text || !added.isEmpty || removed, let workspace {
      workspace.composerStash.insert(stashedPrompt(text: draft.text, files: removed ? files : added, fresh: false), at: 0)
    }
    draft.queueEdit = nil
    draft.queueFiles = nil
    replaceComposerPrompt(edit.previousText)
  }

  func submitQueueEdit(_ edit: QueuedPromptEdit) {
    let holder = draft.queueFiles, files = holder?.files ?? []
    guard mayReply, !draft.sending, holder?.loadingFiles ?? 0 == 0,
      !draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !files.isEmpty else { return }
    let text = draft.text
    let changed = holder != nil && files.map { $0.legacyFile?.upload } != (edit.files ?? []).map(Optional.some)
    draft.sending = true
    refresh()
    Task {
      defer { draft.sending = false; draft.visible?.refresh() }
      do {
        var sent: [FoxKit.Attachment]?
        if changed, let holder {
          guard let remote = server as? any TeamServer else { throw FoxClientError.disconnected }
          sent = []
          for index in files.indices {
            sent?.append(try await uploadComposerFile(index, of: holder) { file in
              try await remote.upload(name: file.name, mime: file.mime, data: file.data)
            })
          }
        }
        try await server.send(.editQueued(id, runID: edit.run, text: text, expected: edit.text,
          attachments: sent, expectedAttachments: edit.files?.map(\.id)))
        if draft.queueFiles === holder, draft.queueEdit?.run == edit.run, draft.text == text {
          draft.queueEdit = nil
          draft.queueFiles = nil
          draft.text = edit.previousText
          draft.visible?.replaceComposerPrompt(edit.previousText)
          workspace?.changed?()
        }
      } catch { report?(error.localizedDescription) }
    }
  }

  func activateComposerFolder() {
    guard draft.newChat != nil else { workspace?.inspectFiles(); return }
    guard online, let remote = server as? RemoteServer,
      let path = draft.newChat?.worktreePath ?? draftProject?.path ?? draft.newChat?.folder else {
      showDraftFolderMenu()
      return
    }
    let menu = draftFolderMenu()
    Task { [weak self] in
      async let scripts = try? remote.draftCheckoutFileScripts(path)
      async let tools = try? remote.composerProjectTools()
      let (fileScripts, projectTools) = await (scripts, tools)
      guard let self, window != nil, online, draft.newChat != nil,
        path == (draft.newChat?.worktreePath ?? draftProject?.path ?? draft.newChat?.folder) else { return }
      self.projectTools = projectTools ?? self.projectTools
      let full = draftFolderMenu(fileScripts: fileScripts ?? [])
      guard full.items.count > menu.items.count || menu.items.first?.isEnabled == false else { return }
      let items = full.items
      full.removeAllItems()
      menu.items = items
    }
    menu.popUp(positioning: nil, at: .zero, in: draftFolder)
  }

  func draftFolderMenu(fileScripts: [ComposerProjectScript] = []) -> NSMenu {
    let menu = NSMenu()
    menu.appearance = appearance
    addCheckoutActions(to: menu, fileScripts: fileScripts)
    if menu.items.isEmpty { menu.chatAction("No folder actions", enabled: false) {} }
    return menu
  }

  private func showDraftFolderMenu() {
    let menu = draftFolderMenu()
    menu.popUp(positioning: nil, at: .zero, in: draftFolder)
  }

  func loadContextUsage() {
    guard contextUsageTask == nil, let remote = server as? RemoteServer else { return }
    contextUsageTask = Task { [weak self, id] in
      let result = try? await remote.composerContextUsage(id)
      guard let self, !Task.isCancelled else { return }
      contextUsageTask = nil
      if contextUsage != result { contextUsage = result; refresh() }
    }
  }

  func queueControlMenu(for item: ChatMessage) -> NSMenu {
    let menu = NSMenu()
    menu.appearance = appearance
    guard let run = item.runID else { return menu }
    chatWriteAction(in: menu, item.queuedStartTitle, enabled: online) { [weak self] in self?.changeQueuedRun(run, action: .start) }
    chatWriteAction(in: menu, "Edit queued message", enabled: online) { [weak self] in self?.beginQueueEdit(item) }
    chatWriteAction(in: menu, "Remove queued message", enabled: online) { [weak self] in self?.changeQueuedRun(run, action: .remove) }
    guard queuedComposerItems.count > 1, let index = queuedComposerItems.firstIndex(where: { $0.runID == run }) else { return menu }
    menu.addItem(.separator())
    chatWriteAction(in: menu, "Move up", enabled: online && index > 0) { [weak self] in self?.stepQueued(run, by: -1) }
    chatWriteAction(in: menu, "Move down", enabled: online && index + 1 < queuedComposerItems.count) { [weak self] in
      self?.stepQueued(run, by: 1)
    }
    return menu
  }

  var queueJoins: Bool { workspace?.facts(for: id).workspaceCapabilities?.queueJoin == true }

  func stepQueued(_ run: String, by step: Int) {
    guard let from = queuedComposerItems.firstIndex(where: { $0.runID == run }) else { return }
    moveQueued(from, to: from + step)
  }

  func moveQueued(_ from: Int, to place: Int) {
    let runs = queuedComposerItems.compactMap(\.runID)
    guard runs.indices.contains(from), runs.indices.contains(place), from != place else { return }
    let after = place > from ? place + 1 : place
    sendQueue(.moveQueued(id, runID: runs[from], before: after < runs.count ? runs[after] : nil))
  }

  func resumeQueue() { sendQueue(.resumeQueue(id)) }
  func splitQueued(_ run: String) { sendQueue(.splitQueued(id, runID: run)) }

  /// One message from all that can be one. With no agent at work it goes out at once.
  func joinQueued() {
    let runs = queuedComposerItems.joinableRuns
    guard runs.count > 1 else { return }
    sendQueue(.joinQueued(id, runIDs: runs), then: working || activeRunID != nil ? nil : .resumeQueue(id))
  }

  private func sendQueue(_ command: FoxCommand, then next: FoxCommand? = nil) {
    guard mayReply, online, !draft.changesQueue else { return }
    draft.changesQueue = true
    queueList.update()
    Task {
      defer { draft.changesQueue = false; (draft.visible ?? self).queueList.update() }
      do {
        try await server.send(command)
        if let next { try await server.send(next) }
      } catch { report?(error.localizedDescription) }
    }
  }

  func changeQueuedRun(_ run: String, action: QueuedRunAction) {
    guard mayReply, online else { return }
    Task {
      do {
        try await server.send(.changeQueued(id, runID: run, action: action))
        if draft.queueEdit?.run == run { (draft.visible ?? self).cancelQueueEdit(preserveChanges: true) }
      } catch { report?(error.localizedDescription) }
    }
  }
}
