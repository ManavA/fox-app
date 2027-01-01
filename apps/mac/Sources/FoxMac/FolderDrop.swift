import AppKit
import FoxKit

/// Takes folders and files that are dragged in from outside. The owner decides what a point means.
class FileDropSurface: Surface {
  var fileDrop: FileDrop?

  override func draggingEntered(_ sender: any NSDraggingInfo) -> NSDragOperation { hold(sender) }
  override func draggingUpdated(_ sender: any NSDraggingInfo) -> NSDragOperation { hold(sender) }
  override func draggingExited(_ sender: (any NSDraggingInfo)?) { fileDrop?.leave() }
  override func draggingEnded(_ sender: any NSDraggingInfo) { fileDrop?.leave() }

  override func performDragOperation(_ sender: any NSDraggingInfo) -> Bool {
    fileDrop?.drop(FileDrop.urls(sender.draggingPasteboard), at: convert(sender.draggingLocation, from: nil)) ?? false
  }

  private func hold(_ sender: any NSDraggingInfo) -> NSDragOperation {
    fileDrop?.hold(FileDrop.urls(sender.draggingPasteboard), at: convert(sender.draggingLocation, from: nil)) ?? []
  }
}

@MainActor final class FileDrop {
  enum Target: Equatable {
    case folders(NSRect)
    case chat(String, NSRect)
  }

  static let openDelay = Duration.milliseconds(600)

  let hint: FolderDropHint
  let mark = Surface()
  private(set) var held: Target?
  private unowned let workspace: Workspace
  private unowned let view: NSView
  private let target: (NSPoint, _ folders: Bool) -> Target?
  private var opening: (chat: String, task: Task<Void, Never>)?

  init(_ workspace: Workspace, _ view: FileDropSurface, target: @escaping (NSPoint, Bool) -> Target?) {
    self.workspace = workspace
    self.view = view
    self.target = target
    hint = FolderDropHint(workspace.s)
    view.fileDrop = self
    view.registerForDraggedTypes([.fileURL])
  }

  static func urls(_ pasteboard: NSPasteboard) -> [URL] {
    pasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
  }

  static func isFolder(_ url: URL) -> Bool {
    let values = try? url.resourceValues(forKeys: [.isDirectoryKey, .isPackageKey])
    return values?.isDirectory == true && values?.isPackage != true
  }

  func hold(_ urls: [URL], at point: NSPoint) -> NSDragOperation {
    let next = urls.isEmpty ? nil : target(point, urls.contains(where: Self.isFolder))
    if next != held { show(next) }
    guard let next else { return [] }
    if case .folders = next, workspace.localComputer == nil { return [] }
    return .copy
  }

  func drop(_ urls: [URL], at point: NSPoint) -> Bool {
    let next = urls.isEmpty ? nil : target(point, urls.contains(where: Self.isFolder))
    leave()
    switch next {
    case .folders:
      return workspace.addFolders(urls.filter(Self.isFolder)) != nil
    case .chat(let id, _):
      workspace.attach(urls, to: id)
      return true
    case nil: return false
    }
  }

  func leave() { show(nil) }

  private func show(_ next: Target?) {
    held = next
    opening?.task.cancel()
    opening = nil
    hint.removeFromSuperview()
    mark.removeFromSuperview()
    let s = workspace.s
    switch next {
    case .folders(let rect):
      hint.apply(s, connected: workspace.localComputer != nil, solid: view === workspace.canvas)
      hint.frame = rect.insetBy(dx: 6, dy: 6)
      view.addSubview(hint)
      hint.layoutSubtreeIfNeeded()
    case .chat(let id, let rect):
      mark.paint(s.accent.withAlphaComponent(0.14), s.corner(Measures.rowRadius), s.accent)
      mark.frame = rect
      view.addSubview(mark)
      opening = (id, Task { [weak self] in
        do { try await Task.sleep(for: Self.openDelay) } catch { return }
        guard let self, workspace.current?.id != id else { return }
        workspace.open(id)
      })
    case nil: break
    }
  }
}

final class FolderDropHint: Surface {
  let label: NSTextField
  private let icon = NSImageView()

  init(_ s: Style) {
    label = s.label("", -1, s.sidebarText)
    super.init(frame: .zero)
    label.alignment = .center
    label.lineBreakMode = .byWordWrapping
    label.maximumNumberOfLines = 3
    subviews = [icon, label]
    setAccessibilityElement(false)
  }
  required init?(coder: NSCoder) { fatalError() }

  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  func apply(_ s: Style, connected: Bool, solid: Bool) {
    paint(s.sidebar.withAlphaComponent(solid ? 1 : 0.9), s.corner(8), connected ? s.accent : s.line)
    layer?.borderWidth = 1
    icon.image = s.symbol(connected ? "folder.badge.plus" : "bolt.horizontal.circle", size: 20)
    icon.contentTintColor = connected ? s.accent : s.muted
    label.font = s.font(-1)
    label.textColor = s.sidebarText
    label.stringValue = NativeStrings.text(connected ? "Drop folders to add projects" : "This computer is not connected")
    needsLayout = true
  }

  override func layout() {
    super.layout()
    let width = max(0, bounds.width - 24)
    let height = ceil(label.sizeThatFits(NSSize(width: width, height: .greatestFiniteMagnitude)).height)
    let top = floor((bounds.height - height - 34) / 2)
    put(icon, floor(bounds.midX - 16), top, 32, 26)
    put(label, 12, top + 34, width, height)
  }
}

extension Workspace {
  /// The computer that this app runs on, when its server can take a new project.
  var localComputer: Place? {
    let local = places.first { $0.facts.destination?.local == true }
      ?? (live ? nil : places.first { $0.id == nil })
    return local.flatMap { mayOperate(ComputerID.join($0.id, "project")) ? $0 : nil }
  }

  func configureFileDrops() {
    sidebarDrop = FileDrop(self, rail) { [weak self] point, folders in
      guard let self else { return nil }
      if folders { return .folders(rail.bounds) }
      let list = sidebar.convert(sidebar.bounds, to: rail)
      let row = sidebar.table.row(at: sidebar.table.convert(point, from: rail))
      guard list.contains(point), sidebar.entries.indices.contains(row),
        let chat = sidebar.entries[row].chat else { return nil }
      return .chat(chat.id, sidebar.table.convert(sidebar.table.rect(ofRow: row), to: rail).intersection(list))
    }
    pageDrop = FileDrop(self, canvas) { [weak self] point, folders in
      guard let self, folders else { return nil }
      if leaves.isEmpty { return .folders(canvas.bounds) }
      let host = leaves.lazy.compactMap { self.panes[$0] }.first { !$0.isHidden && $0.frame.contains(point) }
      guard let host, (host.content as? Conversation)?.draft.newChat != nil else { return nil }
      return .folders(host.frame)
    }
  }

  func attach(_ urls: [URL], to chat: String) {
    if current?.id != chat || focused?.id != chat { open(chat) }
    guard let focused, focused.id == chat else { return }
    focused.add(urls)
  }

  /// Adds one project for each folder and opens the last. A folder that is a project already only opens.
  @discardableResult func addFolders(_ folders: [URL]) -> Task<Void, Never>? {
    guard !folders.isEmpty, let place = localComputer,
      let server = commandServer(for: ComputerID.any(place.id))
    else { return nil }
    let chat = noticeChat
    return Task { [weak self] in
      var last: String?
      for folder in folders {
        guard let self else { return }
        let path = folder.standardizedFileURL.path(percentEncoded: false).droppingLastSlash
        do {
          #if FOX_STORE_ENGINE
            if live { try (owner?.root.folderAccess ?? FolderAccess.shared).keep(folder) }
          #endif
          last = try await registerFolder(path, named: folder.lastPathComponent, on: place.id,
            server: server, createRoot: false).id
        } catch {
          report("Could not add “\(folder.lastPathComponent)”. " + error.localizedDescription, in: chat)
        }
      }
      if let last { self?.openAddedProject(last) }
    }
  }
}

#if !FOX_STORE || FOX_STORE_ENGINE
  extension Application {
    /// Returns false while the local computer is still sending its first project snapshot.
    func handleDockFolders(_ folders: [URL]) -> Bool {
      guard destination?.local == true else {
        workspace.report(NativeStrings.text("This window works on another computer. Add the folder there."))
        return true
      }
      if homeShell?.stale == false {
        main.makeKeyAndOrderFront(nil)
        if workspace.addFolders(folders) != nil { return true }
      } else if shellArrived != nil {
        return false
      }
      workspace.report(NativeStrings.text("This computer is not connected"))
      return true
    }
  }
#endif

private extension String {
  var droppingLastSlash: String { count > 1 && hasSuffix("/") ? String(dropLast()) : self }
}
