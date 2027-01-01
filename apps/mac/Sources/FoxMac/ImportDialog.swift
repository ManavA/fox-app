#if !FOX_STORE
  import AppKit
  import FoxKit

  struct ImportActions {
    var scan: () async throws -> AgentImportScan
    var importProject: (AgentImportCandidate) async throws -> Int
    var readExport: (URL) async throws -> [JSONValue]
    var known: ([JSONValue]) async throws -> Set<String>
    var importWeb: ([JSONValue], _ project: String?) async throws -> Void
    var projects: [Project] = []
  var createWebsiteProject: (() async throws -> String)?
  }

  @MainActor final class ImportDialog {
    enum Range: String, CaseIterable {
      case all = "Any time", week = "Last 7 days", month = "Last 30 days", quarter = "Last 90 days"

      var days: Double? {
        switch self {
        case .all: nil
        case .week: 7
        case .month: 30
        case .quarter: 90
        }
      }
    }
    private enum Page { case source, scanning, projects, website }
    private struct Item {
      let id, title, detail: String
      let count: Int
      let date: Date?
      let done: Bool
    }

    let dialog: GeneralDialog
    private let style: Style
    private let actions: ImportActions
    private var page = Page.source
    private var candidates = [AgentImportCandidate]()
    private var web = [JSONValue]()
    private var items = [Item]()
    private(set) var ticked = Set<String>()
    private(set) var rows = [ImportRow]()
    private(set) var range = Range.all
    private var query = ""
    private var destination = 0
    private var newWebsiteProject: String?
    private(set) var status = ""
    private(set) var work: Task<Void, Never>?
    private var importing = false
    private weak var line: NSTextField?
    private weak var submit: ActionButton?
    private weak var every: ImportRow?
    private weak var list: OverlayScroll?

    init(_ style: Style, actions: ImportActions) {
      self.style = style
      self.actions = actions
      dialog = GeneralDialog(style, width: 620)
      dialog.dropped = { [weak self] urls in
        guard let self, !importing, let file = urls.first, ["zip", "json"].contains(file.pathExtension.lowercased()) else { return false }
        open(file)
        return true
      }
      render()
    }

    func present(on window: NSWindow, closed: @escaping () -> Void) {
      dialog.present(on: window) { [self] in
        work?.cancel()
        closed()
      }
    }

    func scan() {
      page = .scanning
      status = ""
      render()
      work = Task { [weak self, actions] in
        do {
          let found = try await actions.scan()
          guard let self, !Task.isCancelled else { return }
          candidates = found.candidates
          status = candidates.isEmpty ? NativeStrings.text("No chats of Claude Code or Codex on this computer.")
            : found.truncated == true ? NativeStrings.text("Search limit reached. Some projects or chats may be missing.") : ""
          showProjects()
        } catch {
          guard let self, !Task.isCancelled else { return }
          status = error.localizedDescription
          showProjects()
        }
      }
    }

    private func showProjects() {
      page = .projects
      items = candidates.map { candidate in
        Item(id: candidate.path, title: candidate.title, detail: candidate.path, count: candidate.threadCount,
          date: candidate.lastActiveAt.flatMap(Self.date), done: candidate.alreadyImported)
      }
      ticked = Set(shown.filter { !$0.done }.map(\.id))
      render()
    }

    func open(_ file: URL) {
      let fromSource = page == .source
      status = NativeStrings.text("Reading the export…")
      page = .scanning
      render()
      work?.cancel()
      work = Task { [weak self, actions] in
        do {
          let chats = try await actions.readExport(file)
          let known = try await actions.known(chats)
          guard let self, !Task.isCancelled else { return }
          web = chats
          newWebsiteProject = nil
          items = chats.map { chat in
            let fields = chat.fields, id = fields["id"]?.string ?? ""
            return Item(id: id, title: fields["title"]?.string ?? NativeStrings.text("Untitled chat"), detail: "", count: 1,
              date: fields["updatedAt"]?.string.flatMap(Self.date), done: known.contains(id))
          }
          status = chats.isEmpty ? NativeStrings.text("This file has no chats.") : ""
          page = .website
          ticked = Set(items.filter { !$0.done }.map(\.id))
          render()
        } catch {
          guard let self, !Task.isCancelled else { return }
          status = error.localizedDescription
          if fromSource {
            page = .source
            render()
          } else {
            showProjects()
          }
        }
      }
    }

    private var shown: [Item] {
      items.filter { item in
        if page == .website { return query.isEmpty || item.title.localizedStandardContains(query) }
        guard let days = range.days else { return true }
        return item.date.map { $0 > .now.addingTimeInterval(-days * 86_400) } == true
      }
    }

    func choose(_ range: Range) {
      self.range = range
      ticked = Set(shown.filter { !$0.done }.map(\.id))
      fill()
    }

    func find(_ text: String) {
      query = text
      fill()
    }

    func toggle(_ id: String) {
      if ticked.remove(id) == nil { ticked.insert(id) }
      update()
    }

    func toggleAll() {
      let open = Set(shown.filter { !$0.done }.map(\.id))
      ticked = open.isSubset(of: ticked) ? ticked.subtracting(open) : ticked.union(open)
      update()
    }

    private func render() {
      dialog.clear()
      dialog.note("Import chats", heading: true)
      if page == .source {
        rows = []
        if !status.isEmpty { dialog.note(status) }
        dialog.button("Import local agent history") { [weak self] in self?.scan() }
        dialog.button("ChatGPT or Claude website…") { [weak self] in self?.pickFile() }
          .toolTip = NativeStrings.text("Choose the file you exported there, or drop it on this window.")
        dialog.button("Close", footer: true) { [weak self] in self?.dialog.close() }
        dialog.layout()
        return
      }
      dialog.note(page == .website ? "Only the chats you tick are added to Fox."
        : "From Claude Code and Codex on this computer. Fox copies them, the originals stay.")
      if page == .projects, !candidates.isEmpty {
        let bar = Surface()
        let picker = Choice(NativeStrings.text("Active in"), Range.allCases.map { NativeStrings.text($0.rawValue) },
          NativeStrings.text(range.rawValue)) { [weak self] title in
          if let range = Range.allCases.first(where: { NativeStrings.text($0.rawValue) == title }) { self?.choose(range) }
        }
        picker.useSettingsStyle(style)
        bar.put(style.label(NativeStrings.text("Active in"), -1, style.overlayMuted), 0, 5, 150, 18)
        bar.put(picker, dialog.contentWidth - 190, 0, 190, 28)
        dialog.add(bar, height: 28)
      }
      if page == .website {
        let field = ImportSearch(string: query)
        field.changed = { [weak self] in self?.find($0) }
        let bar = Surface(frame: NSRect(x: 0, y: 0, width: dialog.contentWidth, height: Overlay.field))
        Overlay.searchField(field, "Search chats", in: bar, style: style, inset: 0)
        dialog.add(bar, height: Overlay.field)
        let titles = [NativeStrings.text("New project “Imported chats”")] + actions.projects.map(\.name)
        let place = NSPopUpButton(frame: .zero, pullsDown: false)
        titles.forEach { place.menu?.addItem(withTitle: $0, action: nil, keyEquivalent: "") }
        place.selectItem(at: destination)
        place.setAccessibilityLabel(NativeStrings.text("Import to"))
        place.target = self
        place.action = #selector(chooseDestination)
        dialog.add(place, height: 28)
      }
      if page == .scanning {
        let wait = NSProgressIndicator()
        wait.style = .spinning
        wait.controlSize = .small
        wait.startAnimation(nil)
        dialog.add(wait, height: 40)
        line = dialog.note(status.isEmpty ? "Looking for chats…" : status)
      } else {
        if !items.isEmpty {
          let all = ImportRow(NativeStrings.text("Select all"), style: style) { [weak self] in self?.toggleAll() }
          dialog.add(all, height: ImportRow.height)
          every = all
          let scroll = OverlayScroll()
          scroll.drawsBackground = false
          scroll.hasVerticalScroller = true
          scroll.autohidesScrollers = true
          scroll.documentView = Surface()
          dialog.add(scroll, height: min(286, CGFloat(items.count) * ImportRow.height))
          list = scroll
        }
        line = dialog.note(status.isEmpty ? " " : status)
        if page == .projects {
          dialog.button("ChatGPT or Claude website…") { [weak self] in self?.pickFile() }
            .toolTip = NativeStrings.text("Choose the file you exported there, or drop it on this window.")
        }
      }
      dialog.button("Close", footer: true) { [weak self] in self?.dialog.close() }
      submit = dialog.button("Import", primary: true, footer: true) { [weak self] in self?.run() }
      fill()
      dialog.layout()
    }

    private func fill() {
      if let list, let document = list.documentView as? Surface {
        document.subviews = []
        let width = dialog.contentWidth
        rows = shown.enumerated().map { index, item in
          let row = ImportRow(item.title, detail: item.detail, age: item.done ? NativeStrings.text("Imported")
            : page == .website ? item.date.map(SourceList.age) ?? "" : Self.chats(item.count), id: item.id, style: style) { [weak self] in
            self?.toggle(item.id)
          }
          row.isEnabled = !item.done && !importing
          document.put(row, 0, CGFloat(index) * ImportRow.height, width, ImportRow.height)
          return row
        }
        document.setFrameSize(NSSize(width: width, height: CGFloat(rows.count) * ImportRow.height))
        list.contentView.scroll(to: .zero)
      } else { rows = [] }
      update()
    }

    private func update() {
      for row in rows { row.ticked = ticked.contains(row.id) }
      let open = shown.filter { !$0.done }
      every?.ticked = !open.isEmpty && open.allSatisfy { ticked.contains($0.id) }
      every?.isEnabled = !open.isEmpty && !importing
      let count = chosen.reduce(0) { $0 + $1.count }
      submit?.title = importing ? NativeStrings.text("Stop") : count == 0 ? NativeStrings.text("Import")
        : said("Import %1$@", Self.chats(count))
      submit?.setAccessibilityLabel(submit?.title)
      submit?.isEnabled = importing || count > 0
      line?.stringValue = status
      dialog.layout()
    }

    private var chosen: [Item] { items.filter { !$0.done && ticked.contains($0.id) } }

    @objc private func chooseDestination(_ sender: NSPopUpButton) {
      guard destination != sender.indexOfSelectedItem else { return }
      destination = sender.indexOfSelectedItem
      newWebsiteProject = nil
    }

    func run() {
      if importing {
        work?.cancel()
        status = NativeStrings.text("Stopping…")
        update()
        return
      }
      let chosen = chosen
      guard !chosen.isEmpty else { return }
      importing = true
      let total = chosen.reduce(0) { $0 + $1.count }, website = page == .website
      status = said("Chat %1$@ of %2$@", "1", String(total))
      fill()
      work = Task { [weak self] in
        guard let self else { return }
        var passed = 0, brought = 0, message: String?
        do {
          if website {
            let ids = Set(chosen.map(\.id)), records = web.filter { ids.contains($0.fields["id"]?.string ?? "") }
            if destination == 0, newWebsiteProject == nil {
              newWebsiteProject = try await actions.createWebsiteProject?()
            }
            let project = destination == 0 ? newWebsiteProject : actions.projects[destination - 1].id
            try await actions.importWeb(records, project)
            brought = records.count
          } else {
            for item in chosen {
              guard !Task.isCancelled, let candidate = candidates.first(where: { $0.path == item.id }) else { break }
              status = said("Chat %1$@ of %2$@", String(passed + 1), String(total))
              update()
              brought += try await actions.importProject(candidate)
              passed += item.count
            }
          }
        } catch { message = error.localizedDescription }
        importing = false
        let result = brought == 1 ? NativeStrings.text("1 chat is in the sidebar now.")
          : NativeStrings.text("%d chats are in the sidebar now.").replacingOccurrences(of: "%d", with: String(brought))
        status = message ?? result
        guard dialog.isPresented || !website else { return }
        if website {
          if message == nil { page = .source }
          render()
        } else {
          if let found = (try? await actions.scan())?.candidates { candidates = found }
          showProjects()
        }
      }
    }

    private func pickFile() {
      let panel = NSOpenPanel()
      panel.prompt = NativeStrings.text("Choose file")
      panel.allowedContentTypes = [.json, .zip]
      panel.beginSheetModal(for: dialog.panel) { [weak self] response in
        if response == .OK, let url = panel.url { self?.open(url) }
      }
    }

    private static func chats(_ count: Int) -> String {
      NativeStrings.text(count == 1 ? "1 chat" : "%d chats").replacingOccurrences(of: "%d", with: String(count))
    }

    private static func date(_ value: String) -> Date? {
      (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(value)) ?? (try? Date.ISO8601FormatStyle().parse(value))
    }
  }

  private final class ImportSearch: NSSearchField, NSSearchFieldDelegate {
    var changed: ((String) -> Void)?
    override init(frame: NSRect) {
      super.init(frame: frame)
      delegate = self
    }
    convenience init(string: String) {
      self.init(frame: .zero)
      stringValue = string
    }
    required init?(coder: NSCoder) { fatalError() }
    func controlTextDidChange(_ notification: Notification) { changed?(stringValue) }
  }

  final class ImportRow: ActionButton {
    static let height: CGFloat = 28
    let id: String
    private let style: Style
    private let mark = NSImageView()
    private let name, path, age: NSTextField
    var ticked = false {
      didSet {
        mark.image = style.symbol(ticked ? "checkmark.circle.fill" : "circle", size: 14)
        mark.contentTintColor = ticked ? style.accent : style.overlayMuted
        setAccessibilityValue(ticked ? 1 : 0)
      }
    }

    init(_ title: String, detail: String = "", age: String = "", id: String = "", style: Style, action: @escaping () -> Void) {
      self.id = id
      self.style = style
      name = style.label(title, -1)
      path = style.label(detail, -2, style.overlayMuted)
      self.age = style.label(age, -2, style.overlayMuted)
      super.init(frame: .zero)
      self.title = ""
      isBordered = false
      run = action
      target = self
      self.action = #selector(invoke)
      toolTip = detail.isEmpty ? title : detail
      setAccessibilityRole(.checkBox)
      setAccessibilityLabel([title, detail, age].filter { !$0.isEmpty }.joined(separator: ", "))
      path.lineBreakMode = .byTruncatingMiddle
      self.age.alignment = .right
      for view in [mark, name, path, self.age] {
        view.setAccessibilityElement(false)
        addSubview(view)
      }
      interaction = { [weak self] hover, _ in
        guard let self else { return }
        paint(hover && isEnabled ? style.text.withAlphaComponent(0.07) : .clear, style.corner(7))
      }
      ticked = false
    }

    required init?(coder: NSCoder) { fatalError() }
    override var isFlipped: Bool { true }
    override var isEnabled: Bool { didSet { name.textColor = isEnabled ? style.text : style.overlayMuted } }
    override var canBecomeKeyView: Bool { isEnabled && !isHiddenOrHasHiddenAncestor }
    override func hitTest(_ point: NSPoint) -> NSView? { super.hitTest(point) == nil ? nil : self }

    override func layout() {
      super.layout()
      put(mark, 6, 6, 16, 16)
      let end = OverlayRow.width(of: age), room = bounds.width - 40 - end - 10
      let title = min(OverlayRow.width(of: name), path.stringValue.isEmpty ? room : room * 0.6)
      put(name, 30, 5, title, 18)
      put(path, 30 + title + 6, 6, max(0, room - title - 6), 17)
      put(age, bounds.width - end - 10, 6, end, 17)
    }
  }

  extension Workspace {
    func showImport(over other: NSWindow? = nil, refuse: ((GeneralDialog) -> Void)? = nil) {
      guard importDialog == nil, let window = other ?? window else { return }
      guard here.connected, here.permissions.contains("orchestration:operate"), let server = hereServer as? RemoteServer else {
        let dialog = GeneralDialog.ask(s, title: NativeStrings.text("Import chats"),
          message: NativeStrings.text("This computer is not connected, runs an older Fox, or does not let you add projects."),
          symbol: "tray.and.arrow.down", buttons: [(NativeStrings.text("Close"), .cancel)]) { _ in }
        if let refuse { refuse(dialog) } else { dialog.present(on: window) }
        return
      }
      let actions = ImportActions(
        scan: { try await server.agentImportScan() },
        importProject: { [weak self] candidate in
          let known = candidate.projectId ?? self?.ownShell.projects.first { $0.path == candidate.path }?.id
          let id = known ?? UUID().uuidString
          if known == nil { try await server.send(.newProject(id: id, title: candidate.title, path: candidate.path)) }
          let count = try await server.importAgentChats(project: id, root: candidate.path).importedCount
          try await self?.bringBack(id)
          return count
        },
        readExport: { url in try await Task.detached { try ProjectWebImport.chats(ProjectWebImport.read(url)) }.value },
        known: { chats in try await ProjectWebImport.known(chats, on: server) },
        importWeb: { chats, project in
          guard let project else { return }
          try await ProjectWebImport.send(chats, to: project, on: server)
        },
        projects: shell.projects.filter { $0.archivedAt == nil && ComputerID.computer($0.id) == ComputerID.computer(hereID) },
        createWebsiteProject: { try await server.createPaletteProject(named: "Imported chats").id })
      let dialog = ImportDialog(s, actions: actions)
      importDialog = dialog
      dialog.present(on: window) { [weak self] in self?.importDialog = nil }
    }
  }
#endif
