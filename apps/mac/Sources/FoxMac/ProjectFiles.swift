import AppKit
import FoxKit
import UniformTypeIdentifiers

extension Workspace {
  func inspectFiles(path: String? = nil, line: Int? = nil, chat: String? = nil) {
    let target = restoringInspector?.chatID ?? chat ?? contextChat?.id
    if restoringInspector == nil, inspector?.chat == target, let files = inspector?.files {
      files.reload(path: path, line: line)
      return
    }
    guard let remote = server(for: target) as? any ProjectFilesReader, let panel = inspector("Files", chatID: chat) else { return }
    let files = ProjectFilesView(remote, chat: panel.chat, style: s,
      local: facts(for: target).destination?.local == true)
    panel.files = files
    panel.addSubview(files)
    panel.status.isHidden = true
    panel.reloadAction = { [weak files] in files?.reload() }
    if !panel.waitsForConnection() { files.reload(path: path, line: line) }
  }

  func openInspectedFile() { inspector?.files?.openFile() }
}

/// Space shows the file of the row, or opens the folder. Return goes into the file.
final class FileTree: NSOutlineView {
  var look: (() -> Void)?

  override func keyDown(with event: NSEvent) {
    guard event.keyCode == 49 || event.keyCode == 36, let item = item(atRow: selectedRow) else { return super.keyDown(with: event) }
    if !isExpandable(item) { look?() } else if isItemExpanded(item) { collapseItem(item) } else { expandItem(item) }
  }
}

private final class FileNode: NSObject {
  let entry: ProjectFileEntry
  var children: [FileNode]?

  init(_ entry: ProjectFileEntry) { self.entry = entry }
}

final class ProjectFilesView: Surface, NSOutlineViewDataSource, NSOutlineViewDelegate, NSSearchFieldDelegate {
  static let referenceType = NSPasteboard.PasteboardType("com.foxapp.workspace-file")
  private let remote: any ProjectFilesReader
  private let chat: String
  private let local: Bool
  private let contentsOnly: Bool
  private var style: Style
  private var cwd = ""
  private var root = [FileNode]()
  private var changed = Set<String>()
  private var staged = Set<String>()
  private(set) var load: Task<Void, Never>?
  private(set) var preview: Task<Void, Never>?
  private var expansions = [String: Task<Void, Never>]()
  private var selectedPath: String?
  private var selectedLine: Int?
  private var displayedSource: (String, String)?
  private let search = LiteralSearchField()
  let tree = FileTree()
  private(set) lazy var viewer = FileViewer(style)
  private let back: ActionButton
  private(set) var reading = false
  private(set) var disconnected = false
  private let listing = OverlayScroll()
  private lazy var detail = OverlayScroll.forText(wrap: style.wordWrap)
  let image = NSImageView()
  private let status: NSTextField
  private let open: ActionButton

  init(_ remote: any ProjectFilesReader, chat: String, style: Style, local: Bool, contentsOnly: Bool = false) {
    self.remote = remote
    self.chat = chat
    self.style = style
    self.local = local
    self.contentsOnly = contentsOnly
    status = style.label("", -2, style.muted)
    open = style.button(local ? NativeStrings.text("Open in Editor") : "Open in VS Code on Server") {}
    back = style.button(NativeStrings.text("Files"), "chevron.left") {}
    super.init(frame: .zero)
    search.placeholderString = NativeStrings.text("Search Files")
    search.setAccessibilityLabel(NativeStrings.text("Search Files"))
    search.delegate = self
    search.sendsSearchStringImmediately = true
    let column = NSTableColumn(identifier: .init("Files"))
    tree.addTableColumn(column)
    tree.outlineTableColumn = column
    tree.headerView = nil
    tree.delegate = self
    tree.dataSource = self
    tree.rowHeight = 24
    tree.target = self
    tree.action = #selector(clickedRow)
    tree.look = { [weak self] in self?.lookAtRow() }
    tree.setAccessibilityLabel("Project files")
    tree.setDraggingSourceOperationMask(.copy, forLocal: true)
    listing.documentView = tree
    listing.hasVerticalScroller = true
    detail.hasVerticalScroller = true
    (detail.documentView as? NSTextView)?.isEditable = false
    (detail.documentView as? NSTextView)?.setAccessibilityLabel("Source preview")
    image.imageScaling = .scaleProportionallyUpOrDown
    open.run = { [weak self] in self?.openFile() }
    open.isEnabled = false
    back.imagePosition = .imageLeading
    back.run = { [weak self] in self?.leaveFile() }
    subviews = [search, back, listing, detail, image, viewer, status, open]
    image.isHidden = true
    viewer.isHidden = true
    apply(style)
  }

  required init?(coder: NSCoder) { fatalError() }
  deinit { load?.cancel(); preview?.cancel(); expansions.values.forEach { $0.cancel() } }

  func apply(_ style: Style) {
    if self.style.wordWrap != style.wordWrap { detail.setWordWrap(style.wordWrap) }
    self.style = style
    viewer.apply(style)
    back.contentTintColor = style.text
    tree.backgroundColor = style.panel
    status.textColor = style.muted
    open.contentTintColor = style.text
    (detail.documentView as? NSTextView)?.backgroundColor = style.canvas
    tree.reloadData()
    if let (source, language) = displayedSource { showSource(source, language: language) }
  }

  func show(_ words: String) {
    load?.cancel()
    status.stringValue = words
  }

  func reload(path: String? = nil, line: Int? = nil) {
    disconnected = false
    load?.cancel()
    expansions.values.forEach { $0.cancel() }
    expansions.removeAll()
    let query = search.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    status.stringValue = "Loading files…"
    load = Task { [weak self, remote, chat] in
      do {
        if !query.isEmpty { try await Task.sleep(for: .milliseconds(120)) }
        guard let cwd = await remote.directory(chat) else { throw FoxClientError.disconnected }
        guard let self, !Task.isCancelled else { return }
        self.cwd = cwd
        if contentsOnly, let path {
          showFile(Self.relativePath(path, cwd: cwd), line: line)
          return
        }
        let result = try await remote.projectEntries(cwd: cwd, directory: nil, query: query)
        guard !Task.isCancelled else { return }
        root = result.entries.map(FileNode.init)
        tree.reloadData()
        status.stringValue = result.truncated ? "More files match. Refine your search." : ""
        if let path { showFile(Self.relativePath(path, cwd: cwd), line: line) }
        let checkout = try? await remote.checkout(cwd)
        guard !Task.isCancelled else { return }
        changed = Set(checkout?.workingTree.files.map(\.path) ?? [])
        if let remote = remote as? RemoteServer, let checkout, checkout.isRepo,
          let branch = checkout.refName
        {
          let paths = try? await remote.stagedPaths(in: checkout.workingTree.rootPath ?? cwd, branch: branch)
          guard !Task.isCancelled else { return }
          staged = paths ?? []
        }
        tree.reloadData(forRowIndexes: IndexSet(integersIn: 0..<tree.numberOfRows),
          columnIndexes: IndexSet(integer: 0))
      } catch {
        guard let self, !Task.isCancelled else { return }
        disconnected = error as? FoxClientError == .disconnected
        status.stringValue = error.localizedDescription
      }
    }
  }

  func controlTextDidChange(_ notification: Notification) { reload() }

  func outlineView(_ outlineView: NSOutlineView, numberOfChildrenOfItem item: Any?) -> Int {
    if let node = item as? FileNode { return node.children?.count ?? 0 }
    return root.count
  }

  func outlineView(_ outlineView: NSOutlineView, child index: Int, ofItem item: Any?) -> Any {
    if let node = item as? FileNode, let children = node.children { return children[index] }
    return root[index]
  }

  func outlineView(_ outlineView: NSOutlineView, isItemExpandable item: Any) -> Bool {
    (item as? FileNode)?.entry.kind == "directory"
  }

  func outlineView(_ outlineView: NSOutlineView, shouldExpandItem item: Any) -> Bool {
    guard let node = item as? FileNode, node.children == nil else { return true }
    let path = node.entry.path
    guard expansions[path] == nil else { return true }
    expansions[path] = Task { [weak self, weak node, remote, cwd] in
      do {
        let result = try await remote.projectEntries(cwd: cwd, directory: path, query: "")
        guard let self, let node, !Task.isCancelled else { return }
        expansions[path] = nil
        node.children = result.entries.map(FileNode.init)
        tree.reloadItem(node, reloadChildren: true)
        if result.truncated { status.stringValue = "This folder is large. Search to see more files." }
      } catch {
        guard let self, !Task.isCancelled else { return }
        expansions[path] = nil
        if let node { tree.collapseItem(node) }
        status.stringValue = error.localizedDescription
      }
    }
    return true
  }

  func outlineView(_ outlineView: NSOutlineView, viewFor tableColumn: NSTableColumn?, item: Any) -> NSView? {
    guard let node = item as? FileNode else { return nil }
    let entry = node.entry
    let path = entry.path
    let name = search.stringValue.isEmpty ? path.split(separator: "/").last.map(String.init) ?? path : path
    let folder = entry.kind == "directory"
    let modified = changed.contains(path)
    let indexed = staged.contains(path)
    let touched = modified || indexed || folder && changed.contains { $0.hasPrefix(path + "/") }
    let cell = FileCell(name, symbol: folder ? "folder" : Self.symbol(path), style: style,
      color: entry.ignored == true ? style.muted : touched ? style.blue : style.text)
    cell.toolTip = path
    cell.setAccessibilityElement(true)
    cell.setAccessibilityRole(.staticText)
    cell.setAccessibilityLabel(name + (indexed ? ", staged" : modified ? ", modified" : ""))
    return cell
  }

  static func symbol(_ path: String) -> String {
    let ending = (path as NSString).pathExtension.lowercased()
    return switch ending {
    case "md", "markdown", "txt", "rtf": "doc.plaintext"
    case "pdf", "doc", "docx", "pages": "doc.richtext"
    case "xls", "xlsx", "numbers", "csv": "tablecells"
    case "mp4", "m4v", "mov": "film"
    case "mp3", "m4a", "aac", "wav", "flac", "aif", "aiff": "waveform"
    case "png", "jpg", "jpeg", "gif", "svg", "webp", "heic", "avif", "tiff": "photo"
    case "json", "yaml", "yml", "toml", "plist": "curlybraces"
    case "sh", "zsh", "bash", "fish": "terminal"
    default: ending.isEmpty ? "doc" : "chevron.left.forwardslash.chevron.right"
    }
  }

  private func lookAtRow() {
    guard let node = tree.item(atRow: tree.selectedRow) as? FileNode, node.entry.kind == "file" else { return }
    if selectedPath != node.entry.path { showFile(node.entry.path) } else { reading = true; needsLayout = true }
  }

  @objc private func clickedRow() { if tree.clickedRow >= 0 { lookAtRow() } }

  private func leaveFile() {
    reading = false
    needsLayout = true
    window?.makeFirstResponder(tree)
  }

  override func cancelOperation(_ sender: Any?) { if alone, reading { leaveFile() } }

  func outlineViewSelectionDidChange(_ notification: Notification) {
    guard !alone, let node = tree.item(atRow: tree.selectedRow) as? FileNode, node.entry.kind == "file" else { return }
    showFile(node.entry.path)
  }

  func outlineView(_ outlineView: NSOutlineView, pasteboardWriterForItem item: Any) -> (any NSPasteboardWriting)? {
    guard let node = item as? FileNode, node.entry.kind == "file" else { return nil }
    let paste = NSPasteboardItem()
    paste.setPropertyList(["chat": chat, "path": node.entry.path], forType: Self.referenceType)
    return paste
  }

  static func relativePath(_ path: String, cwd: String) -> String {
    let root = cwd.replacingOccurrences(of: "\\", with: "/")
    let file = path.replacingOccurrences(of: "\\", with: "/")
    let prefix = root.hasSuffix("/") ? root : root + "/"
    return file.hasPrefix(prefix) ? String(file.dropFirst(prefix.count)) : file
  }

  private func showFile(_ path: String, line: Int? = nil) {
    preview?.cancel()
    selectedPath = path
    selectedLine = line
    displayedSource = nil
    (detail.documentView as? NSTextView)?.string = ""
    image.image = nil
    image.isHidden = true
    viewer.clear()
    viewer.isHidden = true
    detail.isHidden = false
    reading = true
    needsLayout = true
    status.stringValue = path
    open.isEnabled = true
    if FileViewer.shows(path) {
      detail.isHidden = true
      viewer.isHidden = false
      viewer.open(path, cwd: cwd, chat: chat, local: local, from: remote)
      return
    }
    let ext = (path as NSString).pathExtension
    preview = Task { [weak self, remote, chat] in
      do {
        let webImages: Set<String> = ["apng", "avif", "bmp", "gif", "heic", "jpeg", "jpg",
          "png", "svg", "tif", "tiff", "webp"]
        if webImages.contains(ext.lowercased()) || UTType(filenameExtension: ext)?.conforms(to: .image) == true {
          let data = try await remote.asset(["_tag": "workspace-file", "threadId": chat, "path": path])
          guard let self, !Task.isCancelled else { return }
          guard let picture = NSImage(data: data) else { throw FoxClientError.invalidFrame }
          image.image = picture
          image.setAccessibilityLabel(path)
          image.isHidden = false
          detail.isHidden = true
        } else {
          let file = try await remote.projectFile(path, chat: chat)
          guard let self, !Task.isCancelled else { return }
          displayedSource = (file.text, ext)
          showSource(file.text, language: ext)
          if file.truncated { status.stringValue = path + " · Truncated" }
        }
      } catch {
        if !Task.isCancelled { self?.status.stringValue = error.localizedDescription }
      }
    }
  }

  func openFile() {
    guard let path = selectedPath, !cwd.isEmpty else { return }
    if local {
      let url = URL(filePath: cwd, directoryHint: .isDirectory).appending(path: path)
      if !NSWorkspace.shared.open(url) { status.stringValue = "Could not open this file." }
    } else {
      Task { [weak self, remote, cwd, selectedLine] in
        do { try await remote.openProjectFile(cwd: cwd, path: path, line: selectedLine) }
        catch { self?.status.stringValue = error.localizedDescription }
      }
    }
  }

  private func showSource(_ source: String, language: String) {
    guard let text = detail.documentView as? NSTextView else { return }
    if ["md", "markdown"].contains(language), selectedLine == nil {
      let item = ChatMessage.outgoing(id: "markdown-file", text: String(source.prefix(250_000)), attachments: [])
      text.textStorage?.setAttributedString(style.rich(item, asMarkdown: true))
      text.scrollToBeginningOfDocument(nil)
      return
    }
    text.textStorage?.setAttributedString(Self.numbered(source, style: style, language: language))
    if let line = selectedLine, line > 0 {
      let value = text.string as NSString
      var offset = 0
      for _ in 1..<line where offset < value.length {
        offset = NSMaxRange(value.lineRange(for: NSRange(location: offset, length: 0)))
      }
      text.scrollRangeToVisible(NSRange(location: offset, length: 0))
    } else {
      text.scrollToBeginningOfDocument(nil)
    }
  }

  static func numbered(_ source: String, style: Style, language: String) -> NSAttributedString {
    let source = String(source.prefix(250_000)).replacingOccurrences(of: "\r\n", with: "\n")
    let highlighted = style.highlight(source, language: language)
    let lines = source.split(separator: "\n", omittingEmptySubsequences: false)
    let width = String(lines.count).count
    let result = NSMutableAttributedString()
    var offset = 0
    for (index, line) in lines.enumerated() {
      let number = String(index + 1)
      let prefix = String(repeating: " ", count: width - number.count) + number + "  "
      result.append(NSAttributedString(string: prefix,
        attributes: [.foregroundColor: style.muted, .font: style.font(-1, mono: true)]))
      let length = line.utf16.count + (index == lines.count - 1 ? 0 : 1)
      result.append(highlighted.attributedSubstring(from: NSRange(location: offset, length: length)))
      offset += length
    }
    return result
  }

  /// A narrow panel shows the list or the file, never both.
  private var alone: Bool { !contentsOnly && bounds.width < 640 }

  override func layout() {
    super.layout()
    let w = bounds.width, h = bounds.height
    let file = alone && reading
    listing.isHidden = contentsOnly || file
    search.isHidden = contentsOnly || file
    back.isHidden = !file
    let split = contentsOnly ? 12 : alone ? (file ? 7 : w) : min(260, floor(w * 0.32))
    let top: CGFloat = contentsOnly ? 12 : 36
    put(search, 12, 3, w - 24, 26)
    put(back, 8, 3, back.intrinsicContentSize.width + 8, 26)
    put(listing, 6, top, (alone ? w - 6 : split) - 6, h - top - 36)
    put(viewer, split + 4, top + 3, max(0, w - split - 15), h - top - 42)
    open.isHidden = alone && !reading
    put(detail, split, top, max(0, w - split - 7), h - top - 36)
    put(image, split + 4, top + 3, max(0, w - split - 15), h - top - 42)
    let actionWidth = ceil(open.intrinsicContentSize.width) + 12
    let tall = ceil(status.intrinsicContentSize.height)
    put(status, 12, h - 31 + floor((24 - tall) / 2), w - actionWidth - 28, tall)
    put(open, w - actionWidth - 5, h - 31, actionWidth, 24)
  }
}

private final class FileCell: NSTableCellView {
  private let symbol = NSImageView(), name: NSTextField

  init(_ text: String, symbol: String, style: Style, color: NSColor) {
    name = style.label(text, -2, color)
    super.init(frame: .zero)
    self.symbol.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: 12, weight: .regular))
    self.symbol.contentTintColor = style.muted
    self.symbol.imageScaling = .scaleProportionallyDown
    name.lineBreakMode = .byTruncatingMiddle
    subviews = [self.symbol, name]
  }

  required init?(coder: NSCoder) { fatalError() }

  override func layout() {
    super.layout()
    let tall = ceil(name.intrinsicContentSize.height)
    symbol.frame = NSRect(x: 0, y: floor((bounds.height - 14) / 2), width: 16, height: 14)
    name.frame = NSRect(x: 21, y: floor((bounds.height - tall) / 2), width: max(0, bounds.width - 23), height: tall)
  }
}
