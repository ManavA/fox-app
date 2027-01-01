import AppKit
import FoxKit
import UniformTypeIdentifiers

@MainActor final class Draft {
  var text = ""
  var freshContext = false
  var showsProgram = false
  var files = [Attachment]()
  var uploadedFiles = [Int: FoxKit.Attachment]()
  var failedUploads = [Int: String]()
  var runningUploads = [RunningUpload]()
  var uploadDates = [String: Date]()
  var answers = [String: String]()
  var selection: FoxModel?
  var newChat: NewChatChoices?
  var worktreeManuallyChosen = false
  var launched = false
  var registeredFolder = false
  var pendingFirstMessage: FirstMessage?
  var pendingMessage: FirstMessage? { pendingFirstMessage ?? newChat?.pendingModelLaunches?.first }
  var pendingLaunch: Bool { pendingFirstMessage != nil || newChat?.pendingModelLaunches != nil }
  var loadingFiles = 0
  var sending = false
  var sendHeld = false
  var notSent: String?
  var group: HeldGroup?
  var heldAttachmentSend: (chat: ChatID, request: String?, delivery: Delivery, afterSend: (() -> Void)?)?
  var keepFullHistory = false
  var queueEdit: QueuedPromptEdit?
  var changesQueue = false
  /// The files of the waiting message that is being edited.
  var queueFiles: Draft?
  var answerDrafts = [String: AnswerDraft]()
  var pendingQueueEdit: QueuedPromptEdit?
  weak var visible: Conversation?
  var reading = [Transcript.ReadingMark]()
  var readsTail = false
  var rebuildScreen: LastScreen.Screen?
  init(_ p: Preferences) {

  }
}

final class Editor: MaskingText {
  override var acceptsFirstResponder: Bool { super.acceptsFirstResponder && !isHiddenOrHasHiddenAncestor }
  var intake: ((NSPasteboard) -> Bool)?
  var mention: ((String, String) -> Bool)?
  override func paste(_ sender: Any?) {
    take(.general) { pasteAsPlainText(sender) }
  }

  func take(_ board: NSPasteboard, words: () -> Void) {
    let text = board.string(forType: .string) ?? ""
    if chat?.pasteLong(text) == true { return }
    let kind = PastedKind(board)
    if kind != .words, intake?(board) == true, kind != .pictureAndWords { return }
    words()
  }
  override func copy(_ sender: Any?) {
    if !copyPromptSelection() { super.copy(sender) }
  }
  weak var chat: Conversation?
  var skillNames: Set<String> { Set(chat?.provider?.skills?.map(\.name) ?? []) }
  override func draggingEntered(_ sender: any NSDraggingInfo) -> NSDragOperation {
    if let chat, sender.draggingPasteboard.availableType(from: Conversation.droppable) != nil {
      return chat.draggingEntered(sender)
    }
    if sender.draggingPasteboard.availableType(from: [ProjectFilesView.referenceType, .fileURL, .png, .tiff]) != nil {
      return .copy
    }
    return super.draggingEntered(sender)
  }
  override func draggingExited(_ sender: (any NSDraggingInfo)?) {
    chat?.holdFiles(nil)
    super.draggingExited(sender)
  }
  override func draggingEnded(_ sender: any NSDraggingInfo) {
    chat?.holdFiles(nil)
    super.draggingEnded(sender)
  }
  override func performDragOperation(_ sender: any NSDraggingInfo) -> Bool {
    chat?.holdFiles(nil)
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
  var markdownMarkers: [ComposerMarkdownMarker] = []
  override func draw(_ dirtyRect: NSRect) {
    super.draw(dirtyRect)
    drawMarkdownMarkers(in: dirtyRect)
  }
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
  var checkoutIsRemembered = false
  lazy var awaitsCheckout = live
  var rememberedModel: LastScreen.Model?
  var checkoutStatus: Checkout? {
    didSet {
      if let workspace, workspace.current?.id == id {
        let tree = checkoutStatus?.workingTree
        workspace.countChanges(tree?.filesOmitted == true ? nil : tree?.files.count, for: id)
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
    let button = s.button(NativeStrings.text("or start without a project")) { [weak self] in self?.startWithoutProject() }
    button.contentTintColor = s.muted
    return button
  }()

  var isHero: Bool {
    draft.newChat != nil || (!draft.launched && hasSnapshot && transcript.items.isEmpty
      && queuedComposerItems.isEmpty && draft.queueEdit == nil && workflowProgress.isEmpty
      && planList?.plans.contains(where: \.going) != true
      && !transcript.raceCards.values.contains(where: \.showsProgress))
  }
  lazy var draftStart: DraftStart = DraftStart(s, create: { [weak self] in self?.showNewProject() },
    open: { [weak self] in self?.openDraftFolder() },
    choose: { [weak self] in self?.showDraftProjects(anchor: self?.draftStart.choose) },
    scratch: { [weak self] in self?.startWithoutProject() })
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
  var draftProjectPort: NewProjectPort?
  var newProject = NewProjectDraft()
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
    let label = MaskingLabel(wrappingLabelWithString: "")
    label.font = s.font(-2)
    label.textColor = s.muted
    return label
  }()
  lazy var draftRetry = s.button("Try again", "arrow.clockwise") { [weak self] in
    guard let self else { return }
    if draft.pendingLaunch { submit() } else { retryDraft?() }
  }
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
    button.image = ChromeGlyph.shared(.gitBranch, size: Measures.disclosureSymbol)
    button.steadyInk = true
    button.imagePosition = .imageLeading
    button.contentTintColor = s.muted
    button.font = s.font(-3)
    return button
  }()
  lazy var permission: ActionButton = {
    let button = s.button("Permissions") { [weak self] in self?.showDraftPermissions() }
    button.steadyInk = true
    button.imagePosition = .imageLeading
    button.contentTintColor = s.muted
    button.font = s.font(-3)
    return button
  }()
  var draftContextPopover: NSPopover?
  var switchingDraftBranch = false
  var draftFolderChanged = false
  var draftPermissionIndex = 0
  var draftWorktreeDefaultTask: Task<Bool, Error>?
  var draftPermissionPolicy: DraftPermissionPolicy?
  var draftPermissionLimits: [DraftPermissionLimit] = []
  var draftPermissionTarget: DraftPermissionTarget?
  var draftPermissionTask: Task<Void, Never>?
  lazy var checkout: ActionButton = {
    let button = s.button("Project folder", "folder") { [weak self] in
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
  lazy var checkoutExplanation = s.label("Fox creates a folder copy when you send.", -2, s.muted)
  lazy var draftFolder = s.button("Folder", "folder") { [weak self] in self?.activateComposerFolder() }
  lazy var changeInsertions = changeCount(s.green)
  lazy var changeDeletions = changeCount(s.red)
  lazy var changeScope = s.label("", -3, s.muted)
  private func changeCount(_ ink: NSColor) -> NSTextField {
    let label = s.label("", -3, ink)
    label.font = s.font(-3, mono: true)
    return label
  }
  lazy var contextLabel = s.label("", -3, s.muted)
  let editor = Editor()
  var followUpBehavior = FollowUpBehavior.steer { didSet { if oldValue != followUpBehavior { refresh() } } }
  private(set) var reversesFollowUp = false
  var sendQueues: Bool {
    guard working else { return false }
    if case .queue = followUpBehavior.delivery(runID: activeRunID, reversed: reversesFollowUp) { return true }
    return false
  }

  override func flagsChanged(with event: NSEvent) {
    let reversed = event.modifierFlags.contains(.command)
    if reversed != reversesFollowUp {
      reversesFollowUp = reversed
      if working { refresh() }
    }
    super.flagsChanged(with: event)
  }
  var resizeImageAttachments = true
  var showSkillsInSlashMenu = true
  var knownPrompts = [SavedPrompt]()
  var promptsFresh = false
  var screenReaderAnnouncements = ScreenReaderAnnouncements.status
  let scroll = OverlayScroll()
  let hint: NSTextField
  let attach, send, stop: ActionButton
  lazy var draftSendArrow = NSImageView()
  lazy var draftSendSpinner = WorkingSign()
  private var sendBusy: Bool {
    draft.sending || draft.sendHeld || draft.heldAttachmentSend != nil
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
  lazy var terminalThinking = s.button(NativeStrings.text("Thinking"), "brain") { [weak self] in
    self?.showModelMenu(focusThinking: true)
  }
  lazy var stashButton = s.button("") { [weak self] in self?.takeFromStash() }
  lazy var awayNotice = AwayNotice(s) { [weak self] in
    guard let self, let app = workspace?.owner?.root else { return }
    app.connectAgain(ComputerID.computer(id) ?? app.homeID)
  }
  lazy var notice = ComposerNotice(s)
  let noticeState = ChatNoticeState()
  var program: ChatProgramView?
  var changingProgram = false
  lazy var dropCover = DropCover(s)
  weak var dropPage: NSView?
  private var textGrowth: CGFloat = 0
  lazy var changesLink = Self.statusLink(s) { [weak self] in
    guard let self else { return }
    workspace?.open(id)
    workspace?.inspectChanges()
  }
  lazy var requestLink = Self.statusLink(s) { [weak self] in self?.openRequest() }
  lazy var requestLabel: NSTextField = {
    let label = s.label("", -3)
    label.lineBreakMode = .byTruncatingTail
    label.setAccessibilityElement(false)
    return label
  }()
  lazy var queueList = ComposerQueue(self)
  private lazy var promptSign: NSTextField = {
    let sign = s.label(">", 0, s.accent, .bold)
    sign.font = s.promptFont()
    sign.setAccessibilityElement(false)
    return sign
  }()
  lazy var sendingStatus = s.label("", -2, s.muted)
  lazy var runStatus = s.label("", -3, s.muted)
  lazy var taskProgressLine = TaskProgressLine(s) { [weak self] in
    self?.queueList.update()
    self?.needsLayout = true
  }
  private var latestTaskList: ChatMessage?
  var composerTaskList: ChatMessage? {
    guard !isHero, working, let activeRunID,
      (latestTaskList?.taskReportingRunID ?? latestTaskList?.runID) == activeRunID,
      latestTaskList?.taskProgress != nil else { return nil }
    return latestTaskList
  }
  var runningStep: String? { didSet { if runningStep != oldValue { needsLayout = true } } }
  var runningCommand: String? { didSet { if runningCommand != oldValue { needsLayout = true } } }
  var queuedComposerItems = [ChatMessage]()
  var pendingComposerRequests = [ChatMessage]()
  var composerPlan: ChatMessage?
  lazy var composerRequest = makeComposerRequestCard()
  var composerLine: ComposerLine?
  var stoppingRun = false
  private var workingSince: Date?
  private var stopNotice = false
  private(set) var escapeArmed = false
  private var escapeTarget: String?
  private var escapeTimer: Task<Void, Never>?
  private var workingClock: Task<Void, Never>?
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
    let button = s.button(NativeStrings.text("Keep the current session"), "xmark") { [weak self] in
      guard let self else { return }
      draft.freshContext = false
      refresh()
    }
    button.setInteraction(hover: s.hover, pressed: s.pressed)
    return button
  }()
  lazy var freshSessionNote = s.label(
    NativeStrings.text("Your next message starts a fresh session without the earlier messages."), -2, s.muted)
  /// Offered after a long pause, when a long history costs the most.
  lazy var compactButton = s.button("Compact") { [weak self] in self?.compactAndSend() }
  var resumeTask: Task<Void, Never>?
  var resumeCandidate: String?
  var resumableRun: String?
  var canResume: Bool {
    online && !working && !draft.sending && !draft.freshContext && draft.text.isEmpty
      && draft.files.isEmpty && draft.loadingFiles == 0 && resumableRun != nil
  }
  weak var displayedHolder: Draft?
  var displayed = [Attachment]()
  var displayedFailedUploads = [Int: String]()
  var displayedImageWarning = false
  var displayedUploads = [Bool]()
  var hidesDevicePreviews = false
  var nextPrompt: PromptSuggestion?
  var teamAddresses = [TeamAddress]()
  var nextPromptTask: Task<Void, Never>?
  var planTask: Task<Void, Never>?
  var planList: PlanList? { didSet { if oldValue != planList { needsLayout = true } } }
  var workflowOrigin: WorkflowOrigin? {
    didSet { if oldValue != workflowOrigin { watchWorkflowProgress() } }
  }
  var workflowProgress = [String]() {
    didSet { if oldValue != workflowProgress { needsLayout = true } }
  }
  var workflowProgressTask: Task<Void, Never>?
  var displaysInlineFile = false
  lazy var modelControl: ActionButton = {
    let button = s.button("Choose a model") { [weak self] in self?.showModelMenu() }
    button.setAccessibilityLabel("Model, thinking and speed")
    button.imagePosition = .imageLeading
    button.setInteraction(hover: s.hover, pressed: s.pressed)
    return button
  }()
  let chooseAgent: ActionButton
  var openAgentSettings: ((String?) -> Void)?
  var noticeNow: () -> Date = { .now }
  #if !FOX_STORE
    let speech = ComposerDictation()
    lazy var voiceStatus = s.label("", -2, s.muted)
    lazy var microphone = s.button("Dictate", "mic") { [weak self] in self?.toggleDictation() }
    lazy var chatActions = s.button("Chat actions", "ellipsis.circle") { [weak self] in
      self?.showChatActions()
    }
    var completionTask: Task<Void, Never>?
    var voicePlace: VoicePlace?
    var sendAfterSpeech: (() -> Void)?
  #endif
  var online = true {
    didSet {
      if online != oldValue {
        modelPopover?.close()
        pickerWorkspaceProviders.removeAll()
        startUploads()
        refresh()
      }
    }
  }
  var catalog = [Provider]()
  var changingModel = false
  var pendingPickerModel: FoxModel?
  var requestedPickerModel: FoxModel?
  var pickerWorkspaceProviders: [String: (scope: String, provider: Provider)] = [:]
  var pickerFavoriteTask: Task<Void, Never>?
  var modelPopover: ModelPickerOverlay?
  var activeRunID: String? { didSet { if oldValue != activeRunID { refresh() } } }
  private(set) var s: Style
  let server: any FoxServer
  private var stream: Task<Void, Never>?
  var raceTask: Task<Void, Never>?
  var chatActionPending = false
  let live: Bool
  var edited: (() -> Void)?
  var report: ((String) -> Void)?
  var markUnread: (() -> Void)?
  var working = false {
    didSet {
      guard oldValue != working else { return }
      transcript.workingChanged()
      stop.isHidden = !working
      if working, !oldValue {
        workingSince = .now
        stopNotice = false
        workingClock = Task { [weak self] in
          while !Task.isCancelled {
            do { try await Task.sleep(for: .seconds(1)) } catch { return }
            guard let self else { return }
            if !runStatus.isHidden { updateRunStatus() }
            if !taskProgressLine.isHidden { taskProgressLine.updateTime() }
          }
        }
      } else if !working {
        stoppingRun = false
        disarmEscape()
        workingClock?.cancel()
        workingClock = nil
      }
      refresh()
    }
  }
  var superAgent = SuperAgentState()
  init(_ id: String, _ draft: Draft, _ p: Preferences, _ server: any FoxServer, live: Bool) {
    self.id = id
    self.draft = draft
    self.server = server
    self.live = live
    let s = Style(p)
    self.s = s
    transcript = Transcript(s)
    hint = s.label(
      s.terminal ? "Ask \(clientName)…" : "Message \(clientName)…", 0,
      s.muted.readable(on: [s.boxFill], minimum: 4.55))
    hint.font = s.hintFont()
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
        .foregroundColor: s.muted.readable(on: [s.boxFill], minimum: 4.55),
      ])
    super.init(frame: .zero)
    paint(s.canvas)
    if let remote = server as? RemoteServer {
      transcript.fetch = { try await remote.turnItem(id, id: $0) }
    }
    transcript.answers = draft.answers
    transcript.answer = { [weak self] key, value in self?.answer(key, value) }
    if s.softBox {
      composer.paint(s.boxFill, s.corner(Measures.composerRadius))
    } else {
      let composerFill = s.composerBottom == nil || s.composerSurface.alphaComponent == 1
        ? s.composerSurface : s.composerSurface.withAlphaComponent(0)
      composer.paint(composerFill, s.corner(Measures.composerRadius), s.composerLine)
      composer.setSurfaceGradient(from: s.composerSurface, to: s.composerBottom)
      composer.setInsetHighlight(s.composerHighlight)
    }
    editor.useLiteralInput()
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
    transcript.setChatDetail(p.detail(of: id))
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
    transcript.edit = { [weak self] in self?.edit($0) }
    transcript.rewind = { [weak self] message in self?.rewind(message) }
    attach.run = { [weak self] in self?.showAttachmentMenu() }
    attach.setChromeFocus(s.accent)
    composerOverflow.setChromeFocus(s.accent)
    stashButton.setChromeFocus(s.accent)
    stashButton.font = s.font(-3)
    stashButton.contentTintColor = s.muted
    stashButton.setInteraction(hover: s.hover, pressed: s.pressed)
    addSubview(stashButton)
    compactButton.setChromeFocus(s.accent)
    compactButton.font = s.font(-3)
    compactButton.contentTintColor = s.muted
    compactButton.setInteraction(hover: s.hover, pressed: s.pressed)
    addSubview(compactButton)
    editor.registerForDraggedTypes(editor.registeredDraggedTypes + Self.droppable)
    editor.chat = self
    registerForDraggedTypes(Self.droppable)
    editor.intake = { [weak self] in self?.intake($0) ?? false }
    transcript.thread = id
    transcript.remote = server as? any ProjectReader
    send.interaction = { [weak self] hovering, pressing in
      self?.paintSend(hovering: hovering, pressing: pressing)
    }
    send.setChromeFocus(s.accent)
    send.run = { [weak self] in
      guard let self else { return }
      let reversed = working && NSApp.currentEvent?.modifierFlags.contains(.command) == true
      submit(delivery: reversed ? followUpBehavior.delivery(runID: activeRunID, reversed: true) : nil)
    }
    stop.run = { [weak self] in self?.stopRun() }
    stop.contentTintColor = s.red
    stop.isHidden = true
    chooseAgent.run = { [weak self] in
      guard let self else { return }
      if let instance = draft.selection?.instanceId ?? rememberedModel?.instanceID {
        openAgentSettings?(instance)
      } else if workspace?.setupWay(for: id) == nil {
        openAgentSettings?(nil)
      } else {
        #if FOX_STORE_ENGINE
          AgentSignInWindow.open(from: self)
        #endif
      }
    }
    heroHeading.alignment = .center
    refresh()
    if draft.newChat == nil { Quiet.attach(self) { [weak self] in self.map { $0.isHero ? [] : [$0.draftFolder] } ?? [] } }
    draft.visible = self
  }

  override func accessibilityChildren() -> [Any]? { program.map { [$0] } ?? super.accessibilityChildren() }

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
      raceTask?.cancel()
      raceTask = nil
      planTask?.cancel()
      planTask = nil
      planList = nil
      watchWorkflowProgress()
    }
    workerApprovals.observe(waitingWorkers, live: live && window != nil && online)
    followNotices()
  }

  func finishDraftLaunch(text: String, messageID: String, attachments: [FoxKit.Attachment]) {
    transcript.accept(.snapshot([
      .outgoing(id: messageID, text: text, attachments: attachments)
    ]))
    refresh()
    if live && window != nil && stream == nil { listen() }
  }

  private func listen() {
    watchRaces()
    watchNextPrompt()
    watchPlans()
    watchWorkflowProgress()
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
      let (verb, subject) = row.rowTitle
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
      userInfo: [.announcement: NativeStrings.text(announcement), .priority: NSAccessibilityPriorityLevel.medium.rawValue])
  }

  func acceptChatUpdate(_ change: ChatUpdate) {
    if let workspace, workspace.hasSeveralComputers { workspace.root.seenChats.apply(change, to: id) }
    announceUpdate(change)
    let hero = isHero
    if case .snapshot = change {
      hasSnapshot = true
      if workspace?.lastScreen != nil { StartClock.wentLive(); Motion.starting = false }
      if existingCheckout == nil || checkoutIsRemembered, checkoutTask == nil, draft.newChat == nil,
        let remote = server as? RemoteServer {
        checkoutTask = Task { [weak self, id] in
          let context = try? await remote.composerCheckout(id)
          var diff: Checkout?
          var lines: BranchChanges?
          if let cwd = await remote.directory(id) {
            async let changes = try? remote.branchChanges(cwd)
            diff = try? await remote.checkout(cwd)
            lines = await changes
          }
          guard let self else { return }
          if let lines { workspace?.keepChangeLines(lines, for: id) }
          existingCheckout = context
          checkoutIsRemembered = false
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
    let previousTaskList = latestTaskList
    func isRequest(_ row: ChatMessage) -> Bool {
      row.requestID != nil && [.waiting, .running, .pending].contains(row.state) && !row.responses.isEmpty
    }
    switch change {
    case .snapshot(let rows):
      pendingComposerRequests = rows.filter(isRequest)
      latestTaskList = rows.last { $0.planSteps != nil }
      composerPlan = rows.last(where: { $0.proposedPlan == true || $0.role == .user }).flatMap {
        $0.proposedPlan == true && !$0.streaming ? $0 : nil
      }
      queuedComposerItems = rows.filter { $0.state == .queued && $0.role == .user && $0.runID != nil }.inQueueOrder
      if let edit = draft.pendingQueueEdit {
        if let queued = queuedComposerItems.first(where: { $0.runID == edit.run }), queued.text == edit.original,
          edit.files.map({ $0.map(\.id) == queued.attachments.map(\.id) }) ?? true {
          draft.pendingQueueEdit = nil
          openQueueEdit(queued)
          if let contents = edit.contents, let holder = draft.queueFiles {
            holder.dropUploads()
            holder.files = contents
            for (index, file) in contents.enumerated() {
              holder.uploadedFiles[index] = file.legacyFile?.upload
            }
          } else {
            draft.queueFiles?.files += edit.added ?? []
          }
          taskProgressLine.reveal()
          replaceComposerPrompt(edit.text)
        } else if let workspace {
          draft.pendingQueueEdit = nil
          let files = edit.contents ?? edit.added ?? []
          if edit.text != edit.original || !files.isEmpty {
            workspace.composerStash.insert(stashedPrompt(text: edit.text, files: files, fresh: false), at: 0)
            report?(NativeStrings.text("The queued run has changed. Its unsent edit is in your stash."))
          }
          workspace.changed?()
        }
      }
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
      queuedComposerItems = queuedComposerItems.inQueueOrder
    case .remove(let id):
      queuedComposerItems.removeAll { $0.id == id }
      pendingComposerRequests.removeAll { $0.id == id }
      if composerPlan?.id == id { composerPlan = nil }
    }
    let visibleRequests = Set(pendingComposerRequests.map(\.id))
    let missing: [String]
    if case .snapshot = change {
      missing = draft.answerDrafts.keys.filter { !visibleRequests.contains($0) }
    } else {
      missing = previousRequests.map(\.id).filter { !visibleRequests.contains($0) }
    }
    for key in missing where draft.answers[key] == nil { recoverUnsentAnswer(key) }
    func waits(_ row: ChatMessage) -> Bool { row.state == .queued && row.role == .user && row.runID != nil }
    func visibleRow(_ row: ChatMessage) -> ChatMessage {
      isRequest(row) ? visibleRequest(row) : row
    }
    switch change {
    case .snapshot(let rows):
      transcript.accept(.snapshot(rows.filter { !waits($0) }.map(visibleRow)))
    case .upsert(let row):
      if waits(row) {
        if transcript.items.contains(where: { $0.id == row.id }) { transcript.accept(.remove(row.id)) }
      } else { transcript.accept(.upsert(visibleRow(row))) }
      if row.planSteps != nil || row.id == latestTaskList?.id {
        latestTaskList = transcript.items.last { $0.planSteps != nil }
      }
    case .remove(let id):
      transcript.accept(change)
      if id == latestTaskList?.id { latestTaskList = transcript.items.last { $0.planSteps != nil } }
    }
    if previousTaskList != latestTaskList { needsLayout = true }
    switch change {
    case .snapshot, .remove: workspace?.needsLayout = true
    case .upsert(let row):
      if previousPlan != composerPlan || row.planSteps != nil || (row.isCommand == true && !row.streaming) {
        workspace?.needsLayout = true
      }
      if row.role == .assistant, !row.streaming { loadContextUsage() }
    }
    if hero != isHero || previous != queuedComposerItems || previousRequests != pendingComposerRequests
      || previousPlan != composerPlan { refresh() }
    if let panel = workspace?.inspector, workspace?.drafts[panel.chat]?.visible === self {
      switch change {
      case .snapshot, .remove: panel.refreshCheckMarks()
      case .upsert(let row) where row.isCommand == true && !row.streaming: panel.refreshCheckMarks()
      default: break
      }
    }
    workspace?.refreshSupplement(for: self)
  }
  required init?(coder: NSCoder) { fatalError() }
  deinit { nextPromptTask?.cancel(); planTask?.cancel(); workflowProgressTask?.cancel(); escapeTimer?.cancel(); projectToolsTask?.cancel(); contextUsageTask?.cancel(); stream?.cancel(); raceTask?.cancel(); suggestionTask?.cancel(); resumeTask?.cancel(); checkoutTask?.cancel(); draftBranchTask?.cancel(); scratchTask?.cancel() }
  #if !FOX_STORE
    func textView(_ view: NSTextView, shouldChangeTextIn range: NSRange, replacementString text: String?) -> Bool {
      if let text { voicePlace?.edit(range, length: (text as NSString).length) }
      return true
    }
  #endif
  func textDidChange(_ notification: Notification) {
    draft.text = editor.promptText
    draft.notSent = nil
    if !draft.text.isEmpty { nextPrompt = nil }
    editor.styleMarkdown(s)
    if !applyingHistory { historyPosition = nil }
    refresh()
    updateSuggestions()
  }
  private var activeComposerRequest: ChatMessage? {
    pendingComposerRequests.first { draft.answers[$0.id] == nil }
  }

  private func visibleRequest(_ row: ChatMessage) -> ChatMessage {
    if case .approval(_, let command, _, _) = row.detail {
      return row.id == activeComposerRequest?.id
        ? row.composerActivitySummary("Approval requested", subject: command) : row
    }
    return row.composerActivitySummary("Input requested", subject: nil)
  }

  private func refreshComposerRequest() {
    let previous = composerRequest.message?.id
    let request = activeComposerRequest
    composerRequest.show(request ?? composerPlan)
    guard previous != request?.id else { return }
    for row in pendingComposerRequests where row.id == previous || row.id == request?.id {
      if case .approval = row.detail { transcript.accept(.upsert(visibleRequest(row))) }
    }
  }

  func refresh() {
    edited?()
    refreshDraftControls()
    if permission.isEnabled { permission.isHidden = false }
    if isHero { permission.font = s.font(-3) }
    refreshDraftStart()
    refreshComposerRequest()
    composerRequest.enabled = mayReply && online && !draft.sending
    transcript.approvalsEnabled = composerRequest.enabled
    composerRequest.reason = awayName.map { $0 + " is offline" } ?? replyBlock
    refreshAwayNotice()
    refreshNotice()
    composerRequest.filesChanged()
    refreshStash()
    hint.isHidden = !draft.text.isEmpty
    chooseAgent.isHidden = !catalog.isEmpty || workspace?.awaitsAgents == true
    if !chooseAgent.isHidden {
      let hasAgent = draft.selection != nil || rememberedModel?.instanceID != nil
      chooseAgent.isEnabled = hasAgent || workspace?.canSignIn("codex", for: id) != false
      chooseAgent.toolTip = workspace?.setupWay(for: id)
      chooseAgent.title = NativeStrings.text(hasAgent ? "Open agent settings" : isHero ? "Set up an agent" : "Connect an agent")
      chooseAgent.attributedTitle = NSAttributedString(
        string: chooseAgent.title, attributes: [.font: s.font(-2, .medium),
          .foregroundColor: s.muted.readable(on: [s.boxFill], minimum: 4.55)])
    }
    modelControl.isHidden = catalog.isEmpty && rememberedModel == nil
    modelControl.lineBreakMode = .byTruncatingTail
    chooseAgent.lineBreakMode = .byTruncatingTail
    modelControl.isEnabled = !draft.sending && !draft.pendingLaunch
    updateModelButton()
    #if !FOX_STORE
      let dictation = NativeStrings.text(speech.active ? "Stop dictation" : "Dictate")
      if microphone.accessibilityLabel() != dictation || microphone.image == nil {
        microphone.image = NSImage(systemSymbolName: speech.active ? "mic.fill" : "mic",
          accessibilityDescription: nil)
        microphone.setAccessibilityLabel(dictation)
      }
      microphone.contentTintColor = speech.active ? s.accent : s.muted
      microphone.isEnabled = !draft.sending && !draft.pendingLaunch
      microphone.toolTip = NativeStrings.text(speech.active
        ? "Stop voice input. Return stops and sends. Esc discards the recording." : "Dictate")
      voiceStatus.stringValue = speech.status ?? ""
      voiceStatus.isHidden = voiceStatus.stringValue.isEmpty
    #endif
    stop.isEnabled = online && mayReply
    send.isEnabled =
      online && !changingModel && !draft.sending && !draft.sendHeld && draft.heldAttachmentSend == nil && !switchingDraftBranch
      && (draft.newChat == nil || draft.pendingLaunch
        || (canLaunchDraft && currentModel != nil && draftManagedPermissionDenial(draftPermissionIndex) == nil))
      && (draft.pendingLaunch || !draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        || !fileDraft.files.isEmpty || fileDraft.loadingFiles > 0)
      && (draft.queueEdit == nil || fileDraft.loadingFiles == 0)
    if isMovedAway || lacksAgent && !draft.pendingLaunch { send.isEnabled = false }
    if draft.newChat != nil, isSignedOut, online, !draft.sending, !draft.pendingLaunch, draft.loadingFiles == 0,
      !draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { send.isEnabled = true }
    hint.stringValue = NativeStrings.text(draft.newChat?.commander == true ? "Describe what you want to plan…"
      : s.terminal ? "Ask \(clientName)…" : "Message \(clientName)…")
    let approval = composerRequest.canDecline
    if approval {
      hint.stringValue = composerRequest.message?.supportsFeedback == true
        ? "Send feedback to decline this request" : "Send a message to decline and redirect the agent"
      send.isEnabled = composerRequest.enabled
        && !draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
    if !mayReply { send.isEnabled = false }
    if planWaits { hint.stringValue = NativeStrings.text("Say what to change in the plan") }
    if !online {
      hint.stringValue = awayName.map { said("%1$@ is offline. Your message waits here.", $0) }
        ?? NativeStrings.text("Not connected. Your message waits here.")
    }
    let suggested = shownNextPrompt
    if let suggested { hint.stringValue = suggested.split(whereSeparator: \.isNewline).joined(separator: " ") + "  \u{21E5}" }
    hint.lineBreakMode = .byTruncatingTail
    editor.setAccessibilityHelp(suggested.map { said("Suggested: %1$@. Press Tab to use it.", $0) })
    if escapeArmed { hint.stringValue = NativeStrings.text("Esc again to stop") }
    let stopOnly = working && !draft.pendingLaunch
      && draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && fileDraft.files.isEmpty
    send.isHidden = canResume || composerRequest.questionActive || stopOnly
    stop.isHidden = !working || composerRequest.questionActive
    resumeButton.isHidden = !canResume || composerRequest.questionActive
    resumeButton.isEnabled = mayReply
    resumeButton.toolTip = replyBlock ?? NativeStrings.text("Resume")
    if composerRequest.questionActive { hint.isHidden = true }
    scroll.isHidden = composerRequest.questionActive
    sendOptions.isHidden = !working || stopOnly || approval
    send.isEnabled = send.isEnabled && mayReply
    sendOptions.isEnabled = send.isEnabled
    freshSessionButton.isHidden = !draft.freshContext
    freshSessionNote.isHidden = !draft.freshContext
    refreshCompactOffer()
    stop.isEnabled = mayReply && online && working && !stoppingRun
    stop.contentTintColor = s.onAccent
    stop.paint(s.red, s.corner(15))
    updateStopHint()
    queueList.update()
    contextLabel.stringValue = contextUsage?.percent.map { "\($0)% context" } ?? ""
    contextLabel.isHidden = !s.terminal || contextLabel.stringValue.isEmpty || draft.freshContext
    let status = composerStatus ?? (draft.newChat == nil && existingCheckout == nil ? nil : draftManagedPermissionDenial(draftPermissionIndex))
    sendingStatus.stringValue = online ? status ?? "" : ""
    if escapeArmed, hint.isHidden, runStatus.isHidden { sendingStatus.stringValue = NativeStrings.text("Esc again to stop") }
    sendingStatus.isHidden = sendingStatus.stringValue.isEmpty
    let action = draft.pendingLaunch ? "Retry first message"
      : draft.queueEdit != nil ? "Update queued message" : sendQueues ? "Queue message" : working ? "Steer message"
      : draft.newChat != nil ? "Send message" : "Submit message"
    let label = status ?? (approval ? "Decline and send" : action)
    send.setAccessibilityLabel(label)
    let explains = working && label == action && draft.queueEdit == nil && !draft.pendingLaunch
    send.toolTip = draft.pendingLaunch && !sendBusy ? draftRetry.toolTip : !explains ? label
      : followUpBehavior == .steer ? "Click to steer, \u{2318}-click to queue" : "Click to queue, \u{2318}-click to steer"
    if draft.newChat == nil {
      send.image = sendBusy ? nil : s.symbol(sendQueues && !approval ? "text.append" : "arrow.up", size: 15)?
        .withSymbolConfiguration(.init(pointSize: 15, weight: .semibold))
    }
    #if !FOX_STORE
      chatActions.isHidden = true
    #endif
    editor.isEditable = (draft.queueEdit == nil && draft.newChat == nil)
      || (!draft.sending && !draft.pendingLaunch)
    if isMovedAway { editor.isEditable = false }
    attach.isEnabled = !draft.sending && !draft.pendingLaunch && !isMovedAway && (!composerRequest.questionActive || composerRequest.takesFiles)
    send.refreshInteraction()
    previews()
    workspace?.showTightLimit(for: self)
    needsLayout = true
  }
  private func paintSend(hovering: Bool, pressing: Bool) {
    let arrow = s.symbol("arrow.up", size: 15)?
      .withSymbolConfiguration(.init(pointSize: 15, weight: .semibold))
    let busy = sendBusy && !send.isHidden
    draftSendSpinner.isHidden = !busy
    draftSendSpinner.tint = s.muted
    draftSendArrow.isHidden = draft.newChat == nil || send.isEnabled || send.isHidden || busy
    if draft.newChat != nil {
      let fill = send.isEnabled ? (hovering && !pressing ? s.messageActionHover : s.messageAction)
        : s.composerSurface.mixed(toward: s.text, amount: 0.12)
      let highlight = send.isEnabled && !pressing ? NSColor.white.withAlphaComponent(0.18) : nil
      send.paintHairline(fill, radius: s.corner(Measures.sendSize / 2), edge: highlight)
      send.contentTintColor = s.messageActionForeground
      send.image = send.isEnabled ? draftSendImage : nil
      draftSendArrow.image = draftSendImage
      draftSendArrow.contentTintColor = s.muted.readable(on: [fill], minimum: s.dark ? 4.8 : 4.5)
      return
    }
    if !working, !busy, send.image == nil { send.image = arrow }
    let disabledFill = s.composerSurface.mixed(toward: s.text, amount: 0.12)
    let fill = !send.isEnabled ? disabledFill
      : pressing ? s.accent : hovering ? s.sendHover : s.accent
    let highlight = send.isEnabled && !pressing ? NSColor.white.withAlphaComponent(0.16) : nil
    send.paint(fill, s.corner(Measures.sendSize / 2), highlight)
    send.layer?.borderWidth = highlight == nil ? 0 : Measures.hairline(in: window)
    send.contentTintColor = send.isEnabled
      ? s.onAccent.readable(on: [fill], minimum: 3)
      : s.text.readable(on: [fill], minimum: 3)
  }
  var planWaits: Bool { composerRequest.message?.proposedPlan == true }
  func pick(target: FileTarget? = nil) {
    guard let window, let target = target ?? fileTarget else { return }
    let picker = NSOpenPanel()
    picker.allowsMultipleSelection = true
    picker.message = "Attach pictures or files to this message."
    let attachFiles = filePickerCompletion(target: target)
    picker.beginSheetModal(for: window) { result in
      attachFiles(result == .OK ? picker.urls : [])
    }
  }
  func filePickerCompletion(target input: FileTarget? = nil) -> ([URL]) -> Void {
    guard let target = input ?? fileTarget else { return { _ in } }
    target.holder.loadingFiles += 1
    refresh()
    return { urls in
      self.add(urls, to: target)
      self.finishComposerIntake(success: true, of: target.holder)
    }
  }
  func clearFiles() {
    draft.files = []
    draft.dropUploads()
    refresh()
  }
  /// The first Escape asks, the second one within two seconds stops.
  func escapeRun() {
    guard escapeStops, online, working, !stoppingRun else { return }
    if escapeArmed {
      let sameRun = escapeTarget == activeRunID
      disarmEscape()
      if sameRun { stopRun(); return }
    }
    escapeTarget = activeRunID
    escapeArmed = true
    refresh()
    updateRunStatus()
    announceChat("Esc again to stop")
    escapeTimer = Task { [weak self] in
      try? await Task.sleep(for: .seconds(2))
      if !Task.isCancelled { self?.disarmEscape() }
    }
  }
  func disarmEscape() {
    guard escapeArmed else { return }
    escapeTimer?.cancel()
    escapeTimer = nil
    escapeArmed = false
    escapeTarget = nil
    refresh()
    updateRunStatus()
  }
  @discardableResult
  func stopRun() -> Task<Void, Never>? {
    guard mayReply, online, working, !stoppingRun else { return nil }
    stoppingRun = true
    refresh()
    return Task {
      do {
        try await server.send(.stop(id))
        report?("")
        stopNotice = true
      } catch { report?(error.localizedDescription) }
      stoppingRun = false
      refresh()
    }
  }
  func editQueue() {
    if let queued = queuedComposerItems.last ?? transcript.items.last(where: { $0.state == .queued && $0.role == .user }) {
      beginQueueEdit(queued)
    }
  }
  var queuedSteer: (run: String, target: String)? {
    guard mayReply, online, let target = activeRunID,
      let run = (queuedComposerItems.first ?? transcript.items.first { $0.state == .queued && $0.role == .user })?.runID
    else { return nil }
    return (run, target)
  }

  func steerQueue() {
    guard let (run, target) = queuedSteer else { return }
    Task {
      do {
        try await server.send(.steerQueued(id, runID: run, targetRunID: target))
        report?("")
      } catch {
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
  func submit(queue: Bool = false, delivery: Delivery? = nil, afterSend: (() -> Void)? = nil) {
    guard mayReply else { return }
    if composerRequest.questionActive { composerRequest.advance(); return }
    let mode = delivery ?? (queue ? .queue : working ? followUpBehavior.delivery(runID: activeRunID) : .immediate)
    #if !FOX_STORE
      if speech.active {
        let request = composerRequest.message?.id, edit = draft.queueFiles
        sendAfterSpeech = { [weak self] in
          guard let self, composerRequest.message?.id == request, draft.queueFiles === edit else { return }
          submit(delivery: mode, afterSend: afterSend)
        }
        speech.stop()
        return
      }
    #endif
    guard send.isEnabled, !editor.hasMarkedText() else { return }
    if composerRequest.canDecline {
      declineWithDraft()
      return
    }
    if let edit = draft.queueEdit { submitQueueEdit(edit); return }
    if saveRepeat() || askAside() || sendToTeam() { return }
    if holdForSignIn() { return }
    draft.notSent = nil
    if draft.loadingFiles > 0 {
      draft.heldAttachmentSend = (id, composerRequest.message?.id, mode, afterSend)
      refresh()
      return
    }
    if afterSend == nil, case .immediate = mode, let moved = moveBalancedDraftForSend() {
      moved.submit(delivery: mode, afterSend: afterSend)
      return
    }
    let freshContext = draft.freshContext
    let raw = draft.text
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    let hasClear = trimmed.split(whereSeparator: \.isWhitespace).first == "/clear"
    let text = hasClear ? String(trimmed.dropFirst(6)).trimmingCharacters(in: .whitespacesAndNewlines) : raw
    let clear = freshContext || hasClear
    if clear, working { report?("Wait for this run to finish before starting a fresh session."); return }
    let pending = draft.pendingMessage?.initialMessage
    guard pending != nil || !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !draft.files.isEmpty else {
      if clear { draft.freshContext = true; editor.string = ""; editor.didChangeText() }
      return
    }
    let urls = draft.files
    let context = TerminalMessageContext(urls.compactMap(\.terminalContext))
    let message = context?.referencing(in: text) ?? text
    let uploads = urls.indices.filter { urls[$0].terminalContext == nil }
    let retriesCurrentFiles = pending?.attachments == uploads.compactMap { draft.uploadedFiles[$0] }
      && uploads.allSatisfy { draft.uploadedFiles[$0] != nil }
      && (context == nil || pending?.text == message)
    if pending == nil { refreshStartPlace() }
    let choices = draft.newChat
    dismissSuggestions()
    let enqueue: Bool
    if case .queue = mode { enqueue = true } else { enqueue = false }
    draft.sending = true
    refresh()
    if !enqueue { transcript.scrollToEnd() }
    Task {
      defer {
        draft.sending = false
        draft.visible?.refresh()
      }
      do {
        var refs = [FoxKit.Attachment]()
        for index in pending == nil ? uploads : [] {
          let file = urls[index]
          if let remote = server as? any TeamServer {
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
          try await sendFirstMessage(choices, text: message, attachments: refs, context: context)
        } else {
          try await server.send(
            .deliver(id, text: message, attachments: refs, mode: mode, freshContext: clear ? true : nil, context: context))
        }
        // A newly queued run can arrive without a run.updated event. Refresh its queue position from the snapshot.
        if enqueue, let view = draft.visible, view.stream != nil { view.listen() }
        if (pending == nil || retriesCurrentFiles), draft.files == urls {
          draft.files = []
          draft.dropUploads()
        }
        if clear, pending == nil || pending?.text == message { draft.freshContext = false }
        if (pending == nil || pending?.text == message), draft.text == raw {
          draft.text = ""
          draft.visible?.editor.string = ""
          draft.visible?.editor.edits.removeAllActions()
        }
        report?("")
        if choices != nil, let group = draft.group { (draft.visible ?? self).launchGroup(group, fresh: true) }
        afterSend?()
      } catch {
        if let choices {
          (draft.visible ?? self).returnGroup()
          let detail = if let path = choices.worktreePath {
            "Folder copy: \(path)\n" + error.localizedDescription
          } else if choices.worktree {
            "Couldn’t prepare the folder copy. " + error.localizedDescription
          } else { error.localizedDescription }
          draft.visible?.showDraftFailure(.failed(detail)) { [weak draft = self.draft] in
            draft?.visible?.submit()
          }
        } else {
          draft.notSent = error.localizedDescription
        }
      }
    }
  }
  /// Escape stops the agent only from an empty message box. The first press asks, the second one stops.
  var escapeStops: Bool {
    guard mayReply, !composerRequest.questionActive, draft.text.isEmpty, fileDraft.files.isEmpty, draft.queueEdit == nil,
      draft.heldAttachmentSend == nil, !finding, suggestions.isHidden, window?.attachedSheet == nil,
      PictureViewer.shown(in: window) == nil, workspace?.palette == nil else { return false }
    #if !FOX_STORE
      if speech.active { return false }
    #endif
    if let text = window?.firstResponder as? NSTextView, text.isEditable {
      return text === editor && !editor.hasMarkedText()
    }
    return true
  }

  func updateStopHint() {
    stop.toolTip = replyBlock ?? NativeStrings.text(stoppingRun ? "Stopping…" : escapeStops ? "Stop (Esc twice)" : "Stop")
    stop.setAccessibilityLabel(stop.toolTip)
  }
  private var stopHint: String { escapeStops ? " · " + NativeStrings.text("Esc twice to stop") : "" }

  private func updateRunStatus() {
    if escapeArmed {
      runStatus.stringValue = NativeStrings.text("Esc again to stop")
    } else if stopNotice {
      runStatus.stringValue = NativeStrings.text("Stop requested. Shell commands may still be running.")
    } else if let runningCommand {
      runStatus.stringValue = said("Running %1$@", runningCommand) + stopHint
    } else if let runningStep {
      runStatus.stringValue = runningStep + stopHint
    } else {
      let elapsed = Int(max(0, Date().timeIntervalSince(workingSince ?? .now)))
      runStatus.stringValue = said("Working for %1$@", "\(elapsed)s") + stopHint
    }
    runStatus.toolTip = runStatus.stringValue
  }

  private var settledSize = NSSize.zero
  override func layout() {
    let inner = settledSize == bounds.size && workspace?.motion.active != true && Motion.runs(in: self)
    settledSize = bounds.size
    let blocks = [composer, composerRequest, workerApprovals, suggestions]
    var flight = inner ? Flight(blocks + composer.subviews) : nil
    let former = (composer: composer.frame, transcript: transcript.frame)
    defer {
      if let flight {
        flight.land(former.composer == composer.frame ? blocks : blocks + composer.subviews)
        flight.play()
        if former.transcript != transcript.frame { transcript.glides = true }
      }
    }
    super.layout()
    program?.frame = bounds
    if let workspace, s.fitColumn(inWindow: workspace.bounds.width) {
      transcript.applyColumn(s)
      awayNotice.applyColumn(s)
    }
    let lane = Measures.chatColumn(in: bounds.width, maximum: s.column)
    let w = lane.width
    let editingQueueHeight: CGFloat = draft.queueEdit != nil && !taskProgressLine.expanded ? queueList.height : 0
    let sessionHeight = (draft.freshContext ? Measures.composerSessionHeight : 0) + editingQueueHeight
    let textWidth = ceil((draft.text as NSString).size(withAttributes: [.font: s.font()]).width)
    let held = fileDraft
    let canInlineFile = !composerRequest.questionActive && held.files.count == 1 && held.failedUploads.isEmpty && held.files[0].previewKind == .file
      && !draft.text.isEmpty && !draft.text.contains(where: \.isNewline) && textWidth + 220 < w
    if displaysInlineFile != canInlineFile {
      displaysInlineFile = canInlineFile
      displayed = []
      previews()
    }
    let attachmentHeight: CGFloat = held.files.isEmpty || canInlineFile ? 0 : Measures.composerAttachmentHeight
    let raceHeight: CGFloat = draft.newChat?.raceAgents == nil ? 0 : 24
    let signSpace = s.terminal ? ceil(2 * ("0" as NSString).size(withAttributes: [.font: s.promptFont()]).width) : 0
    let editorInset = Measures.composerEditorInset + signSpace
    let resting = raceHeight + sessionHeight + attachmentHeight + (bounds.height < Measures.composerCompactThreshold ? Measures.compactComposerHeight : Measures.composerHeight)
    let extraText = growth(from: resting, textWidth: w - editorInset - Measures.composerEditorInset,
      top: raceHeight + sessionHeight
        + (attachmentHeight == 0 ? Measures.composerTextTop : Measures.composerAttachmentTextTop) + (isHero ? 0 : Measures.promptTopLead))
    let typed = extraText != textGrowth
    if typed { flight = nil }
    textGrowth = extraText
    let left = isLeftCopy
    let h = left ? 0 : resting + extraText
    let noticeHeight = notice.height(for: w)
    let noticeSpace = noticeHeight == 0 ? 0 : noticeHeight + 6
    let statusHeight: CGFloat = isHero || left ? 0 : Measures.composerStatusHeight
    let shortHero = isHero && bounds.height < 470 && draft.newChat?.triage == nil
    let awayHeight = !isHero ? 0 : shortHero ? min(50, awayRows.height) : awayRows.height
    let groupHeight: CGFloat = draftGroupLabel.isHidden ? 0 : 24
    let checkoutHeight: CGFloat = checkoutExplanation.isHidden ? 0 : 24
    let feedbackHeight: CGFloat = draftFeedback == nil ? 0 : 72
    let footer = max(70, 34 + checkoutHeight + feedbackHeight + noticeSpace)
    let shortHeading = 36 + groupHeight
    let heroMinimum = (shortHero ? shortHeading + 12 : 118) + awayHeight
    let heroTop = max(heroMinimum, floor(bounds.midY - 80 + awayHeight / 2))
    var base = isHero ? min(heroTop, max(heroMinimum, bounds.height - h - footer))
      : bounds.height - h - Measures.composerBottomInset - statusHeight
    transcript.isHidden = isHero
    var raised = false
    if isHero {
      let triage = draft.newChat?.triage != nil
      heroHeading.isHidden = shortHero || !draftStart.isHidden
      let commander = draft.newChat?.commander == true
      let inline = !shortHero && !triage && !commander && !isScratchChat && hasDraftProject && bounds.width >= 650
      let chooseProject = !triage && !commander && draft.newChat != nil && !hasDraftProject && !isScratchChat
      let inlineChoice = !shortHero && chooseProject && bounds.width >= 650
      heroHeading.stringValue = NativeStrings.text(commander ? "What should Commander plan?"
        : triage ? "What went wrong?" : inline ? "What should we build in"
        : hasDraftProject ? "What should we build?" : inlineChoice ? "to start"
        : chooseProject ? (hasPickableDraftProject ? "Choose a project to start" : "Add a project to start")
        : "What should we work on?")
      let name = draftProject?.name ?? draft.newChat?.folder.map { ($0 as NSString).lastPathComponent }
      heroProject.title = inline ? (name ?? NativeStrings.text("Project")) + "?" : isScratchChat ? NativeStrings.text("No project")
        : chooseProject ? NativeStrings.text(hasPickableDraftProject ? "Choose a project" : "Add a project") : name ?? NativeStrings.text("Choose a project")
      heroProject.setAccessibilityLabel(heroProject.title)
      heroProject.toolTip = isScratchChat ? nil : name
      heroProject.lineBreakMode = .byTruncatingTail
      let titleFont = s.font(15, .regular)
      heroHeading.font = titleFont
      heroHeading.textColor = s.text.mixed(toward: s.canvas, amount: 0.06)
      let projectFont = s.font(inline || inlineChoice ? 15 : -1, isScratchChat ? .regular : .medium)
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
      let availableProjectWidth = max(0, w - 16 - (inline || inlineChoice ? headingWidth + 12 : 0))
      let projectWidth = min(availableProjectWidth, ceil(projectText.size().width))
      if shortHero {
        let scratchWidth = scratchLink.isHidden ? 0 : min(166, ceil(scratchLink.intrinsicContentSize.width) + 12)
        let width = min(max(0, w - scratchWidth - 12), projectWidth + 18)
        let leading = floor(bounds.midX - (width + scratchWidth) / 2)
        put(heroProject, leading, base - shortHeading, width, 27)
        put(scratchLink, leading + width, base - shortHeading + 2, scratchWidth, 22)
      } else if inline || inlineChoice {
        let start = floor(bounds.midX - (headingWidth + projectWidth + 8) / 2)
        heroHeading.alignment = .left
        heroProject.alignment = .left
        let textHeight = ceil(heroHeading.fittingSize.height)
        let projectX = inlineChoice ? start : start + headingWidth + 8
        let headingX = inlineChoice ? start + projectWidth + 8 : start
        put(heroProject, projectX, base - 76, projectWidth + 4, textHeight)
        put(heroHeading, headingX, base - 76, headingWidth + 8, textHeight)
      } else {
        heroHeading.alignment = .center
        heroProject.alignment = .center
        put(heroHeading, 8, base - 80, bounds.width - 16, 38)
        put(heroProject, bounds.midX - (projectWidth + 18) / 2, base - 38, projectWidth + 18, 27)
      }
      if triage {
        let machine = ceil(triageMachine.intrinsicContentSize.width)
        let command = max(156, ceil(triageCommand.intrinsicContentSize.width))
        let x = floor(bounds.midX - (machine + command + 10) / 2)
        put(triageMachine, x, base - 35, machine, 23)
        put(triageCommand, x + machine + 10, base - 36, command, 23)
      }
      if !shortHero { put(scratchLink, bounds.midX - 116, base - 39, 232, 22) }
      raised = !shortHero && !inline && !scratchLink.isHidden
      if raised {
        heroHeading.frame.origin.y -= 33
        heroProject.frame.origin.y -= 33
      }
    }
    let composerX = lane.minX
    if !draftStart.isHidden {
      let earliest = 12 + (awayHeight == 0 ? 0 : awayHeight + 10)
      let gap = 12 + groupHeight
      let room = bounds.height - earliest - h - footer - gap
      let height = draftStart.arrange(width: w, room: room, compact: shortHero)
      let latest = max(earliest, bounds.height - h - footer - gap - height)
      let centered = floor((bounds.height - height - h - footer + awayHeight) / 2)
      let top = min(latest, max(earliest, centered))
      put(draftStart, composerX, top, w, height)
      base = top + height + gap
    }
    awayRows.isHidden = awayHeight == 0
    if awayHeight > 0 {
      let gap = shortHero ? shortHeading + 6 : raised ? 113 : 94
      let y = draftStart.isHidden ? base - awayHeight - gap : draftStart.frame.minY - awayHeight - 10
      put(awayRows, composerX, y, w, awayHeight)
    }
    if isHero && !draftGroupLabel.isHidden {
      draftGroupLabel.alignment = .center
      put(draftGroupLabel, composerX, base - 24, w, 20)
    }
    let draftNotesY = base + h + 34
    if isHero && !checkoutExplanation.isHidden {
      put(checkoutExplanation, composerX + 8, draftNotesY, w - 16, 22)
    }
    if isHero, draftFeedback != nil {
      let feedbackY = draftNotesY + checkoutHeight
      let retryWidth: CGFloat = draftRetry.isHidden ? 0 : min(w * 0.38, max(105, draftRetry.intrinsicContentSize.width + 16))
      put(draftFeedbackHeading, composerX + 12, feedbackY, w - 24 - retryWidth, 20)
      put(draftFeedbackDetail, composerX + 12, feedbackY + 22, w - 24 - retryWidth, 44)
      put(draftRetry, composerX + w - retryWidth - 8, feedbackY, retryWidth, 28)
      put(draftLinkAlternative, composerX + w - 165, feedbackY + 31, 157, 23)
    }
    draftFolder.isHidden = isScratchChat || !draftStart.isHidden
    draftFolder.contentTintColor = s.muted
    draftFolder.image = ChromeGlyph.shared(.folder, size: Measures.compactSymbol)
    draftFolder.isEnabled = online && !draft.sending && !draft.pendingLaunch
    if left {
      for view in [checkout, branch, draftFolder, draftMachineButton, draftRepositoryButton, draftRepositoryBaseLabel,
        changeInsertions, changeDeletions, changesLink, requestLink, requestLabel] as [NSView] { view.isHidden = true }
    } else if !checkout.isHidden || !branch.isHidden || !permission.isHidden || !draftFolder.isHidden || !stashButton.isHidden || !compactButton.isHidden {
      let x = composerX
      let rowY = base + h + (isHero ? Measures.composerContextGap + 2 : 0)
      let folderWidth: CGFloat = draftFolder.isHidden ? 0 : 26
      let controls: [(ActionButton, CGFloat)] = [
        (checkout, min(160, max(100, checkout.intrinsicContentSize.width + 14))),
        (draftMachineButton, min(135, draftMachineButton.intrinsicContentSize.width + 14)),
        (draftRepositoryButton, min(160, draftRepositoryButton.intrinsicContentSize.width + 14)),
        (branch, min(220, Measures.contextLabelX + Measures.contextTrailing
          + ceil((branch.title as NSString).size(withAttributes: [.font: s.font(-3)]).width))),
        (compactButton, min(220, ceil(compactButton.intrinsicContentSize.width) + 14)),
        (stashButton, min(120, ceil(stashButton.intrinsicContentSize.width) + 14)),
        (permission, isHero ? min(136, ceil(permission.intrinsicContentSize.width) + 18) : 0),
      ].filter { !$0.0.isHidden && $0.1 > 0 }
      let rowWidth = max(0, w - 15 - folderWidth)
      let gaps = CGFloat(controls.count) * 4
      let preferredWidth = controls.reduce(CGFloat(0)) { $0 + $1.1 }
      let scale = preferredWidth > 0 ? min(1, max(0, rowWidth - gaps) / preferredWidth) : 1
      let height = Measures.composerContextHeight
      var left = x + 7
      var right = x + w - folderWidth - 8
      put(draftFolder, right, rowY, folderWidth, height)
      branch.alignment = .left
      for (button, preferred) in controls.reversed() {
        let width = floor(preferred * scale)
        button.lineBreakMode = .byTruncatingTail
        if button === checkout || button === draftMachineButton || button === branch && !isHero {
          put(button, left, rowY, width, height)
          left += width + 4
        } else {
          right -= width + 4
          put(button, right, rowY, width, height)
        }
      }
      if !draftRepositoryBaseLabel.isHidden {
        let width = min(320, draftRepositoryBaseLabel.intrinsicContentSize.width + 10)
        let fits = width <= right - left
        let labelY = fits ? rowY : rowY + height + (checkoutExplanation.isHidden ? 0 : 22)
        draftRepositoryBaseLabel.lineBreakMode = .byTruncatingTail
        put(draftRepositoryBaseLabel, left, labelY, fits ? width : min(width, rowWidth), height)
      }
      let totals = shownChangeLines
      let showsChanges = !isHero && workspace?.countsInMessageRow == true && (totals?.0 ?? 0) + (totals?.1 ?? 0) > 0
      changeInsertions.isHidden = !showsChanges
      changeDeletions.isHidden = !showsChanges
      changeInsertions.stringValue = totals.map { "+\($0.0)" } ?? ""
      changeDeletions.stringValue = totals.map { "\u{2212}\($0.1)" } ?? ""
      let plus = changeInsertions.isHidden ? 0 : ceil(changeInsertions.intrinsicContentSize.width) + 5
      let changeX = branch.isHidden ? x + 7 : branch.frame.maxX + 5
      put(changeInsertions, changeX, rowY + 5, plus, 18)
      put(changeDeletions, changeX + plus, rowY + 5, ceil(changeDeletions.intrinsicContentSize.width) + 6, 18)
      layoutChangeScope(right: right - (requestWords == nil ? 0 : 180))
      let counted = changeScope.isHidden ? changeDeletions.frame.maxX : changeScope.frame.maxX
      arrangeRequest(x: showsChanges ? counted + 6 : changeX, end: right - 4, y: rowY)
    }
    let awayBar: CGFloat = awayNotice.isHidden ? 0 : 36
    if awayBar > 0 { put(awayNotice, 0, 0, bounds.width, awayBar) }
    let requests = workerApprovals.height
    if noticeSpace > 0 {
      let y = !isHero ? base - noticeSpace : draftNotesY + checkoutHeight + feedbackHeight
      put(notice, composerX, y, w, noticeHeight)
    }
    let hasCard = !isHero && composerRequest.message != nil
    let cardHeight = hasCard ? min(composerRequest.height(for: w), max(38, base - noticeSpace - awayBar - 45)) : 0
    let question = hasCard && composerRequest.questionActive
    let cardGap: CGFloat = hasCard ? 12 : 0
    let activityHeight: CGFloat = !isHero && !hasCard
      && (working && !transcript.hasWorkingHeader) ? 24 : 0
    let groups = isHero ? [] : transcript.raceCards.values
      .filter(\.showsProgress)
      .sorted { ($0.group.createdAt ?? "", $0.group.swarmId) < ($1.group.createdAt ?? "", $1.group.swarmId) }
    taskProgressLine.show(composerTaskList, queue: isHero ? nil : queueList, groups: groups,
      workflow: isHero ? [] : workflowProgress, commander: isHero ? [] : (planList?.plans.filter(\.going) ?? []))
    let progressHeight = taskProgressLine.height(for: w)
    let cardStart = base - noticeSpace - cardHeight - cardGap - activityHeight - progressHeight
    taskProgressLine.isHidden = progressHeight == 0
    if progressHeight > 0 {
      put(taskProgressLine, composerX, base - noticeSpace - progressHeight, w, progressHeight)
    }
    runStatus.isHidden = activityHeight == 0
    if activityHeight > 0 {
      updateRunStatus()
      put(runStatus, composerX, base - noticeSpace - progressHeight - 24, w, 16)
    }
    put(transcript, 0, awayBar, bounds.width,
      max(0, cardStart - Measures.composerTranscriptGap - awayBar - requests))
    if requests > 0 {
      put(workerApprovals, composerX, cardStart - requests - 5, w, requests)
    }
    if hasCard {
      put(composerRequest, composerX, cardStart, w, cardHeight)
    }
    if !hasCard { Motion.vanish(composerRequest) }
    composerRequest.isHidden = !hasCard
    if finding {
      let size = Surface.findSize(in: bounds.width)
      put(findBar, bounds.width - size.width - Measures.findInset, awayBar + Measures.findInset + (program == nil ? 0 : ChatProgramView.bar), size.width, size.height)
      if subviews.last !== findBar { addSubview(findBar, positioned: .above, relativeTo: nil) }
    }
    put(composer, composerX, base, w, h)
    composer.isHidden = left
    placeComposerLine()
    if editingQueueHeight > 0 {
      composer.put(queueList, 0, 0, w, editingQueueHeight)
    } else if queueList.superview === composer {
      queueList.removeFromSuperview()
    }
    composer.put(freshSessionNote, Measures.composerTextInset, 7 + editingQueueHeight, w - Measures.composerTextInset - 42, 18)
    freshSessionNote.toolTip = freshSessionNote.stringValue
    composer.put(freshSessionButton, w - 34, 4 + editingQueueHeight, 24, 23)
    if !canInlineFile { composer.put(files, 12, 6 + sessionHeight, w - 24, Measures.composerPicture + 6) }
    draftRaceSummary.isHidden = raceHeight == 0
    clearDraftRace.isHidden = raceHeight == 0
    if let agents = draft.newChat?.raceAgents {
      let names = agents.map { racer in
        catalog.first { $0.instanceId == racer.instanceId }?.models.first { $0.slug == racer.model }?.name ?? racer.model
      }
      draftRaceSummary.stringValue = "Race: " + names.joined(separator: ", ")
      let summaryWidth = min(w - 108, draftRaceSummary.intrinsicContentSize.width)
      composer.put(draftRaceSummary, 12, sessionHeight + attachmentHeight + 6, summaryWidth, 19)
      composer.put(clearDraftRace, 18 + summaryWidth, sessionHeight + attachmentHeight + 3, 74, 24)
      clearDraftRace.isEnabled = !draft.sending && !draft.pendingLaunch
    }
    let textY = raceHeight + sessionHeight
      + (attachmentHeight == 0 ? Measures.composerTextTop : Measures.composerAttachmentTextTop)
    let textInset = Measures.composerTextInset + signSpace
    let hintY = textY + (isHero ? 2 : Measures.promptTopLead)
    composer.put(hint, textInset, hintY, w - textInset - Measures.composerTextInset, s.size + 6)
    if s.terminal {
      let baseline = hintY + hint.firstBaselineOffsetFromTop
      composer.put(promptSign, Measures.composerTextInset, baseline - promptSign.firstBaselineOffsetFromTop,
        signSpace, ceil(promptSign.fittingSize.height))
      promptSign.isHidden = composerRequest.questionActive && !composerRequest.showsAnswerField
    }
    let editorY = textY + (isHero ? 0 : Measures.promptTopLead)
    composer.put(scroll, editorInset, editorY, w - editorInset - Measures.composerEditorInset, h - editorY - Measures.composerEditorBottom)
    if typed {
      let clip = scroll.contentView
      clip.scroll(to: clip.constrainBoundsRect(clip.bounds).origin)
      editor.scrollRangeToVisible(editor.selectedRange())
    }
    if canInlineFile {
      composer.put(files, textWidth + 22, textY - Measures.composerContextGap, 182, 24)
      composer.addSubview(files, positioned: .above, relativeTo: scroll)
    }
    let y = h - Measures.composerActionBaseline
    let actionHeight = Measures.composerActionHeight
    let activeSend = working && !send.isHidden && !sendOptions.isHidden
    let extra: CGFloat = activeSend ? Measures.composerAlternateSendSlot : 0
    composer.put(attach, Measures.composerActionInset, y, actionHeight, actionHeight)
    let answerWidth = max(77, ceil(composerRequest.next.intrinsicContentSize.width) + 20)
    let answers = (next: !composerRequest.next.isHidden, back: !composerRequest.previous.isHidden)
    let questionSlot = 8 + (answers.next ? answerWidth + 5 : 0) + (answers.back ? 35 : 0)
    let right = w - (question ? questionSlot : canResume
        ? Measures.composerResumeWidth + Measures.composerActionInset + Measures.composerToolGap
      : activeSend ? Measures.composerSendWorkingSlot
      : working && !send.isHidden ? 78 : Measures.composerSendRestingSlot)
    var overflowRight = right
    #if !FOX_STORE
      let permissionSlot = isHero || existingCheckout == nil && !awaitsCheckout ? 0 : actionHeight + 6
      microphone.isHidden = !speech.active && right - Measures.composerMicrophoneWidth - Measures.composerToolGap
        - Measures.composerOverflowWidth - 6 - permissionSlot - Measures.composerModelLeadingClearance < actionHeight
      composer.put(microphone, right - Measures.composerMicrophoneWidth, y, Measures.composerMicrophoneWidth, actionHeight)
      composer.put(voiceStatus, 43, y + 5, 119, 19)
      if !microphone.isHidden { overflowRight -= Measures.composerMicrophoneWidth + Measures.composerToolGap }
    #endif
    let trailing = overflowRight - Measures.composerOverflowWidth - 6
    composer.put(composerOverflow, trailing + 6, y, Measures.composerOverflowWidth, actionHeight)
    let contextWidth = max(0, min(120, trailing - 155))
    composer.put(contextLabel, 43, y + 5, contextWidth, 19)
    if !sendingStatus.isHidden || contextWidth < 65 { contextLabel.isHidden = true }
    let choice = catalog.isEmpty && rememberedModel == nil ? chooseAgent : modelControl
    var modelRight = trailing
    if !isHero {
      permission.font = s.font(-1)
      permission.contentTintColor = s.boxInk
      var symbol = NewChatChoices.permissionSymbols[draftPermissionIndex]
      #if !FOX_STORE
        if superAgentFlow?.state.on == true { symbol = NewChatChoices.superAgentSymbol }
      #endif
      permission.image = symbol == "lock" ? ChromeGlyph.shared(.lock, size: Measures.standardSymbol, trailing: 3)
        : ChromeGlyph.spaced(s.symbol(symbol, size: Measures.compactSymbol), trailing: 4)
      permission.imagePosition = .imageLeading
      let preferred = ceil(permission.intrinsicContentSize.width) + 18
      let canShowTitle = trailing - preferred - Measures.composerModelLeadingClearance >= 120
      permission.imagePosition = canShowTitle ? .imageLeading : .imageOnly
      permission.isHidden = existingCheckout == nil
      if !permission.isHidden || awaitsCheckout {
        let slot = canShowTitle ? preferred : actionHeight
        composer.put(permission, modelRight - slot, y, slot, actionHeight)
        modelRight -= slot + 6
      }
    }
    let visibleThinking = s.terminal && currentModel?.canChooseThinking(online: online, prompt: draft.text) == true
      && modelRight - Measures.composerModelLeadingClearance > 54
    terminalThinking.isHidden = !visibleThinking
    terminalThinking.isEnabled = modelControl.isEnabled
    if visibleThinking {
      composer.put(terminalThinking, modelRight - actionHeight, y, actionHeight, actionHeight)
      modelRight -= actionHeight + 4
    }
    let modelSpace = max(0, modelRight - Measures.composerModelLeadingClearance)
    if choice === modelControl { updateModelButton(available: modelSpace) }
    let choiceWidth = max(0, min(modelSpace, choice.intrinsicContentSize.width + Measures.composerModelPadding))
    composer.put(chooseAgent, modelRight - choiceWidth, y, choiceWidth, actionHeight)
    composer.put(modelControl, modelRight - choiceWidth - (draft.newChat == nil ? 0 : 4), y, choiceWidth, actionHeight)
    let statusWidth = max(0, choice.frame.minX - 47)
    sendingStatus.lineBreakMode = .byTruncatingTail
    sendingStatus.toolTip = sendingStatus.stringValue
    sendingStatus.isHidden = sendingStatus.stringValue.isEmpty || statusWidth < 60
    composer.put(sendingStatus, 41, y + 5, statusWidth, 19)
    if modelPopover?.isShown == true { modelPopover?.needsLayout = true }
    composer.put(stop, w - (activeSend ? 72 + extra : working && !send.isHidden ? 74 : 39), y, 28, actionHeight)
    composer.put(send, w - Measures.sendSize - Measures.composerActionInset - (activeSend ? extra : 0),
      y - 2, Measures.sendSize, Measures.sendSize)
    if draft.newChat != nil {
      composer.put(draftSendArrow, send.frame.midX - 7, send.frame.midY - 7, 14, 14)
    }
    composer.put(draftSendSpinner, send.frame.midX - 8, send.frame.midY - 8, 16, 16)
    composer.put(sendOptions, w - 34, y, 25, actionHeight)
    composer.put(resumeButton, w - Measures.composerResumeWidth - Measures.composerActionInset, y,
      Measures.composerResumeWidth, actionHeight)
    if question {
      composer.put(composerRequest.answerField, textInset, hintY, w - textInset - Measures.composerTextInset, s.size + 6)
      composer.put(composerRequest.next, w - answerWidth - 8, y, answerWidth, 27)
      composer.put(composerRequest.previous, w - (answers.next ? answerWidth + 43 : 38), y, 30, 27)
    } else {
      composerRequest.answerField.isHidden = true
      composerRequest.next.isHidden = true
      composerRequest.previous.isHidden = true
    }
    if dropCover.superview != nil {
      put(dropCover, 0, 0, bounds.width, bounds.height)
      dropCover.arrange(around: composer.frame, below: isHero)
      if subviews.last !== dropCover { addSubview(dropCover, positioned: .above, relativeTo: nil) }
    }
    if !suggestions.isHidden {
      let height = CGFloat(suggestions.lineCount) * ComposerSuggestions.rowHeight + 10
      put(suggestions, composer.frame.minX + 10, max(0, base - height - 3), min(w - 20, 460), height)
      if subviews.last !== suggestions {
        addSubview(suggestions, positioned: .above, relativeTo: composer)
      }
    }
    if workspace?.moveNotice.superview != nil { workspace?.placeMoveNotice() }
    workspace?.placeFloatingUndo()
  }

  /// Where a short notice may end without covering the message box, its rows or a question.
  func noticeFloor(_ height: CGFloat) -> CGFloat {
    guard isHero else { return max(height, transcript.frame.maxY - transcript.jumpRoom - 8) }
    let used = subviews.filter { !$0.isHidden && $0 !== transcript && $0.frame.height > 0 }.map(\.frame.maxY).max() ?? 0
    return bounds.height - used >= height + 24 ? bounds.height - 16 : height + 8
  }

  /// How much taller than at rest the box is, so that the text fits.
  private func growth(from resting: CGFloat, textWidth: CGFloat, top: CGFloat) -> CGFloat {
    let room = min(Measures.composerGrowth, floor(bounds.height * Measures.composerShare) - resting)
    guard room > 0, !composerRequest.questionActive, let container = editor.textContainer,
      let manager = editor.layoutManager, !editor.string.isEmpty else { return 0 }
    if scroll.frame.width != textWidth { scroll.setFrameSize(NSSize(width: textWidth, height: scroll.frame.height)) }
    let rest = resting - top - Measures.composerEditorBottom
    manager.ensureLayout(forBoundingRect: NSRect(x: 0, y: 0, width: textWidth, height: rest + room + 40), in: container)
    let text = ceil(manager.usedRect(for: container).height) + editor.textContainerInset.height * 2
    return min(room, max(0, text - rest))
  }
}
