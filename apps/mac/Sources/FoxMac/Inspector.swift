import AppKit
import FoxKit

extension Workspace {
  func inspector(_ title: String, chatID: String? = nil) -> Inspector? {
    guard let chat = restoringInspector?.chatID ?? chatID ?? contextChat?.id, facts(for: chat).connected,
      let remote = server(for: chat) as? any ProjectReader
    else {
      report("Connect and open a chat first.")
      return nil
    }
    guard usesWorkspaceTabs, let surface = title == "FoxDB" ? .ready : WorkspaceSplitSurface(rawValue: title) else {
      overlayInspector?.dismiss()
      inspectorRevision += 1
      let panel = Inspector(title, chat, remote, self)
      if let name = shell.chats.first(where: { $0.id == chat })?.title, !name.isEmpty {
        panel.titleLabel.stringValue = title + " for " + name
      }
      if title == "Subagents" { panel.titleLabel.stringValue = NativeStrings.text("Helpers") }
      motion.begin()
      defer { motion.end() }
      overlayInspector = panel
      addSubview(panel)
      needsLayout = true
      return panel
    }
    let pane = Pane.dock(surface, chat)
    let panel = Inspector(surface.rawValue, chat, remote, self)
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
      showPanel(pane, beside: leaves.first { if case .chat = $0 { true } else { false } })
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

  func inspectChanges(turn run: String?, path: String) {
    guard let panel = inspector("Changes") else { return }
    panel.showingChanges = true
    panel.changesScope = run == nil ? .branch : .turn
    panel.selectedRun = run
    panel.reload()
    panel.selectedPath = path
  }

  func inspectChanges() {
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
  var branchLabel = ""
  var branchStats = (added: 0, removed: 0)
  lazy var branchCaption = s.label("", -2, s.muted)
  lazy var addedCaption = s.label("", -3, s.green)
  lazy var removedCaption = s.label("", -3, s.red)
  lazy var chatDetails: ActionButton = s.button("Chat details", "info.circle") { [weak self] in
    guard let self else { return }
    showsChatDetails.toggle()
    if !showsChatDetails { changesChatDetails.close() }
    needsLayout = true
  }
  var showsChatDetails = false
  let changesChatDetails = TerminalChatDetails()
  private var refPicker: NSPopover?
  lazy var automatic: ActionButton = s.button("Automatic", "chevron.down") { [weak self] in
    self?.pickBaseRef()
  }
  lazy var scopeButton: ActionButton = s.button("Branch", "chevron.down") { [weak self] in self?.showScope() }
  lazy var stacked = s.button("Stacked diff view", "rectangle.split.1x2") { [weak self] in
    self?.setSideBySide(false)
  }
  lazy var columns = s.button("Split diff view", "rectangle.split.2x1") { [weak self] in
    self?.setSideBySide(true)
  }
  lazy var more: ActionButton = s.button("More diff options", "ellipsis") { [weak self] in self?.showDiffOptions() }
  var revision = 0
  var patchRevision = 0
  var cwd = ""
  var staged = Set<String>()
  private weak var sourceWriterButton: NSButton?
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
    var showStaged = false
    var localPatch: LocalGitIndex.Patch?
    let patchControls = NSStackView()
  #endif
  var loadTask, previewTask: Task<Void, Never>?
  var busy = false
  var subagentRoster: [Chat]?
  var subagentGroups = [WorkGroups.Group]()
  var subagentTask, subagentClock: Task<Void, Never>?
  var reloadAction: (() -> Void)?
  var previewLanguage = "diff"
  var showingChanges = false
  var changesScope = ChangesScope.uncommitted
  var selectedRun: String?
  var proactiveTurnPatch: String?
  var baseRef: String?
  var selectedCommit: String?
  var selectedCommitTitle: String?
  var selectedTurn: Int?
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
  var contextTasks = [String: Task<Void, Never>]()
  lazy var diffNotice = s.label("", -2, s.muted)
  lazy var diffHeader = Surface()
  lazy var diffRule = Surface()
  lazy var headerRule = Surface()
  lazy var layoutTrack = Surface()
  lazy var panelFocus = Surface()
  lazy var repositories = s.button("All repositories", "chevron.down") { [weak self] in
    self?.showRepositories()
  }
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
    if title == "Changes" { connectChanges() }
    close.run = { [weak self] in self?.dismiss() }
    refresh.run = { [weak self] in self?.reload() }
    paint(s.panel, 0, s.softLine)
    list.documentView = doc
    list.drawsBackground = false
    list.hasVerticalScroller = true
    controls.spacing = 6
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
  func apply(_ style: Style) {
    let wrapChanged = s.wordWrap != style.wordWrap
    s = style
    if wrapChanged {
      for scroll in [detail, oldDetail] { scroll.setWordWrap(style.wordWrap) }
    }
    paint(s.panel, 0, s.softLine)
    titleLabel.textColor = s.text
    titleLabel.font = s.font(-2, .medium)
    inlineDiff.style = s
    inlineDiff.paint(s.canvas)
    inlineDiff.needsLayout = true
    status.textColor = s.muted
    status.font = s.font(-2)
    files?.apply(style)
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
    changesChatDetails.close()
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
      text?.setAccessibilityLabel("Diff")
      text?.textStorage?.setAttributedString(numbered.flatMap { $0.length > 0 ? $0 : nil }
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
    patchRevision += 1
    revision += 1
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
    inlineDiff.contextVisible.removeAll()
    inlineDiff.rawPatch = ""
    reviewSource = nil
    reviewFiles.removeAll()
    turnPatch = nil
    diffNotice.stringValue = ""
    for child in controls.arrangedSubviews { child.removeFromSuperview() }
    #if !FOX_STORE
      clearPatchControls()
    #endif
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
        status.stringValue = error.localizedDescription
        status.toolTip = status.stringValue
      }
    }
  }
  func reload() {
    guard !busy else { return }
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
      guard let root = await remote.directory(chat) else { throw FoxClientError.disconnected }
      cwd = root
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
        workspace?.chromeChangesCount = value.workingTree.files.count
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
    let branch = value.refName ?? "Detached HEAD"
    status.stringValue =
      branch
      + (value.workingTree.filesOmitted == true
        ? " (File list omitted by server)" : " (\(files.count) changed file\(files.count == 1 ? "" : "s"))")
    let canWrite =
      remote is RemoteServer && workspace?.facts(for: chat).permissions.contains("source-control:write") == true
      && value.refName != nil
    let commit = s.button("Commit selected…") { [weak self] in
      guard let self, !busy, !staged.isEmpty else { return }
      let paths = staged.sorted()
      #if FOX_STORE
        prompt("Commit to " + branch, cwd + "\n" + paths.joined(separator: "\n"), submit: "Commit")
        {
          [weak self] message in self?.performGit(branch, message, paths)
        }
      #else
        let suggested = Self.suggestCommit(paths)
        prompt("Commit to " + branch, paths.joined(separator: "\n"), suggested, submit: "Commit") {
          [weak self] message in
          guard let self else { return }
          if let index = localIndex {
            changeIndex { try index.commit(message, paths: Set(paths)) }
          } else if let index = serverIndex {
            run { [self] in
              status.stringValue = "Committing…"
              try await index.server.commitIndex(
                index.root, branch: index.branch, paths: paths, message: message)
              await refreshChanges(cwd)
            }
          } else {
            performGit(branch, message, paths)
          }
        }
      #endif
    }
    #if !FOX_STORE
      if hasIndex { commit.title = "Commit staged…" }
    #endif
    commit.isBordered = true
    commit.isEnabled = canWrite && !staged.isEmpty
    if canWrite && !files.isEmpty {
      controls.addArrangedSubview(commit)
      let write = s.button("Write and commit…") { [weak self] in
        guard let self, let window, !busy, !staged.isEmpty else { return }
        let paths = staged.sorted()
        let form = SettingsForm(s, title: "Write and commit to " + branch + "?", verb: "Write and commit")
        form.note("Use the source control writer to write a message and commit the selected files.")
        form.present(on: window) { [weak self] in
          self?.performGit(branch, nil, paths)
          return nil
        }
      }
      write.paint(s.panel, s.corner(8), s.line)
      write.isEnabled = !staged.isEmpty
      controls.addArrangedSubview(write)
      sourceWriterButton = write
    }
    if showingChanges, populateFiles {
      inlineDiff.files = files.map { .init(path: $0.path, added: $0.insertions, removed: $0.deletions) }
      inlineDiff.patches = [:]
      inlineDiff.load = { [weak self] path in self?.loadInlinePatch(path) }
      applyInitialDiffExpansion()
      for file in inlineDiff.files.prefix(2) where !inlineDiff.collapsed.contains(file.path) {
        loadInlinePatch(file.path)
      }
    }
    for file in files {
      let row = Surface()
      let check = NSButton(checkboxWithTitle: "", target: self, action: #selector(stage))
      check.identifier = .init(file.path)
      check.toolTip = "Stage for this commit"
      check.setAccessibilityLabel("Stage " + file.path + " for this commit")
      check.isEnabled = canWrite
      check.isHidden = !canWrite
      #if !FOX_STORE
        if hasIndex {
          check.toolTip = "Stage or unstage this file in Git"
          check.setAccessibilityLabel("Staged changes in " + file.path)
        }
      #endif
      check.state = staged.contains(file.path) ? .on : .off
      let button = s.button(file.path) {
        [weak self] in self?.toggleDiff(file.path)
      }
      button.alignment = .left
      button.lineBreakMode = .byTruncatingMiddle
      let stats = s.label("", -4, s.muted)
      updateChangeCounts(stats, added: file.insertions, removed: file.deletions)
      stats.alignment = .right
      button.setAccessibilityLabel(
        "\(file.path), \(file.insertions) added, \(file.deletions) removed")
      stats.setAccessibilityElement(false)
      row.subviews = [check, button, stats]
      doc.addSubview(row)
    }
    if canWrite, !value.hasPrimaryRemote {
      addSourcePublish()
    }
    if let pr = value.pr, pr.state == "open" {
      let open = s.button("Open pull request") { Self.openPR(pr.url) }
      #if !FOX_STORE
        open.title = "Open PR"
      #endif
      open.isBordered = true
      controls.addArrangedSubview(open)
      addSourcePullRequestActions(pr, beside: open)
    } else if canWrite, value.hasPrimaryRemote, !value.isDefaultRef,
      value.sourceControlProvider != nil
    {
      let create = s.button("Create pull request…") { [weak self] in
        guard let self, let window else { return }
        let alert = NSAlert()
        alert.messageText = "Open a pull request for " + branch + "?"
        alert.informativeText = cwd + "\nThe server may push commits and publish the pull request."
        alert.addButton(withTitle: "Cancel")
        alert.addButton(withTitle: "Create pull request")
        alert.beginSheetModal(for: window) { [weak self] in
          if $0 == .alertSecondButtonReturn { self?.performGit(branch, nil, nil) }
        }
      }
      #if !FOX_STORE
        create.title = "Create PR…"
      #endif
      create.isBordered = true
      controls.addArrangedSubview(create)
    }
    needsLayout = true
    #if !FOX_STORE
      if canWrite { addBranchControls(value) }
    #endif
    if !showingChanges {
      if let previous = selectedPath, files.contains(where: { $0.path == previous }) {
        diff(previous)
      }
    }
  }
  private func updateChangeCounts(_ label: NSTextField, added: Int, removed: Int) {
    let counts = NSMutableAttributedString(string: "+\(added)", attributes: [
      .font: s.font(-4), .foregroundColor: s.codeAdded,
    ])
    counts.append(NSAttributedString(string: " −\(removed)", attributes: [
      .font: s.font(-4), .foregroundColor: s.codeRemoved,
    ]))
    label.attributedStringValue = counts
  }

  static func openPR(_ raw: String) {
    if let url = webAddress(raw) { NSWorkspace.shared.open(url) }
  }
  func performGit(_ branch: String, _ message: String?, _ paths: [String]?) {
    guard let remote = remote as? RemoteServer, !busy, let workspace, workspace.facts(for: chat).connected else { return }
    let project = workspace.shell.chats.first { $0.id == chat }?.projectID
    status.stringValue = "Working…"
    run { [self] in
      if let url = try await remote.git(cwd, branch: branch, message: message, paths: paths,
        project: project, chat: chat) {
        Self.openPR(url)
      }
      staged.removeAll()
      reset()
      let checkout = try await remote.checkout(cwd)
      #if !FOX_STORE
        await refreshIndex(checkout)
      #endif
      render(checkout)
    }
  }
  @objc func stage(_ check: NSButton) {
    guard let path = check.identifier?.rawValue else { return }
    #if !FOX_STORE
      if let index = localIndex {
        let stage = check.state == .on
        check.state = staged.contains(path) ? .on : .off
        changeIndex { try index.stageFile(path, staged: stage) }
        return
      }
      if let index = serverIndex {
        let stage = check.state == .on
        check.state = staged.contains(path) ? .on : .off
        guard workspace?.facts(for: chat).connected == true else { return }
        run { [self] in
          status.stringValue = "Updating Git…"
          try await index.server.stagePath(
            path, in: index.root, branch: index.branch, staged: stage)
          await refreshChanges(cwd)
        }
        return
      }
    #endif
    staged.formSymmetricDifference([path])
    (controls.arrangedSubviews.first as? NSButton)?.isEnabled = !staged.isEmpty
    sourceWriterButton?.isEnabled = !staged.isEmpty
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
    #if !FOX_STORE
      clearPatchControls()
    #endif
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
    #if !FOX_STORE
      if let index = localIndex, !showingChanges || changesScope != .uncommitted {
        showLocalPatch(index, path: path, revision: token)
        return
      }
    #endif
    previewTask = Task {
      let result = try? await previewPatch(path)
      if patchRevision == token { show(result?.isEmpty == false ? result! : "No preview for " + path) }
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
    for view in [inlineDiff, automatic, branchCaption, addedCaption, removedCaption, chatDetails,
      scopeButton, stacked, columns, more] { view.isHidden = true }
    for view in [list, detail, controls, status, refresh] { view.isHidden = false }
    put(titleLabel, 16, 9, w - 133, 26)
    put(close, w - 40, 8, 28, 28)
    put(maximize, w - 73, 8, 28, 28)
    put(refresh, w - 106, 8, 28, 28)
    if let content = customContent ?? files {
      put(content, 0, 39, w, h - 39)
      return
    }
    if let workspaceBody {
      put(workspaceBody, 8, 37, max(0, w - 16), max(0, h - 45))
      for view in [list, detail, controls, status, refresh] { view.isHidden = true }
      return
    }
    put(status, 16, 39, w - 32, 22)
    put(controls, 12, 66, w - 24, 32)
    status.isHidden = roster && !doc.subviews.isEmpty
    let top: CGFloat = status.isHidden ? 44 : controls.arrangedSubviews.isEmpty ? 66 : 104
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
    #if FOX_STORE
      layoutDiff(at: detailTop)
    #else
      let hasPatchControls = !patchControls.arrangedSubviews.isEmpty
      let inset = CGFloat(patchControls.arrangedSubviews.count) * 32
      if hasPatchControls { put(patchControls, 12, detailTop, w - 24, inset - 5) }
      layoutDiff(at: detailTop + inset)
    #endif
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
    for view in [inlineDiff, automatic, branchCaption, addedCaption, removedCaption, chatDetails,
      scopeButton, stacked, columns, more] { view.isHidden = false }
    refresh.isHidden = true
    paint(s.canvas)
    titleLabel.font = s.font(-2, .medium)
    titleLabel.textColor = s.text
    status.textColor = s.muted
    branchCaption.textColor = s.muted
    addedCaption.textColor = s.codeAdded
    removedCaption.textColor = s.codeRemoved
    addedCaption.font = s.font(-4, mono: true)
    removedCaption.font = s.font(-4, mono: true)
    for button in [automatic, chatDetails, maximize, close, columns, more] {
      button.contentTintColor = s.muted
    }
    branchCaption.stringValue = branchLabel
    addedCaption.stringValue = branchStats.added == 0 ? "" : "+\(branchStats.added)"
    removedCaption.stringValue = branchStats.removed == 0 ? "" : "-\(branchStats.removed)"
    for label in [branchCaption, addedCaption, removedCaption] {
      label.lineBreakMode = .byTruncatingTail
    }
    let branchWidth = branchLabel.isEmpty ? 0 : min(90, ceil(branchCaption.intrinsicContentSize.width) + 4)
    let addedWidth = ceil(addedCaption.intrinsicContentSize.width) + 4
    let removedWidth = ceil(removedCaption.intrinsicContentSize.width) + 4
    let titleWidth = ceil(titleLabel.intrinsicContentSize.width) + 4
    let branchX = 16 + titleWidth
    diffHeader.paint(s.panel)
    headerRule.paint(s.line)
    diffRule.paint(s.line)
    layoutTrack.paint(s.canvas.mixed(toward: s.text, amount: 0.20), s.corner(8))
    panelFocus.paint(dockPane != nil && workspace?.selected == dockPane ? s.blue : s.line)
    put(diffHeader, 0, 0, width, 32)
    put(panelFocus, 0, 0, width, 2)
    put(headerRule, 0, 31.5, width, 0.5)
    put(diffRule, 0, 71.5, width, 0.5)
    put(titleLabel, 12, 6, titleWidth, 20)
    put(branchCaption, branchX, 6, branchWidth, 20)
    put(addedCaption, branchX + branchWidth, 7, addedWidth, 18)
    put(removedCaption, branchX + branchWidth + addedWidth, 7, removedWidth, 18)
    automatic.title = reviewSource?.baseRef ?? baseRef ?? "Automatic"
    automatic.imagePosition = .imageTrailing
    automatic.font = s.font(-2)
    automatic.isHidden = changesScope != .branch
    automatic.isEnabled = !cwd.isEmpty && checkoutStatus?.isRepo == true
    let detailsWidth: CGFloat = width < 365 ? 28 : 94
    let baseX = branchX + branchWidth + addedWidth + removedWidth + 6
    put(automatic, baseX, 2, max(0, min(100, width - baseX - detailsWidth - 74)), 28)
    if automatic.frame.width < 60 { automatic.isHidden = true }
    chatDetails.title = "Chat details"
    chatDetails.imagePosition = width < 365 ? .imageOnly : .imageLeading
    chatDetails.font = s.font(-2)
    put(chatDetails, width - 68 - detailsWidth, 2, detailsWidth, 28)
    put(maximize, width - 66, 2, 28, 28)
    put(close, width - 36, 2, 28, 28)
    scopeButton.title = switch changesScope {
    case .branch: "Branch"
    case .chat: "Chat"
    case .turn: selectedTurn.map { "Turn \($0)" } ?? "Latest turn"
    case .commit: selectedCommitTitle ?? "Commit"
    default: changesScope.rawValue
    }
    scopeButton.imagePosition = .imageTrailing
    scopeButton.font = s.font(-2)
    scopeButton.contentTintColor = s.text
    scopeButton.paint(s.canvas.mixed(toward: s.text, amount: 0.045), s.corner(8))
    let scopeWidth = min(width / 3, max(72, scopeButton.intrinsicContentSize.width + 15))
    put(scopeButton, 8, 40, scopeWidth, 24)
    let available = turnPatch?.repositories ?? []
    let turnScope = changesScope == .turn || changesScope == .chat
    repositories.isHidden = turnScope ? available.isEmpty : gitRepositories.isEmpty
    repositories.title = turnScope
      ? available.first { $0.repositoryPath == turnRepository }?.name ?? (turnRepository == "" ? "Thread folder" : "All repositories")
      : gitRepositories.first { $0.path == reviewRepository }?.name ?? "Thread folder"
    repositories.imagePosition = .imageTrailing
    repositories.paint(s.raised, s.corner(8))
    put(repositories, 14 + scopeWidth, 40, min(145, max(0, width - scopeWidth - 134)), 24)
    put(layoutTrack, width - 110, 38, 70, 28)
    put(stacked, width - 108, 40, 32, 24)
    put(columns, width - 74, 40, 32, 24)
    put(more, width - 36, 38, 28, 28)
    stacked.contentTintColor = sideBySide ? s.muted : s.text
    columns.contentTintColor = sideBySide ? s.text : s.muted
    let selectedFill = s.dark ? s.canvas.mixed(toward: s.text, amount: 0.35) : s.panel
    stacked.paint(sideBySide ? .clear : selectedFill, s.corner(6))
    columns.paint(sideBySide ? selectedFill : .clear, s.corner(6))
    var y: CGFloat = 72
    diffNotice.isHidden = diffNotice.stringValue.isEmpty
    if !diffNotice.isHidden {
      put(diffNotice, 12, y, width - 24, 26)
      y += 26
    }
    changesChatDetails.isHidden = !showsChatDetails
    if showsChatDetails, let workspace, let selected = workspace.shell.chats.first(where: { $0.id == chat }) {
      let available = changesChatDetails.show(selected, in: workspace, width: width - 8)
      let detailsHeight = min(available, (workspace.bounds.height * 0.4).rounded(.down))
      put(changesChatDetails, 4, y, width - 8, detailsHeight)
      y += detailsHeight
    }
    status.isHidden = !inlineDiff.files.isEmpty || !inlineDiff.rawPatch.isEmpty
    if !status.isHidden {
      status.alignment = .center
      put(status, 12, y + max(0, (height - y - 22) / 2), width - 24, 22)
    }
    var options = workspace?.tabs.changesDiffOptions ?? .init()
    options.hideWhitespace = hidesWhitespace
    inlineDiff.options = options
    inlineDiff.split = sideBySide
    put(inlineDiff, 0, y, width, max(0, height - y))
  }

  func pickBaseRef() {
    guard let remote = remote as? RemoteServer, workspace?.facts(for: chat).connected == true else { return }
    let picker = ChangesRefPicker(s, selected: baseRef) { [weak self] ref in
      guard let self else { return }
      refPicker?.close()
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
    popover.show(relativeTo: automatic.bounds, of: automatic, preferredEdge: .maxY)
    picker.window?.makeFirstResponder(picker.search)
    let directory = cwd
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
    for scope in [ChangesScope.branch, .uncommitted, .turn] {
      menu.chatAction(scope.rawValue) { [weak self] in
        self?.selectedTurn = nil
        self?.setScope(scope)
      }
      menu.items.last?.state = scope == changesScope && selectedTurn == nil ? .on : .off
    }
    let turns = NSMenu()
    let commits = NSMenu()
    for (title, submenu) in [("Turn", turns), ("Commits", commits)] {
      let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
      item.submenu = submenu
      menu.addItem(item)
    }
    guard let remote = remote as? any ChangesReader, !cwd.isEmpty else {
      turns.chatAction("No completed turns yet.", enabled: false) {}
      commits.chatAction("This connection cannot read local diffs.", enabled: false) {}
      workspace.showWorkspaceMenu(menu, at: scopeButton, trailing: false, width: 188)
      return
    }
    turns.chatAction("Loading checkpoint diff...", enabled: false) {}
    commits.chatAction("Loading commits...", enabled: false) {}
    workspace.showWorkspaceMenu(menu, at: scopeButton, trailing: false, width: 188)
    scopeTask?.cancel()
    scopeTask = Task { [weak self, cwd, baseRef, chat] in
      async let history = remote.reviewCommits(cwd: cwd, base: baseRef)
      do {
        let checkpoints = try await remote.reviewCheckpoints(chat: chat)
        guard !Task.isCancelled else { return }
        turns.removeAllItems()
        for checkpoint in checkpoints {
          guard let ordinal = checkpoint.appRunOrdinal else { continue }
          turns.chatAction("Turn \(ordinal)") { [weak self] in
            self?.selectedTurn = ordinal
            self?.setScope(.turn)
          }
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
        for commit in list {
          commits.chatAction(commit.subject) { [weak self] in
            self?.selectedCommit = commit.sha
            self?.selectedCommitTitle = commit.subject
            self?.setScope(.commit)
          }
        }
        if list.isEmpty { commits.chatAction("No commits on this branch.", enabled: false) {} }
      } catch {
        commits.removeAllItems()
        commits.chatAction(error.localizedDescription, enabled: false) {}
      }
    }
  }

  func showChangesCommands() {
    guard showingChanges, let workspace else { return }
    let menu = NSMenu()
    for control in controls.arrangedSubviews {
      if let button = control as? ActionButton {
        menu.chatAction(button.title, enabled: button.isEnabled) { [weak button] in button?.run?() }
      } else if let popup = control as? NSPopUpButton, let branch = popup.menu {
        let submenu = NSMenu()
        for original in branch.items where original.action != nil {
          submenu.chatAction(original.title, enabled: original.isEnabled) {
            if let action = original.action { NSApp.sendAction(action, to: original.target, from: original) }
          }
        }
        let item = NSMenuItem(title: "Branch actions", action: nil, keyEquivalent: "")
        item.submenu = submenu
        menu.addItem(item)
      }
    }
    let files = NSMenu()
    for row in doc.subviews {
      guard let box = row.subviews.first as? NSButton, box.isEnabled, !box.isHidden,
        let path = box.identifier?.rawValue else { continue }
      let operation = box.state == .on ? "Unstage" : "Stage"
      files.chatAction(operation + " " + path) { [weak self, weak box] in
        guard let self, let box else { return }
        box.state = box.state == .on ? .off : .on
        stage(box)
      }
    }
    if !files.items.isEmpty {
      let item = NSMenuItem(title: "Stage files", action: nil, keyEquivalent: "")
      item.submenu = files
      menu.addItem(item)
    }
    #if !FOX_STORE
      if hasIndex {
        for case let row as NSStackView in patchControls.arrangedSubviews {
          for case let button as ActionButton in row.arrangedSubviews {
            menu.chatAction(button.title, enabled: button.isEnabled) { [weak button] in button?.run?() }
          }
        }
        let selectFile = NSMenu()
        for file in inlineDiff.files {
          selectFile.chatAction(file.path) { [weak self] in self?.diff(file.path) }
        }
        if !selectFile.items.isEmpty {
          let item = NSMenuItem(title: "Select file for hunk staging", action: nil, keyEquivalent: "")
          item.submenu = selectFile
          menu.addItem(item)
        }
      }
    #endif
    if menu.items.isEmpty {
      menu.chatAction("No changes actions available", enabled: false) {}
    }
    workspace.showWorkspaceMenu(menu, at: more, trailing: true, width: 245)
  }

  private func showDiffOptions() {
    guard let workspace else { return }
    let menu = NSMenu()
    menu.chatAction("Refresh diff", enabled: !busy) { [weak self] in self?.reload() }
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
    if dockPane == nil {
      menu.chatAction("Changes actions…") { [weak self] in self?.showChangesCommands() }
    }
    workspace.showWorkspaceMenu(menu, at: more, trailing: true, width: 214)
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
