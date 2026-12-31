import AppKit
import FoxKit

extension Workspace {
  func inspector(_ title: String, chatID: String? = nil) -> Inspector? {
    guard let chat = chatID ?? contextChat?.id, let remote = server as? any ProjectReader,
      connected
    else {
      report("Connect and open a chat first.")
      return nil
    }
    inspector?.dismiss()
    inspectorRevision += 1
    let panel = Inspector(title, chat, remote, self)
    inspector = panel
    addSubview(panel)
    animateAppearancePanel(panel, showing: true)
    needsLayout = true
    return panel
  }
  func saveDiffLayout(_ layout: DiffLayoutPreference) {
    let root = owner?.root
    let rootWorkspace = root?.workspace ?? self
    guard (rootWorkspace.p.diffLayout ?? .stacked) != layout else { return }
    let settings = root?.preferences?.contentView as? Settings ?? Settings(rootWorkspace)
    settings.change { $0.diffLayout = layout }
  }

  func inspectChanges() {
    guard let panel = inspector("Changes") else { return }
    panel.showingChanges = true
    panel.reload()
  }
}

final class Inspector: Surface {
  weak var workspace: Workspace?
  let chat: String, remote: any ProjectReader
  private(set) var s: Style
  let titleLabel, status: NSTextField
  let close, refresh: ActionButton
  var maximized = false
  lazy var maximize = s.button("Maximize panel", "arrow.up.left.and.arrow.down.right") { [weak self] in
    self?.toggleMaximized()
  }
  func toggleMaximized() {
    maximized.toggle()
    let name = maximized ? "Restore panel size" : "Maximize panel"
    maximize.toolTip = name
    maximize.setAccessibilityLabel(name)
    maximize.image = NSImage(systemSymbolName: maximized
      ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right", accessibilityDescription: nil)
    workspace?.needsLayout = true
  }
  let list = OverlayScroll()
  lazy var detail = OverlayScroll.forText(wrap: s.wordWrap)
  let doc = Surface()
  let controls = NSStackView()
  var revision = 0
  var cwd = ""
  var staged = Set<String>()
  var selectedPath: String?
  #if !FOX_STORE
    var localIndex: LocalGitIndex?
    var unstagedPaths: Set<String>?
    var serverIndex: (server: RemoteServer, root: String, branch: String)?
    var hasIndex: Bool { localIndex != nil || serverIndex != nil }
    var showStaged = false
    var localPatch: LocalGitIndex.Patch?
    let patchControls = NSStackView()
  #endif
  var loadTask, previewTask, initialDiffLoads: Task<Void, Never>?
  var busy = false
  var reloadAction: (() -> Void)?
  var previewLanguage = "diff"
  var showingChanges = false
  var changesScope = ChangesScope.uncommitted
  var proactiveTurnPatch: String?
  var baseRef: String?
  var selectedCommit: String?
  var forceLoadScope: Task<Void, Never>?
  var patchText = ""
  private var syncingDiff = false
  var sideBySide = false
  lazy var oldDetail = OverlayScroll.forText(wrap: s.wordWrap)
  lazy var scopeControl = Choice("Changes scope", ChangesScope.allCases.map(\.rawValue), changesScope.rawValue) {
    [weak self] value in
    if let scope = ChangesScope(rawValue: value) { self?.setScope(scope) }
  }
  lazy var layoutControl = Choice("Diff layout", ["Unified", "Side by Side"],
    sideBySide ? "Side by Side" : "Unified") { [weak self] value in
      self?.setSideBySide(value == "Side by Side")
    }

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
  init(_ title: String, _ chat: String, _ server: any ProjectReader, _ workspace: Workspace) {
    self.chat = chat
    remote = server
    self.workspace = workspace
    sideBySide = workspace.p.diffLayout == .split
    let s = workspace.s
    self.s = s
    let name = workspace.shell.chats.first { $0.id == chat }?.title ?? ""
    titleLabel = s.label(
      title + (name.isEmpty ? "" : " for " + name), 2, nil, .semibold)
    status = s.label("Loading…", -2, s.muted)
    close = s.button("Close", "xmark") {}
    refresh = s.button("Refresh", "arrow.clockwise") {}
    super.init(frame: .zero)
    close.run = { [weak self] in self?.dismiss() }
    refresh.run = { [weak self] in self?.reload() }
    paint(s.panel, 0, s.line)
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
    paint(s.panel, 0, s.line)
    titleLabel.textColor = s.text
    titleLabel.font = s.font(2, .semibold)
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
      let selected = row.subviews.first?.identifier?.rawValue == selectedPath && selectedPath != nil
      row.paint(selected ? s.raised : .clear, 6)
      if let counts = (row as? InspectorDiffFile)?.counts {
        updateChangeCounts(counts.label, added: counts.added, removed: counts.removed)
      }
      for case let button as ActionButton in row.subviews {
        button.font = s.font(-2, .medium)
        button.contentTintColor = s.text
      }
    }
  }
  func dismiss() {
    revision += 1
    previewTask?.cancel()
    cancelDiffFiles()
    forceLoadScope?.cancel()
    loadTask?.cancel()
    if let workspace { workspace.animateAppearancePanel(self, showing: false) }
    else { removeFromSuperview() }
    workspace?.inspector = nil
    workspace?.needsLayout = true
  }
  @objc private func syncDiffScroll(_ notification: Notification) {
    guard sideBySide, !syncingDiff, let source = notification.object as? NSClipView else { return }
    let target = source === oldDetail.contentView ? detail : oldDetail
    let y = source.bounds.minY
    guard target.contentView.bounds.minY != y else { return }
    syncingDiff = true
    defer { syncingDiff = false }
    target.contentView.scroll(to: NSPoint(x: target.contentView.bounds.minX, y: y))
    target.reflectScrolledClipView(target.contentView)
  }

  func show(_ value: String) {
    patchText = String(value.prefix(250_000))
    let text = detail.documentView as? NSTextView
    if showingChanges && sideBySide && s.isPatch(patchText) {
      let columns = SplitDiff.columns(patchText)
      let old = oldDetail.documentView as? NSTextView
      old?.backgroundColor = s.canvas
      old?.textStorage?.setAttributedString(s.transcriptPatch(columns.old, limit: 20_000, numberedSide: .before))
      old?.scrollToBeginningOfDocument(nil)
      text?.setAccessibilityLabel("After")
      text?.textStorage?.setAttributedString(s.transcriptPatch(columns.new, limit: 20_000, numberedSide: .after))
    } else {
      text?.setAccessibilityLabel("Diff")
      text?.textStorage?.setAttributedString(showingChanges && s.isPatch(patchText)
        ? s.transcriptPatch(patchText, limit: 20_000) : s.highlight(patchText, language: previewLanguage))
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
    layoutControl.selectItem(withTitle: split ? "Side by Side" : "Unified")
    workspace?.needsLayout = true
    show(patchText)
    needsLayout = true
    if save { workspace?.saveDiffLayout(layout) }
  }

  func reset() {
    cancelDiffFiles()
    revision += 1
    doc.subviews = []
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
    if showingChanges, !changesScope.readsWorkingTree {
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
  func render(_ value: Checkout) {
    defer {
      if workspace?.current?.id == chat, value.workingTree.filesOmitted != true {
        workspace?.chromeChangesCount = value.workingTree.files.count
      }
    }
    guard !showingChanges || changesScope.readsWorkingTree else { return }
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
      remote is RemoteServer && workspace?.permissions.contains("source-control:write") == true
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
    if canWrite && !files.isEmpty { controls.addArrangedSubview(commit) }
    let small = value.workingTree.filesOmitted != true && files.count <= 10
      && files.reduce(0, { $0 + $1.insertions + $1.deletions }) <= 400
    let expanded = showingChanges && (small || workspace?.p.diffFilesCollapsed == false)
    var inlineFiles = [InspectorDiffFile]()
    for file in files {
      let inline = showingChanges ? InspectorDiffFile(path: file.path) : nil
      let row = inline ?? Surface()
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
      let button = inline.map(diffDisclosure) ?? s.button(file.path) {
        [weak self] in self?.toggleDiff(file.path)
      }
      button.alignment = .left
      button.lineBreakMode = .byTruncatingMiddle
      let stats = s.label("", -4, s.muted)
      updateChangeCounts(stats, added: file.insertions, removed: file.deletions)
      inline?.counts = (stats, file.insertions, file.deletions)
      stats.alignment = .right
      button.setAccessibilityLabel(
        "\(file.path), \(file.insertions) added, \(file.deletions) removed")
      stats.setAccessibilityElement(false)
      row.subviews = [check, button, stats]
      doc.addSubview(row)
      if let inline {
        inlineFiles.append(inline)
        setDiffExpanded(expanded, row: inline, load: false)
      }
    }
    loadDiffFiles(inlineFiles.filter(\.expanded))
    if let pr = value.pr, pr.state == "open" {
      let open = s.button("Open pull request") { Self.openPR(pr.url) }
      #if !FOX_STORE
        open.title = "Open PR"
      #endif
      open.isBordered = true
      controls.addArrangedSubview(open)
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
      if !showingChanges, let previous = selectedPath, files.contains(where: { $0.path == previous }) {
        diff(previous)
      }
    #endif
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
    guard let remote = remote as? RemoteServer, !busy, workspace?.connected == true else { return }
    status.stringValue = "Working…"
    run { [self] in
      if let url = try await remote.git(cwd, branch: branch, message: message, paths: paths) {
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
        guard workspace?.connected == true else { return }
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
  }
  func toggleDiff(_ path: String) {
    if let row = doc.subviews.compactMap({ $0 as? InspectorDiffFile }).first(where: { $0.path == path }) {
      setDiffExpanded(!row.expanded, row: row)
      return
    }
    if selectedPath != path {
      diff(path)
      return
    }
    revision += 1
    previewTask?.cancel()
    selectedPath = nil
    for row in doc.subviews { row.paint(.clear, 6) }
    #if !FOX_STORE
      clearPatchControls()
    #endif
    show("")
  }

  func diff(_ path: String) {
    if let row = doc.subviews.compactMap({ $0 as? InspectorDiffFile }).first(where: { $0.path == path }) {
      setDiffExpanded(true, row: row)
      return
    }
    revision += 1
    selectedPath = path
    for row in doc.subviews {
      let selected = row.subviews.first?.identifier?.rawValue == path
      row.paint(selected ? s.raised : .clear, 6)
    }
    let token = revision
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
      if revision == token { show(result?.isEmpty == false ? result! : "No preview for " + path) }
    }
  }
  func previewPatch(_ path: String) async throws -> String {
    if let server = remote as? RemoteServer {
      try await server.patch(cwd, path: path, ignoreWhitespace: workspace?.p.diffIgnoreWhitespace != false)
    } else {
      try await remote.patch(cwd, path: path)
    }
  }
  override func layout() {
    super.layout()
    let w = bounds.width
    let h = bounds.height
    let inline = doc.subviews.contains { $0 is InspectorDiffFile }
    put(titleLabel, 16, 9, w - 133, 26)
    put(close, w - 40, 8, 28, 28)
    put(maximize, w - 73, 8, 28, 28)
    put(refresh, w - 106, 8, 28, 28)
    if let content = customContent ?? files {
      put(content, 0, 39, w, h - 39)
      return
    }
    let offset: CGFloat = showingChanges ? 31 : 0
    if showingChanges {
      scopeControl.menu?.autoenablesItems = false
      #if FOX_STORE
        let canReadIndex = false
      #else
        let canReadIndex = localIndex != nil
      #endif
      for scope in [ChangesScope.staged, .unstaged] {
        scopeControl.item(withTitle: scope.rawValue)?.isEnabled = canReadIndex
      }
      let split = floor(w / 2)
      put(scopeControl, 12, 37, split - 20, 26)
      put(layoutControl, split, 37, w - split - 12, 26)
    }
    put(status, 16, 39 + offset, w - 32, 22)
    put(controls, 12, 66 + offset, w - 24, 32)
    let top: CGFloat = (controls.arrangedSubviews.isEmpty ? 66 : 104) + offset
    #if !FOX_STORE
      let indexInset = CGFloat(patchControls.arrangedSubviews.count) * 32
      if inline, indexInset > 0 { put(patchControls, 12, top, w - 24, indexInset - 5) }
    #else
      let indexInset: CGFloat = 0
    #endif
    let listTop = top + (inline ? indexInset : 0)
    let l = inline ? max(0, h - listTop - 8) : min(floor(h * 0.3), CGFloat(doc.subviews.count) * 30 + 12)
    put(list, 12, listTop, w - 24, l)
    let rowWidth = list.contentSize.width
    var y: CGFloat = 0
    for row in doc.subviews {
      let file = row as? InspectorDiffFile
      let height = file?.layoutPatch(width: rowWidth) ?? 30
      row.frame = NSRect(x: 0, y: y, width: rowWidth, height: height)
      y += height
      if let button = row as? ActionButton {
        button.alignment = .left
      } else if let file, file.sourcePatch != nil, let button = file.disclosure {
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
  private func layoutDiff(at y: CGFloat) {
    let side = showingChanges && sideBySide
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
