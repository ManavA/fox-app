import AppKit
import FoxKit
import UniformTypeIdentifiers

@MainActor final class Draft {
  var text = ""
  var freshContext = false
  var files = [Attachment]()
  var uploadedFiles = [Int: FoxKit.Attachment]()
  var failedUploads = Set<Int>()
  var answers = [String: String]()
  var selection: FoxModel?
  var newChat: NewChatChoices?
  var launched = false
  var registeredFolder = false
  var pendingFirstMessage: FirstMessage?
  var pendingLaunch: Bool { pendingFirstMessage != nil || newChat?.pendingModelLaunches != nil }
  var loadingFiles = 0
  var sending = false
  var sendHeld = false
  var heldAttachmentSend: (queue: Bool, delivery: Delivery?)?
  var keepFullHistory = false
  var queueEdit: QueuedPromptEdit?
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
  var steer: (() -> Bool)?
  var handleKey: ((NSEvent) -> Bool)?
  var sendReturn = true
  override func keyDown(with event: NSEvent) {
    if !hasMarkedText(), handleKey?(event) == true { return }
    if !hasMarkedText(), [36, 76].contains(event.keyCode),
      event.modifierFlags.intersection([.command, .shift, .option, .control]) == .control,
      steer?() == true { return }
    if [36, 76].contains(event.keyCode), !hasMarkedText() {
      if event.modifierFlags.contains(.command)
        || (sendReturn && event.modifierFlags.intersection([.shift, .option, .control]).isEmpty)
      {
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
  var checkoutStatus: Checkout? {
    didSet {
      if let workspace, workspace.current?.id == id {
        let tree = checkoutStatus?.workingTree
        workspace.chromeChangesCount = tree?.filesOmitted == true ? nil : tree?.files.count
      }
    }
  }
  var contextUsage: ComposerContextUsage?
  var contextUsageTask: Task<Void, Never>?
  var checkoutTask: Task<Void, Never>?
  var projectTools: ComposerProjectTools?
  var projectToolsTask: Task<Void, Never>?
  var draftBranchTask: Task<Void, Never>?
  var draftBranchPath: String?
  var draftBranchName: String?
  var draftBranches = DraftBranches.ready([])
  var draftCheckoutIsRepo: Bool?
  var draftRepositories = [DraftRepository]()
  lazy var draftRepositoryButton: ActionButton = {
    let button = s.button("Repositories", "folder.badge.gearshape") { [weak self] in self?.showDraftRepositories() }
    button.font = s.font(-3)
    button.imagePosition = .imageLeading
    return button
  }()
  lazy var draftRepositoryBaseLabel = s.label("", -3, s.muted)
  var scratchTask: Task<Void, Never>?
  lazy var scratchLink: ActionButton = {
    let button = s.button("or start without a project") { [weak self] in self?.startWithoutProject() }
    button.contentTintColor = s.muted
    return button
  }()

  var isHero: Bool {
    draft.newChat != nil || (!draft.launched && hasSnapshot && transcript.items.isEmpty)
  }
  lazy var heroHeading = s.label("", 15, s.text, .regular)
  lazy var heroProject: ActionButton = {
    let button = s.button("Choose a project") { [weak self] in
      guard let self else { return }
      if hasPickableDraftProject || hasDraftProject { showDraftProjects() }
      else { openDraftProjectDialog() }
    }
    button.font = s.font(2, .medium)
    return button
  }()
  var draftFloatingMenu: DraftFloatingMenu?
  var draftLinkPort: DraftLinkPort?
  var draftFeedback: DraftFeedback?
  var retryDraft: (() -> Void)?
  lazy var draftLinkAlternative: ActionButton = {
    let button = s.button("") {}
    button.isHidden = true
    return button
  }()
  lazy var draftFeedbackHeading = s.label("", -1, s.text, .semibold)
  lazy var draftFeedbackDetail: NSTextField = {
    let label = NSTextField(wrappingLabelWithString: "")
    label.font = s.font(-2)
    label.textColor = s.muted
    return label
  }()
  lazy var draftRetry = s.button("Try again", "arrow.clockwise") { [weak self] in self?.retryDraft?() }
  lazy var draftGroupLabel = s.label("", -2, s.muted)
  lazy var awayRows = AwayChatRows(s)
  lazy var triageMachine: NSTextField = {
    let label = s.label("", -1, s.muted)
    label.toolTip = "The agent reads Fox’s logs and source here, and asks before it applies a fix or posts anything."
    return label
  }()
  lazy var triageCommand: ActionButton = {
    let button = s.button("or run " + TriageDraft.command) { [weak self] in self?.copyTriageCommand() }
    button.toolTip = "Copy command, for a terminal"
    return button
  }()
  lazy var branch: ActionButton = {
    let button = s.button("Branch") { [weak self] in self?.showDraftBranches() }
    button.image = ChromeGlyph.branch
    if draft.newChat != nil, let image = ChromeGlyph.branch.copy() as? NSImage {
      image.size = NSSize(width: 12, height: 12)
      button.image = image
    }
    button.imagePosition = .imageLeading
    button.contentTintColor = s.muted
    button.font = s.font(-3)
    return button
  }()
  lazy var permission: ActionButton = {
    let button = s.button("Permissions") { [weak self] in self?.showDraftPermissions() }
    button.imagePosition = .imageLeading
    button.contentTintColor = s.muted
    button.font = s.font(-3)
    return button
  }()
  var draftContextPopover: NSPopover?
  var switchingDraftBranch = false
  var draftPermissionIndex = 0
  let modelPickerPermissions = ComposerPickerPermissions()
  var draftWorktreeDefaultTask: Task<Bool, Error>?
  var draftPermissionPolicy: DraftPermissionPolicy?
  var draftPermissionLimits: [DraftPermissionLimit] = []
  var draftPermissionTarget: DraftPermissionTarget?
  var draftPermissionTask: Task<Void, Never>?
  lazy var checkout: ActionButton = {
    let button = s.button("Current checkout", "folder") { [weak self] in
      guard let self else { return }
      loadDraftMachines()
      loadProjectTools()
      showDraftWorkspaceMenu()
    }
    button.imagePosition = .imageLeading
    button.alignment = .left
    button.contentTintColor = s.muted
    button.font = s.font(-3)
    return button
  }()
  lazy var draftMachineButton: ActionButton = {
    let button = s.button("Run on", "desktopcomputer") { [weak self] in
      guard let self, let menu = draftMachineMenu() else { return }
      menu.appearance = appearance
      menu.popUp(positioning: nil, at: NSPoint(x: 0, y: draftMachineButton.bounds.maxY), in: draftMachineButton)
    }
    button.imagePosition = .imageLeading
    button.alignment = .left
    button.font = s.font(-3, .regular)
    button.contentTintColor = s.muted
    return button
  }()
  lazy var draftRaceSummary = s.label("", -3, s.muted)
  lazy var clearDraftRace = s.button("Clear race") { [weak self] in
    guard let self, !draft.sending, !draft.pendingLaunch else { return }
    draft.newChat?.raceAgents = nil
    workspace?.changed?()
    refresh()
  }
  lazy var checkoutExplanation = s.label("Fox creates a worktree when you send.", -2, s.muted)
  lazy var draftFolder = s.button("Folder", "folder") { [weak self] in self?.activateComposerFolder() }
  lazy var changeInsertions = s.label("", -3, s.green)
  lazy var changeDeletions = s.label("", -3, s.red)
  lazy var contextLabel = s.label("", -3, s.muted)
  let editor = Editor()
  let scroll = OverlayScroll()
  let hint: NSTextField
  let attach, send, stop: ActionButton
  lazy var draftSendArrow = NSImageView()
  lazy var draftSendSpinner: NSProgressIndicator = {
    let spinner = NSProgressIndicator()
    spinner.style = .spinning
    spinner.controlSize = .small
    spinner.isDisplayedWhenStopped = false
    spinner.setAccessibilityElement(false)
    return spinner
  }()
  private var showingDraftSendSpinner = false
  private var draftSendBusy: Bool {
    draft.newChat != nil && (draft.sending || draft.sendHeld || draft.heldAttachmentSend != nil)
  }
  private lazy var draftSendImage: NSImage = {
    let image = NSImage(size: NSSize(width: 14, height: 14), flipped: false) { _ in
      let path = NSBezierPath()
      path.lineWidth = 1.8
      path.lineCapStyle = .round
      path.lineJoinStyle = .round
      path.move(to: NSPoint(x: 7, y: 2.5))
      path.line(to: NSPoint(x: 7, y: 11.5))
      path.move(to: NSPoint(x: 3, y: 7.5))
      path.line(to: NSPoint(x: 7, y: 11.5))
      path.line(to: NSPoint(x: 11, y: 7.5))
      NSColor.black.setStroke()
      path.stroke()
      return true
    }
    image.isTemplate = true
    return image
  }()
  lazy var composerOverflow = s.button("Composer actions", "ellipsis") { [weak self] in
    self?.showComposerTools()
  }
  lazy var queueControl: ActionButton = s.button("Queued messages", "text.append") { [weak self] in
    self?.showQueueControl()
  }
  lazy var cancelQueuedEdit = s.button("Cancel queued edit", "xmark.circle") { [weak self] in
    self?.cancelQueueEdit()
  }
  lazy var sendingStatus = s.label("", -2, s.muted)
  lazy var runStatus = s.label("", -3, s.muted)
  var runningCommand: String? { didSet { if runningCommand != oldValue { needsLayout = true } } }
  var queuedComposerItems = [ChatMessage]()
  var pendingComposerRequests = [ChatMessage]()
  var composerPlan: ChatMessage?
  lazy var composerRequest = makeComposerRequestCard()
  var stoppingRun = false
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
  var displayedFailedUploads = Set<Int>()
  var displaysInlineFile = false
  lazy var attachmentPersistence = s.label("Draft images may not persist.", -2, s.muted)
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
    var pendingVoiceDownload: String?
    lazy var cancelVoiceDownload = s.button("Cancel download") { [weak self] in self?.cancelComposerVoiceDownload() }
    lazy var voiceStatus = s.label("", -2, s.muted)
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
      if !working { stoppingRun = false }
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
      s.muted.readable(on: [s.composerSurface], minimum: 4.55))
    attach = s.button("Attach files", "paperclip") {}

    send = s.button("Send", "arrow.up") {}
    send.image = s.symbol("arrow.up", size: 15)?.withSymbolConfiguration(.init(pointSize: 15, weight: .semibold))
    send.alignment = .center
    stop = s.button("Stop", "stop.fill") {}
    chooseAgent = s.button("Choose agent") {}
    chooseAgent.attributedTitle = NSAttributedString(
      string: chooseAgent.title,
      attributes: [
        .font: s.font(-2, .medium),
        .foregroundColor: s.muted.readable(on: [s.composerSurface], minimum: 4.55),
      ])
    super.init(frame: .zero)
    paint(s.canvas)
    if let remote = server as? RemoteServer {
      transcript.fetch = { try await remote.turnItem(id, id: $0) }
    }
    transcript.answers = draft.answers
    transcript.answer = { [weak self] key, value in self?.answer(key, value) }
    composer.paintChrome(s.composerSurface, radius: Measures.composerRadius, edge: s.composerLine)
    composer.setSurfaceGradient(from: s.composerSurface, to: s.composerBottom)
    composer.setInsetHighlight(s.composerHighlight)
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
    editor.setPrompt(draft.text, style: s)
    editor.delegate = self
    editor.sendReturn = p.sendReturn
    editor.setAccessibilityLabel("Message \(clientName)")
    scroll.drawsBackground = false
    scroll.documentView = editor
    hint.isHidden = !draft.text.isEmpty
    editor.submit = { [weak self] in self?.submit() }
    editor.handleKey = { [weak self] in self?.handleEditorKey($0) ?? false }
    editor.steer = { [weak self] in self?.steerDraft() ?? false }
    #if !FOX_STORE
      transcript.rewind = { [weak self] message in self?.rewind(message) }
    #endif
    attach.run = { [weak self] in self?.showAttachmentMenu() }
    attach.setChromeFocus(s.accent)
    composerOverflow.setChromeFocus(s.accent)
    editor.registerForDraggedTypes(editor.registeredDraggedTypes + [ProjectFilesView.referenceType, .fileURL, .png, .tiff])
    editor.intake = { [weak self] in self?.intake($0) ?? false }
    transcript.thread = id
    transcript.remote = server as? any ProjectReader
    send.interaction = { [weak self] hovering, pressing in
      self?.paintSend(hovering: hovering, pressing: pressing)
    }
    send.setChromeFocus(s.accent)
    send.run = { [weak self] in self?.submit() }
    stop.run = { [weak self] in self?.stopRun() }
    stop.contentTintColor = s.red
    stop.isHidden = true
    chooseAgent.run = { [weak self] in self?.openAgentSettings?() }
    heroHeading.alignment = .center
    refresh()
    draft.visible = self
  }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    #if !FOX_STORE
      if window == nil { speech.cancel() }
    #endif
    if window == nil {
      draftContextPopover?.close()
      draftContextPopover = nil
      modelPopover?.close()
      modelPopover = nil
      closeDraftFloatingMenu(restoreFocus: false)
    }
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
  func acceptChatUpdate(_ change: ChatUpdate) {
    let hero = isHero
    if case .snapshot = change {
      hasSnapshot = true
      if existingCheckout == nil, checkoutTask == nil, draft.newChat == nil,
        let remote = server as? RemoteServer {
        checkoutTask = Task { [weak self, id] in
          let context = try? await remote.composerCheckout(id)
          var diff: Checkout?
          if let cwd = await remote.directory(id) { diff = try? await remote.checkout(cwd) }
          guard let self else { return }
          existingCheckout = context
          checkoutStatus = diff
          loadContextUsage()
          checkoutTask = nil
          refresh()
        }
      }
    }
    let previous = queuedComposerItems
    let previousRequests = pendingComposerRequests
    let previousPlan = composerPlan
    func isRequest(_ row: ChatMessage) -> Bool {
      row.requestID != nil && [.waiting, .running, .pending].contains(row.state) && !row.responses.isEmpty
    }
    switch change {
    case .snapshot(let rows):
      pendingComposerRequests = rows.filter(isRequest)
      composerPlan = rows.last(where: { $0.proposedPlan == true || $0.role == .user }).flatMap {
        $0.proposedPlan == true && !$0.streaming ? $0 : nil
      }
      queuedComposerItems = rows.filter { $0.state == .queued && $0.role == .user && $0.runID != nil }
    case .upsert(let row):
      if let index = pendingComposerRequests.firstIndex(where: { $0.id == row.id }) {
        if isRequest(row) { pendingComposerRequests[index] = row } else { pendingComposerRequests.remove(at: index) }
      } else if isRequest(row) {
        pendingComposerRequests.append(row)
      }
      if row.proposedPlan == true && !row.streaming { composerPlan = row }
      if row.role == .user && row.state != .queued && row.createdAt >= (composerPlan?.createdAt ?? .distantFuture) {
        composerPlan = nil
      }
      if let index = queuedComposerItems.firstIndex(where: { $0.id == row.id }) {
        if row.state == .queued { queuedComposerItems[index] = row } else { queuedComposerItems.remove(at: index) }
      } else if row.state == .queued, row.role == .user, row.runID != nil {
        queuedComposerItems.append(row)
      }
    case .remove(let id):
      queuedComposerItems.removeAll { $0.id == id }
      pendingComposerRequests.removeAll { $0.id == id }
      if composerPlan?.id == id { composerPlan = nil }
    }
    func visibleRow(_ row: ChatMessage) -> ChatMessage {
      guard isRequest(row) else { return row }
      if case .approval(_, let command, _, _) = row.detail {
        return row.composerActivitySummary("Approval requested", subject: command)
      }
      return row.composerActivitySummary("Input requested", subject: nil)
    }
    switch change {
    case .snapshot(let rows):
      transcript.accept(.snapshot(rows.filter { $0.id != composerPlan?.id }.map(visibleRow)))
    case .upsert(let row):
      if let previousPlan, previousPlan.id != composerPlan?.id { transcript.accept(.upsert(previousPlan)) }
      if row.id != composerPlan?.id { transcript.accept(.upsert(visibleRow(row))) }
      else if transcript.items.contains(where: { $0.id == row.id }) { transcript.accept(.remove(row.id)) }
    case .remove:
      transcript.accept(change)
    }
    if case .upsert(let row) = change, row.role == .assistant, !row.streaming { loadContextUsage() }
    if hero != isHero || previous != queuedComposerItems || previousRequests != pendingComposerRequests
      || previousPlan != composerPlan { refresh() }
    workspace?.refreshSupplement(for: self)
  }
  required init?(coder: NSCoder) { fatalError() }
  deinit { projectToolsTask?.cancel(); contextUsageTask?.cancel(); stream?.cancel(); suggestionTask?.cancel(); resumeTask?.cancel(); checkoutTask?.cancel(); draftBranchTask?.cancel(); scratchTask?.cancel() }
  func textDidChange(_ notification: Notification) {
    draft.text = editor.promptText
    if !applyingHistory { historyPosition = nil }
    refresh()
    updateSuggestions()
  }
  func refresh() {
    edited?()
    refreshDraftControls()
    composerRequest.show(pendingComposerRequests.first(where: { draft.answers[$0.id] == nil }) ?? composerPlan)
    composerRequest.enabled = online && !draft.sending
    composerRequest.canDismiss = pendingComposerRequests.first?.requestID != nil
    hint.isHidden = !draft.text.isEmpty
    chooseAgent.title = isHero ? "Set up an agent" : "Choose agent"
    chooseAgent.attributedTitle = NSAttributedString(
      string: chooseAgent.title, attributes: [.font: s.font(-2, .medium),
        .foregroundColor: s.muted.readable(on: [s.composerSurface], minimum: 4.55)])
    chooseAgent.isHidden = !catalog.isEmpty
    modelControl.isHidden = catalog.isEmpty
    modelControl.isEnabled = online && !changingModel && !draft.sending
      && !draft.pendingLaunch
    let multi = draft.newChat?.selectedModels
    modelControl.title = if let multi {
      multi.prefix(2).map { selection in
        let agent = catalog.first { $0.instanceId == selection.instanceId }
        let model = agent?.models.first { $0.slug == selection.model }
        return model?.triggerName(driver: agent?.driver ?? "") ?? selection.model
      }.joined(separator: ", ") + (multi.count > 2 ? ", \(multi.count - 2) more" : "")
    } else if let provider, let currentModel, let selection = draft.selection {
      [currentModel.triggerName(driver: provider.driver), currentModel.effort(selection)]
        .compactMap { $0 }.joined(separator: " ")
    } else { "Choose a model" }
    if multi == nil, let effort = draft.selection.flatMap({ currentModel?.effort($0) }) {
      let title = NSMutableAttributedString(string: modelControl.title,
        attributes: [.font: s.font(-1), .foregroundColor: s.text])
      title.addAttributes([.font: s.font(-1), .foregroundColor: s.muted],
        range: NSRange(location: title.length - effort.utf16.count, length: effort.utf16.count))
      modelControl.attributedTitle = title
    }
    modelControl.image = provider?.icon(s, model: draft.selection?.model).withSymbolConfiguration(
      .init(pointSize: 13, weight: .medium)) ?? provider?.icon(s, model: draft.selection?.model)
    modelControl.toolTip = modelControl.title
    modelControl.setAccessibilityValue(modelControl.title)
    #if !FOX_STORE
      microphone.image = NSImage(systemSymbolName: speech.active ? "stop.circle" : "mic",
        accessibilityDescription: nil)
      microphone.setAccessibilityLabel(speech.active ? "Stop dictation" : "Dictate")
      microphone.contentTintColor = speech.active ? s.accent : s.muted
      microphone.isEnabled = !draft.sending && !draft.pendingLaunch
      microphone.toolTip = speech.active ? "Stop voice input. Esc discards the recording." : "Dictate"
      voiceStatus.stringValue = speech.status ?? ""
      voiceStatus.isHidden = voiceStatus.stringValue.isEmpty
      cancelVoiceDownload.isHidden = pendingVoiceDownload == nil
    #endif
    stop.isEnabled = online
    send.isEnabled =
      online && !changingModel && !draft.sending && !draft.sendHeld && draft.heldAttachmentSend == nil && !switchingDraftBranch
      && (draft.newChat == nil || draft.pendingLaunch
        || (canLaunchDraft && currentModel != nil && draftManagedPermissionDenial(draftPermissionIndex) == nil))
      && (!draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        || !draft.files.isEmpty || draft.loadingFiles > 0)
    if case .approval = composerRequest.message?.detail {
      hint.stringValue = "Send feedback to decline this request"
      send.isEnabled = false
    }
    let stopOnly = working && draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && draft.files.isEmpty
    send.isHidden = canResume || composerRequest.questionActive || stopOnly
    resumeButton.isHidden = !canResume || composerRequest.questionActive
    if composerRequest.questionActive { hint.isHidden = true }
    scroll.isHidden = composerRequest.questionActive
    sendOptions.isHidden = !working || stopOnly
    sendOptions.isEnabled = send.isEnabled
    freshSessionButton.isHidden = !draft.freshContext
    stop.isEnabled = online && working && !stoppingRun
    stop.contentTintColor = s.onAccent
    stop.paint(s.red, 15)
    stop.toolTip = stoppingRun ? "Stopping…" : "Stop generation (Esc)"
    stop.setAccessibilityLabel(stop.toolTip)
    queueControl.isHidden = queuedComposerItems.isEmpty && draft.queueEdit == nil
    queueControl.title = "\(queuedComposerItems.count) queued"
    queueControl.imagePosition = .imageLeading
    cancelQueuedEdit.isHidden = draft.queueEdit == nil
    cancelQueuedEdit.isEnabled = !draft.sending
    contextLabel.stringValue = contextUsage?.percent.map { "\($0)% context" } ?? ""
    contextLabel.isHidden = !s.terminal || contextLabel.stringValue.isEmpty || draft.freshContext
    let status = composerAvailability?.title ?? (draft.newChat == nil ? nil : draftManagedPermissionDenial(draftPermissionIndex))
    sendingStatus.stringValue = status ?? ""
    sendingStatus.isHidden = status == nil
    let draftSendStatus = draftSendBusy
      ? (draft.sendHeld || draft.heldAttachmentSend != nil ? "Sending when ready" : "Submitting message") : nil
    send.setAccessibilityLabel(draftSendStatus ?? status ?? (draft.queueEdit != nil ? "Update queued message" : working ? "Queue message" : draft.newChat != nil ? "Send message" : "Submit message"))
    send.toolTip = send.accessibilityLabel()
    #if !FOX_STORE
      chatActions.isHidden = true
    #endif
    editor.isEditable = draft.newChat == nil || (!draft.sending && !draft.pendingLaunch)
    attach.isEnabled = !draft.sending && !draft.pendingLaunch
    send.refreshInteraction()
    previews()
    needsLayout = true
  }
  private func paintSend(hovering: Bool, pressing: Bool) {
    let arrow = s.symbol("arrow.up", size: 15)?
      .withSymbolConfiguration(.init(pointSize: 15, weight: .semibold))
    let busy = draftSendBusy && !send.isHidden
    draftSendSpinner.isHidden = !busy
    if busy != showingDraftSendSpinner {
      showingDraftSendSpinner = busy
      if busy { draftSendSpinner.startAnimation(nil) }
      else { draftSendSpinner.stopAnimation(nil) }
    }
    draftSendArrow.isHidden = draft.newChat == nil || send.isEnabled || send.isHidden || busy
    if draft.newChat != nil {
      let fill = send.isEnabled ? (hovering && !pressing ? s.messageActionHover : s.messageAction)
        : s.composerSurface.mixed(toward: s.text, amount: 0.12)
      let highlight = send.isEnabled && !pressing ? NSColor.white.withAlphaComponent(0.18) : nil
      send.paintHairline(fill, radius: Measures.sendSize / 2, edge: highlight)
      send.contentTintColor = s.messageActionForeground
      send.image = send.isEnabled ? draftSendImage : nil
      draftSendArrow.image = draftSendImage
      draftSendArrow.contentTintColor = s.muted.readable(on: [fill], minimum: s.dark ? 4.8 : 4.5)
      return
    }
    if !working, send.image == nil { send.image = arrow }
    let disabledFill = s.composerSurface.mixed(toward: s.text, amount: 0.12)
    let fill = !send.isEnabled ? disabledFill
      : pressing ? s.accent : hovering ? s.sendHover : s.accent
    let highlight = send.isEnabled && !pressing ? NSColor.white.withAlphaComponent(0.16) : nil
    send.paint(fill, Measures.sendSize / 2, highlight)
    send.layer?.borderWidth = highlight == nil ? 0 : Measures.hairline(in: window)
    send.contentTintColor = send.isEnabled
      ? s.onAccent.readable(on: [fill], minimum: 3)
      : s.muted.readable(on: [fill], minimum: 3)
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
    draft.uploadedFiles.removeAll()
    draft.failedUploads.removeAll()
    refresh()
  }
  func stopRun() {
    guard online, working, !stoppingRun else { return }
    stoppingRun = true
    refresh()
    Task {
      do { try await server.send(.stop(id)) }
      catch { report?(error.localizedDescription) }
      stoppingRun = false
      refresh()
    }
  }
  func editQueue() {
    if let queued = queuedComposerItems.last ?? transcript.items.last(where: { $0.state == .queued && $0.role == .user }) {
      beginQueueEdit(queued)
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
    if composerRequest.questionActive { composerRequest.advance(); return }
    guard send.isEnabled, !editor.hasMarkedText() else { return }
    if let edit = draft.queueEdit { submitQueueEdit(edit); return }
    if draft.loadingFiles > 0 {
      draft.heldAttachmentSend = (queue, delivery)
      refresh()
      return
    }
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
    let mode = delivery ?? (working || queue ? .queue : .immediate)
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
        for (index, file) in (!draft.pendingLaunch ? urls : []).enumerated() {
          if let remote = server as? RemoteServer {
            refs.append(try await uploadComposerFile(index) { file in
              try await remote.upload(name: file.name, mime: file.mime, data: file.data)
            })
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
        if draft.files == urls {
          draft.files = []
          draft.uploadedFiles.removeAll()
          draft.failedUploads.removeAll()
        }
        if clear { draft.freshContext = false }
        if draft.text == raw {
          draft.text = ""
          draft.visible?.editor.string = ""
          draft.visible?.editor.edits.removeAllActions()
        }
      } catch {
        if let choices {
          let detail = if let path = choices.worktreePath {
            "Worktree: \(path)\n" + error.localizedDescription
          } else if choices.worktree {
            "Couldn’t prepare the worktree. " + error.localizedDescription
          } else { error.localizedDescription }
          draft.visible?.showDraftFailure(.failed(detail)) { [weak draft = self.draft] in
            draft?.visible?.submit()
          }
        } else {
          report?(error.localizedDescription)
        }
      }
    }
  }
  override func layout() {
    super.layout()
    let column = isHero ? Measures.column : s.column
    let w = max(0, min(column, bounds.width - 2 * Measures.chatInset(for: bounds.width)))
    let queueHeight: CGFloat = queueControl.isHidden ? 0 : Measures.composerQueueHeight
    let sessionHeight: CGFloat = (draft.freshContext ? Measures.composerSessionHeight : 0) + queueHeight
    let textWidth = ceil((draft.text as NSString).size(withAttributes: [.font: s.font()]).width)
    let canInlineFile = draft.files.count == 1 && draft.failedUploads.isEmpty && draft.files[0].previewKind == .file
      && !draft.text.isEmpty && !draft.text.contains(where: \.isNewline) && textWidth + 220 < w
    if displaysInlineFile != canInlineFile {
      displaysInlineFile = canInlineFile
      displayed = []
      previews()
    }
    let warnsImage = isHero && workspace?.owner?.workspaceKey == nil && draft.files.contains { $0.mime.hasPrefix("image/") }
    attachmentPersistence.isHidden = !warnsImage
    let warningHeight: CGFloat = warnsImage ? Measures.composerWarningHeight : 0
    let attachmentHeight: CGFloat = draft.files.isEmpty || canInlineFile ? 0 : Measures.composerAttachmentHeight
    let raceHeight: CGFloat = draft.newChat?.raceAgents == nil ? 0 : 24
    let h: CGFloat = raceHeight + warningHeight + sessionHeight + attachmentHeight + (bounds.height < Measures.composerCompactThreshold ? Measures.compactComposerHeight : Measures.composerHeight)
    let statusHeight: CGFloat = isHero ? 0 : Measures.composerStatusHeight
    let awayHeight = isHero && bounds.height >= 470 ? awayRows.height : 0
    let base = isHero ? max(118 + awayHeight, floor(bounds.midY - 80 + awayHeight / 2)) : bounds.height - h - Measures.composerBottomInset - statusHeight
    transcript.isHidden = isHero
    if isHero {
      let triage = draft.newChat?.triage != nil
      let inline = !triage && hasDraftProject && (workspace?.bounds.width ?? bounds.width) >= 1024
        && bounds.width >= 650
      let chooseProject = !triage && draft.newChat != nil && !hasDraftProject && !isScratchChat
      heroHeading.stringValue = triage ? "What went wrong?" : inline ? "What should we build in"
        : hasDraftProject ? "What should we build?" : chooseProject ? "to start" : "What should we work on?"
      let name = draftProject?.name ?? draft.newChat?.folder.map { ($0 as NSString).lastPathComponent }
      heroProject.title = inline ? (name ?? "Project") + "?" : isScratchChat ? "No project"
        : chooseProject ? (hasPickableDraftProject ? "Choose a project" : "Add a project") : name ?? "Choose a project"
      heroProject.setAccessibilityLabel(heroProject.title)
      heroProject.toolTip = isScratchChat ? nil : name
      let titleFont = s.font(15, .regular)
      heroHeading.font = titleFont
      heroHeading.textColor = s.text.mixed(toward: s.canvas, amount: 0.06)
      let projectFont = s.font(inline || chooseProject ? 15 : -1, isScratchChat ? .regular : .medium)
      heroProject.font = projectFont
      let projectText = NSMutableAttributedString(string: heroProject.title,
        attributes: [.font: projectFont, .foregroundColor: s.text])
      if inline, projectText.length > 0 {
        projectText.addAttribute(.font, value: s.font(15),
          range: NSRange(location: projectText.length - 1, length: 1))
      }
      if draftFloatingMenu?.anchor === heroProject {
        let length = projectText.length - (inline ? 1 : 0)
        if length > 0 { projectText.addAttribute(.underlineStyle, value: 1, range: NSRange(location: 0, length: length)) }
      }
      heroProject.attributedTitle = projectText
      let headingWidth = ceil((heroHeading.stringValue as NSString)
        .size(withAttributes: [.font: titleFont]).width)
      let availableProjectWidth = max(0, w - 16 - (inline || chooseProject ? headingWidth + 12 : 0))
      let projectWidth = min(availableProjectWidth, ceil(projectText.size().width))
      if inline || chooseProject {
        let start = floor(bounds.midX - (headingWidth + projectWidth + 8) / 2)
        heroHeading.alignment = .left
        heroProject.alignment = .left
        if chooseProject {
          put(heroProject, start, base - 84, projectWidth + 4, 38)
          put(heroHeading, start + projectWidth + 8, base - 84, headingWidth + 8, 38)
        } else {
          put(heroHeading, start, base - 84, headingWidth + 8, 38)
          put(heroProject, start + headingWidth + 8, base - 84, projectWidth + 4, 38)
        }
      } else {
        heroHeading.alignment = .center
        heroProject.alignment = .center
        put(heroHeading, 8, base - 84, bounds.width - 16, 38)
        put(heroProject, bounds.midX - (projectWidth + 18) / 2, base - 39, projectWidth + 18, 27)
      }
      if triage {
        let machine = ceil(triageMachine.intrinsicContentSize.width)
        let command = max(156, ceil(triageCommand.intrinsicContentSize.width))
        let x = floor(bounds.midX - (machine + command + 10) / 2)
        put(triageMachine, x, base - 35, machine, 23)
        put(triageCommand, x + machine + 10, base - 36, command, 23)
      }
      put(scratchLink, bounds.midX - 116, base - (inline || chooseProject ? 39 : 20), 232, 22)
      if !inline && !chooseProject && !scratchLink.isHidden {
        heroHeading.frame.origin.y -= 14
        heroProject.frame.origin.y -= 14
      }
    }
    let composerX = floor((bounds.width - w) / 2)
    awayRows.isHidden = awayHeight == 0
    if awayHeight > 0 { put(awayRows, composerX, base - awayHeight - 94, w, awayHeight) }
    if isHero && !draftGroupLabel.isHidden {
      draftGroupLabel.alignment = .center
      put(draftGroupLabel, composerX, base - 24, w, 20)
    }
    if isHero && !checkoutExplanation.isHidden {
      put(checkoutExplanation, composerX + 8, base + h + 34, w - 16, 22)
    }
    if isHero, draftFeedback != nil {
      let feedbackY = base + h + 35
      let retryWidth: CGFloat = draftRetry.isHidden ? 0 : min(w * 0.38, max(105, draftRetry.intrinsicContentSize.width + 16))
      put(draftFeedbackHeading, composerX + 12, feedbackY, w - 24 - retryWidth, 20)
      put(draftFeedbackDetail, composerX + 12, feedbackY + 22, w - 24 - retryWidth, 44)
      put(draftRetry, composerX + w - retryWidth - 8, feedbackY, retryWidth, 28)
      put(draftLinkAlternative, composerX + w - 165, feedbackY + 31, 157, 23)
    }
    draftFolder.contentTintColor = s.muted
    draftFolder.isEnabled = online && !draft.sending && !draft.pendingLaunch
    if !checkout.isHidden || !branch.isHidden || !permission.isHidden || !draftFolder.isHidden {
      let x = floor((bounds.width - w) / 2)
      let rowY = base + h + Measures.composerContextGap + (isHero ? 2 : 0)
      let choiceWidth = min(160, max(100, checkout.intrinsicContentSize.width + 14))
      let folderWidth: CGFloat = draftFolder.isHidden ? 0 : 26
      let permissionWidth = min(136, ceil(permission.intrinsicContentSize.width) + (isHero ? 18 : 16))
      let branchWidth = min(125, ceil(branch.intrinsicContentSize.width) + (isHero ? 16 : 14))
      branch.alignment = .left
      let machineWidth: CGFloat = draftMachineButton.isHidden ? 0
        : min(135, draftMachineButton.intrinsicContentSize.width + 14)
      if machineWidth > 0 {
        put(draftMachineButton, x + 7, rowY, machineWidth, Measures.composerContextHeight)
      }
      put(checkout, x + 7 + (machineWidth > 0 ? machineWidth + 4 : 0), rowY, choiceWidth, Measures.composerContextHeight)
      put(draftFolder, x + w - folderWidth - 8, rowY, folderWidth, Measures.composerContextHeight)
      put(permission, draftFolder.frame.minX - permissionWidth - 4, rowY, permissionWidth, Measures.composerContextHeight)
      put(branch, isHero ? permission.frame.minX - branchWidth - 4 : x + 7, rowY, branchWidth, Measures.composerContextHeight)
      if !draftRepositoryButton.isHidden {
        let width = min(160, draftRepositoryButton.intrinsicContentSize.width + 14)
        let right = branch.isHidden ? permission.frame.minX : branch.frame.minX
        put(draftRepositoryButton, right - width - 4, rowY, width, Measures.composerContextHeight)
      }
      if !draftRepositoryBaseLabel.isHidden {
        let width = min(320, draftRepositoryBaseLabel.intrinsicContentSize.width + 10)
        put(draftRepositoryBaseLabel, draftRepositoryButton.frame.minX - width - 4, rowY, width, Measures.composerContextHeight)
      }
      let tree = checkoutStatus?.workingTree
      let totals = tree?.files.reduce(into: (0, 0)) { result, file in
        result.0 += file.insertions
        result.1 += file.deletions
      }
      changeInsertions.isHidden = isHero || tree?.filesOmitted == true || (totals?.0 ?? 0) == 0
      changeDeletions.isHidden = isHero || tree?.filesOmitted == true || (totals?.1 ?? 0) == 0
      changeInsertions.stringValue = totals.map { "+\($0.0)" } ?? ""
      changeDeletions.stringValue = totals.map { "-\($0.1)" } ?? ""
      let plus = changeInsertions.isHidden ? 0 : ceil(changeInsertions.intrinsicContentSize.width) + 5
      put(changeInsertions, branch.frame.maxX + 5, rowY + 5, plus, 18)
      put(changeDeletions, branch.frame.maxX + 5 + plus, rowY + 5, 55, 18)
    }
    let findHeight: CGFloat = finding ? 38 : 0
    let requests = workerApprovals.height
    let hasCard = !isHero && composerRequest.message != nil
    let cardHeight = hasCard ? min(composerRequest.height, max(38, base - findHeight - 45)) : 0
    let question = hasCard && composerRequest.questionActive
    let cardGap: CGFloat = hasCard && !question ? 12 : 0
    let activityHeight: CGFloat = working && runningCommand != nil && !hasCard ? 20 : 0
    let cardStart = base - cardHeight - cardGap - activityHeight
    runStatus.isHidden = activityHeight == 0
    if let runningCommand, activityHeight > 0 {
      runStatus.stringValue = "Running " + runningCommand + "  ·  Esc to stop"
      runStatus.toolTip = runningCommand
      put(runStatus, composerX + 6, base - 21, w - 12, 17)
    }
    put(transcript, 0, findHeight, bounds.width, max(0, cardStart - 6 - findHeight - requests))
    if requests > 0 {
      put(workerApprovals, composerX, cardStart - requests - 5, w, requests)
    }
    if hasCard {
      let inset: CGFloat = question ? 22 : 4
      put(composerRequest, composerX + inset, cardStart, w - 2 * inset, cardHeight + (question ? 10 : 0))
    }
    composerRequest.isHidden = !hasCard
    if finding { put(findBar, 0, 0, bounds.width, findHeight) }
    put(composer, floor((bounds.width - w) / 2), base, w, h)
    composer.put(queueControl, 10, 3, 95, 23)
    composer.put(cancelQueuedEdit, w - 34, 3, 24, 23)
    composer.put(freshSessionButton, 10, 4 + queueHeight, 156, 23)
    if !canInlineFile { composer.put(files, 12, 5 + sessionHeight, w - 24, 51) }
    if warnsImage { composer.put(attachmentPersistence, 13, 55 + sessionHeight, w - 26, 17) }
    draftRaceSummary.isHidden = raceHeight == 0
    clearDraftRace.isHidden = raceHeight == 0
    if let agents = draft.newChat?.raceAgents {
      let names = agents.map { racer in
        catalog.first { $0.instanceId == racer.instanceId }?.models.first { $0.slug == racer.model }?.name ?? racer.model
      }
      draftRaceSummary.stringValue = "Race: " + names.joined(separator: ", ")
      let summaryWidth = min(w - 108, draftRaceSummary.intrinsicContentSize.width)
      composer.put(draftRaceSummary, 12, warningHeight + sessionHeight + attachmentHeight + 6, summaryWidth, 19)
      composer.put(clearDraftRace, 18 + summaryWidth, warningHeight + sessionHeight + attachmentHeight + 3, 74, 24)
      clearDraftRace.isEnabled = !draft.sending && !draft.pendingLaunch
    }
    let textY = raceHeight + warningHeight + sessionHeight
      + (attachmentHeight == 0 ? Measures.composerTextTop : Measures.composerAttachmentTextTop)
    let textInset = Measures.composerTextInset
    let editorInset = Measures.composerEditorInset
    composer.put(hint, textInset, textY + (isHero ? 2 : 0), w - 2 * textInset, s.size + 6)
    composer.put(scroll, editorInset, textY, w - 2 * editorInset, h - textY - Measures.composerEditorBottom)
    if canInlineFile {
      composer.put(files, textWidth + 22, textY - Measures.composerContextGap, 182, 24)
      composer.addSubview(files, positioned: .above, relativeTo: scroll)
    }
    let y = h - Measures.composerActionBaseline
    let actionHeight = Measures.composerActionHeight
    let activeSend = working && !send.isHidden
    let extra: CGFloat = activeSend || canResume ? Measures.composerAlternateSendSlot : 0
    composer.put(attach, Measures.composerActionInset, y, actionHeight, actionHeight)
    let right = w - (question ? Measures.composerQuestionSlot
      : activeSend ? Measures.composerSendWorkingSlot : Measures.composerSendRestingSlot) - extra
    #if !FOX_STORE
      composer.put(microphone, right - Measures.composerMicrophoneSlot, y, Measures.composerMicrophoneWidth, actionHeight)
      composer.put(voiceStatus, 43, y + 5, 119, 19)
      composer.put(cancelVoiceDownload, 166, y, 113, actionHeight)
      microphone.isHidden = draft.newChat != nil && !speech.active
      let trailing = right - Measures.composerOverflowSlot - (microphone.isHidden ? 0 : Measures.composerMicrophoneSlot)
    #else
      let trailing = right - Measures.composerOverflowSlot
    #endif
    composer.put(composerOverflow, trailing + 1, y, Measures.composerOverflowWidth, actionHeight)
    composer.put(sendingStatus, 41, y + 5, max(0, trailing - 180), 19)
    composer.put(contextLabel, 43, y + 5, 120, 19)
    if !sendingStatus.isHidden { contextLabel.isHidden = true }
    let choice = catalog.isEmpty ? chooseAgent : modelControl
    let choiceWidth = max(0, min(trailing - Measures.composerModelLeadingClearance, choice.intrinsicContentSize.width + Measures.composerModelPadding))
    composer.put(chooseAgent, trailing - choiceWidth, y, choiceWidth, actionHeight)
    composer.put(modelControl, trailing - choiceWidth - (draft.newChat == nil ? 0 : 4), y, choiceWidth, actionHeight)
    composer.put(stop, w - (activeSend ? 72 + extra : 39), y, 28, actionHeight)
    composer.put(send, w - Measures.sendSize - Measures.composerActionInset - (activeSend ? extra : 0),
      y - 2, Measures.sendSize, Measures.sendSize)
    if draft.newChat != nil {
      composer.put(draftSendArrow, send.frame.midX - 7, send.frame.midY - 7, 14, 14)
      composer.put(draftSendSpinner, send.frame.midX - 8, send.frame.midY - 8, 16, 16)
    }
    composer.put(sendOptions, w - 34, y, 25, actionHeight)
    composer.put(resumeButton, w - 87, y, 78, actionHeight)
    if question {
      let answerWidth: CGFloat = composerRequest.next.title == "Next" ? 77 : 137
      composer.put(composerRequest.answerField, 14, textY - 3, w - 28, 27)
      composer.put(composerRequest.next, w - answerWidth - 8, y, answerWidth, 28)
      composer.put(composerRequest.previous, w - answerWidth - 43, y, 30, 28)
    } else {
      composerRequest.answerField.isHidden = true
      composerRequest.next.isHidden = true
      composerRequest.previous.isHidden = true
    }
    if !suggestions.isHidden {
      let height = CGFloat(suggestions.values.count * 25 + 10)
      put(suggestions, composer.frame.minX + 10, max(findHeight, base - height - 3), min(w - 20, 400), height)
      if subviews.last !== suggestions {
        addSubview(suggestions, positioned: .above, relativeTo: composer)
      }
    }
  }
}
