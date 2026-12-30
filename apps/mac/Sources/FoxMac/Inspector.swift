import AppKit
import FoxKit

extension Workspace {
  func inspector(_ title: String) -> Inspector? {
    inspector?.dismiss()
    guard let chat = contextChat?.id, let remote = server as? any ProjectReader,
      connected
    else {
      report("Connect and open a chat first.")
      return nil
    }
    let panel = Inspector(title, chat, remote, self)
    inspector = panel
    addSubview(panel)
    needsLayout = true
    return panel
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
  let list = OverlayScroll(), detail = OverlayScroll.forText()
  let doc = Surface()
  let controls = NSStackView()
  var revision = 0
  var cwd = ""
  var staged = Set<String>()
  var selectedPath: String?
  #if !FOX_STORE
    var localIndex: LocalGitIndex?
    var serverIndex: (server: RemoteServer, root: String, branch: String)?
    var hasIndex: Bool { localIndex != nil || serverIndex != nil }
    var showStaged = false
    var localPatch: LocalGitIndex.Patch?
    let patchControls = NSStackView()
  #endif
  var loadTask, previewTask: Task<Void, Never>?
  var busy = false
  var reloadAction: (() -> Void)?
  var previewLanguage = "diff"
  var showingChanges = false
  init(_ title: String, _ chat: String, _ server: any ProjectReader, _ workspace: Workspace) {
    self.chat = chat
    remote = server
    self.workspace = workspace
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
  }
  required init?(coder: NSCoder) { fatalError() }
  func apply(_ style: Style) {
    s = style
    paint(s.panel, 0, s.line)
    titleLabel.textColor = s.text
    titleLabel.font = s.font(2, .semibold)
    status.textColor = s.muted
    status.font = s.font(-2)
    for button in [close, refresh] { button.contentTintColor = s.text }
    if let view = detail.documentView as? NSTextView {
      view.backgroundColor = s.canvas
      show(view.string)
    }
    for row in doc.subviews {
      let selected = row.subviews.first?.identifier?.rawValue == selectedPath && selectedPath != nil
      row.paint(selected ? s.raised : .clear, 6)
      for case let stats as NSTextField in row.subviews {
        stats.textColor = s.muted
        stats.font = s.font(-4)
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
    removeFromSuperview()
    workspace?.inspector = nil
    workspace?.needsLayout = true
  }
  func show(_ value: String) {
    let result = s.highlight(String(value.prefix(250000)), language: previewLanguage)
    let text = detail.documentView as? NSTextView
    text?.textStorage?.setAttributedString(result)
    text?.scrollToBeginningOfDocument(nil)
  }
  func reset() {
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
    if workspace?.current?.id == chat, value.workingTree.filesOmitted != true {
      workspace?.chromeChangesCount = value.workingTree.files.count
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
      let shown = Set(files.map(\.path))
      if hasIndex {
        files += staged.subtracting(shown).sorted().map { ($0, 0, 0) }
      } else {
        staged.formIntersection(shown)
      }
    #endif
    let branch = value.refName ?? "Detached HEAD"
    status.stringValue =
      branch
      + (value.workingTree.filesOmitted == true
        ? " (File list omitted by server)" : " (\(files.count) changed files)")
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
    for file in files {
      let row = Surface()
      let check = NSButton(checkboxWithTitle: "", target: self, action: #selector(stage))
      check.identifier = .init(file.path)
      check.toolTip = "Stage for this commit"
      check.setAccessibilityLabel("Stage " + file.path + " for this commit")
      check.isEnabled = canWrite
      #if !FOX_STORE
        check.isHidden = !canWrite
        if hasIndex {
          check.toolTip = "Stage or unstage this file in Git"
          check.setAccessibilityLabel("Staged changes in " + file.path)
        }
      #endif
      check.state = staged.contains(file.path) ? .on : .off
      let button = s.button(file.path) {
        [weak self] in self?.diff(file.path)
      }
      button.alignment = .left
      button.lineBreakMode = .byTruncatingMiddle
      let stats = s.label("+\(file.insertions) −\(file.deletions)", -4, s.muted)
      stats.alignment = .right
      button.setAccessibilityLabel(
        "\(file.path), \(file.insertions) added, \(file.deletions) removed")
      stats.setAccessibilityElement(false)
      row.subviews = [check, button, stats]
      doc.addSubview(row)
    }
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
    #if FOX_STORE
      if let first = files.first { diff(first.path) }
    #else
      if canWrite { addBranchControls(value) }
      if let previous = selectedPath, files.contains(where: { $0.path == previous }) {
        diff(previous)
      } else if let first = files.first {
        diff(first.path)
      }
    #endif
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
  func diff(_ path: String) {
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
      if let index = localIndex {
        showLocalPatch(index, path: path, revision: token)
        return
      }
    #endif
    previewTask = Task {
      let result = try? await remote.patch(cwd, path: path)
      if revision == token { show(result?.isEmpty == false ? result! : "No preview for " + path) }
    }
  }
  override func layout() {
    super.layout()
    let w = bounds.width
    let h = bounds.height
    let l = min(floor(h * 0.3), CGFloat(doc.subviews.count) * 30 + 12)
    put(titleLabel, 16, 9, w - 100, 26)
    put(close, w - 40, 8, 28, 28)
    put(refresh, w - 74, 8, 28, 28)
    put(status, 16, 39, w - 32, 22)
    put(controls, 12, 66, w - 24, 32)
    let top: CGFloat = controls.arrangedSubviews.isEmpty ? 66 : 104
    put(list, 12, top, w - 24, l)
    doc.frame.size = NSSize(width: list.contentSize.width, height: CGFloat(doc.subviews.count) * 30)
    for (i, row) in doc.subviews.enumerated() {
      row.frame = NSRect(x: 0, y: i * 30, width: Int(doc.bounds.width), height: 30)
      if row.subviews.count == 3 {
        row.put(row.subviews[0], 0, 2, 24, 26)
        let x: CGFloat = row.subviews[0].isHidden ? 9 : 26
        let stats = row.subviews[2]
        let width = ceil(stats.intrinsicContentSize.width)
        row.put(row.subviews[1], x, 2, row.bounds.width - x - width - 16, 26)
        row.put(stats, row.bounds.width - width - 8, 7, width, 18)
      }
    }
    let detailTop = top + l + 6
    #if FOX_STORE
      put(detail, 1, detailTop, w - 2, h - detailTop - 1)
    #else
      let hasPatchControls = !patchControls.arrangedSubviews.isEmpty
      let inset = CGFloat(patchControls.arrangedSubviews.count) * 32
      if hasPatchControls { put(patchControls, 12, detailTop, w - 24, inset - 5) }
      put(detail, 1, detailTop + inset, w - 2, h - detailTop - inset - 1)
    #endif
  }
}
