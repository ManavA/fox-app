import AppKit
import FoxKit

extension Workspace {
  func inspector(_ title: String) -> Inspector? {
    inspector?.dismiss()
    guard let chat = selected?.chatID ?? current?.id, let remote = server as? any ProjectReader,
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
  func inspectChanges() { inspector("Changes")?.reload() }
}

final class Inspector: Surface {
  weak var workspace: Workspace?
  let chat: String, remote: any ProjectReader, s: Style
  let titleLabel, status: NSTextField
  let close, refresh: ActionButton
  let list = NSScrollView(), detail = NSTextView.scrollableTextView()
  let doc = Surface()
  let controls = NSStackView()
  var revision = 0
  var cwd = ""
  var staged = Set<String>()
  var loadTask, previewTask: Task<Void, Never>?
  var busy = false
  var reloadAction: (() -> Void)?
  init(_ title: String, _ chat: String, _ server: any ProjectReader, _ workspace: Workspace) {
    self.chat = chat
    remote = server
    self.workspace = workspace
    let s = workspace.s
    self.s = s
    let name = workspace.shell.chats.first { $0.id == chat }?.title ?? ""
    titleLabel = s.label(
      title + "  ·  " + name + (server is FixtureServer ? "  ·  Sample" : ""), 2, nil, .semibold)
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
  func dismiss() {
    revision += 1
    removeFromSuperview()
    workspace?.inspector = nil
    workspace?.needsLayout = true
  }
  func show(_ value: String) {
    let result = NSMutableAttributedString()
    for line in value.prefix(250000).split(separator: "\n", omittingEmptySubsequences: false) {
      result.append(
        NSAttributedString(
          string: String(line) + "\n",
          attributes: [
            .font: s.font(-2, mono: true),
            .foregroundColor: line.hasPrefix("+") ? s.green : line.hasPrefix("-") ? s.red : s.text,
          ]))
    }
    let text = detail.documentView as? NSTextView
    text?.textStorage?.setAttributedString(result)
    text?.scrollToBeginningOfDocument(nil)
  }
  func reset() {
    revision += 1
    doc.subviews = []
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
      render(try await remote.checkout(root))
    }
  }
  func render(_ value: Checkout) {
    guard value.isRepo else {
      status.stringValue = "No repository in this folder"
      return
    }
    let files = value.workingTree.files
    staged.formIntersection(files.map(\.path))
    let branch = value.refName ?? "Detached HEAD"
    status.stringValue =
      branch
      + (value.workingTree.filesOmitted == true
        ? " · File list omitted by server" : " · \(files.count) changed files")
    let canWrite =
      remote is RemoteServer && workspace?.permissions.contains("source-control:write") == true
      && value.refName != nil
    let commit = s.button("Commit selected…") { [weak self] in
      guard let self, !busy, !staged.isEmpty else { return }
      let paths = staged.sorted()
      prompt("Commit to " + branch, cwd + "\n" + paths.joined(separator: "\n"), submit: "Commit") {
        [weak self] message in self?.performGit(branch, message, paths)
      }
    }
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
      check.state = staged.contains(file.path) ? .on : .off
      let button = s.button(file.path + "   +\(file.insertions) −\(file.deletions)") {
        [weak self] in self?.diff(file.path)
      }
      button.alignment = .left
      button.lineBreakMode = .byTruncatingMiddle
      row.subviews = [check, button]
      doc.addSubview(row)
    }
    if let pr = value.pr, pr.state == "open" {
      let open = s.button("Open pull request") { Self.openPR(pr.url) }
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
      create.isBordered = true
      controls.addArrangedSubview(create)
    }
    needsLayout = true
    if let first = files.first { diff(first.path) }
  }
  static func openPR(_ raw: String) {
    if let url = webAddress(raw) { NSWorkspace.shared.open(url) }
  }
  func performGit(_ branch: String, _ message: String?, _ paths: [String]?) {
    guard let remote = remote as? RemoteServer, !busy, workspace?.connected == true else { return }
    let count = paths?.count ?? 0
    status.stringValue =
      message == nil
      ? "Creating the pull request for \(branch)…"
      : "Committing \(count) \(count == 1 ? "file" : "files") to \(branch)…"
    run { [self] in
      if let url = try await remote.git(cwd, branch: branch, message: message, paths: paths) {
        Self.openPR(url)
      }
      staged.removeAll()
      reset()
      render(try await remote.checkout(cwd))
    }
  }
  @objc func stage(_ check: NSButton) {
    guard let path = check.identifier?.rawValue else { return }
    staged.formSymmetricDifference([path])
    (controls.arrangedSubviews.first as? NSButton)?.isEnabled = !staged.isEmpty
  }
  func diff(_ path: String) {
    revision += 1
    for row in doc.subviews {
      let selected = row.subviews.first?.identifier?.rawValue == path
      row.paint(selected ? s.accent.withAlphaComponent(0.14) : .clear, s.terminal ? 0 : 6)
    }
    let token = revision
    show("Loading " + path + "…")
    previewTask = Task {
      do {
        let result = try await remote.patch(cwd, path: path)
        if revision == token { show(result.isEmpty ? "No preview for " + path : result) }
      } catch {
        if revision == token, !Task.isCancelled {
          show("Could not load " + path + "\n\n" + error.localizedDescription)
        }
      }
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
      if row.subviews.count == 2 {
        row.put(row.subviews[0], 0, 2, 24, 26)
        row.put(row.subviews[1], 26, 2, row.bounds.width - 26, 26)
      }
    }
    put(detail, 1, top + l + 6, w - 2, h - top - l - 7)
  }
}
