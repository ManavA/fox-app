import AppKit
import FoxKit
import UniformTypeIdentifiers

@MainActor final class Draft {
  var text = ""
  var freshContext = false
  var files = [Attachment]()
  var answers = [String: String]()
  var selection: FoxModel?
  var newChat: NewChatChoices?
  var launched = false
  var registeredFolder = false
  var pendingFirstMessage: FirstMessage?
  var loadingFiles = 0
  var sending = false
  weak var visible: Conversation?
  init(_ p: Preferences) {

  }
}

final class Editor: NSTextView {
  var intake: ((NSPasteboard) -> Bool)?
  var mention: ((String, String) -> Bool)?
  override func paste(_ sender: Any?) {
    if intake?(.general) != true { pasteAsPlainText(sender) }
  }
  override func copy(_ sender: Any?) {
    if !copyPromptSelection() { super.copy(sender) }
  }
  override func draggingEntered(_ sender: any NSDraggingInfo) -> NSDragOperation {
    if sender.draggingPasteboard.availableType(from: [ProjectFilesView.referenceType, .fileURL, .png, .tiff]) != nil {
      return .copy
    }
    return super.draggingEntered(sender)
  }
  override func performDragOperation(_ sender: any NSDraggingInfo) -> Bool {
    if let file = sender.draggingPasteboard.propertyList(forType: ProjectFilesView.referenceType) as? [String: String],
      let path = file["path"], let chat = file["chat"], let mention
    {
      let point = convert(sender.draggingLocation, from: nil)
      setSelectedRange(NSRange(location: characterIndexForInsertion(at: point), length: 0))
      return mention(chat, path)
    }
    return intake?(sender.draggingPasteboard) == true || super.performDragOperation(sender)
  }
  let edits = UndoManager()
  override var undoManager: UndoManager? { edits }
  var submit: (() -> Void)?
  var alternateSubmit: (() -> Bool)?
  var steer: (() -> Bool)?
  var handleKey: ((NSEvent) -> Bool)?
  var sendShortcut = SendShortcut.enter
  var showsMarkdown = true
  override func keyDown(with event: NSEvent) {
    if !hasMarkedText(), handleKey?(event) == true { return }
    if !hasMarkedText(), [36, 76].contains(event.keyCode),
      event.modifierFlags.intersection([.command, .shift, .option, .control]) == .control,
      steer?() == true { return }
    if [36, 76].contains(event.keyCode), !hasMarkedText() {
      let modifiers = event.modifierFlags.intersection([.command, .shift, .option, .control])
      let requiresModifier = sendShortcut.requiresModifier(promptText)
      let alternate: NSEvent.ModifierFlags = requiresModifier ? [.command, .shift] : .command
      if modifiers == alternate, alternateSubmit?() == true { return }
      if modifiers == .command || (modifiers.isEmpty && !requiresModifier) {
        submit?()
        return
      }
      insertNewline(nil)
      return
    }
    super.keyDown(with: event)
  }
}

final class Conversation: Surface, NSTextViewDelegate {
  let id: String
  let draft: Draft
  let transcript: Transcript
  lazy var findBar = ChatFindBar(self)
  var finding = false
  var historyPosition: Int?
  var historyEntries = [String]()
  var historyDraft = ""
  var applyingHistory = false
  let composer = Surface()
  weak var workspace: Workspace?
  var hasSnapshot = false
  var existingCheckout: ComposerCheckout?
  var checkoutTask: Task<Void, Never>?
  var draftBranchTask: Task<Void, Never>?
  var draftBranchPath: String?
  var draftBranchName: String?
  var scratchTask: Task<Void, Never>?
  lazy var scratchLink: ActionButton = {
    let button = s.button("or start without a project") { [weak self] in self?.startWithoutProject() }
    button.contentTintColor = s.muted
    return button
  }()

  var isHero: Bool {
    draft.newChat != nil || (!draft.launched && hasSnapshot && transcript.items.isEmpty)
  }
  lazy var heroHeading = s.label("", 15)
  lazy var heroProject: ActionButton = {
    let button = s.button("Open Folder", "chevron.down") { [weak self] in self?.showDraftProjects() }
    button.imagePosition = .noImage
    button.image = button.image?.withSymbolConfiguration(.init(pointSize: 8, weight: .semibold))
    button.interaction = { [weak button] hover, _ in
      button?.imagePosition = hover ? .imageTrailing : .noImage
    }
    button.font = s.font(2, .medium)
    return button
  }()
  lazy var branch: ActionButton = {
    let button = s.button("Branch", "arrow.triangle.branch") { [weak self] in self?.showDraftBranches() }
    button.imagePosition = .imageLeading
    button.contentTintColor = s.muted
    button.font = s.font(-3)
    return button
  }()
  lazy var permission = Choice("Permissions", NewChatChoices.permissionNames, "") { [weak self] title in
    guard let self, let index = NewChatChoices.permissionNames.firstIndex(of: title) else { return }
    let mode = NewChatChoices.permissions[index]
    if draft.newChat != nil {
      draft.newChat?.permission = mode
      refresh()
    }
    #if !FOX_STORE
      if draft.newChat == nil, let remote = server as? RemoteServer {
        let apply = {
          self.changeChat {
            try await remote.configureChat(self.id, permissions: mode)
            self.existingCheckout = try await remote.composerCheckout(self.id)
            self.refresh()
          }
        }
        if mode == "approval-required" { apply() }
        else {
          confirmChat("Change permissions to \(title.lowercased())?",
            "This sets permissions for agent work in this chat.", action: "Change Permissions", apply)
        }
      }
    #endif
  }
  lazy var checkout = Choice("Workspace", ["Current checkout", "New worktree"], "Current checkout") { [weak self] title in
    self?.draft.newChat?.worktree = title == "New worktree"
    self?.refresh()
  }
  lazy var draftFolder = s.button("Open Folder…", "folder") { [weak self] in
    guard let self else { return }
    workspace?.chooseDraftFolder(self)
  }
  let editor = Editor()
  var followUpBehavior = FollowUpBehavior.steer
  var resizeImageAttachments = true
  var showSkillsInSlashMenu = true
  var screenReaderAnnouncements = ScreenReaderAnnouncements.status
  let scroll = OverlayScroll()
  let hint: NSTextField
  let attach, send, stop: ActionButton
  let files = OverlayScroll()
  lazy var suggestions = ComposerSuggestions(s)
  lazy var workerApprovals = WorkerApprovals(s, server: server)
  var waitingWorkers = [Chat]()
  var suggestionTask: Task<Void, Never>?
  lazy var sendOptions = s.button("Queue or Steer", "chevron.down") { [weak self] in
    self?.showSendOptions()
  }
  lazy var resumeButton: ActionButton = {
    let button = s.button("Resume", "play.fill") { [weak self] in self?.resume() }
    button.imagePosition = .imageLeading
    button.contentTintColor = s.accent
    return button
  }()
  lazy var freshSessionButton: ActionButton = {
    let button = s.button("Fresh session · Cancel", "xmark.circle") { [weak self] in
      guard let self else { return }
      draft.freshContext = false
      refresh()
    }
    button.imagePosition = .imageTrailing
    button.contentTintColor = s.muted
    return button
  }()
  var resumeTask: Task<Void, Never>?
  var resumeCandidate: String?
  var resumableRun: String?
  var canResume: Bool {
    online && !working && !draft.sending && !draft.freshContext && draft.text.isEmpty
      && draft.files.isEmpty && draft.loadingFiles == 0 && resumableRun != nil
  }
  var displayed = [Attachment]()
  lazy var modelControl: ActionButton = {
    let button = s.button("Choose a model") { [weak self] in self?.showModelMenu() }
    button.setAccessibilityLabel("Model and effort")
    button.imagePosition = .imageLeading
    button.setInteraction(hover: s.hover, pressed: s.pressed)
    return button
  }()
  let chooseAgent: ActionButton
  var openAgentSettings: (() -> Void)?
  #if !FOX_STORE
    let speech = ComposerDictation()
    lazy var microphone = s.button("Dictate", "mic") { [weak self] in self?.toggleDictation() }
    lazy var chatActions = s.button("Chat actions", "ellipsis.circle") { [weak self] in
      self?.showChatActions()
    }
    var chatActionPending = false
    var completionTask: Task<Void, Never>?
  #endif
  var online = true { didSet { if online != oldValue { refresh() } } }
  var catalog = [Provider]()
  var changingModel = false
  var modelPopover: NSPopover?
  var activeRunID: String? { didSet { if oldValue != activeRunID { refresh() } } }
  let s: Style
  let server: any FoxServer
  private var stream: Task<Void, Never>?
  private let live: Bool
  var edited: (() -> Void)?
  var report: ((String) -> Void)?
  var markUnread: (() -> Void)?
  var working = false {
    didSet {
      guard oldValue != working else { return }
      stop.isHidden = !working
      send.toolTip = working ? "Queue after current run" : "Send"
      send.image = NSImage(
        systemSymbolName: working ? "text.append" : "arrow.up",
        accessibilityDescription: send.toolTip)
      send.setAccessibilityLabel(send.toolTip)
      refresh()
    }
  }
  init(_ id: String, _ draft: Draft, _ p: Preferences, _ server: any FoxServer, live: Bool) {
    self.id = id
    self.draft = draft
    self.server = server
    self.live = live
    let s = Style(p)
    self.s = s
    transcript = Transcript(s)
    hint = s.label(
      s.terminal ? "> Ask \(clientName)…" : "Message \(clientName)…", 0,
      s.muted.readable(on: [s.panel], minimum: 4.55))
    attach = s.button("Attach files", "paperclip") {}

    send = s.button("Send", "arrow.up") {}
    send.alignment = .center
    stop = s.button("Stop", "stop.fill") {}
    chooseAgent = s.button("Choose agent") {}
    chooseAgent.attributedTitle = NSAttributedString(
      string: chooseAgent.title,
      attributes: [
        .font: s.font(-2, .medium),
        .foregroundColor: s.muted.readable(on: [s.panel], minimum: 4.55),
      ])
    super.init(frame: .zero)
    paint(s.canvas)
    if let remote = server as? RemoteServer {
      transcript.fetch = { try await remote.turnItem(id, id: $0) }
    }
    transcript.answers = draft.answers
    transcript.answer = { [weak self] key, value in self?.answer(key, value) }
    composer.paint(s.glassSurface, 14, s.line.withAlphaComponent(0.6))
    editor.isRichText = true
    editor.importsGraphics = true
    editor.mention = { [weak self] chat, path in
      guard let self, chat == id else { return false }
      editor.insertFileMention(path, in: editor.selectedRange(), style: s)
      return true
    }
    editor.drawsBackground = false
    editor.font = s.promptFont()
    editor.textColor = s.text
    editor.insertionPointColor = s.accent
    editor.selectedTextAttributes = [
      .backgroundColor: s.accent.withAlphaComponent(0.32), .foregroundColor: s.text,
    ]
    editor.focusRingType = .none
    editor.allowsUndo = true
    editor.isVerticallyResizable = true
    editor.autoresizingMask = [.width]
    editor.textContainer?.widthTracksTextView = true
    editor.showsMarkdown = p.richTextComposer != false
    editor.setPrompt(draft.text, style: s)
    editor.delegate = self
    editor.sendShortcut = p.effectiveSendShortcut
    followUpBehavior = p.followUpBehavior ?? .steer
    resizeImageAttachments = p.resizeImageAttachments != false
    showSkillsInSlashMenu = p.showSkillsInSlashMenu != false
    screenReaderAnnouncements = p.screenReaderAnnouncements ?? .status
    transcript.openAtLastUserMessage = p.openChatAtLastMessage == true
    transcript.setChatDetail(p.chatDetail ?? .normal)
    transcript.compactToolSteps = p.terminalLook != false
    transcript.setToolCallVisibility(p.toolCallVisibility ?? .showAll)
    editor.setAccessibilityLabel("Message \(clientName)")
    scroll.drawsBackground = false
    scroll.documentView = editor
    hint.isHidden = !draft.text.isEmpty
    editor.submit = { [weak self] in self?.submit() }
    editor.alternateSubmit = { [weak self] in
      guard let self, working, !draft.freshContext else { return false }
      submit(delivery: followUpBehavior.delivery(runID: activeRunID, reversed: true))
      return true
    }
    editor.handleKey = { [weak self] in self?.handleEditorKey($0) ?? false }
    editor.steer = { [weak self] in self?.steerDraft() ?? false }
    #if !FOX_STORE
      transcript.rewind = { [weak self] message in self?.rewind(message) }
    #endif
    attach.run = { [weak self] in self?.pick() }
    editor.registerForDraggedTypes(editor.registeredDraggedTypes + [ProjectFilesView.referenceType, .fileURL, .png, .tiff])
    editor.intake = { [weak self] in self?.intake($0) ?? false }
    transcript.thread = id
    transcript.remote = server as? any ProjectReader
    send.run = { [weak self] in self?.submit() }
    stop.run = { [weak self] in self?.stopRun() }
    stop.contentTintColor = s.red
    stop.isHidden = true
    chooseAgent.run = { [weak self] in self?.openAgentSettings?() }
    for choice in [checkout, permission] {
      choice.font = s.font(-3)
      choice.isBordered = false
      choice.contentTintColor = s.muted
      (choice.cell as? NSPopUpButtonCell)?.arrowPosition = .noArrow
    }
    for (index, name) in ["folder", "arrow.triangle.branch"].enumerated() {
      checkout.item(at: index)?.image = NSImage(systemSymbolName: name, accessibilityDescription: nil)
    }
    for (index, name) in ["hand.raised", "pencil", "shield.lefthalf.filled", "lock.slash"].enumerated() {
      permission.item(at: index)?.image = NSImage(systemSymbolName: name, accessibilityDescription: nil)
    }
    heroHeading.alignment = .center
    refresh()
    draft.visible = self
  }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    #if !FOX_STORE
      if window == nil { speech.cancel() }
    #endif
    if window == nil { modelPopover?.close(); modelPopover = nil }
    if live && window != nil && draft.newChat == nil {
      listen()
    } else {
      stream?.cancel()
      stream = nil
    }
    workerApprovals.observe(waitingWorkers, live: live && window != nil && online)
  }

  func finishDraftLaunch(text: String, messageID: String, attachments: [FoxKit.Attachment]) {
    transcript.accept(.snapshot([
      .outgoing(id: messageID, text: text, attachments: attachments)
    ]))
    refresh()
    if live && window != nil && stream == nil { listen() }
  }

  private func listen() {
    stream?.cancel()
    stream = Task { [weak self, server, id] in
      do {
        for try await change in server.chat(id) {
          if Task.isCancelled { return }
          guard let self else { return }
          acceptChatUpdate(change)
        }
      } catch { if !Task.isCancelled { self?.report?(error.localizedDescription) } }
    }
  }
  private var pendingSpeech: ChatMessage?
  private var lastSpokenStep: String?

  private func announceUpdate(_ change: ChatUpdate) {
    if case .snapshot = change {
      pendingSpeech = nil
      lastSpokenStep = nil
      return
    }
    guard screenReaderAnnouncements != .status, case .upsert(let row) = change else { return }
    if let pendingSpeech, pendingSpeech.id != row.id, pendingSpeech.runID == row.runID,
      row.role == .assistant || row.role == .tool || row.role == .diff {
      announceChat(pendingSpeech.displayText)
      self.pendingSpeech = nil
    }
    if row.role == .assistant, !row.streaming, !row.displayText.isEmpty {
      pendingSpeech = row
    }
    if screenReaderAnnouncements == .everything, row.role == .tool || row.role == .diff {
      if row.state == .failed || row.state == .interrupted { return }
      let (verb, subject) = row.activityTitle
      let text = [verb, subject].compactMap { $0 }.joined(separator: " ")
      guard !text.isEmpty, lastSpokenStep != row.id else { return }
      lastSpokenStep = row.id
      announceChat(String(text.prefix(240)))
    }
  }

  func announceChat(_ announcement: String) {
    guard NSWorkspace.shared.isVoiceOverEnabled, window?.isKeyWindow == true,
      let workspace, workspace.focused === self else { return }
    NSAccessibility.post(
      element: self, notification: .announcementRequested,
      userInfo: [.announcement: announcement, .priority: NSAccessibilityPriorityLevel.medium.rawValue])
  }

  func acceptChatUpdate(_ change: ChatUpdate) {
    announceUpdate(change)
    let hero = isHero
    if case .snapshot = change {
      hasSnapshot = true
      if existingCheckout == nil, checkoutTask == nil, draft.newChat == nil,
        let remote = server as? RemoteServer {
        checkoutTask = Task { [weak self, id] in
          let context = try? await remote.composerCheckout(id)
          guard let self else { return }
          existingCheckout = context
          checkoutTask = nil
          refresh()
        }
      }
    }
    transcript.accept(change)
    if hero != isHero { refresh() }

  }
  required init?(coder: NSCoder) { fatalError() }
  deinit { stream?.cancel(); suggestionTask?.cancel(); resumeTask?.cancel(); checkoutTask?.cancel(); draftBranchTask?.cancel(); scratchTask?.cancel() }
  func textDidChange(_ notification: Notification) {
    draft.text = editor.promptText
    editor.styleMarkdown(s)
    if !applyingHistory { historyPosition = nil }
    refresh()
    updateSuggestions()
  }
  func refresh() {
    edited?()
    refreshDraftControls()
    hint.isHidden = !draft.text.isEmpty
    chooseAgent.title = isHero ? "Set up an agent" : "Choose agent"
    chooseAgent.attributedTitle = NSAttributedString(
      string: chooseAgent.title, attributes: [.font: s.font(-2, .medium),
        .foregroundColor: s.muted.readable(on: [s.panel], minimum: 4.55)])
    chooseAgent.isHidden = !catalog.isEmpty
    modelControl.isHidden = catalog.isEmpty
    modelControl.isEnabled = online && !changingModel && !draft.sending
      && draft.pendingFirstMessage == nil
    let effort = draft.selection.flatMap { currentModel?.effort($0) }
    let effortText = workspace?.p.effortDisplay == "bars" ? effort.map(Style.effortBars) : effort
    modelControl.title = if let provider, let currentModel, draft.selection != nil {
      [currentModel.triggerName(driver: provider.driver), effortText]
        .compactMap { $0 }.joined(separator: " ")
    } else { "Choose a model" }
    if let effort = effortText {
      let title = NSMutableAttributedString(string: modelControl.title,
        attributes: [.font: s.font(-2, .medium), .foregroundColor: s.text])
      title.addAttributes([.font: s.font(-2), .foregroundColor: s.muted],
        range: NSRange(location: title.length - effort.utf16.count, length: effort.utf16.count))
      modelControl.attributedTitle = title
    }
    modelControl.image = provider?.icon(s, model: draft.selection?.model).withSymbolConfiguration(
      .init(pointSize: 13, weight: .medium)) ?? provider?.icon(s, model: draft.selection?.model)
    modelControl.toolTip = [currentModel?.name, effort].compactMap { $0 }.joined(separator: " ")
    modelControl.setAccessibilityValue(modelControl.toolTip)
    #if !FOX_STORE
      microphone.image = NSImage(systemSymbolName: speech.active ? "stop.circle" : "mic",
        accessibilityDescription: nil)
      microphone.setAccessibilityLabel(speech.active ? "Stop dictation" : "Dictate")
      microphone.contentTintColor = speech.active ? s.accent : s.muted
      microphone.isEnabled = !draft.sending && draft.pendingFirstMessage == nil
    #endif
    stop.isEnabled = online
    send.isEnabled =
      online && !changingModel && !draft.sending && draft.loadingFiles == 0
      && (draft.newChat == nil || draft.pendingFirstMessage != nil || (canLaunchDraft && currentModel != nil))
      && (!draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        || !draft.files.isEmpty)
    send.isHidden = canResume
    resumeButton.isHidden = !canResume
    sendOptions.isHidden = !working
    sendOptions.isEnabled = send.isEnabled
    freshSessionButton.isHidden = !draft.freshContext
    stop.isEnabled = online && working
    editor.isEditable = draft.newChat == nil || (!draft.sending && draft.pendingFirstMessage == nil)
    attach.isEnabled = !draft.sending && draft.pendingFirstMessage == nil
    send.paint(send.isEnabled ? s.accent : s.line.withAlphaComponent(0.42), 15)
    send.contentTintColor = send.isEnabled ? s.onAccent : s.muted
    previews()
    needsLayout = true
  }
  func pick() {
    guard let window else { return }
    let picker = NSOpenPanel()
    picker.allowsMultipleSelection = true
    picker.message = "Attach pictures or files to this message."
    picker.beginSheetModal(for: window) { [weak self] result in
      if result == .OK { self?.add(picker.urls) }
    }
  }
  func clearFiles() {
    draft.files = []
    refresh()
  }
  func stopRun() {
    guard online, working else { return }
    Task { do { try await server.send(.stop(id)) } catch { report?(error.localizedDescription) } }
  }
  func editQueue() {
    guard online,
      let item = transcript.items.last(where: { $0.state == .queued && $0.role == .user }),
      let run = item.runID
    else { return }
    prompt("Edit Queued Message", "The current turn will continue.", item.text) {
      [weak self] text in
      guard let self, online else { return }
      Task {
        do { try await server.send(.editQueued(id, runID: run, text: text)) } catch {
          report?(error.localizedDescription)
        }
      }
    }
  }
  func steerQueue() {
    guard online, let target = activeRunID,
      let run = transcript.items.first(where: { $0.state == .queued && $0.role == .user })?.runID
    else { return }
    Task {
      do { try await server.send(.steerQueued(id, runID: run, targetRunID: target)) } catch {
        report?(error.localizedDescription)
      }
    }
  }
  @discardableResult
  func steerDraft() -> Bool {
    guard working, !editor.hasMarkedText(), !draft.freshContext, let run = activeRunID, send.isEnabled else { return false }
    submit(delivery: .steer(runID: run))
    return true
  }
  func submit(queue: Bool = false, delivery: Delivery? = nil) {
    guard send.isEnabled, !editor.hasMarkedText() else { return }
    let freshContext = draft.freshContext
    let raw = draft.text
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    let hasClear = trimmed.split(whereSeparator: \.isWhitespace).first == "/clear"
    let text = hasClear ? String(trimmed.dropFirst(6)).trimmingCharacters(in: .whitespacesAndNewlines) : raw
    let clear = freshContext || hasClear
    if clear, working { report?("Wait for this run to finish before starting a fresh session."); return }
    guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !draft.files.isEmpty else {
      if clear { draft.freshContext = true; editor.string = ""; editor.didChangeText() }
      return
    }
    let urls = draft.files
    let choices = draft.newChat
    dismissSuggestions()
    let mode = delivery ?? (queue ? .queue : working
      ? followUpBehavior.delivery(runID: activeRunID) : .immediate)
    let enqueue: Bool
    if case .queue = mode { enqueue = true } else { enqueue = false }
    draft.sending = true
    refresh()
    Task {
      defer {
        draft.sending = false
        draft.visible?.refresh()
      }
      do {
        var refs = [FoxKit.Attachment]()
        for file in draft.pendingFirstMessage == nil ? urls : [] {
          if let remote = server as? RemoteServer {
            refs.append(try await remote.upload(name: file.name, mime: file.mime, data: file.data))
          } else {
            refs.append(
              .init(
                type: .file, id: UUID().uuidString, name: file.name, mimeType: file.mime,
                sizeBytes: file.data.count))
          }
        }
        if let choices {
          try await sendFirstMessage(choices, text: text, attachments: refs)
        } else {
          try await server.send(
            .deliver(id, text: text, attachments: refs, mode: mode, freshContext: clear ? true : nil))
        }
        // A newly queued run can arrive without a run.updated event. Refresh its queue position from the snapshot.
        if enqueue, let view = draft.visible, view.stream != nil { view.listen() }
        if draft.files == urls { draft.files = [] }
        if clear { draft.freshContext = false }
        if draft.text == raw {
          draft.text = ""
          draft.visible?.editor.string = ""
          draft.visible?.editor.edits.removeAllActions()
        }
      } catch { report?(error.localizedDescription) }
    }
  }
  override func layout() {
    super.layout()
    let w = min(isHero ? 1088 : s.column, bounds.width - (isHero ? 64 : 32))
    let sessionHeight: CGFloat = draft.freshContext ? 25 : 0
    let h: CGFloat = sessionHeight + (draft.files.isEmpty ? 0 : 56) + (bounds.height < 355 ? 84 : 110)
    let statusHeight: CGFloat = isHero || branch.isHidden ? 0 : 29
    let base = isHero ? max(118, floor(bounds.midY - 85)) : bounds.height - h - 14 - statusHeight
    transcript.isHidden = isHero
    if isHero {
      let inline = hasDraftProject && (workspace?.bounds.width ?? bounds.width) >= 1024
        && bounds.width >= 650
      heroHeading.stringValue = inline ? "What should we build in "
        : hasDraftProject ? "What should we build?" : "What should we work on?"
      let name = draftProject?.name ?? draft.newChat?.folder.map { ($0 as NSString).lastPathComponent }
      heroProject.title = inline ? (name ?? "Project") + "?" : isScratchChat ? "No project" : name ?? "Open Folder…"
      let projectFont = s.font(inline ? 15 : -1, .semibold)
      heroProject.font = projectFont
      let projectText = NSMutableAttributedString(string: heroProject.title,
        attributes: [.font: projectFont, .foregroundColor: s.text])
      if inline, projectText.length > 0 {
        projectText.addAttribute(.font, value: s.font(15),
          range: NSRange(location: projectText.length - 1, length: 1))
      }
      heroProject.attributedTitle = projectText
      let projectWidth = min(290, ceil(projectText.size().width))
      if inline {
        let headingWidth = ceil((heroHeading.stringValue as NSString)
          .size(withAttributes: [.font: s.font(15)]).width)
        let start = floor(bounds.midX - (headingWidth + projectWidth) / 2)
        heroHeading.alignment = .left
        heroProject.alignment = .left
        put(heroHeading, start, base - 84, headingWidth + 2, 38)
        put(heroProject, start + headingWidth, base - 84, projectWidth + 18, 38)
      } else {
        heroHeading.alignment = .center
        heroProject.alignment = .center
        put(heroHeading, 8, base - 76, bounds.width - 16, 38)
        put(heroProject, bounds.midX - (projectWidth + 18) / 2, base - 39, projectWidth + 18, 27)
      }
      put(scratchLink, bounds.midX - 116, base - (inline ? 42 : 20), 232, 22)
      if !inline && !scratchLink.isHidden {
        heroHeading.frame.origin.y -= 14
        heroProject.frame.origin.y -= 14
      }
    }
    draftFolder.isHidden = draft.newChat == nil
    draftFolder.contentTintColor = s.muted
    draftFolder.isEnabled = !draft.sending && draft.pendingFirstMessage == nil
    if !checkout.isHidden || !branch.isHidden || !permission.isHidden || !draftFolder.isHidden {
      let x = floor((bounds.width - w) / 2)
      let rowY = base + h + 4
      let choiceWidth = min(135, max(102, w / 4))
      let folderWidth: CGFloat = draftFolder.isHidden ? 0 : 30
      let branchWidth = min(125, branch.intrinsicContentSize.width + 6)
      branch.alignment = .left
      put(checkout, x + 7, rowY, choiceWidth, 26)
      put(draftFolder, x + w - folderWidth - 8, rowY, folderWidth, 26)
      put(permission, x + w - folderWidth - choiceWidth - 12, rowY, choiceWidth, 26)
      put(branch, permission.frame.minX - branchWidth - 5, rowY, branchWidth, 26)
    }
    let findHeight: CGFloat = finding ? 38 : 0
    let requests = workerApprovals.height
    put(transcript, 0, findHeight, bounds.width, max(0, base - 6 - findHeight - requests))
    if requests > 0 {
      put(workerApprovals, floor((bounds.width - w) / 2), base - requests - 5, w, requests)
    }
    if finding { put(findBar, 0, 0, bounds.width, findHeight) }
    put(composer, floor((bounds.width - w) / 2), base, w, h)
    composer.put(freshSessionButton, 10, 4, 156, 23)
    composer.put(files, 12, 5 + sessionHeight, w - 24, 51)
    let top: CGFloat = sessionHeight + (draft.files.isEmpty ? 12 : 62)
    composer.put(hint, 13, top, w - 26, s.size + 6)
    composer.put(scroll, 10, top, w - 20, h - top - 41)
    let y = h - 38
    let extra: CGFloat = working || canResume ? 25 : 0
    composer.put(attach, 8, y, 28, 28)
    let right = w - (working ? 115 : 47) - extra
    #if !FOX_STORE
      composer.put(microphone, right - 25, y, 24, 28)
      composer.put(chatActions, right - 53, y, 25, 28)
      let trailing = right - (chatActions.isHidden ? 26 : 54)
    #else
      let trailing = right
    #endif
    let choice = catalog.isEmpty ? chooseAgent : modelControl
    let choiceWidth = max(0, min(trailing - 39, choice.intrinsicContentSize.width + 15))
    composer.put(chooseAgent, trailing - choiceWidth, y, choiceWidth, 28)
    composer.put(modelControl, trailing - choiceWidth, y, choiceWidth, 28)
    composer.put(stop, w - 72 - extra, y, 28, 28)
    composer.put(send, w - 39 - (working ? extra : 0), y - 1, 30, 30)
    composer.put(sendOptions, w - 34, y, 25, 28)
    composer.put(resumeButton, w - 87, y, 78, 28)
    if !suggestions.isHidden {
      let height = CGFloat(suggestions.values.count * 25 + 10)
      put(suggestions, composer.frame.minX + 10, max(findHeight, base - height - 3), min(w - 20, 400), height)
      if subviews.last !== suggestions {
        addSubview(suggestions, positioned: .above, relativeTo: composer)
      }
    }
  }
}
