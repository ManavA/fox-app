import AppKit
import FoxKit

extension Workspace {
  /// A new chat that has a project, so the panes of the project can open beside it.
  var draftWithProject: (id: String, project: Project)? {
    guard contextChat == nil, let id = selected?.chatID ?? leaves.lazy.compactMap(\.chatID).first,
      let project = shell.projects.first(where: { $0.id == drafts[id]?.newChat?.projectID }), !isScratch(project)
    else { return nil }
    return (id, project)
  }

  func inspector(_ title: String, chatID: String? = nil) -> Inspector? {
    guard let chat = restoringInspector?.chatID ?? chatID ?? contextChat?.id ?? draftWithProject?.id,
      restoringInspector != nil || facts(for: chat).connected,
      let remote = server(for: chat) as? any ProjectReader
    else {
      if restoringInspector == nil { report("Connect and open a chat first.") }
      return nil
    }
    if let draft = drafts[chat]?.newChat, let remote = remote as? RemoteServer,
      let folder = draft.worktreePath ?? shell.projects.first(where: { $0.id == draft.projectID })?.path
    {
      remote.draftFolders.withLock { $0[chat] = folder }
    }
    guard usesWorkspaceTabs, let surface = title == "FoxDB" ? .ready : WorkspaceSplitSurface(rawValue: title) else {
      overlayInspector?.dismiss()
      inspectorRevision += 1
      let panel = Inspector(title, chat, remote, self)
      if let name = shell.chats.first(where: { $0.id == chat })?.title, !name.isEmpty {
        panel.titleLabel.stringValue = title + " for " + name
      }
      if title == "FoxDB" { panel.titleLabel.stringValue = title }
      if title == "Subagents" { panel.titleLabel.stringValue = NativeStrings.text("Helpers") }
      motion.begin()
      defer { motion.end() }
      overlayInspector = panel
      addSubview(panel, positioned: .below, relativeTo: shade)
      needsLayout = true
      return panel
    }
    let pane = Pane.dock(surface, chat)
    let panel = Inspector(surface.rawValue, chat, remote, self)
    if surface == .ready { panel.titleLabel.stringValue = surface.title }
    if surface == .helpers { panel.titleLabel.stringValue = NativeStrings.text(surface.title) }
    panel.dockPane = pane
    pendingInspector = panel
    if restoringInspector == nil {
      if let existing = tabs.containing(pane) {
        selectTab(existing)
        focus(pane)
        pendingInspector = nil
        return panes[pane]?.content as? Inspector
      }
      guard tabs.active != nil, canPresentWorkspaceSurface(surface) else {
        pendingInspector = nil
        return nil
      }
      showPanel(pane, beside: leaves.contains(.chat(chat)) ? .chat(chat) : selected)
      pendingInspector = nil
    }
    return panel
  }

  func mountedInspector(_ pane: Pane, surface: WorkspaceSplitSurface) -> Inspector? {
    if pendingInspector?.dockPane == pane {
      let panel = pendingInspector
      pendingInspector = nil
      return panel
    }
    restoringInspector = pane
    defer { restoringInspector = nil; pendingInspector = nil }
    openWorkspaceSurface(surface)
    return pendingInspector
  }
  func saveDiffLayout(_ layout: DiffLayoutPreference) {
    let root = owner?.root
    let rootWorkspace = root?.workspace ?? self
    guard (rootWorkspace.p.diffLayout ?? .stacked) != layout else { return }
    let settings = root?.preferences?.contentView as? Settings ?? Settings(rootWorkspace)
    settings.change { $0.diffLayout = layout }
  }

  func openDiff(run: String?, path: String) {
    if let run { inspectChanges(run: run, path: path) } else {
      inspectChanges()
      inspector?.selectedPath = path
    }
  }

  /// Opens the changes of the turn that made them, with the file at the top.
  func inspectChanges(run: String, path: String) {
    guard let panel = inspector("Changes") else { return }
    panel.showingChanges = true
    panel.wantedRun = run
    panel.selectedTurn = nil
    panel.turnRepository = nil
    panel.setScope(.turn)
    panel.selectedPath = path
  }

  func inspectChanges(repository: String? = nil) {
    guard let panel = inspector("Changes") else { return }
    panel.showingChanges = true
    let options = tabs.changesDiffOptions
    if let raw = options.scopes?[panel.chat] ?? options.defaultScope,
      let scope = ChangesScope(rawValue: raw) { panel.changesScope = scope }
    else { panel.changesScope = .branch }
    if let selection = options.selections?[panel.chat] {
      panel.selectedTurn = selection.turn
      panel.selectedCommit = selection.commit
      panel.selectedCommitTitle = selection.commitTitle
      panel.reviewRepository = selection.gitRepository
      panel.turnRepository = selection.turnRepository
    }
    if let repository {
      if !panel.changesScope.readsWorkingTree { panel.changesScope = .branch }
      panel.reviewRepository = repository
    }
    panel.reload()
  }
}

final class Inspector: Surface {
  weak var workspace: Workspace?
  let chat: String, remote: any ProjectReader
  private(set) var s: Style
  let titleLabel, status: NSTextField
  let close, refresh: ActionButton
  var dockPane: Pane?
  private var overlayMaximized = false
  var maximized: Bool {
    if let dockPane { return workspace?.zoomed == dockPane }
    return overlayMaximized
  }
  lazy var maximize = s.button("Maximize panel", "arrow.up.left.and.arrow.down.right") { [weak self] in
    self?.toggleMaximized()
  }
  func toggleMaximized() {
    guard let workspace else { return }
    if let dockPane { workspace.toggleZoom(dockPane) } else { overlayMaximized.toggle() }
    let name = maximized ? "Restore panel size" : "Maximize panel"
    maximize.toolTip = name
    maximize.setAccessibilityLabel(name)
    maximize.image = NSImage(systemSymbolName: maximized
      ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right", accessibilityDescription: nil)
    workspace.needsLayout = true
  }
  let list = OverlayScroll()
  lazy var detail = OverlayScroll.forText(wrap: s.wordWrap)
  let doc = Surface()
  let controls = NSStackView()
  lazy var inlineDiff = ChangesInlineDiff(s)
  private lazy var changesErrorScroll = OverlayScroll()
  lazy var bar = ChangesBar(s)
  let landingState = ChangesLanding()
  var branchLabel = ""
  private lazy var filesCaption = s.label("", -2, s.muted)
  var branchStats = (added: 0, removed: 0)
  lazy var branchCaption = s.label("", -2, s.muted)
  lazy var addedCaption = s.label("", -3, s.green)
  lazy var removedCaption = s.label("", -3, s.red)
  private var refPicker: NSPopover?
  lazy var scopeButton: ActionButton = s.button("Branch", "chevron.down") { [weak self] in self?.showScope() }
  var findBar: DiffFindBar?
  lazy var more: ActionButton = s.button("More diff options", "ellipsis") { [weak self] in self?.showDiffOptions() }
  var revision = 0
  var patchRevision = 0
  var cwd = ""
  var staged = Set<String>()
  var selectedPath: String? {
    didSet { if let selectedPath, showingChanges { inlineDiff.revealPath = selectedPath } }
  }
  var collapsedByScope = [String: Set<String>]()
  var collapseKey = ""
  #if !FOX_STORE
    var localIndex: LocalGitIndex?
    var unstagedPaths: Set<String>?
    var serverIndex: (server: RemoteServer, root: String, branch: String)?
    var hasIndex: Bool { localIndex != nil || serverIndex != nil }
  #endif
  var loadTask, previewTask: Task<Void, Never>?
  var busy = false
  var memorySearch: Task<Void, Never>?
  var moreMemory: (() -> Void)?
  var subagentRoster: [Chat]?
  var runningHelperCount = 0
  var subagentGroups = [WorkGroups.Group]()
  var subagentTask, subagentClock: Task<Void, Never>?
  var reloadAction: (() -> Void)?
  var previewLanguage = "diff"
  var showingChanges = false
  var waiting = false
  var changesScope = ChangesScope.uncommitted
  var proactiveTurnPatch: String?
  var baseRef: String?
  var selectedCommit: String?
  var selectedCommitTitle: String?
  var selectedTurn: Int?
  /// The turn to show once the server has named it.
  var wantedRun: String?
  var turnRepository: String?
  var reviewRepository: String?
  var reviewTurns = [ReviewCheckpoint]()
  var turnPatch: ReviewTurnPatch?
  var reviewSource: ReviewPatchSource?
  var reviewFiles = [String: ReviewFileStat]()
  var gitRepositories = [(path: String, cwd: String, name: String)]()
  var checkoutStatus: Checkout?
  var refTask: Task<Void, Never>?
  var scopeTask: Task<Void, Never>?
  private(set) var scopeLists: (turns: NSMenu?, commits: NSMenu?)
  var contextTasks = [String: Task<Void, Never>]()
  lazy var diffNotice = s.label("", -2, s.muted)
  lazy var diffHeader = Surface()
  lazy var headerRule = Surface()
  var forceLoadScope: Task<Void, Never>?
  var patchText = ""
  private var syncingDiff = false
  var sideBySide = false
  var collapseLargeDiffs = true

  func applyDiffPreferences(_ preferences: Preferences) {
    let newSplit = preferences.diffLayout == .split
    if sideBySide != newSplit { setSideBySide(newSplit, save: false) }
    let collapse = preferences.diffFilesCollapsed != false
    if collapseLargeDiffs != collapse {
      collapseLargeDiffs = collapse
      inlineDiff.setCollapsed(collapse && isLargeInlineDiff)
    }
  }

  private var isLargeInlineDiff: Bool {
    inlineDiff.files.count > 10 || inlineDiff.files.reduce(0) { $0 + $1.added + $1.removed } > 400
  }

  func applyInitialDiffExpansion() {
    inlineDiff.setCollapsed(collapseLargeDiffs && isLargeInlineDiff)
  }
  lazy var oldDetail = OverlayScroll.forText(wrap: s.wordWrap)
  var pinnedKind: PinnedChatPane?
  var classicPane: PaneView?
  /// The pane around this panel shows the title and the buttons. Changes has its own bar.
  var sharesHeader: Bool {
    if case .dock(let surface, _) = dockPane { surface != .changes } else { false }
  }
  /// Prose instead of code or a patch in the lower part.
  var prose = false
  /// Stands in for the list and the text.
  var problem: (any Fitted)? {
    didSet {
      oldValue?.removeFromSuperview()
      if let problem { addSubview(problem) }
      needsLayout = true
    }
  }
  var customContent: NSView? {
    didSet {
      oldValue?.removeFromSuperview()
      if let customContent { addSubview(customContent) }
      status.isHidden = customContent != nil
      needsLayout = true
    }
  }
  var files: ProjectFilesView?
  var workspaceBody: NSView? {
    didSet {
      oldValue?.removeFromSuperview()
      if let workspaceBody { addSubview(workspaceBody) }
      needsLayout = true
    }
  }
  init(_ title: String, _ chat: String, _ server: any ProjectReader, _ workspace: Workspace) {
    self.chat = chat
    remote = server
    self.workspace = workspace
    sideBySide = workspace.p.diffLayout == .split
    collapseLargeDiffs = workspace.p.diffFilesCollapsed != false
    baseRef = workspace.tabs.comparisonRefs[chat]
    let s = workspace.s
    self.s = s
    titleLabel = s.label(title, -2, nil, .medium)
    status = s.label("Loading…", -2, s.muted)
    close = s.button("Close", "xmark") {}
    refresh = s.button("Refresh", "arrow.clockwise") {}
    super.init(frame: .zero)
    if title == "Changes" { connectChanges(); connectLanding() }
    close.run = { [weak self] in self?.dismiss() }
    refresh.run = { [weak self] in self?.reload() }
    paintPanel()
    list.documentView = doc
    list.drawsBackground = false
    list.hasVerticalScroller = true
    controls.spacing = 6
    list.contentView.postsBoundsChangedNotifications = true
    NotificationCenter.default.addObserver(self, selector: #selector(listScrolled),
      name: NSView.boundsDidChangeNotification, object: list.contentView)
    let text = detail.documentView as? NSTextView
    text?.isEditable = false
    text?.backgroundColor = s.canvas
    text?.textContainerInset = NSSize(width: 8, height: 8)
    if let old = oldDetail.documentView as? NSTextView {
      old.isEditable = false
      old.backgroundColor = s.canvas
      old.textContainerInset = NSSize(width: 8, height: 8)
      old.setAccessibilityLabel("Before")
    }
    oldDetail.contentView.postsBoundsChangedNotifications = true
    detail.contentView.postsBoundsChangedNotifications = true
    for view in [oldDetail, detail] {
      NotificationCenter.default.addObserver(self, selector: #selector(syncDiffScroll),
        name: NSView.boundsDidChangeNotification, object: view.contentView)
    }
  }
  required init?(coder: NSCoder) { fatalError() }
  private func paintPanel() {
    if sharesHeader { paint(s.canvas) } else { paint(s.panel, 0, s.softLine) }
  }
  func apply(_ style: Style) {
    let wrapChanged = s.wordWrap != style.wordWrap
    s = style
    if wrapChanged {
      for scroll in [detail, oldDetail] { scroll.setWordWrap(style.wordWrap) }
    }
    paintPanel()
    titleLabel.textColor = s.text
    titleLabel.font = s.font(-2, .medium)
    inlineDiff.style = s
    inlineDiff.paint(s.canvas)
    bar.apply(s)
    status.textColor = s.muted
    status.font = s.font(-2)
    files?.apply(style)
    (customContent as? LinkedItemsPanel)?.apply(style)
    if let old = customContent as? PullRequestView, let dockPane, let url = workspace?.tabs.outputItems[dockPane],
      let next = workspace?.pullRequestView(url, chat: chat)
    {
      next.adopt(old)
      customContent = next
      next.appeared()
    }
    if let prefs = workspace?.p { classicPane?.configure(style, prefs) }
    for button in [close, refresh] { button.contentTintColor = s.text }
    refreshInlineDiffStyle()
    if let view = detail.documentView as? NSTextView {
      view.backgroundColor = s.canvas
      show(patchText)
    }
    for row in doc.subviews {
      (row as? SubagentRow)?.apply(style)
      let selected = row.subviews.first?.identifier?.rawValue == selectedPath && selectedPath != nil
      row.paint(selected ? s.raised : .clear, s.corner(6))
      for case let button as ActionButton in row.subviews {
        button.font = s.font(-2, .medium)
        button.contentTintColor = s.text
      }
    }
  }
  func dismiss() {
    landingState.moved?.cancel()
    landingState.fade?.cancel()
    patchRevision += 1
    revision += 1
    inlineTasks.values.forEach { $0.cancel() }
    inlineTasks.removeAll()
    previewTask?.cancel()
    forceLoadScope?.cancel()
    scopeTask?.cancel()
    refTask?.cancel()
    contextTasks.values.forEach { $0.cancel() }
    loadTask?.cancel()
    subagentTask?.cancel()
    subagentClock?.cancel()
    if let dockPane, workspace?.leaves.contains(dockPane) == true {
      workspace?.closePane(dockPane)
    } else {
      if let workspace, workspace.overlayInspector === self {
        workspace.motion.begin()
        defer { workspace.motion.end() }
        workspace.overlayInspector = nil
        Motion.depart(self, by: CGPoint(x: frame.width, y: 0))
        workspace.needsLayout = true
      } else {
        removeFromSuperview()
      }
    }
  }
  @objc private func listScrolled() { loadMoreMemory() }
  @objc private func syncDiffScroll(_ notification: Notification) {
    guard showsSplitPatch, !syncingDiff, let source = notification.object as? NSClipView else { return }
    let target = source === oldDetail.contentView ? detail : oldDetail
    let y = source.bounds.minY
    guard target.contentView.bounds.minY != y else { return }
    syncingDiff = true
    defer { syncingDiff = false }
    target.contentView.scroll(to: NSPoint(x: target.contentView.bounds.minX, y: y))
    target.reflectScrolledClipView(target.contentView)
  }

  private var showsSplitPatch = false

  func show(_ value: String) {
    patchText = String(value.prefix(250_000))
    let text = detail.documentView as? NSTextView
    let numbered = showingChanges && s.isPatch(patchText) ? s.transcriptPatch(patchText, limit: 20_000) : nil
    showsSplitPatch = sideBySide && (numbered?.length ?? 0) > 0
    needsLayout = true
    if showsSplitPatch {
      let columns = SplitDiff.columns(patchText)
      let old = oldDetail.documentView as? NSTextView
      old?.backgroundColor = s.canvas
      old?.textStorage?.setAttributedString(s.transcriptPatch(columns.old, limit: 20_000, numberedSide: .before))
      old?.scrollToBeginningOfDocument(nil)
      text?.setAccessibilityLabel("After")
      text?.textStorage?.setAttributedString(s.transcriptPatch(columns.new, limit: 20_000, numberedSide: .after))
    } else {
      (oldDetail.documentView as? NSTextView)?.string = ""
      text?.setAccessibilityLabel(prose ? titleLabel.stringValue : "Diff")
      text?.textStorage?.setAttributedString(prose ? s.prose(patchText) : numbered.flatMap { $0.length > 0 ? $0 : nil }
        ?? s.highlight(patchText, language: previewLanguage))
    }
    text?.scrollToBeginningOfDocument(nil)
    for scroll in [oldDetail, detail] {
      scroll.contentView.scroll(to: .zero)
      scroll.reflectScrolledClipView(scroll.contentView)
    }
  }
  func setSideBySide(_ split: Bool, save: Bool = true) {
    let layout: DiffLayoutPreference = split ? .split : .stacked
    sideBySide = split
    refreshInlineDiffStyle()
    workspace?.needsLayout = true
    show(patchText)
    needsLayout = true
    if save { workspace?.saveDiffLayout(layout) }
  }

  func reset() {
    problem = nil
    patchRevision += 1
    revision += 1
    moreMemory = nil
    doc.subviews = []
    inlineTasks.values.forEach { $0.cancel() }
    inlineTasks.removeAll()
    inlineDiff.files.removeAll()
    inlineDiff.patches.removeAll()
    inlineDiff.patchErrors.removeAll()
    contextTasks.values.forEach { $0.cancel() }
    contextTasks.removeAll()
    inlineDiff.context.removeAll()
    inlineDiff.contextLoading.removeAll()
    inlineDiff.contextErrors.removeAll()
    inlineDiff.contextOpened.removeAll()
    inlineDiff.rawPatch = ""
    reviewSource = nil
    reviewFiles.removeAll()
    turnPatch = nil
    diffNotice.stringValue = ""
    for child in controls.arrangedSubviews { child.removeFromSuperview() }
    show("")
    status.stringValue = "Loading…"
    needsLayout = true
  }
  func run(_ block: @escaping () async throws -> Void) {
    guard !busy else { return }
    busy = true
    refresh.isEnabled = false
    loadTask = Task {
      defer {
        busy = false
        refresh.isEnabled = true
      }
      do { try await block() } catch {
        if showingChanges { showChangesFailure(error) }
        else {
          waiting = error as? FoxClientError == .disconnected
          status.stringValue = NativeStrings.text(error.localizedDescription)
          status.toolTip = status.stringValue
        }
      }
    }
  }
  func refreshCheckMarks() {
    files?.refreshDiagnostics()
    guard showingChanges, changesScope != .commit, changesScope != .staged, !cwd.isEmpty else {
      inlineDiff.diagnostics = [:]
      return
    }
    let rows = workspace?.drafts[chat]?.visible?.transcript.items ?? []
    var run: String?
    if changesScope == .turn {
      run = wantedRun ?? (selectedTurn == nil ? reviewTurns.first?.runId
        : reviewTurns.first(where: { $0.appRunOrdinal == selectedTurn })?.runId)
      guard run != nil else { inlineDiff.diagnostics = [:]; return }
    }
    func marks(in root: String) -> [String: [Int: CapturedDiagnostic.Severity]] {
      let directory = root.hasPrefix("/") ? root : (cwd as NSString).appendingPathComponent(root)
      return CapturedDiagnostic.inChecks(rows, root: directory, run: run)
    }
    let repositories = (changesScope == .turn || changesScope == .chat) ? turnPatch?.repositories ?? [] : []
    if let selected = repositories.first(where: { $0.repositoryPath == turnRepository }) {
      inlineDiff.diagnostics = marks(in: selected.repositoryPath)
    } else {
      var diagnostics = marks(in: cwd)
      if turnRepository != "" {
        for repository in repositories {
          for (path, lines) in marks(in: repository.repositoryPath) {
            diagnostics[repository.name + "/" + path] = lines
          }
        }
      }
      inlineDiff.diagnostics = diagnostics
    }
  }

  func reload() {
    refreshCheckMarks()
    guard !busy else { return }
    if pinnedKind == nil, subagentRoster == nil, !(showingChanges && proactiveTurnPatch != nil), waitsForConnection() { return }
    if let reloadAction {
      reloadAction()
      return
    }
    if showingChanges, remote is any ChangesReader || proactiveTurnPatch != nil,
      changesScope != .staged, changesScope != .unstaged {
      loadReviewScope()
      return
    }
    reset()
    run { [self] in
      let folder = showingChanges ? await changesDirectory() : await remote.directory(chat)
      guard let root = folder else { throw FoxClientError.disconnected }
      cwd = root
      refreshCheckMarks()
      let checkout = try await remote.checkout(root)
      #if !FOX_STORE
        await refreshIndex(checkout)
      #endif
      render(checkout)
    }
  }
  func render(_ value: Checkout, populateFiles: Bool = true) {
    defer {
      if workspace?.current?.id == chat, value.workingTree.filesOmitted != true {
        workspace?.countChanges(value.workingTree.files.count, for: chat)
      }
    }
    checkoutStatus = value
    branchLabel = value.isRepo ? value.refName ?? "HEAD" : ""
    branchStats = (value.workingTree.files.reduce(0) { $0 + $1.insertions },
      value.workingTree.files.reduce(0) { $0 + $1.deletions })

    if showingChanges, changesScope == .staged || changesScope == .unstaged {
      #if !FOX_STORE
        if localIndex == nil {
          status.stringValue = "This scope requires access to the local Git index."
          return
        }
      #else
        status.stringValue = "This scope requires access to the local Git index."
        return
      #endif
    }
    guard value.isRepo else {
      status.stringValue = "No repository in this folder"
      updateBar()
      return
    }
    #if FOX_STORE
      let files = value.workingTree.files
      staged.formIntersection(files.map(\.path))
    #else
      var files = value.workingTree.files.map {
        (path: $0.path, insertions: $0.insertions, deletions: $0.deletions)
      }
      if showingChanges, changesScope == .staged { files = files.filter { staged.contains($0.path) } }
      if showingChanges, changesScope == .unstaged, let unstagedPaths {
        files = files.filter { unstagedPaths.contains($0.path) }
      }
      let shown = Set(files.map(\.path))
      if hasIndex {
        let additional = showingChanges && changesScope == .unstaged ? unstagedPaths ?? [] : staged
        files += additional.subtracting(shown).sorted().map { ($0, 0, 0) }
      } else {
        staged.formIntersection(shown)
      }
    #endif
    status.stringValue =
      (value.refName ?? "Detached HEAD")
      + (value.workingTree.filesOmitted == true
        ? " (File list omitted by server)" : " (\(files.count) changed file\(files.count == 1 ? "" : "s"))")
    if showingChanges, populateFiles {
      inlineDiff.files = files.map { .init(path: $0.path, added: $0.insertions, removed: $0.deletions) }
      inlineDiff.patches = [:]
      inlineDiff.load = { [weak self] path in self?.loadInlinePatch(path) }
      applyInitialDiffExpansion()
      for file in inlineDiff.files.prefix(2) where !inlineDiff.collapsed.contains(file.path) {
        loadInlinePatch(file.path)
      }
    }
    updateBar()
    needsLayout = true
    if !showingChanges {
      if let previous = selectedPath, files.contains(where: { $0.path == previous }) {
        diff(previous)
      }
    }
  }
  static func openPR(_ raw: String) {
    if let url = webAddress(raw) { Outside.open(url) }
  }
  func toggleDiff(_ path: String) {
    if showingChanges {
      inlineDiff.toggle(path)
      return
    }
    if selectedPath != path {
      diff(path)
      return
    }
    revision += 1
    previewTask?.cancel()
    selectedPath = nil
    for row in doc.subviews { row.paint(.clear, s.corner(6)) }
    show("")
  }

  func diff(_ path: String) {
    patchRevision += 1
    selectedPath = path
    for row in doc.subviews {
      let selected = row.subviews.first?.identifier?.rawValue == path
      row.paint(selected ? s.raised : .clear, s.corner(6))
    }
    let token = patchRevision
    previewTask?.cancel()
    show("Loading " + path + "…")
    previewTask = Task {
      var words = "No preview for " + path
      do {
        let result = try await previewPatch(path)
        if !result.isEmpty { words = result }
      } catch { words = NativeStrings.text(error.localizedDescription) }
      if patchRevision == token { show(words) }
    }
  }
  var hidesWhitespace: Bool {
    workspace?.tabs.changesDiffOptions.hideWhitespace ?? (workspace?.p.diffIgnoreWhitespace != false)
  }
  func previewPatch(_ path: String) async throws -> String {
    if let server = remote as? RemoteServer {
      try await server.patch(cwd, path: path, ignoreWhitespace: hidesWhitespace)
    } else {
      try await remote.patch(cwd, path: path)
    }
  }
  private var holdsFocus: Bool {
    (window?.firstResponder as? NSView)?.isDescendant(of: self) == true || dockPane != nil && workspace?.selected == dockPane
  }

  func showFind() {
    let bar = findBar ?? DiffFindBar(inlineDiff, style: s) { [weak self] in self?.hideFind() }
    if findBar == nil { addSubview(bar) }
    findBar = bar
    needsLayout = true
    layoutSubtreeIfNeeded()
    window?.makeFirstResponder(bar.field)
    bar.field.selectText(nil)
  }

  func hideFind() {
    findBar?.removeFromSuperview()
    findBar = nil
    inlineDiff.find("")
    window?.makeFirstResponder(inlineDiff)
  }

  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    let keys = event.modifierFlags.intersection([.command, .shift, .option, .control])
    if showingChanges, keys == .command, event.charactersIgnoringModifiers == "f", holdsFocus { showFind(); return true }
    if showingChanges, event.keyCode == 36 || event.keyCode == 76, keys == [.command, .shift], !reviewComments.isEmpty,
      holdsFocus
    {
      sendComments()
      return true
    }
    if opensPointedFile(event) { return true }
    return super.performKeyEquivalent(with: event)
  }

  /// Command Shift O belongs to the file while the pointer or the keyboard is in this panel.
  func opensPointedFile(_ event: NSEvent) -> Bool {
    guard event.type == .keyDown, event.modifierFlags.intersection([.command, .shift, .option, .control]) == [.command, .shift],
      event.charactersIgnoringModifiers?.lowercased() == "o", showingChanges || files != nil, let window, window.attachedSheet == nil,
      holdsFocus || bounds.contains(convert(window.mouseLocationOutsideOfEventStream, from: nil))
    else { return false }
    return files?.openPointedFile() ?? openPointedFile()
  }

  func openPointedFile() -> Bool {
    guard showingChanges, let window, let workspace,
      let place = inlineDiff.place(at: window.mouseLocationOutsideOfEventStream) else { return false }
    openCurrent(place.path) { path, root in
      workspace.openInEditor(path, line: place.line, cwd: root, chat: self.chat)
    }
    return true
  }

  override func layout() {
    super.layout()
    let w = bounds.width
    let h = bounds.height
    let roster = subagentRoster != nil
    let inline = roster || doc.subviews.contains { $0 is InspectorDiffFile }
    if showingChanges {
      layoutChanges(width: w, height: h)
      return
    }
    for view in [inlineDiff, filesCaption, branchCaption, addedCaption, removedCaption, scopeButton, more, bar] { view.isHidden = true }
    for view in [list, detail, controls, status, refresh] { view.isHidden = false }
    for view in [titleLabel, close, maximize] { view.isHidden = sharesHeader }
    let start: CGFloat = sharesHeader ? 0 : 39
    if !sharesHeader {
      put(titleLabel, 16, 9, w - 133, 26)
      put(close, w - 40, 8, 28, 28)
      put(maximize, w - 73, 8, 28, 28)
      put(refresh, w - 106, 8, 28, 28)
    }
    if let content = customContent ?? files {
      put(content, 0, start, w, h - start)
      for view in [list, detail, controls, status] { view.isHidden = true }
      return
    }
    if let workspaceBody {
      put(workspaceBody, 8, max(0, start - 2), max(0, w - 16), max(0, h - start - 6))
      for view in [list, detail, controls, status, refresh] { view.isHidden = true }
      return
    }
    put(status, 16, start, w - 32, 22)
    put(controls, 12, start + 27, w - 24, 32)
    status.isHidden = roster && !doc.subviews.isEmpty
    let top: CGFloat = status.isHidden ? start + 5 : start + (controls.arrangedSubviews.isEmpty ? 27 : 65)
    if let problem {
      for view in [list, detail, oldDetail, status] { view.isHidden = true }
      let height = problem.height(for: w)
      put(problem, 0, max(top, floor((h - height) / 2)), w, height)
      return
    }
    let l = inline ? max(0, h - top - 8) : min(floor(h * 0.3), CGFloat(doc.subviews.count) * 30 + 12)
    put(list, 12, top, w - 24, l)
    let rowWidth = list.contentSize.width
    var y: CGFloat = 0
    for row in doc.subviews {
      let file = row as? InspectorDiffFile
      let height = file?.layoutPatch(width: rowWidth) ?? (roster ? AgentRow.height : 30)
      row.frame = NSRect(x: 0, y: y, width: rowWidth, height: height)
      y += height
      if let button = row as? ActionButton {
        button.alignment = .left
      } else if let button = file?.disclosure {
        row.put(button, 8, 2, rowWidth - 16, 26)
      } else if row.subviews.count >= 3 {
        row.put(row.subviews[0], 0, 2, 24, 26)
        let x: CGFloat = row.subviews[0].isHidden ? 9 : 26
        let stats = row.subviews[2]
        let width = ceil(stats.fittingSize.width) + 6
        row.put(row.subviews[1], x, 2, row.bounds.width - x - width - 16, 26)
        row.put(stats, row.bounds.width - width - 8, 7, width, 18)
      }
    }
    doc.frame.size = NSSize(width: rowWidth, height: y)
    detail.isHidden = inline
    if inline {
      oldDetail.isHidden = true
      return
    }
    let detailTop = top + l + 6
    layoutDiff(at: detailTop)
  }
  var inlineTasks = [String: Task<Void, Never>]()
  func loadInlinePatch(_ path: String) {
    guard inlineTasks[path] == nil, inlineTasks.count < 6 else { return }
    inlineDiff.patchErrors[path] = nil
    let token = revision
    inlineTasks[path] = Task { [weak self, remote, cwd] in
      guard let self else { return }
      defer {
        if revision == token {
          inlineTasks[path] = nil
          inlineDiff.needsLayout = true
        }
      }
      do {
        let patch: String
        if let server = remote as? any ChangesReader, let reviewSource, let file = reviewFiles[path] {
          patch = try await server.reviewFilePatch(cwd: cwd, source: reviewSource, file: file,
            ignoreWhitespace: hidesWhitespace)
        } else {
          #if !FOX_STORE
            if let localIndex, changesScope == .staged || changesScope == .unstaged {
              let staged = changesScope == .staged
              let result = try await Task.detached { try localIndex.patch(path, staged: staged) }.value
              patch = result.header + result.hunks.joined()
            } else {
              patch = try await previewPatch(path)
            }
          #else
            patch = try await previewPatch(path)
          #endif
        }
        guard revision == token, !Task.isCancelled else { return }
        inlineDiff.patches[path] = patch
      } catch {
        guard revision == token, !Task.isCancelled else { return }
        inlineDiff.patchErrors[path] = error.localizedDescription
      }
    }
  }

  private func layoutChanges(width: CGFloat, height: CGFloat) {
    for view in [list, detail, oldDetail, controls] { view.isHidden = true }
    for view in [inlineDiff, branchCaption, addedCaption, removedCaption, scopeButton, more] { view.isHidden = false }
    refresh.isHidden = true
    maximize.isHidden = true
    paint(s.canvas)
    titleLabel.font = s.font(-2, .medium)
    titleLabel.textColor = s.text
    status.textColor = s.muted
    branchCaption.textColor = s.muted
    branchCaption.font = s.font(-2)
    addedCaption.textColor = s.codeAdded
    removedCaption.textColor = s.codeRemoved
    addedCaption.font = s.font(-3, mono: true)
    removedCaption.font = s.font(-3, mono: true)
    for button in [close, more] { button.contentTintColor = s.muted }
    if filesCaption.superview == nil { addSubview(filesCaption) }
    let count = inlineDiff.files.count
    filesCaption.isHidden = count == 0
    filesCaption.stringValue = count == 0 ? "" : count.formatted()
    filesCaption.setAccessibilityLabel(count == 1 ? NativeStrings.text("1 file")
      : NativeStrings.text("%@ files").replacingOccurrences(of: "%@", with: count.formatted()))
    filesCaption.toolTip = filesCaption.accessibilityLabel()
    filesCaption.textColor = s.muted
    filesCaption.font = s.font(-2)
    branchCaption.stringValue = branchLabel
    branchCaption.toolTip = branchLabel
    branchCaption.lineBreakMode = .byTruncatingMiddle
    addedCaption.stringValue = branchStats.added == 0 ? "" : "+\(branchStats.added)"
    removedCaption.stringValue = branchStats.removed == 0 ? "" : "-\(branchStats.removed)"
    diffHeader.paint(s.panel)
    headerRule.paint(s.line)
    put(diffHeader, 0, 0, width, 36)
    put(headerRule, 0, 35.5, width, 0.5)
    scopeButton.title = ScreenMask.plain(scopeTitle)
    scopeButton.imagePosition = .imageTrailing
    scopeButton.font = s.font(-2)
    scopeButton.contentTintColor = s.text
    scopeButton.lineBreakMode = .byTruncatingMiddle
    scopeButton.paint(s.canvas.mixed(toward: s.text, amount: 0.045), s.corner(8))
    func words(_ label: NSTextField) -> CGFloat { label.stringValue.isEmpty ? 0 : ceil(label.intrinsicContentSize.width) + 6 }
    func middle(_ label: NSTextField) -> CGFloat { floor((36 - ceil(label.intrinsicContentSize.height)) / 2) }
    put(close, width - 34, 4, 28, 28)
    put(more, width - 62, 4, 28, 28)
    var right = width - 68
    let counts = words(addedCaption) + words(removedCaption)
    let title = words(titleLabel)
    var x: CGFloat = 12
    put(titleLabel, x, middle(titleLabel), title, ceil(titleLabel.intrinsicContentSize.height))
    x += title
    put(filesCaption, x, middle(filesCaption), words(filesCaption), ceil(filesCaption.intrinsicContentSize.height))
    x += words(filesCaption) + 2
    let scopeWants = max(64, ceil(scopeButton.intrinsicContentSize.width) + 14)
    let showsCounts = right - x - counts > 100
    for label in [addedCaption, removedCaption] { label.isHidden = !showsCounts }
    if showsCounts {
      put(removedCaption, right - words(removedCaption), middle(removedCaption), words(removedCaption), ceil(removedCaption.intrinsicContentSize.height))
      put(addedCaption, right - counts, middle(addedCaption), words(addedCaption), ceil(addedCaption.intrinsicContentSize.height))
      right -= counts + 6
    }
    let branchRoom = min(words(branchCaption), right - x - scopeWants - 6)
    branchCaption.isHidden = branchRoom < 48
    if !branchCaption.isHidden {
      put(branchCaption, x, middle(branchCaption), branchRoom, ceil(branchCaption.intrinsicContentSize.height))
      x += branchRoom + 6
    }
    put(scopeButton, x, 6, max(0, min(scopeWants, right - x)), 24)
    var y: CGFloat = 36
    diffNotice.isHidden = diffNotice.stringValue.isEmpty
    if !diffNotice.isHidden {
      put(diffNotice, 12, y, width - 24, 26)
      y += 26
    }
    status.isHidden = !inlineDiff.files.isEmpty || !inlineDiff.rawPatch.isEmpty
    if !status.isHidden {
      status.alignment = .center
      put(status, 12, y + max(0, (height - y - 22) / 2), width - 24, 22)
    }
    if let problem {
      status.isHidden = true
      inlineDiff.isHidden = true
      bar.isHidden = true
      let room = max(0, height - y)
      let tall = problem.height(for: width)
      let visible = min(tall, room)
      changesErrorScroll.hasVerticalScroller = tall > room
      if changesErrorScroll.documentView !== problem { changesErrorScroll.documentView = problem }
      put(changesErrorScroll, 0, y + (room - visible) / 2, width, visible)
      problem.frame = NSRect(x: 0, y: 0, width: width, height: tall)
      return
    }
    changesErrorScroll.removeFromSuperview()
    changesErrorScroll.documentView = nil
    var options = workspace?.tabs.changesDiffOptions ?? .init()
    options.hideWhitespace = hidesWhitespace
    inlineDiff.options = options
    inlineDiff.split = sideBySide
    bar.isHidden = !landingState.visible
    let barHeight = bar.isHidden ? 0 : min(bar.height(width, room: height * 0.4), max(0, height - y))
    put(inlineDiff, 0, y, width, max(0, height - y - barHeight))
    if !status.isHidden, let over = subviews.firstIndex(of: inlineDiff), let own = subviews.firstIndex(of: status), own < over {
      addSubview(status, positioned: .above, relativeTo: inlineDiff)
    }
    if !bar.isHidden { put(bar, 0, height - barHeight, width, barHeight) }
    if let findBar {
      let size = Surface.findSize(in: width)
      put(findBar, width - size.width - Measures.findInset, y + Measures.findInset, size.width, size.height)
      if subviews.last !== findBar { addSubview(findBar, positioned: .above, relativeTo: nil) }
    }
  }

  var scopeTitle: String {
    switch changesScope {
    case .branch: (reviewSource?.baseRef ?? baseRef).map {
      NativeStrings.text("Branch vs %@").replacingOccurrences(of: "%@", with: $0)
    } ?? NativeStrings.text("Branch")
    case .chat: NativeStrings.text("Whole chat")
    case .turn: selectedTurn.map { NativeStrings.text("Turn %@").replacingOccurrences(of: "%@", with: "\($0)") }
      ?? NativeStrings.text("Latest turn")
    case .commit: selectedCommitTitle ?? NativeStrings.text("Commit")
    default: NativeStrings.text(changesScope.rawValue)
    }
  }

  func pickBaseRef() {
    guard let remote = remote as? RemoteServer, workspace?.facts(for: chat).connected == true else { return }
    let directory = cwd, repository = reviewRepository
    let picker = ChangesRefPicker(s, selected: baseRef) { [weak self] ref in
      guard let self else { return }
      refPicker?.close()
      guard cwd == directory, reviewRepository == repository else { return }
      baseRef = ref
      workspace?.tabs.comparisonRefs[chat] = ref
      workspace?.changed?()
      setScope(.branch)
    }
    let controller = NSViewController()
    controller.view = picker
    let popover = NSPopover()
    popover.animates = Motion.enabled
    popover.behavior = .transient
    popover.appearance = appearance
    popover.contentSize = NSSize(width: 284, height: 290)
    popover.contentViewController = controller
    refPicker = popover
    popover.show(relativeTo: scopeButton.bounds, of: scopeButton, preferredEdge: .maxY)
    picker.window?.makeFirstResponder(picker.search)
    let current = branchLabel
    picker.onSearch = { [weak self, weak picker] query in
      guard let self else { return }
      refTask?.cancel()
      refTask = Task {
        do {
          async let local = remote.reviewRefs(cwd: directory, refKind: "local", query: query)
          async let remoteRefs = remote.reviewRefs(cwd: directory, refKind: "remote", query: query)
          let options = try await ChangesRefPicker.choices(local: local, remote: remoteRefs, current: current)
          guard !Task.isCancelled else { return }
          picker?.refs = options
        } catch {
          guard !Task.isCancelled else { return }
          picker?.showError(error.localizedDescription)
        }
      }
    }
    picker.onSearch?("")
  }

  private func showScope() {
    guard let workspace else { return }
    let menu = NSMenu()
    addRepositories(to: menu)
    for scope in [ChangesScope.branch, .uncommitted, .turn] {
      menu.chatAction(scope.rawValue) { [weak self] in
        self?.selectedTurn = nil
        self?.setScope(scope)
      }
      menu.items.last?.state = scope == changesScope && selectedTurn == nil ? .on : .off
    }
    if remote is RemoteServer, !cwd.isEmpty, checkoutStatus?.isRepo == true {
      menu.chatAction(NativeStrings.text("Compare with…")) { [weak self] in self?.pickBaseRef() }
    }
    let turns = NSMenu()
    let commits = NSMenu()
    scopeLists = (turns, commits)
    for (title, submenu) in [("Turn", turns), ("Commits", commits)] {
      let item = NSMenuItem(title: NativeStrings.text(title), action: nil, keyEquivalent: "")
      item.submenu = submenu
      menu.addItem(item)
    }
    if changesScope == .commit, let sha = selectedCommit, let page = commitPage(sha) {
      menu.chatAction("Open commit in browser") { Outside.open(page) }
      menu.items.last?.detailWords = String(sha.prefix(7))
    }
    guard let remote = remote as? any ChangesReader, !cwd.isEmpty else {
      turns.chatAction("No completed turns yet.", enabled: false) {}
      commits.chatAction("This connection cannot read local diffs.", enabled: false) {}
      workspace.showWorkspaceMenu(menu, at: scopeButton, trailing: false, width: 188)
      return
    }
    turns.chatAction("Loading checkpoint diff...", enabled: false) {}
    commits.chatAction("Loading commits...", enabled: false) {}
    let tab = workspace.tabs.active
    scopeTask?.cancel()
    scopeTask = Task { [weak self, cwd, baseRef, chat] in
      async let history = remote.reviewCommits(cwd: cwd, base: baseRef)
      do {
        let checkpoints = try await remote.reviewCheckpoints(chat: chat)
        guard !Task.isCancelled else { return }
        turns.removeAllItems()
        for checkpoint in checkpoints {
          guard let ordinal = checkpoint.appRunOrdinal else { continue }
          turns.chatAction(NativeStrings.text("Turn %@").replacingOccurrences(of: "%@", with: "\(ordinal)")) { [weak self] in
            self?.selectedTurn = ordinal
            self?.setScope(.turn)
          }
          turns.items.last?.detailWords = checkpoint.capturedAt.map(Self.moment)
          turns.items.last?.state = self?.changesScope == .turn && self?.selectedTurn == ordinal ? .on : .off
        }
        if turns.items.isEmpty { turns.chatAction("No completed turns yet.", enabled: false) {} }
      } catch {
        guard !Task.isCancelled else { return }
        turns.removeAllItems()
        turns.chatAction(error.localizedDescription, enabled: false) {}
      }
      do {
        let list = try await history
        guard !Task.isCancelled else { return }
        commits.removeAllItems()
        for commit in list.commits {
          let subject = commit.subject.count > 64 ? String(commit.subject.prefix(62)) + "…" : commit.subject
          commits.chatAction(subject) { [weak self] in
            self?.selectedCommit = commit.sha
            self?.selectedCommitTitle = commit.subject
            self?.setScope(.commit)
          }
          commits.items.last?.detailWords = [commit.committedAt.map(Self.age), String(commit.sha.prefix(7))]
            .compactMap { $0 }.joined(separator: " · ")
          commits.items.last?.toolTip = ScreenMask.plain(commit.subject)
        }
        if list.truncated == true {
          commits.addItem(.separator())
          commits.chatAction(said("Showing the latest %1$@ commits", String(list.commits.count)), enabled: false) {}
        }
        if list.commits.isEmpty { commits.chatAction("No commits on this branch.", enabled: false) {} }
      } catch {
        guard !Task.isCancelled else { return }
        commits.removeAllItems()
        commits.chatAction(error.localizedDescription, enabled: false) {}
      }
      guard let self, let workspace = self.workspace, workspace.tabs.active == tab,
        scopeButton.window === workspace.window, self.cwd == cwd, self.baseRef == baseRef, !Task.isCancelled else { return }
      workspace.showWorkspaceMenu(menu, at: scopeButton, trailing: false, width: 188)
    }
  }

  private static func moment(_ text: String) -> String {
    guard let date = PageText.date(text) else { return "" }
    let format: Date.FormatStyle = Calendar.current.isDateInToday(date) ? .dateTime.hour().minute()
      : .dateTime.month(.abbreviated).day().hour().minute()
    return date.formatted(format.locale(NativeStrings.locale))
  }
  private static func age(_ text: String) -> String { PageText.date(text).map(NativeStrings.menuAge) ?? "" }

  /// The page of a commit on the host of this project.
  func commitPage(_ sha: String) -> URL? {
    guard let workspace else { return nil }
    let projects = workspace.forgeProjects(for: chat)
    let key: String?
    if let reviewRepository {
      key = projects.first { $0.repositoryRootPath == reviewRepository || $0.path == reviewRepository }?.repositoryKey
        ?? checkoutStatus?.pr.flatMap { PullRequestKey(address: $0.url) }.map { $0.host + "/" + $0.repository }
    } else {
      let project = workspace.shell.chats.first { $0.id == chat }?.projectID
      key = projects.first { $0.id == project }?.repositoryKey
    }
    guard let key else { return nil }
    let parts = key.split(separator: "/", maxSplits: 1).map(String.init)
    guard parts.count == 2, parts[1].contains("/") else { return nil }
    let middle: String
    switch parts[0] {
    case "github.com": middle = "commit"
    case "bitbucket.org": middle = "commits"
    case _ where parts[0].contains("gitlab"): middle = "-/commit"
    default: return nil
    }
    return webAddress("https://\(key)/\(middle)/\(sha)")
  }

  /// The menu bar opens what the arrow of the bottom bar holds.
  func showChangesCommands() {
    guard showingChanges else { return }
    showLandingChoices(bar.isHidden ? more : bar)
  }

  private func showDiffOptions() { workspace?.showWorkspaceMenu(diffOptions(), at: more, trailing: true, width: 214) }

  func diffOptions() -> NSMenu {
    let menu = NSMenu()
    guard let workspace else { return menu }
    menu.chatAction(NativeStrings.text("Find in changes")) { [weak self] in self?.showFind() }
    menu.chatAction(NativeStrings.text("Side by side")) { [weak self] in if let self { setSideBySide(!sideBySide) } }
    menu.items.last?.state = sideBySide ? .on : .off
    menu.chatAction(NativeStrings.text(maximized ? "Restore panel size" : "Maximize panel")) { [weak self] in self?.toggleMaximized() }
    menu.addItem(.separator())
    func option(_ title: String, _ key: WritableKeyPath<ChangesDiffOptions, Bool>) {
      menu.chatAction(title) { [weak self, weak workspace] in
        workspace?.tabs.changesDiffOptions[keyPath: key].toggle()
        workspace?.changed?()
        self?.needsLayout = true
      }
      menu.items.last?.state = workspace.tabs.changesDiffOptions[keyPath: key] ? .on : .off
    }
    menu.chatAction("Wrap lines") { [weak self, weak workspace] in
      guard let workspace else { return }
      let wrap = workspace.tabs.changesDiffOptions.wrap ?? workspace.s.wordWrap
      workspace.tabs.changesDiffOptions.wrap = !wrap
      workspace.changed?()
      self?.needsLayout = true
    }
    menu.items.last?.state = (workspace.tabs.changesDiffOptions.wrap ?? s.wordWrap) ? .on : .off
    menu.chatAction("Hide whitespace changes") { [weak self, weak workspace] in
      guard let self, let workspace else { return }
      workspace.tabs.changesDiffOptions.hideWhitespace = !hidesWhitespace
      workspace.changed?()
      reload()
    }
    menu.items.last?.state = hidesWhitespace ? .on : .off
    if inlineDiff.files.contains(where: { ChangesInlineDiff.isTest($0.path) }) {
      option("Hide test files", \.hideTests)
    }
    if !inlineDiff.files.isEmpty {
      option("Show file tree", \.showFileTree)
      let collapsed = inlineDiff.visibleFiles.allSatisfy { inlineDiff.collapsed.contains($0.path) }
      menu.chatAction(collapsed ? "Expand all files" : "Collapse all files") { [weak self] in
        self?.inlineDiff.setCollapsed(!collapsed)
      }
    }
    return menu
  }

  private func layoutDiff(at y: CGFloat) {
    let side = showsSplitPatch
    oldDetail.isHidden = !side
    let left = side ? floor(bounds.width / 2) : 1
    if side { put(oldDetail, 1, y, left - 2, bounds.height - y - 1) }
    put(detail, left, y, bounds.width - left - 1, bounds.height - y - 1)
  }

}

final class InspectorHandle: Surface {
  var width: CGFloat = 410
  let resize: (CGFloat) -> Void

  init(_ resize: @escaping (CGFloat) -> Void) {
    self.resize = resize
    super.init(frame: .zero)
    setAccessibilityRole(.slider)
    setAccessibilityLabel("Right panel width")
  }
  required init?(coder: NSCoder) { fatalError() }
  override var acceptsFirstResponder: Bool { true }
  override func resetCursorRects() { addCursorRect(bounds, cursor: .resizeLeftRight) }
  override func mouseDown(with event: NSEvent) { window?.makeFirstResponder(self) }
  override func mouseDragged(with event: NSEvent) {
    guard let parent = superview else { return }
    resize(parent.bounds.maxX - parent.convert(event.locationInWindow, from: nil).x)
  }
  override func keyDown(with event: NSEvent) {
    switch event.keyCode {
    case 123: resize(width + 20)
    case 124: resize(width - 20)
    default: super.keyDown(with: event)
    }
  }
  override func accessibilityValue() -> Any? { Int(width) }
  override func accessibilityPerformIncrement() -> Bool {
    resize(width + 20)
    return true
  }
  override func accessibilityPerformDecrement() -> Bool {
    resize(width - 20)
    return true
  }
}
