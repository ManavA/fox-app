import AppKit
import FoxKit
import UniformTypeIdentifiers

@MainActor final class Draft {
  var text = ""
  var freshContext = false
  var files = [Attachment]()
  var answers = [String: String]()
  var selection: FoxModel?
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
  let agent, model: Choice
  let options, chooseAgent: ActionButton
  var openAgentSettings: (() -> Void)?
  #if !FOX_STORE
    lazy var chatActions = s.button("Chat actions", "ellipsis.circle") { [weak self] in
      self?.showChatActions()
    }
    var chatActionPending = false
    var completionTask: Task<Void, Never>?
  #endif
  var online = true { didSet { if online != oldValue { refresh() } } }
  var catalog = [Provider]()
  var changingModel = false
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
    stop = s.button("Stop", "stop.fill") {}
    agent = Choice("Agent", [], "") { _ in }
    model = Choice("Model", [], "") { _ in }
    chooseAgent = s.button("Choose agent") {}
    chooseAgent.attributedTitle = NSAttributedString(
      string: chooseAgent.title,
      attributes: [
        .font: s.font(-2, .medium),
        .foregroundColor: s.muted.readable(on: [s.panel], minimum: 4.55),
      ])
    options = s.button("Model options", "slider.horizontal.3") {}
    super.init(frame: .zero)
    paint(s.canvas)
    if let remote = server as? RemoteServer {
      transcript.fetch = { try await remote.turnItem(id, id: $0) }
    }
    transcript.answers = draft.answers
    transcript.answer = { [weak self] key, value in self?.answer(key, value) }
    composer.paint(s.panel, 14, s.line.withAlphaComponent(0.6))
    editor.isRichText = true
    editor.importsGraphics = true
    editor.mention = { [weak self] chat, path in
      guard let self, chat == id else { return false }
      editor.insertFileMention(path, in: editor.selectedRange(), style: s)
      return true
    }
    editor.drawsBackground = false
    editor.font = s.font()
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
    agent.choose = { [weak self] _ in self?.chooseModel(agentChanged: true) }
    model.choose = { [weak self] _ in self?.chooseModel(agentChanged: false) }
    options.run = { [weak self] in self?.showOptions() }
    for choice in [agent, model] {
      choice.font = s.font(-2)
      choice.isBordered = false
      choice.contentTintColor = s.text
    }
    refresh()
    draft.visible = self
  }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    if live && window != nil {
      listen()
    } else {
      stream?.cancel()
      stream = nil
    }
    workerApprovals.observe(waitingWorkers, live: live && window != nil && online)
  }

  private func listen() {
    stream?.cancel()
    stream = Task { [weak self, server, id] in
      do {
        for try await change in server.chat(id) {
          if Task.isCancelled { return }
          self?.announceUpdate(change)
          self?.transcript.accept(change)
        }
      } catch { if !Task.isCancelled { self?.report?(error.localizedDescription) } }
    }
  }
  private func announceUpdate(_ change: ChatUpdate) {
    guard screenReaderAnnouncements != .status,
      NSWorkspace.shared.isVoiceOverEnabled, window?.isKeyWindow == true,
      case .upsert(let row) = change, !row.streaming, !row.displayText.isEmpty,
      row.role == .assistant || (screenReaderAnnouncements == .everything && row.role == .tool),
      transcript.items.first(where: { $0.id == row.id })?.displayText != row.displayText
    else { return }
    NSAccessibility.post(
      element: self, notification: .announcementRequested,
      userInfo: [.announcement: row.displayText, .priority: NSAccessibilityPriorityLevel.medium.rawValue])
  }
  required init?(coder: NSCoder) { fatalError() }
  deinit { stream?.cancel(); suggestionTask?.cancel(); resumeTask?.cancel() }
  func textDidChange(_ notification: Notification) {
    draft.text = editor.promptText
    editor.styleMarkdown(s)
    if !applyingHistory { historyPosition = nil }
    refresh()
    updateSuggestions()
  }
  func refresh() {
    edited?()
    hint.isHidden = !draft.text.isEmpty
    chooseAgent.isHidden = !catalog.isEmpty
    agent.isHidden = catalog.isEmpty
    model.isHidden = provider == nil || model.numberOfItems == 0
    agent.isEnabled = online && !changingModel && !catalog.isEmpty
    model.isEnabled = online && !changingModel && provider != nil
    options.isHidden = currentModel?.options.isEmpty != false
    options.isEnabled = model.isEnabled
    stop.isEnabled = online
    send.isEnabled =
      online && !changingModel && !draft.sending && draft.loadingFiles == 0
      && (!draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        || !draft.files.isEmpty)
    send.isHidden = canResume
    resumeButton.isHidden = !canResume
    sendOptions.isHidden = !working
    sendOptions.isEnabled = send.isEnabled
    freshSessionButton.isHidden = !draft.freshContext
    stop.isEnabled = online && working
    attach.isEnabled = !draft.sending
    send.paint(send.isEnabled ? s.accent : .clear, 15)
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
        for file in urls {
          if let remote = server as? RemoteServer {
            refs.append(try await remote.upload(name: file.name, mime: file.mime, data: file.data))
          } else {
            refs.append(
              .init(
                type: .file, id: UUID().uuidString, name: file.name, mimeType: file.mime,
                sizeBytes: file.data.count))
          }
        }
        try await server.send(
          .deliver(id, text: text, attachments: refs, mode: mode, freshContext: clear ? true : nil))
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
    let w = min(s.column, bounds.width - 32)
    let sessionHeight: CGFloat = draft.freshContext ? 25 : 0
    let h: CGFloat = sessionHeight + (draft.files.isEmpty ? 0 : 56) + (bounds.height < 355 ? 84 : 110)
    let base = bounds.height - h - 14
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
    #if FOX_STORE
      let available = w - (working ? 120 : 88) - extra - (options.isHidden ? 0 : 30)
    #else
      let available = w - (working ? 151 : 119) - extra - (options.isHidden ? 0 : 30)
      composer.put(chatActions, w - (working ? 105 : 73) - extra, y, 28, 28)
    #endif
    let a = max(0, min(124, model.isHidden ? available : floor(available * 0.45)))
    composer.put(chooseAgent, 39, y, a, 28)
    composer.put(agent, 39, y, a, 28)
    composer.put(model, 39 + a, y, min(156, available - a), 28)
    composer.put(options, 41 + a + min(156, available - a), y, 28, 28)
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
