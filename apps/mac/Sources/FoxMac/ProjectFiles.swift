import AppKit
import FoxKit
import UniformTypeIdentifiers

extension Workspace {
  func inspectFiles(path: String? = nil, line: Int? = nil, chat: String? = nil) {
    let target = chat ?? contextChat?.id
    if inspector?.chat == target, let files = inspector?.files {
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
    files.reload(path: path, line: line)
  }

  func openInspectedFile() { inspector?.files?.openFile() }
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
  let tree = NSOutlineView()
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
    tree.rowHeight = 25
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
    subviews = [search, listing, detail, image, status, open]
    image.isHidden = true
    apply(style)
  }

  required init?(coder: NSCoder) { fatalError() }
  deinit { load?.cancel(); preview?.cancel(); expansions.values.forEach { $0.cancel() } }

  func apply(_ style: Style) {
    if self.style.wordWrap != style.wordWrap { detail.setWordWrap(style.wordWrap) }
    self.style = style
    tree.backgroundColor = style.panel
    status.textColor = style.muted
    open.contentTintColor = style.text
    (detail.documentView as? NSTextView)?.backgroundColor = style.canvas
    tree.reloadData()
    if let (source, language) = displayedSource { showSource(source, language: language) }
  }

  func reload(path: String? = nil, line: Int? = nil) {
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
    let cell = style.label(name + (indexed ? "   S" : modified ? "   M" : ""), -2)
    cell.font = style.font(-2, folder ? .medium : .regular)
    cell.textColor = entry.ignored == true ? style.muted : style.text
    cell.toolTip = path
    cell.setAccessibilityLabel(name + (indexed ? ", staged" : modified ? ", modified" : ""))
    return cell
  }

  func outlineViewSelectionDidChange(_ notification: Notification) {
    guard let node = tree.item(atRow: tree.selectedRow) as? FileNode, node.entry.kind == "file" else { return }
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
    detail.isHidden = false
    status.stringValue = path
    open.isEnabled = true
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

  override func layout() {
    super.layout()
    let w = bounds.width, h = bounds.height
    search.isHidden = contentsOnly
    listing.isHidden = contentsOnly
    let split = contentsOnly ? 12 : min(190, floor(w * 0.37))
    let top: CGFloat = contentsOnly ? 12 : 36
    put(search, 12, 3, w - 24, 26)
    put(listing, 6, top, split - 6, h - top - 36)
    put(detail, split, top, w - split - 7, h - top - 36)
    put(image, split + 4, top + 3, w - split - 15, h - top - 42)
    let actionWidth = ceil(open.intrinsicContentSize.width) + 12
    put(status, 12, h - 31, w - actionWidth - 28, 24)
    put(open, w - actionWidth - 5, h - 31, actionWidth, 24)
  }
}
