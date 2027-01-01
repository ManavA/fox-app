import AppKit
import FoxKit
import UniformTypeIdentifiers

extension Workspace {
  func inspectFiles(path: String? = nil, line: Int? = nil, chat: String? = nil) {
    let target = restoringInspector?.chatID ?? chat ?? commandChat?.id ?? draftWithProject?.id
    if restoringInspector == nil, inspector?.chat == target, let files = inspector?.files {
      files.reload(path: path, line: line)
      return
    }
    guard let remote = server(for: target) as? any ProjectFilesReader, let panel = inspector("Files", chatID: target) else { return }
    let files = ProjectFilesView(remote, chat: panel.chat, style: s,
      local: facts(for: target).destination?.local == true, writer: fileWriter(remote, chat: target))
    files.favorite = p.favoriteDraftEditor
    files.folded = p.hidesFileTree == true
    files.fileTreeChoice = { [weak self] hidden in
      guard let self else { return }
      p.hidesFileTree = hidden
      changed?()
    }
    let chat = panel.chat
    files.showInBrowser = filePageOpener(chat: chat)
    files.editorWriteBlock = { [weak self] in self?.fileEditorWriteBlock(chat) }
    files.addToChat = { [weak self] in self?.addFileToChat($0, chat: chat) }
    files.checkRows = { [weak self, weak panel] in panel.flatMap { self?.drafts[$0.chat]?.visible?.transcript.items } ?? [] }
    panel.files = files
    panel.addSubview(files)
    panel.status.isHidden = true
    panel.needsLayout = true
    panel.reloadAction = { [weak files] in files?.reload() }
    if !panel.waitsForConnection() { files.reload(path: path, line: line) }
  }

  /// `nil` where Fox has no browser pane.
  func filePageOpener(chat: String) -> ((String) -> Void)? {
    #if FOX_STORE
      return nil
    #else
      guard !live || allowsWorkspaceOperation("preview:operate") else { return nil }
      return { [weak self] path in self?.openFileInBrowser(path, chat: chat) }
    #endif
  }

  /// `nil` where this computer lets the person only read.
  func fileWriter(_ reader: any ProjectFilesReader, chat: String?) -> (any ProjectFileWriter)? {
    guard mayOperate(chat), !live || facts(for: chat).permissions.contains("filesystem:write") else { return nil }
    return reader as? any ProjectFileWriter
  }

  /// The file under the pointer, else the one that is open. `false` where no file is shown.
  @discardableResult func openInspectedFile() -> Bool {
    if let files = inspector?.files { return files.openPointedFile() }
    return inspector?.openPointedFile() ?? false
  }

  func fileEditorWriteBlock(_ chat: String?) -> String? {
    guard live, facts(for: chat).destination?.local != true else { return nil }
    return chat.flatMap { chatWriteBlock($0) } ?? (mayOperate(chat) ? nil : waitingWords(for: chat))
  }

  func openInEditor(_ path: String, line: Int?, cwd: String, chat: String?) {
    guard let server = server(for: chat) as? any ProjectFilesReader else { return }
    if let block = fileEditorWriteBlock(chat) { report(block); return }
    let local = facts(for: chat).destination?.local == true, favorite = p.favoriteDraftEditor
    let edit = chat.flatMap { FileEdit.pending(path, chat: $0) }
    Task { [weak self] in
      var editor = EditorChoice.remembered(server, favorite: favorite)
      if editor == nil, let remote = server as? RemoteServer { editor = await EditorChoice.ask(remote, favorite: favorite) }
      do {
        try await edit?.saveBeforeOpening()
        if let block = self?.fileEditorWriteBlock(chat) { self?.report(block); return }
        if editor == nil, local {
          let url = URL(filePath: cwd, directoryHint: .isDirectory).appending(path: path)
          if !Outside.open(url) { self?.report(NativeStrings.text("Could not open this file.")) }
        } else {
          try await server.openProjectFile(cwd: cwd, path: path, line: line, editor: editor?.id ?? "vscode")
        }
      } catch { self?.report(error.localizedDescription) }
    }
  }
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

final class ProjectFilesView: Surface, NSOutlineViewDataSource, NSOutlineViewDelegate, NSSearchFieldDelegate, NSTextViewDelegate {
  static let referenceType = NSPasteboard.PasteboardType("com.foxapp.workspace-file")
  let remote: any ProjectFilesReader
  let chat: String
  let local: Bool
  private let writer: (any ProjectFileWriter)?
  private let contentsOnly: Bool
  private var style: Style
  private(set) var cwd = ""
  private var root = [FileNode]()
  private var changed = Set<String>()
  private var staged = Set<String>()
  private(set) var load: Task<Void, Never>?
  private(set) var preview: Task<Void, Never>?
  private var expansions = [String: Task<Void, Never>]()
  private(set) var selectedPath: String?
  private var selectedLine: Int?
  private var displayedSource: (text: String, language: String)?
  private(set) var edit: FileEdit?
  private let edits = UndoManager()
  private var paints: Task<Void, Never>?
  private var editor: EditorChoice?
  var favorite: String? { didSet { nameEditor() } }
  private let search = LiteralSearchField()
  let tree = FileTree()
  private(set) lazy var viewer = FileViewer(style)
  private let back: ActionButton
  private(set) var reading = false
  private(set) var disconnected = false
  private let listing = OverlayScroll()
  var checkRows: (() -> [ChatMessage])?
  let source = SourceText()
  /// The choice for this pane. Without one the setting of the app counts.
  var wrapChoice: Bool?
  var wraps: Bool { wrapChoice ?? style.wordWrap }
  var folded = false
  var fileTreeChoice: ((Bool) -> Void)?

  func setFileTreeHidden(_ hidden: Bool) {
    folded = hidden
    fileTreeChoice?(hidden)
    needsLayout = true
  }
  var clipboard = NSPasteboard.general
  var addToChat: ((String) -> Void)?
  var editorWriteBlock: () -> String? = { nil }
  var choosePlace: (([String]) -> URL?)?
  private(set) lazy var more: ActionButton = style.button(NativeStrings.text("File actions"), "ellipsis") { [weak self] in
    guard let self else { return }
    toolbarFileMenu().popUp(positioning: nil, at: NSPoint(x: 0, y: more.bounds.maxY), in: more)
  }
  func toolbarFileMenu() -> NSMenu {
    let selected = tree.selectedRowIndexes
    if !selected.isEmpty, !(alone && reading) { return fileMenu(selected.compactMap(path(atRow:))) }
    return fileMenu(selectedPath.map { [$0] } ?? [])
  }

  lazy var editors: () -> [EditorChoice] = { [remote] in EditorChoice.offered(remote) }
  private(set) lazy var detail = OverlayScroll.forText(source, wrap: style.wordWrap)

  func refreshDiagnostics() {
    guard let path = selectedPath, !cwd.isEmpty else {
      source.diagnostics = [:]
      return
    }
    source.diagnostics = CapturedDiagnostic.inChecks(checkRows?() ?? [], root: cwd)[path] ?? [:]
  }
  let image = NSImageView()
  private let status: NSTextField
  private let open: ActionButton
  let globe: ActionButton
  /// Shows a page, PDF or drawing in the browser pane.
  var showInBrowser: ((String) -> Void)? { didSet { needsLayout = true } }
  let keep, take: ActionButton

  init(_ remote: any ProjectFilesReader, chat: String, style: Style, local: Bool, contentsOnly: Bool = false,
    writer: (any ProjectFileWriter)? = nil)
  {
    self.remote = remote
    self.chat = chat
    self.style = style
    self.local = local
    self.writer = writer
    self.contentsOnly = contentsOnly
    status = style.label("", -2, style.muted)
    open = style.button(EditorChoice.title(nil, local: local)) {}
    globe = style.button(NativeStrings.text("Show in Browser"), "globe") {}
    keep = style.button(NativeStrings.text("Keep mine")) {}
    take = style.button(NativeStrings.text("Use the new one")) {}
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
    tree.allowsMultipleSelection = true
    tree.menu = FileListMenu(self)
    tree.setDraggingSourceOperationMask(.copy, forLocal: true)
    listing.documentView = tree
    listing.hasVerticalScroller = true
    detail.hasVerticalScroller = true
    source.isEditable = false
    source.isRichText = false
    source.allowsUndo = true
    source.isAutomaticQuoteSubstitutionEnabled = false
    source.isAutomaticDashSubstitutionEnabled = false
    source.isAutomaticTextReplacementEnabled = false
    source.isAutomaticSpellingCorrectionEnabled = false
    source.isContinuousSpellCheckingEnabled = false
    source.isGrammarCheckingEnabled = false
    source.isAutomaticDataDetectionEnabled = false
    source.isAutomaticLinkDetectionEnabled = false
    source.layoutManager?.allowsNonContiguousLayout = true
    source.delegate = self
    source.setAccessibilityLabel(NativeStrings.text("Text of the file"))
    source.saveNow = { [weak self] in self?.edit?.save() }
    source.leave = { [weak self] in self?.leaveText() }
    source.focused = { [weak self] in self?.textFocus($0) }
    keep.run = { [weak self] in self?.edit?.keepMine() }
    take.run = { [weak self] in self?.takeNew() }
    [keep, take].forEach { $0.isHidden = true }
    image.imageScaling = .scaleProportionallyUpOrDown
    open.run = { [weak self] in self?.openFile() }
    open.isEnabled = false
    globe.run = { [weak self] in
      if let self, let selectedPath { showInBrowser?(selectedPath) }
    }
    back.imagePosition = .imageLeading
    back.run = { [weak self] in self?.leaveFile() }
    subviews = [search, back, listing, detail, image, viewer, status, open, globe, keep, take, more]
    image.isHidden = true
    viewer.isHidden = true
    apply(style)
  }

  required init?(coder: NSCoder) { fatalError() }
  deinit { load?.cancel(); preview?.cancel(); paints?.cancel(); expansions.values.forEach { $0.cancel() } }

  func apply(_ style: Style) {
    let before = wraps
    self.style = style
    if wraps != before { detail.setWordWrap(wraps) }
    more.contentTintColor = style.muted
    viewer.apply(style)
    back.contentTintColor = style.text
    tree.backgroundColor = style.panel
    status.textColor = style.muted
    [open, globe, keep, take].forEach { $0.contentTintColor = style.text }
    source.backgroundColor = style.canvas
    tree.reloadData()
    if edit != nil { source.use(style); colour() } else if let displayedSource { showSource(displayedSource.text, language: displayedSource.language) }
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

  static func isPage(_ path: String?) -> Bool {
    ["html", "htm", "pdf", "svg"].contains(((path ?? "") as NSString).pathExtension.lowercased())
  }

  private func lookAtRow() {
    guard let node = tree.item(atRow: tree.selectedRow) as? FileNode, node.entry.kind == "file" else { return }
    if selectedPath != node.entry.path { showFile(node.entry.path) } else { reading = true; needsLayout = true }
  }

  func path(atRow row: Int) -> String? {
    guard let node = tree.item(atRow: row) as? FileNode, node.entry.kind == "file" else { return nil }
    return node.entry.path
  }

  func say(_ words: String) { status.stringValue = words; status.toolTip = words }

  @objc private func clickedRow() { if tree.clickedRow >= 0 { lookAtRow() } }

  private func leaveFile() {
    edit?.save()
    if folded, bounds.width >= 640 { setFileTreeHidden(false) } else { reading = false }
    needsLayout = true
    window?.makeFirstResponder(tree)
  }

  override func cancelOperation(_ sender: Any?) { if alone, reading { leaveFile() } }

  func outlineViewSelectionDidChange(_ notification: Notification) {
    guard !alone, tree.selectedRowIndexes.count == 1, let node = tree.item(atRow: tree.selectedRow) as? FileNode, node.entry.kind == "file" else { return }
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
    letGo()
    selectedPath = path
    selectedLine = line
    displayedSource = nil
    source.numbered = false
    source.string = ""
    image.image = nil
    image.isHidden = true
    viewer.clear()
    viewer.isHidden = true
    detail.isHidden = false
    reading = true
    needsLayout = true
    status.stringValue = path
    open.isEnabled = true
    nameEditor()
    if FileViewer.shows(path) {
      detail.isHidden = true
      viewer.isHidden = false
      viewer.open(path, cwd: cwd, chat: chat, local: local, from: remote)
      return
    }
    let ext = (path as NSString).pathExtension
    let language = Style.highlightLanguage(forPath: path)
    refreshDiagnostics()
    preview = Task { [weak self, remote, writer, chat] in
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
          if self?.writer != nil, let waiting = FileEdit.pending(path, chat: chat) {
            guard let self, !Task.isCancelled else { return }
            displayedSource = (waiting.text, language)
            beginEditing(waiting, language: language)
            return
          }
          let file: EditableFile
          if let writer { file = try await writer.editableFile(path, chat: chat) } else {
            let read = try await remote.projectFile(path, chat: chat)
            file = EditableFile(text: read.text, truncated: read.truncated)
          }
          guard let self, !Task.isCancelled else { return }
          guard file.exists else {
            status.stringValue = NativeStrings.text("This file is no longer in the folder.")
            return
          }
          displayedSource = (file.text, language)
          let edits = writer != nil && !path.hasPrefix("/") && !file.truncated && !file.readOnly && file.text.utf16.count <= Self.limit
          if edits, let writer, !["md", "markdown"].contains(ext.lowercased()) || line != nil {
            beginEditing(FileEdit(path, chat: chat, text: file.text, writer: writer), language: language)
          } else {
            showSource(file.text, language: language)
            if edits, let writer {
              source.clicked = { [weak self] in self?.editMarkdown(at: $0, writer: writer) }
            }
          }
          if file.truncated { status.stringValue = path + " · " + NativeStrings.text("Truncated") }
        }
      } catch {
        if !Task.isCancelled { self?.status.stringValue = error.localizedDescription }
      }
    }
  }

  private static let limit = 250_000

  func openFile() { if let selectedPath { openFile(selectedPath, line: line) } }

  func openFile(_ path: String, line: Int?, editor: EditorChoice? = nil) {
    guard !cwd.isEmpty else { return }
    if let block = editorWriteBlock() { say(block); return }
    let choice = editor ?? self.editor
    let edit = fileEdit(path)
    Task { [weak self, remote, cwd, local] in
      do {
        try await edit?.saveBeforeOpening()
        if let block = self?.editorWriteBlock() { self?.say(block); return }
        if local, choice == nil || !Self.isText(path) {
          let url = URL(filePath: cwd, directoryHint: .isDirectory).appending(path: path)
          if !Outside.open(url) { self?.say(NativeStrings.text("Could not open this file.")) }
        } else {
          try await remote.openProjectFile(cwd: cwd, path: path, line: line, editor: choice?.id ?? "vscode")
        }
      } catch { self?.say(error.localizedDescription) }
    }
  }

  func openPointedFile() -> Bool {
    if !listing.isHidden, let window {
      let point = tree.convert(window.mouseLocationOutsideOfEventStream, from: nil)
      if tree.visibleRect.contains(point), let node = tree.item(atRow: tree.row(at: point)) as? FileNode, node.entry.kind == "file" {
        openFile(node.entry.path, line: node.entry.path == selectedPath ? line : nil)
        return true
      }
    }
    guard selectedPath != nil else { return false }
    openFile()
    return true
  }

  /// The line of the caret, or the one the file was opened at.
  var line: Int? {
    guard source.numbered, !detail.isHidden else { return selectedLine }
    return source.lineNumber(at: source.selectedRange().location)
  }

  static func isText(_ path: String) -> Bool {
    if FileViewer.shows(path) { return false }
    return UTType(filenameExtension: (path as NSString).pathExtension).map { !$0.conforms(to: .image) || $0.conforms(to: .svg) } ?? true
  }

  private func nameEditor() {
    guard let remote = remote as? RemoteServer else { return }
    editor = EditorChoice.remembered(remote, favorite: favorite)
    titleOpen()
    guard editor == nil else { return }
    Task { [weak self, favorite] in
      let choice = await EditorChoice.ask(remote, favorite: favorite)
      guard let self, let choice else { return }
      editor = choice
      titleOpen()
    }
  }

  private func titleOpen() {
    var title = EditorChoice.title(editor, local: local)
    if local, let selectedPath, !Self.isText(selectedPath) || editor == nil {
      let url = URL(filePath: cwd, directoryHint: .isDirectory).appending(path: selectedPath)
      if let app = NSWorkspace.shared.urlForApplication(toOpen: url) {
        title = NativeStrings.text("Open in %@").replacingOccurrences(of: "%@", with: FileManager.default.displayName(atPath: app.path)
          .replacingOccurrences(of: ".app", with: ""))
      }
    }
    guard open.title != title else { return }
    open.title = title
    open.setAccessibilityLabel(title)
    needsLayout = true
  }

  private func showSource(_ text: String, language: String) {
    source.isEditable = false
    source.clicked = nil
    if ["md", "markdown"].contains(language.lowercased()), selectedLine == nil {
      let item = ChatMessage.outgoing(id: "markdown-file", text: String(text.prefix(Self.limit)), attachments: [])
      source.numbered = false
      source.textStorage?.setAttributedString(style.rich(item, asMarkdown: true))
      source.scrollToBeginningOfDocument(nil)
      return
    }
    setText(String(text.prefix(Self.limit)).replacingOccurrences(of: "\r\n", with: "\n"), language: language)
    if let selectedLine { source.show(line: selectedLine) } else { source.scrollToBeginningOfDocument(nil) }
  }

  private func setText(_ text: String, language: String) {
    source.use(style)
    source.textStorage?.setAttributedString(NSAttributedString(string: text, attributes: source.typingAttributes))
    source.numbered = true
    source.measure()
    source.setSelectedRange(NSRange(location: 0, length: 0))
    colour()
  }

  /// Colours follow the text. They never change a character and are no undo step.
  private func colour() {
    guard source.numbered, let storage = source.textStorage, let language = displayedSource?.language else { return }
    let coloured = style.highlight(storage.string, language: language)
    guard coloured.length == storage.length else { return }
    storage.beginEditing()
    coloured.enumerateAttributes(in: NSRange(location: 0, length: coloured.length)) { values, range, _ in
      storage.setAttributes(values, range: range)
    }
    storage.endEditing()
  }

  private func beginEditing(_ next: FileEdit, language: String) {
    edit = next
    edits.removeAllActions()
    setText(next.text, language: language)
    source.clicked = nil
    source.isEditable = true
    if let selectedLine { source.show(line: selectedLine) } else { source.scrollToBeginningOfDocument(nil) }
    next.changed = { [weak self, weak next] in if let next { self?.showState(next) } }
    showState(next)
  }

  /// A click in the page of a Markdown file opens its text at the same words.
  private func editMarkdown(at place: Int, writer: any ProjectFileWriter) {
    guard let path = selectedPath, let shown = displayedSource else { return }
    let page = source.string as NSString
    let paragraph = page.substring(with: page.paragraphRange(for: NSRange(location: min(place, page.length), length: 0)))
      .trimmingCharacters(in: .whitespacesAndNewlines)
    let next = FileEdit(path, chat: chat, text: shown.text, writer: writer)
    beginEditing(next, language: shown.language)
    let words = paragraph.split(separator: " ").map(String.init)
    let found = (1...max(1, min(words.count, 6))).reversed().lazy.compactMap { count in
      next.text.range(of: words.prefix(count).joined(separator: " "))
    }.first
    if let found { source.show(line: source.lineNumber(at: NSRange(found, in: next.text).location)) }
    window?.makeFirstResponder(source)
  }

  private func leaveText() {
    guard let edit else { cancelOperation(nil); return }
    if selectedLine == nil, let shown = displayedSource, ["md", "markdown"].contains(shown.language.lowercased()) {
      edit.save()
      if case .conflict = edit.state { return }
      let text = edit.text
      letGo()
      displayedSource = (text, shown.language)
      showSource(text, language: shown.language)
      if let writer { source.clicked = { [weak self] in self?.editMarkdown(at: $0, writer: writer) } }
      window?.makeFirstResponder(source)
      return
    }
    if alone { leaveFile() } else { edit.save(); window?.makeFirstResponder(contentsOnly ? nil : tree) }
  }

  private func letGo() {
    paints?.cancel()
    edit?.save()
    edit?.changed = nil
    edit = nil
    edits.removeAllActions()
    source.isEditable = false
    source.clicked = nil
    [keep, take].forEach { $0.isHidden = true }
    open.isHidden = false
  }

  private func textFocus(_ here: Bool) {
    guard let edit else { return }
    guard here else { edit.save(); return }
    Task { [weak self] in
      guard let text = await edit.refresh(), let self, self.edit === edit else { return }
      let line = source.lineNumber(at: source.selectedRange().location)
      edits.removeAllActions()
      displayedSource?.text = text
      setText(text, language: displayedSource?.language ?? "")
      source.show(line: line)
    }
  }

  private func takeNew() {
    guard let edit, let text = edit.useNew() else { return }
    source.breakUndoCoalescing()
    let whole = NSRange(location: 0, length: (source.string as NSString).length)
    guard source.shouldChangeText(in: whole, replacementString: text) else { return }
    source.textStorage?.replaceCharacters(in: whole, with: NSAttributedString(string: text, attributes: source.typingAttributes))
    source.didChangeText()
    source.breakUndoCoalescing()
  }

  func undoManager(for view: NSTextView) -> UndoManager? { edits }

  func textDidChange(_ notification: Notification) {
    guard let edit else { return }
    edit.type(source.string)
    source.diagnostics = [:]
    paints?.cancel()
    paints = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(200))
      if !Task.isCancelled { self?.colour() }
    }
  }

  private func showState(_ edit: FileEdit) {
    let words: String
    var asks = false, gone = false
    switch edit.state {
    case .saved: words = edit.path
    case .waiting, .saving: words = edit.path + " · " + NativeStrings.text("Edited")
    case .conflict(let missing):
      asks = true
      gone = missing
      words = NativeStrings.text(gone ? "This file is no longer in the folder." : "This file changed on disk.")
    case .failed(let reason): words = NativeStrings.text("Not saved.") + " " + reason
    }
    status.stringValue = words
    status.toolTip = words
    if asks, keep.isHidden { NSAccessibility.post(element: status, notification: .announcementRequested, userInfo: [.announcement: words]) }
    keep.isHidden = !asks
    take.isHidden = !asks || gone
    needsLayout = true
  }

  override func viewWillMove(toWindow next: NSWindow?) {
    super.viewWillMove(toWindow: next)
    if next == nil { edit?.save() }
  }

  /// A narrow panel shows the list or the file, never both.
  private var alone: Bool { !contentsOnly && (bounds.width < 640 || folded && reading) }

  override func layout() {
    super.layout()
    let w = bounds.width, h = bounds.height
    let file = alone && reading
    listing.isHidden = contentsOnly || file
    search.isHidden = contentsOnly || file
    back.isHidden = !file
    let split = contentsOnly ? 12 : alone ? (file ? 7 : w) : min(260, floor(w * 0.32))
    let top: CGFloat = contentsOnly ? 12 : 36
    more.isHidden = contentsOnly
    put(search, 12, 3, w - 50, 26)
    put(more, w - 34, 3, 26, 26)
    put(back, 8, 3, back.intrinsicContentSize.width + 8, 26)
    put(listing, 6, top, (alone ? w - 6 : split) - 6, h - top - 36)
    put(viewer, split + 4, top + 3, max(0, w - split - 15), h - top - 42)
    let asks = !keep.isHidden
    let block = editorWriteBlock()
    open.isEnabled = selectedPath != nil && block == nil
    open.toolTip = block
    open.isHidden = asks || alone && !reading
    globe.isHidden = open.isHidden || showInBrowser == nil || !Self.isPage(selectedPath)
    let side: CGFloat = globe.isHidden ? 0 : 30
    let keepWidth = ceil(keep.intrinsicContentSize.width) + 12
    let takeWidth = take.isHidden ? 0 : ceil(take.intrinsicContentSize.width) + 12
    let answers = keepWidth + takeWidth + (take.isHidden ? 0 : 6)
    let stacks = asks && w < answers + ceil(status.intrinsicContentSize.width) + 28
    let foot: CGFloat = stacks ? 62 : 36
    put(detail, split, top, max(0, w - split - 7), h - top - foot)
    put(image, split + 4, top + 3, max(0, w - split - 15), h - top - 42)
    let openWidth = ceil(open.intrinsicContentSize.width) + 12
    let actionWidth = stacks ? 0 : asks ? answers : openWidth + side
    let tall = ceil(status.intrinsicContentSize.height)
    put(status, 12, h - foot + 5 + floor((24 - tall) / 2), w - actionWidth - 28, tall)
    put(open, w - openWidth - 5, h - 31, openWidth, 24)
    put(globe, w - openWidth - 33, h - 31, 26, 24)
    put(take, w - takeWidth - 5, h - 31, takeWidth, 24)
    put(keep, w - answers - 5, h - 31, keepWidth, 24)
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
