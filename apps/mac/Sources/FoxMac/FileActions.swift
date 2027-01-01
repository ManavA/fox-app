import AppKit
import FoxKit

/// What a person does with a file besides reading it, from one menu above the file and from its row in the list.
extension ProjectFilesView {
  /// The file of the row that was clicked, or all chosen files when it is one of them.
  private var pointedFiles: [String] {
    let row = tree.clickedRow
    guard row >= 0 else { return [] }
    let rows = tree.selectedRowIndexes.contains(row) ? Array(tree.selectedRowIndexes) : [row]
    return rows.compactMap(path(atRow:))
  }

  func listMenu() -> NSMenu { fileMenu(pointedFiles, inList: true) }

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
    if !local, !paths.isEmpty {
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
          self?.folded.toggle()
          self?.needsLayout = true
        }
      }
    }
    return menu
  }

  private func addEditors(to menu: NSMenu, _ path: String) {
    let editors = editors()
    guard editors.count > 1 else {
      if let editor = editors.first { menu.chatAction(EditorChoice.title(editor, local: local)) { [weak self] in self?.open(path, in: editor) } }
      return
    }
    let choices = NSMenu()
    for editor in editors { choices.chatAction(editor.name) { [weak self] in self?.open(path, in: editor) } }
    let item = NSMenuItem(title: NativeStrings.text(local ? "Open in" : "Open on Server in"), action: nil, keyEquivalent: "")
    item.submenu = choices
    menu.addItem(item)
  }

  private func open(_ path: String, in editor: EditorChoice) {
    edit?.save()
    let saved = edit?.work, line = path == selectedPath ? line : nil
    Task { [weak self, remote, cwd] in
      await saved?.value
      do { try await remote.openProjectFile(cwd: cwd, path: path, line: line, editor: editor.id) }
      catch { self?.say(error.localizedDescription) }
    }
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
    edit?.save()
    let waiting = edit?.work
    return Task { [weak self, remote, cwd, chat] in
      await waiting?.value
      guard let place = await self?.askPlace(paths) else { return }
      var saved = 0
      do {
        for path in paths {
          let name = (path as NSString).lastPathComponent
          self?.say(said("Saving %1$@…", name))
          // The file stands at its place only when all of it is here.
          let part = FileManager.default.temporaryDirectory.appending(path: "fox-copy-" + UUID().uuidString)
          defer { try? FileManager.default.removeItem(at: part) }
          try await remote.fetchFile(path, cwd: cwd, chat: chat, to: part) { _ in }
          if paths.count == 1 {
            if FileManager.default.fileExists(atPath: place.path) { _ = try FileManager.default.replaceItemAt(place, withItemAt: part) }
            else { try FileManager.default.moveItem(at: part, to: place) }
          } else { try FileManager.default.moveItem(at: part, to: Self.free(name, in: place)) }
          saved += 1
        }
        self?.say(paths.count == 1 ? said("%1$@ saved", place.lastPathComponent) : said("%1$@ files saved", String(saved)))
      } catch {
        let count = paths.count > 1 ? said("%1$@ of %2$@ files saved.", String(saved), String(paths.count)) + " " : ""
        self?.say(count + error.localizedDescription)
      }
    }
  }

  /// A folder is never overwritten. A second file of that name gets a number.
  static func free(_ name: String, in folder: URL) -> URL {
    let base = (name as NSString).deletingPathExtension, ending = (name as NSString).pathExtension
    var url = folder.appending(path: name), number = 2
    while FileManager.default.fileExists(atPath: url.path) {
      url = folder.appending(path: base + " \(number)" + (ending.isEmpty ? "" : "." + ending))
      number += 1
    }
    return url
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
    open(id)
    guard let chat = focused ?? primary, chat.id == id else { return }
    _ = chat.editor.mention?(id, path)
    window?.makeFirstResponder(chat.editor)
  }
}
