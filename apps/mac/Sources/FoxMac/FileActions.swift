import AppKit
import Darwin
import FoxKit

/// What a person does with a file besides reading it, from one menu above the file and from its row in the list.
extension ProjectFilesView {
  /// The file of the row that was clicked, or all chosen files when it is one of them.
  func listMenu() -> NSMenu {
    let row = tree.clickedRow
    let selected = tree.selectedRowIndexes
    let rows = row < 0 || selected.contains(row) ? Array(selected) : [row]
    return fileMenu(rows.compactMap(path(atRow:)), inList: true)
  }

  func fileMenu(_ paths: [String], inList: Bool = false) -> NSMenu {
    let menu = NSMenu()
    menu.autoenablesItems = false
    menu.appearance = effectiveAppearance
    if let path = paths.first, paths.count == 1 {
      if inList { menu.chatAction("Open") { [weak self] in self?.reload(path: path) } }
      addEditors(to: menu, path)
      if local { menu.chatAction("Show in Finder") { [weak self] in
        guard let self else { return }
        Outside.showInFinder([URL(filePath: fullPath(path))])
      } }
      menu.chatAction("Copy path") { [weak self] in
        guard let self else { return }
        put(fullPath(path), said: "Path copied")
      }
      if Self.isText(path) { menu.chatAction("Copy contents") { [weak self] in self?.copyContents(path) } }
      if let addToChat { menu.chatAction("Add to chat") { addToChat(path) } }
    }
    if !paths.isEmpty {
      menu.chatAction(paths.count == 1 ? NativeStrings.text("Save a copy…") : said("Save %1$@ copies…", String(paths.count))) {
        [weak self] in self?.saveCopies(paths)
      }
    }
    if !inList {
      if !menu.items.isEmpty { menu.addItem(.separator()) }
      menu.chatAction("Wrap lines") { [weak self] in self?.toggleWrap() }
      menu.items.last?.state = wraps ? .on : .off
      if bounds.width >= 640 {
        menu.chatAction(folded ? "Show file list" : "Hide file list", enabled: folded || reading) { [weak self] in
          guard let self else { return }
          setFileTreeHidden(!folded)
        }
      }
    }
    return menu
  }

  private func addEditors(to menu: NSMenu, _ path: String) {
    let editors = editors()
    let block = editorWriteBlock()
    if editors.count <= 1 {
      if let editor = editors.first {
        menu.chatAction(EditorChoice.title(editor, local: local), enabled: block == nil) { [weak self] in self?.open(path, in: editor) }
        menu.items.last?.toolTip = block
      } else if let block {
        menu.chatAction(EditorChoice.title(nil, local: local), enabled: false) {}
        menu.items.last?.toolTip = block
      }
      return
    }
    let item = NSMenuItem(title: NativeStrings.text(local ? "Open in" : "Open on Server in"), action: nil, keyEquivalent: "")
    item.isEnabled = block == nil
    item.toolTip = block
    if block == nil {
      let choices = NSMenu()
      for editor in editors { choices.chatAction(editor.name) { [weak self] in self?.open(path, in: editor) } }
      item.submenu = choices
    }
    menu.addItem(item)
  }

  private func open(_ path: String, in editor: EditorChoice) {
    openFile(path, line: path == selectedPath ? line : nil, editor: editor)
  }

  func fileEdit(_ path: String) -> FileEdit? {
    if edit?.path == path { return edit }
    return FileEdit.pending(path, chat: chat)
  }

  func fullPath(_ path: String) -> String {
    if path.hasPrefix("/") || cwd.isEmpty { return path }
    let mark = cwd.hasPrefix("/") || !cwd.contains("\\") ? "/" : "\\"
    return cwd + (cwd.hasSuffix(mark) ? "" : mark) + path.replacingOccurrences(of: "/", with: mark)
  }

  private func put(_ text: String, said words: String) {
    clipboard.clearContents()
    clipboard.setString(text, forType: .string)
    say(NativeStrings.text(words))
  }

  private func copyContents(_ path: String) {
    if path == selectedPath, let edit { return put(edit.text, said: "Contents copied") }
    Task { [weak self, remote, chat] in
      do {
        let file = try await remote.projectFile(path, chat: chat)
        self?.put(file.text, said: file.truncated ? "This file is large. Only its first part was copied." : "Contents copied")
      } catch { self?.say(error.localizedDescription) }
    }
  }

  private func toggleWrap() {
    wrapChoice = !wraps
    detail.setWordWrap(wraps)
    source.measure()
  }

  @discardableResult func saveCopies(_ paths: [String]) -> Task<Void, Never> {
    let edits = Dictionary(paths.compactMap { path in fileEdit(path).map { (path, $0) } },
      uniquingKeysWith: { first, _ in first })
    return Task { [weak self, remote, cwd, chat] in
      guard let place = await self?.askPlace(paths) else { return }
      var saved = 0
      var keepStaging = false
      do {
        let single = paths.count == 1
        let accepted = single ? try SaveDestination(at: place) : nil
        let folder = single ? place.deletingLastPathComponent() : place
        let staging = folder.appending(path: ".fox-copy-" + UUID().uuidString, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: staging, withIntermediateDirectories: false,
          attributes: [.posixPermissions: 0o700])
        defer { if !keepStaging { try? FileManager.default.removeItem(at: staging) } }
        for path in paths {
          try await (edits[path] ?? self?.fileEdit(path))?.saveBeforeOpening()
          let name = (path as NSString).lastPathComponent
          self?.say(said("Saving %1$@…", name))
          let part = staging.appending(path: "download")
          try await remote.fetchFile(path, cwd: cwd, chat: chat, to: part) { _ in }
          if let accepted {
            guard try SaveDestination(at: place) == accepted else { throw CocoaError(.fileWriteFileExists) }
            if accepted == .missing { try Self.moveNewCopy(part, to: place) }
            else { try Self.replaceCopy(part, at: place, accepted: accepted, keepStaging: &keepStaging) }
          } else {
            try Self.moveNewCopy(part, named: name, into: place)
          }
          saved += 1
        }
        self?.say(paths.count == 1 ? said("%1$@ saved", place.lastPathComponent) : said("%1$@ files saved", String(saved)))
      } catch {
        let count = paths.count > 1 ? said("%1$@ of %2$@ files saved.", String(saved), String(paths.count)) + " " : ""
        self?.say(count + error.localizedDescription)
      }
    }
  }

  private enum SaveDestination: Equatable {
    case missing
    case file(device: dev_t, inode: ino_t, size: off_t, modified: Int, modifiedNanos: Int, changed: Int, changedNanos: Int)

    // The exchange can change ctime. The inode and content stamp still identify the file.
    var contentStamp: SaveDestination {
      if case let .file(device, inode, size, modified, nanos, _, _) = self {
        return .file(device: device, inode: inode, size: size, modified: modified, modifiedNanos: nanos,
          changed: 0, changedNanos: 0)
      }
      return self
    }

    init(at url: URL) throws {
      var info = stat()
      let result = url.withUnsafeFileSystemRepresentation { path in lstat(path, &info) }
      if result != 0 {
        if errno == ENOENT { self = .missing; return }
        throw CocoaError(.fileReadUnknown)
      }
      guard info.st_mode & S_IFMT == S_IFREG else { throw CocoaError(.fileWriteFileExists) }
      self = .file(device: info.st_dev, inode: info.st_ino, size: info.st_size,
        modified: info.st_mtimespec.tv_sec, modifiedNanos: info.st_mtimespec.tv_nsec,
        changed: info.st_ctimespec.tv_sec, changedNanos: info.st_ctimespec.tv_nsec)
    }
  }

  private static func replaceCopy(_ source: URL, at target: URL, accepted: SaveDestination,
    keepStaging: inout Bool) throws
  {
    let incoming = try SaveDestination(at: source).contentStamp
    guard renameCopy(source, to: target, flags: UInt32(RENAME_SWAP)) == 0 else {
      throw CocoaError(.fileWriteUnknown)
    }
    if (try? SaveDestination(at: source).contentStamp) == accepted.contentStamp { return }

    // Keep any file that arrived during installation, even if it cannot be moved back.
    if (try? SaveDestination(at: target).contentStamp) == incoming,
      renameCopy(source, to: target, flags: UInt32(RENAME_SWAP)) == 0,
      (try? SaveDestination(at: source).contentStamp) == incoming
    { throw CocoaError(.fileWriteFileExists) }
    keepStaging = true
    throw CocoaError(.fileWriteFileExists, userInfo: [NSFilePathErrorKey: source.path])
  }

  private static func renameCopy(_ source: URL, to target: URL, flags: UInt32) -> Int32 {
    source.withUnsafeFileSystemRepresentation { from in
      target.withUnsafeFileSystemRepresentation { to in renamex_np(from, to, flags) }
    }
  }

  private static func moveNewCopy(_ source: URL, to target: URL) throws {
    guard renameCopy(source, to: target, flags: UInt32(RENAME_EXCL)) == 0 else {
      if errno == EEXIST { throw CocoaError(.fileWriteFileExists) }
      throw CocoaError(.fileWriteUnknown)
    }
  }

  private static func moveNewCopy(_ source: URL, named name: String, into folder: URL) throws {
    let base = (name as NSString).deletingPathExtension
    let ending = (name as NSString).pathExtension
    var target = folder.appending(path: name)
    var number = 2
    while true {
      do { return try moveNewCopy(source, to: target) }
      catch let error as CocoaError where error.code == .fileWriteFileExists {
        target = folder.appending(path: base + " \(number)" + (ending.isEmpty ? "" : "." + ending))
        number += 1
      }
    }
  }

  private func askPlace(_ paths: [String]) async -> URL? {
    if let choosePlace { return choosePlace(paths) }
    guard let window else { return nil }
    let panel: NSSavePanel
    if paths.count == 1 {
      panel = NSSavePanel()
      panel.nameFieldStringValue = (paths[0] as NSString).lastPathComponent
    } else {
      let open = NSOpenPanel()
      open.canChooseFiles = false
      open.canChooseDirectories = true
      open.canCreateDirectories = true
      open.prompt = NativeStrings.text("Save Here")
      panel = open
    }
    panel.appearance = effectiveAppearance
    return await panel.beginSheetModal(for: window) == .OK ? panel.url : nil
  }
}

/// The menu of a list of files is made when it opens, for the row under the pointer.
final class FileListMenu: NSMenu, NSMenuDelegate {
  private weak var files: ProjectFilesView?

  init(_ files: ProjectFilesView) {
    self.files = files
    super.init(title: "")
    delegate = self
    autoenablesItems = false
  }
  required init(coder: NSCoder) { fatalError() }

  func menuNeedsUpdate(_ menu: NSMenu) {
    removeAllItems()
    guard let made = files?.listMenu() else { return }
    for item in made.items { made.removeItem(item); addItem(item) }
  }
}

extension Workspace {
  /// Puts the file into the message of its chat, at the caret.
  func addFileToChat(_ path: String, chat id: String) {
    let target = workspaceForOpenChat(id)
    guard target.chatWriteBlock(id) == nil else { return }
    open(id)
    guard let chat = target.focused ?? target.primary, chat.id == id else { return }
    _ = chat.editor.mention?(id, path)
    target.window?.makeFirstResponder(chat.editor)
  }
}
