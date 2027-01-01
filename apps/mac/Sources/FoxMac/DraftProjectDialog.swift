import AppKit
import FoxKit

struct FoundFolder: Equatable {
  let title, path: String
}

@MainActor
struct DraftProjectDialogActions {
  let root: () async throws -> String?
  let create: (String) async throws -> (Project, String?)
  var clone: (String, String, DraftProjectDialog) async throws -> Project
  var pick: (Project, String?) -> Void
  var chooseFolder: ((@escaping () -> Bool, @escaping (String) -> Void) -> Void)?
  var add: ((String) async throws -> Project)?
  var folders: ((String) async throws -> ServerFolders)?
  var found: (() async throws -> [FoundFolder])?
  var importWork: (() -> Void)?
  var loadForges: (() async throws -> ([DraftForge], Bool))?
  var lookup: ((String, String) async throws -> DraftForgeRepository)?
  var publish: ((String, String, String) async throws -> Void)?
  var browse: ((String, @escaping (String) -> Void) -> Void)?
  var canClone = true
  var activeProjectPath: String?
  var makeFolder: ((_ name: String, _ parent: String?, _ initializeGit: Bool) async throws -> (Project, String?))?
  var lastFolderPlace: String?
  var folderSettings: (() async throws -> (root: String?, supported: Bool))?
  var folderOnly = false
}

final class DraftProjectDialog: Surface, NSTextFieldDelegate {
  enum Step: Equatable {
    case start, computers, newProject, folderPlace, repository, forge(DraftForge), destination(String)

    var placeholder: String {
      switch self {
      case .start: "Search, or type a folder or an address"
      case .computers: "Search computers"
      case .newProject: "Project name"
      case .folderPlace: "Folder path"
      case .repository: "owner/name or an address"
      case .forge: "owner/name"
      case .destination: "Folder to clone into"
      }
    }
  }

  enum Input: Equatable {
    case words, folder, address

    init(_ text: String) {
      let path = #"^(?:[/~]|\.\.?(?:[/\\]|$)|\\\\|[A-Za-z]:[/\\])"#
      if text.range(of: path, options: .regularExpression) != nil { self = .folder }
      else if DraftProjectDialog.repositoryName(DraftProjectDialog.normalizedCloneURL(text)) != nil { self = .address }
      else { self = .words }
    }
  }

  struct Machine {
    let label: String
    let actions: DraftProjectDialogActions
    var local = false
  }

  let field = LiteralTextField()
  private let style: Style
  private var actions: DraftProjectDialogActions
  private let machines: [Machine]
  private let away: [String]
  private(set) var selectedMachine = 0
  private var cancelClone: (() async throws -> Void)?
  private var cloneStage: String?
  private let card = Surface()
  private let well = Surface()
  private let glass = NSImageView()
  private let scroll = OverlayScroll()
  private let rows = Surface()
  private let footer = OverlayFooter()
  private let spinner = NSProgressIndicator()
  private let status: NSTextField
  private var back: ActionButton!
  private var root: String?
  private var folderSupported: Bool?
  private var folderParent: String?
  private var folderPick: UUID?
  private var folderName = ""
  private var startsGit = true
  private var repository = ""
  private var foundRepository: DraftForgeRepository?
  private var error: String?
  private var busy = false
  private var loads: [Task<Void, Never>] = []
  private var browsing: Task<Void, Never>?
  private var listed: (query: String, target: (path: String, name: String, creates: Bool)?, folders: [ServerFolder])?
  private var listError: String?
  private var found: [FoundFolder]?
  private var looking = false
  private var forges: [DraftForge] = []
  private var ghqCloneLayout = false
  private var publishForge: DraftForge?
  private var selectedForge: DraftForge?
  private var forgeInput = ""
  private var choices: [OverlayAction] = []
  private var headings: [(view: NSTextField, before: Int)] = []
  private var selected = 0
  private var placed = false
  private(set) var step: Step = .start
  var dismiss: (() -> Void)?
  var statusText: String { status.stringValue }
  var rowTitles: [String] { choices.map(\.row.title.stringValue) }

  init(style: Style, actions: DraftProjectDialogActions, root: String? = nil, machines: [Machine] = [], away: [String] = []) {
    self.style = style
    self.actions = actions
    self.machines = machines
    self.away = away
    self.root = root
    folderSupported = actions.folderSettings == nil ? true : nil
    status = MaskingLabel(wrappingLabelWithString: "")
    super.init(frame: .zero)
    appearance = style.appearance
    autoresizingMask = [.width, .height]
    Overlay.paint(card, style)
    well.paint(style.text.withAlphaComponent(0.08), style.corner(9))
    glass.image = style.symbol("magnifyingglass", size: 13)
    glass.contentTintColor = style.overlayMuted
    glass.setAccessibilityElement(false)
    status.font = style.font(-2)
    status.textColor = style.overlayMuted
    status.isSelectable = false
    spinner.style = .spinning
    spinner.controlSize = .small
    spinner.isDisplayedWhenStopped = false
    field.isBezeled = false
    field.drawsBackground = false
    field.focusRingType = .none
    field.font = style.font(-1)
    field.textColor = style.text
    field.delegate = self
    back = style.button(NativeStrings.text("Back"), "chevron.left") { [weak self] in self?.goBack() }
    back.imagePosition = .imageOnly
    back.contentTintColor = style.overlayMuted
    back.setChromeFocus(style.accent)
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    scroll.scrollerStyle = .overlay
    scroll.documentView = rows
    card.subviews = [well, glass, back, field, scroll, status, spinner, footer]
    addSubview(card)
    open(.start)
    loadEnvironment()
  }

  private func text(_ source: String, _ value: String? = nil) -> String {
    let words = NativeStrings.text(source)
    return value.map { words.replacingOccurrences(of: "%@", with: $0) } ?? words
  }

  private var machine: String? {
    guard machines.count > 1, machines.indices.contains(selectedMachine), !machines[selectedMachine].local else { return nil }
    return machines[selectedMachine].label
  }

  @discardableResult
  func selectMachine(_ index: Int) -> Task<Void, Never>? {
    guard !busy, machines.indices.contains(index), selectedMachine != index else { return nil }
    loads.forEach { $0.cancel() }
    browsing?.cancel()
    selectedMachine = index
    actions = machines[index].actions
    folderSupported = actions.folderSettings == nil ? true : nil
    root = nil
    folderParent = nil
    found = nil
    looking = false
    listed = nil
    forges = []
    ghqCloneLayout = false
    publishForge = nil
    selectedForge = nil
    let name = step == .folderPlace ? folderName : step == .newProject ? input : nil
    open(name == nil ? .start : .newProject, input: name)
    return loadEnvironment()
  }

  private func lookForProjects() {
    guard let load = actions.found, !looking else { return }
    looking = true
    rebuildRows()
    loads.append(Task { [weak self] in
      let folders = try? await load()
      guard !Task.isCancelled, let self else { return }
      looking = false
      found = folders?.filter { Self.isProjectFolder($0.path) }
      if folders == nil { error = text("Couldn’t look for projects.") }
      if !busy { rebuildRows() }
    })
  }

  @discardableResult
  private func loadEnvironment() -> Task<Void, Never>? {
    loads = []
    if let load = actions.loadForges {
      loads.append(Task { [weak self] in
        guard let (forges, ghq) = try? await load(), !Task.isCancelled, let self else { return }
        self.forges = forges
        self.ghqCloneLayout = ghq
        rebuildRows()
      })
    }
    let settings = actions.folderSettings
    guard root == nil || settings != nil else { return nil }
    let load = actions.root
    let task = Task { [weak self] in
      do {
        let result: (root: String?, supported: Bool)
        if let settings { result = try await settings() }
        else { result = (try await load(), true) }
        guard let self, !Task.isCancelled else { return }
        root = result.root
        folderSupported = result.supported
      } catch {
        guard let self, !Task.isCancelled else { return }
        if (error as? FoxClientError) == .unknownRequest { folderSupported = false }
        else if step == .newProject { self.error = error.localizedDescription }
      }
      if let self, !busy { rebuildRows() }
    }
    loads.append(task)
    return task
  }

  required init?(coder: NSCoder) { fatalError() }
  deinit {
    loads.forEach { $0.cancel() }
    browsing?.cancel()
  }

  override func layout() {
    super.layout()
    let edge = Overlay.inset
    let width = Overlay.frame(0, in: bounds).width
    let line = Overlay.rowHeight(style)
    var y: CGFloat = 0
    for index in choices.indices {
      for heading in headings where heading.before == index {
        rows.put(heading.view, 9, y + Overlay.section - 19, width - edge * 2 - 18, 16)
        y += Overlay.section
      }
      rows.put(choices[index], 0, y, width - edge * 2, line)
      y += line
    }
    rows.setFrameSize(NSSize(width: width - edge * 2, height: y))
    let words = status.stringValue.isEmpty ? 0
      : ceil(status.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: width - 52, height: 200)).height ?? 18) + 14
    let shown = min(y, max(0, Overlay.listSpace(in: bounds) - words))
    let height = Overlay.listTop + shown + words + 6 + Overlay.footer
    let area = Overlay.frame(height, in: bounds)
    put(card, area.minX, area.minY, area.width, area.height)
    card.put(well, edge, edge, width - edge * 2, Overlay.field)
    card.put(glass, edge + 9, edge + 8, 16, 16)
    card.put(back, edge + 2, edge + 3, 26, 26)
    let fieldHeight = ceil(field.intrinsicContentSize.height)
    card.put(field, edge + 31, edge + floor((Overlay.field - fieldHeight) / 2), width - edge * 2 - 40, fieldHeight)
    card.put(scroll, edge, Overlay.listTop, width - edge * 2, shown)
    let left: CGFloat = busy ? 39 : 15
    card.put(spinner, 15, Overlay.listTop + shown + 8, 16, 16)
    card.put(status, left, Overlay.listTop + shown + 7, width - left - 14, max(0, words - 14))
    card.put(footer, 0, height - Overlay.footer, width, Overlay.footer)
    showHints()
    guard !placed, window != nil else { return }
    placed = true
    Overlay.open(card)
  }

  private func showHints() {
    var hints = step == .start ? [] : [OverlayFooter.Hint(label: busy ? "Cancel" : "Back", keys: "esc") { [weak self] in self?.goBack() }]
    if choices.indices.contains(selected), choices[selected].isEnabled, !busy {
      hints.append(.init(label: "Choose", keys: "↩") { [weak self] in self?.chooseSelected() })
    }
    footer.show(hints, style: style)
  }

  override func mouseDown(with event: NSEvent) {
    if !card.frame.contains(convert(event.locationInWindow, from: nil)), !busy { dismiss?() }
  }

  func open(_ step: Step, input: String? = nil) {
    folderPick = nil
    self.step = step
    error = nil
    selected = 0
    field.placeholderAttributedString = NSAttributedString(string: text(step.placeholder), attributes: [
      .font: style.font(-1), .foregroundColor: style.overlayMuted,
    ])
    field.setAccessibilityLabel(text(step.placeholder))
    field.stringValue = input ?? (step == .repository ? repository : "")
    if case .forge(let forge) = step { selectedForge = forge }
    if step == .repository { selectedForge = nil; foundRepository = nil }
    glass.isHidden = step != .start
    back.isHidden = step == .start
    rebuildRows()
    if step == .start || step == .folderPlace { listFolders(); rebuildRows() }
    window?.makeFirstResponder(field)
    field.currentEditor()?.selectedRange = NSRange(location: field.stringValue.utf16.count, length: 0)
  }

  private func section(_ title: String) {
    let heading = style.label(title, -3, style.overlayMuted, .medium)
    headings.append((heading, choices.count))
    rows.addSubview(heading)
  }

  private func addRow(_ title: String, detail: String = "", icon: String, trailing: String? = nil,
    enabled: Bool = true, path: Bool = false, action: @escaping () -> Void
  ) {
    let row = OverlayAction(OverlayRow(title, detail: detail, symbol: icon, trailing: trailing, style: style, path: path),
      enabled: enabled, action: action)
    let index = choices.count
    row.pointed = { [weak self] in self?.select(index, reveal: false) }
    choices.append(row)
    rows.addSubview(row)
  }

  private func select(_ index: Int, reveal: Bool = true) {
    guard choices.indices.contains(index), choices[index].isEnabled else { return }
    selected = index
    for (place, choice) in choices.enumerated() { choice.row.chosen = place == index }
    if reveal { choices[index].scrollToVisible(choices[index].bounds) }
    showHints()
  }

  private func rebuildRows() {
    rows.subviews = []
    choices = []
    headings = []
    if !busy {
      switch step {
      case .start: startRows()
      case .computers:
        for (index, machine) in machines.enumerated() where input.isEmpty || machine.label.localizedStandardContains(input) {
          addRow(machine.label, icon: "desktopcomputer", trailing: index == selectedMachine ? "checkmark" : nil) { [weak self] in
            guard let self else { return }
            if index == selectedMachine { open(.start) } else { selectMachine(index) }
          }
        }
        awayRows()
      case .newProject: newProjectRows()
      case .folderPlace: folderPlaceRows()
      case .repository:
        let address = Self.repositoryName(Self.normalizedCloneURL(input)) != nil
        if address { cloneRows() } else {
          addRow(text("Clone"), detail: text("owner/name or an address"), icon: "arrow.down.to.line", enabled: actions.canClone) {
            [weak self] in self?.runPrimary()
          }
        }
        if !forges.isEmpty { section(text("Find a repository on")) }
        for forge in forges {
          addRow(forge.label, detail: forge.canRead ? "" : text("Sign in to %@", forge.label), icon: "folder",
            trailing: "chevron.right", enabled: forge.canRead && actions.lookup != nil) { [weak self] in
              self?.open(.forge(forge), input: self?.input)
            }
        }
      case .forge(let forge):
        addRow(input.isEmpty ? text("Find a repository") : text("Find “%@”", input), detail: forge.label,
          icon: "magnifyingglass", enabled: !input.isEmpty) { [weak self] in self?.runPrimary() }
      case .destination(let url):
        section(text("Repository"))
        addRow(foundRepository?.nameWithOwner ?? (repository.isEmpty ? url : repository),
          detail: foundRepository?.url ?? url, icon: "link", enabled: false, path: true) {}
        section(text("Clone to"))
        addRow(Self.shortPath(input), icon: "arrow.down.to.line", enabled: !input.isEmpty, path: true) { [weak self] in
          self?.runPrimary()
        }
        if actions.browse != nil {
          addRow(text("Another folder…"), icon: "folder") { [weak self] in self?.browseDestination() }
        }
      }
    }
    let message = if busy {
      switch step {
      case .newProject: text("Creating project…")
      case .forge: text("Looking up repository…")
      case .destination: cloneStage ?? text("Cloning repository…")
      default: text("Adding project…")
      }
    } else if let error { error }
    else if step == .newProject, actions.makeFolder != nil, folderSupported == false {
      text("Update Fox on %@ to create a folder.", selectedComputerName)
    }
    else if step == .folderPlace || (step == .start && inputKind == .folder), let listError { listError }
    else if choices.isEmpty { text(step == .start && inputKind == .folder && listed == nil ? "Loading folders…" : "No matches") }
    else { "" }
    status.stringValue = message
    status.textColor = error == nil ? style.overlayMuted : style.red.readable(on: [style.overlaySurface])
    if busy { spinner.startAnimation(nil) } else { spinner.stopAnimation(nil) }
    back.isEnabled = !busy || cancelClone != nil
    field.isEditable = !busy
    if step == .newProject, input.isEmpty { selected = -1 }
    else if !choices.indices.contains(selected) || !choices[selected].isEnabled {
      selected = choices.firstIndex(where: \.isEnabled) ?? -1
    }
    if choices.indices.contains(selected), choices[selected].isEnabled { choices[selected].row.chosen = true }
    needsLayout = true
  }

  private var inputKind: Input { Input(input) }

  private func startRows() {
    switch inputKind {
    case .folder: folderRows()
    case .address:
      if !actions.folderOnly { cloneRows() }
    case .words:
      if input.isEmpty { section(machine ?? text("Add a project")) }
      func offers(_ title: String) -> Bool { input.isEmpty || title.localizedStandardContains(input) }
      let open = text("Open a folder…"), clone = text("Clone from GitHub or an address…")
      let empty = text(actions.makeFolder == nil ? "New empty project…" : "New folder"), other = text("On another computer…"), work = text("Import projects and chats…")
      if offers(open) { addRow(open, icon: "folder") { [weak self] in self?.chooseFolder() } }
      if !actions.folderOnly, offers(clone) {
        addRow(clone, icon: "arrow.down.to.line", enabled: actions.canClone) { [weak self] in
          self?.repository = ""
          self?.open(.repository)
        }
      }
      if offers(empty) { addRow(empty, icon: "plus.square") { [weak self] in self?.open(.newProject) } }
      if machines.count > 1 || !away.isEmpty, offers(other) {
        addRow(other, icon: "desktopcomputer", trailing: "chevron.right") { [weak self] in self?.open(.computers) }
      }
      if !actions.folderOnly, let importWork = actions.importWork, offers(work) {
        addRow(work, icon: "square.and.arrow.down") { [weak self] in
          self?.dismiss?()
          importWork()
        }
      }
      let look = text("Find projects used with agents…")
      if !actions.folderOnly, actions.found != nil, found == nil, offers(look) {
        addRow(looking ? text("Looking for projects…") : look, icon: "magnifyingglass", enabled: !looking) { [weak self] in
          self?.lookForProjects()
        }
      } else if found?.isEmpty == true, input.isEmpty {
        addRow(text("No projects found"), icon: "magnifyingglass", enabled: false) {}
      }
      let folders = (found ?? []).filter { offers($0.title) || $0.path.localizedStandardContains(input) }.prefix(input.isEmpty ? 6 : 30)
      if !folders.isEmpty {
        section(machine.map { text("Found on %@", $0) } ?? text("Found on this Mac"))
        for folder in folders {
          addRow(folder.title, detail: Self.shortPath(folder.path), icon: "folder.badge.plus", path: true) { [weak self] in
            self?.addFolder(folder.path)
          }
        }
      }
      if !input.isEmpty {
        let name = input
        addRow(text("New project “%@”", name), icon: "plus.square") { [weak self] in self?.open(.newProject, input: name) }
      }
    }
  }

  private func cloneRows() {
    let value = input
    let place = cloneDestination(Self.normalizedCloneURL(value))
    let enabled = actions.canClone && Self.repositoryName(Self.normalizedCloneURL(value)) != nil
    addRow(text("Clone “%@”", value), detail: Self.shortPath(place), icon: "arrow.down.to.line", enabled: enabled, path: true) { [weak self] in
      self?.choosePlace(for: value)
      if !place.isEmpty { self?.runPrimary() }
    }
    if enabled, !place.isEmpty { addRow(text("Clone to another folder…"), icon: "folder") { [weak self] in self?.choosePlace(for: value) } }
  }

  func choosePlace(for address: String) {
    open(.repository, input: address)
    runPrimary()
  }

  private func folderRows() {
    guard let listed, listed.query == resolvedCloneDestination(input) else { return }
    if let target = listed.target {
      addRow(text(target.creates ? "Create “%@”" : "Add “%@”", target.name), detail: Self.shortPath(target.path),
        icon: "folder.badge.plus", path: true) { [weak self] in
          guard let self else { return }
          if target.creates, actions.makeFolder != nil {
            folderParent = ProjectFolder.parent(of: target.path)
            open(.newProject, input: target.name)
          } else { addFolder(target.path) }
        }
    }
    if actions.makeFolder != nil, let target = listed.target, !target.creates {
      addRow(text("New folder"), detail: Self.shortPath(target.path), icon: "folder.badge.plus", path: true) { [weak self] in
        self?.folderParent = target.path
        self?.open(.newProject)
      }
    }
    for folder in listed.folders {
      addRow(folder.name, icon: "folder", trailing: "chevron.right") { [weak self] in
        self?.open(.start, input: Self.shortPath(folder.fullPath) + (folder.fullPath.contains("/") ? "/" : "\\"))
      }
    }
  }

  private func listFolders() {
    browsing?.cancel()
    listed = nil
    listError = nil
    guard (step == .folderPlace || step == .start), inputKind == .folder,
      let folders = actions.folders else { return }
    guard let query = resolvedCloneDestination(input) else {
      listed = nil
      listError = text("Open a project first to use a relative path.")
      rebuildRows()
      return
    }
    browsing = Task { [weak self] in
      do {
        try await Task.sleep(for: .milliseconds(120))
        let result = try await folders(query)
        guard !Task.isCancelled, let self else { return }
        listed = (query, Self.target(query, in: result), Self.shown(result.entries, for: query))
      } catch {
        guard !Task.isCancelled, let self else { return }
        listed = nil
        listError = error.localizedDescription
      }
      if let self, !busy { rebuildRows() }
    }
  }

  func foldersListed() async { await browsing?.value }

  static func target(_ query: String, in folders: ServerFolders) -> (path: String, name: String, creates: Bool)? {
    guard let target = folders.projectFolder(for: query, allowCreation: true), isProjectFolder(target.path),
      !target.creates || folders.entries.isEmpty else { return nil }
    return target
  }

  static func shown(_ folders: [ServerFolder], for query: String) -> [ServerFolder] {
    let typed = query == "~" ? "" : query.split(omittingEmptySubsequences: false) { $0 == "/" || $0 == "\\" }.last ?? ""
    return typed.hasPrefix(".") ? folders : folders.filter { !$0.name.hasPrefix(".") }
  }

  static func isProjectFolder(_ path: String) -> Bool {
    let home = #"^(?:~|/root|/var/root|/(?:Users|home)(?:/[^/]+)?|[A-Za-z]:|[A-Za-z]:[/\\]Users(?:[/\\][^/\\]+)?)?[/\\]*$"#
    guard path.range(of: home, options: .regularExpression) == nil else { return false }
    return true
  }

  static func shortPath(_ path: String) -> String {
    path.replacingOccurrences(of: #"^/(?:Users|home)/[^/]+(?=/|$)"#, with: "~", options: .regularExpression)
  }

  private func chooseFolder() {
    guard let choose = actions.chooseFolder else { open(.start, input: "~/"); return }
    let pick = UUID()
    folderPick = pick
    let current = { [weak self] in self?.folderPick == pick }
    choose(current) { [weak self] path in
      guard let self, current() else { return }
      folderPick = nil
      addFolder(path)
    }
  }

  @discardableResult
  func addFolder(_ path: String) -> Task<Void, Never>? {
    guard !busy, let add = actions.add else { return nil }
    guard Self.isProjectFolder(path) else {
      error = text("Choose a folder inside your home folder.")
      rebuildRows()
      return nil
    }
    busy = true
    error = nil
    rebuildRows()
    return Task { [self] in
      do {
        let project = try await add(path)
        busy = false
        actions.pick(project, nil)
        dismiss?()
      } catch {
        busy = false
        self.error = error.localizedDescription
        rebuildRows()
        window?.makeFirstResponder(field)
      }
    }
  }

  private var input: String {
    if step == .newProject, actions.makeFolder != nil { return field.stringValue }
    return field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private var newFolderPlace: String? { folderParent ?? actions.lastFolderPlace ?? root }

  private func awayRows() {
    for name in away where step != .computers || input.isEmpty || name.localizedStandardContains(input) {
      addRow(name, detail: NativeStrings.format("%@ is disconnected.", name), icon: "desktopcomputer") { [weak self] in
        self?.error = NativeStrings.format("%@ is disconnected.", name)
        self?.rebuildRows()
      }
    }
  }

  private func folderPlaceRows() {
    let value = input
    let query = resolvedCloneDestination(value)
    let folder = listed.flatMap { $0.query == query && $0.target?.creates == false ? $0.target?.path : nil }
      ?? query.map { path in
        path.hasSuffix("/") || path.hasSuffix("\\") ? ProjectFolder.parent(of: path) ?? path : path
      }
    addRow(text("Select"), detail: Self.shortPath(value), icon: "folder",
      enabled: Self.Input(value) == .folder && folder != nil, path: true) { [weak self] in
      guard let self, let folder else { return }
      folderParent = folder
      open(.newProject, input: folderName)
    }
    if actions.chooseFolder != nil, let browse = actions.browse {
      addRow(text("Open a folder…"), icon: "folder") { [weak self] in
        guard let self else { return }
        let pick = UUID()
        folderPick = pick
        browse(query ?? value) { [weak self] path in
          guard let self, folderPick == pick else { return }
          folderParent = path
          open(.newProject, input: folderName)
        }
      }
    }
    if let listed, listed.query == query {
      if let up = ProjectFolder.parent(of: listed.target?.path ?? listed.query), up != listed.query {
        addRow(text("Enclosing Folder"), icon: "arrow.up") { [weak self] in
          self?.open(.folderPlace, input: ProjectFolder.path(in: up, named: ""))
        }
      }
      for child in listed.folders {
        addRow(child.name, icon: "folder", trailing: "chevron.right") { [weak self] in
          self?.open(.folderPlace, input: ProjectFolder.path(in: child.fullPath, named: ""))
        }
      }
    }
    for (index, machine) in machines.enumerated() where index != selectedMachine {
      addRow(machine.label, icon: "desktopcomputer") { [weak self] in self?.selectMachine(index) }
    }
    awayRows()
  }

  private var selectedComputerName: String {
    machines.indices.contains(selectedMachine) ? machines[selectedMachine].label : text("This Mac")
  }

  private func newProjectRows() {
    if actions.makeFolder != nil {
      guard folderSupported == true else {
        addRow(text("Create"), icon: "folder.badge.plus", enabled: false) {}
        return
      }
      let parent = newFolderPlace
      let path = parent.map { input.isEmpty ? $0 : ProjectFolder.path(in: $0, named: input) } ?? ""
      if machines.indices.contains(selectedMachine) { section(machines[selectedMachine].label) }
      addRow(text("Create"), detail: Self.shortPath(path), icon: "folder.badge.plus",
        enabled: !input.isEmpty && parent != nil, path: true) { [weak self] in self?.runPrimary() }
      addRow(text("Change place…"), detail: Self.shortPath(parent ?? ""), icon: "folder", path: true) { [weak self] in
        guard let self else { return }
        folderName = input
        let initial = parent ?? "~"
        open(.folderPlace, input: ProjectFolder.path(in: initial, named: ""))
      }
      addRow(text("Start Git"), icon: startsGit ? "checkmark.square.fill" : "square") { [weak self] in
        guard let self else { return }
        startsGit.toggle()
        rebuildRows()
      }
      choices.last?.setAccessibilityRole(.checkBox)
      choices.last?.setAccessibilityValue(startsGit ? 1 : 0)
      if !startsGit { return }
      publishRows()
      return
    }
    if let machine { section(machine) }
    let path = root.map { input.isEmpty ? $0 : Self.projectPath(in: $0, named: input) } ?? ""
    addRow(input.isEmpty ? text("Create") : text("Create “%@”", input), detail: Self.shortPath(path), icon: "plus.square",
      enabled: !input.isEmpty && root != nil, path: true) { [weak self] in self?.runPrimary() }
    publishRows()
  }

  private func publishRows() {
    let targets = forges.filter(\.canPublish)
    guard actions.publish != nil, let target = publishForge ?? targets.first else { return }
    let checked = publishForge != nil
    addRow(text("Create private repository on %@", target.label), detail: target.auth.account?.value ?? "",
      icon: checked ? "checkmark.square.fill" : "square") { [weak self] in self?.selectPublishForge(checked ? nil : target) }
    choices.last?.setAccessibilityRole(.checkBox)
    choices.last?.setAccessibilityValue(checked ? 1 : 0)
    if targets.count > 1, let row = choices.last {
      let menu = NSMenu()
      for forge in targets { menu.chatAction(forge.label) { [weak self] in self?.selectPublishForge(forge) } }
      row.menu = menu
      row.toolTip = text("Open the menu to choose a repository host.")
    }
  }

  static func projectPath(in root: String, named name: String) -> String {
    let source = "ĿŀŉĐđÐðßẞŁłØøÆæŒœÞþĦħıĸŊŋŦŧ"
    let replacements = ["L", "l", "n", "D", "d", "D", "d", "ss", "SS", "L", "l", "O", "o",
      "AE", "ae", "OE", "oe", "TH", "th", "H", "h", "i", "q", "N", "n", "T", "t"]
    let folds = Dictionary(uniqueKeysWithValues: zip(source, replacements))
    let ascii = name.map { folds[$0] ?? String($0) }.joined().decomposedStringWithCompatibilityMapping
      .replacingOccurrences(of: #"[\u0300-\u036f]"#, with: "", options: .regularExpression)
      .lowercased().replacingOccurrences(of: "['‘’]", with: "", options: .regularExpression)
      .replacingOccurrences(of: "[^a-z0-9]+", with: "-", options: .regularExpression)
    let hyphen = CharacterSet(charactersIn: "-")
    let slug = String(ascii.trimmingCharacters(in: hyphen).prefix(64)).trimmingCharacters(in: hyphen)
    let reserved = slug.range(of: "^(con|prn|aux|nul|com[1-9]|lpt[1-9])$", options: .regularExpression) != nil
    let folder = slug.isEmpty ? "project" : reserved ? slug + "-project" : slug
    let separator = root.hasPrefix("/") || root.contains("/") ? "/" : "\\"
    let parent = root.replacingOccurrences(of: #"[\\/]+$"#, with: "", options: .regularExpression)
    return parent + separator + folder
  }

  func controlTextDidChange(_ notification: Notification) {
    selected = 0
    error = nil
    if step == .start || step == .folderPlace { listFolders() }
    rebuildRows()
  }

  private func chooseSelected() {
    guard choices.indices.contains(selected), choices[selected].isEnabled else { return }
    choices[selected].invoke()
  }

  func control(_ control: NSControl, textView: NSTextView, doCommandBy command: Selector) -> Bool {
    guard !textView.hasMarkedText() else { return false }
    switch command {
    case #selector(NSResponder.cancelOperation(_:)): goBack()
    case #selector(NSResponder.insertNewline(_:)):
      if step == .start, inputKind == .folder { chooseTypedFolder() } else { chooseSelected() }
    case #selector(NSResponder.moveDown(_:)), #selector(NSResponder.moveUp(_:)):
      let enabled = choices.indices.filter { choices[$0].isEnabled }
      guard !enabled.isEmpty else { return false }
      let down = command == #selector(NSResponder.moveDown(_:))
      let place = enabled.firstIndex(of: selected) ?? (down ? -1 : 0)
      let next = down ? place + 1 : place - 1
      select(enabled[(next + enabled.count) % enabled.count])
    default: return false
    }
    return true
  }

  private func chooseTypedFolder() {
    guard let query = resolvedCloneDestination(input) else { return }
    if listed?.query == query { return chooseSelected() }
    let typed = input
    Task { [weak self] in
      await self?.browsing?.value
      guard let self, input == typed, listed?.query == query else { return }
      chooseSelected()
    }
  }

  func goBack() {
    if busy { stopClone(); return }
    guard !busy else { return }
    switch step {
    case .start: if input.isEmpty { dismiss?() } else { open(.start) }
    case .newProject, .computers, .repository: open(.start)
    case .folderPlace: open(.newProject, input: folderName)
    case .forge: open(.repository)
    case .destination:
      if let selectedForge { open(.forge(selectedForge), input: forgeInput) }
      else { open(.repository) }
    }
  }

  static func normalizedCloneURL(_ input: String) -> String {
    let value = input.trimmingCharacters(in: .whitespacesAndNewlines)
      .replacingOccurrences(of: #"^git\s+clone\s+(?=(?:https?://|ssh://|git@)[^\s"'&;|]+$)"#,
        with: "", options: .regularExpression)
    let shorthand = value.replacingOccurrences(of: #"^gh\s+repo\s+clone\s+(?=\S+$)"#,
      with: "", options: .regularExpression)
    if shorthand.range(of: #"^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9._-]+$"#,
      options: .regularExpression) != nil {
      return "https://github.com/" + shorthand + (shorthand.hasSuffix(".git") ? "" : ".git")
    }
    guard var url = URLComponents(string: value), ["https", "http"].contains(url.scheme),
      let host = url.host?.lowercased(),
      host.hasSuffix(".ghe.com") || host.split(separator: ".").contains("github"),
      let path = url.percentEncodedPath.range(of: #"^/(?!(?:orgs|organizations|enterprises|settings|marketplace|sponsors|apps|topics|collections|users|pulls|issues)/)[^/]+/[^/]+(?=/?$|/(?:tree|blob|blame|raw|pulls?|issues|commits?|compare|releases|tags|branches|actions|discussions|wiki|labels|milestones?|projects|packages|deployments|settings|security|pulse|graphs|network|activity|forks|stargazers|watchers|edit|search|find|community|codespaces)(?:/|$))"#,
        options: .regularExpression) else { return value }
    url.percentEncodedPath = String(url.percentEncodedPath[path])
    url.query = nil
    url.fragment = nil
    return url.string ?? value
  }

  static func repositoryName(_ source: String) -> String? {
    let path: String
    if let components = URLComponents(string: source), let scheme = components.scheme,
      ["https", "http", "ssh"].contains(scheme), components.host?.isEmpty == false {
      path = components.path
    } else if let separator = source.firstIndex(of: ":"),
      source[..<separator].range(of: #"^(?:[^@/\s]+@)?[^:/\s]+$"#, options: .regularExpression) != nil,
      !source[source.index(after: separator)...].hasPrefix("//"), !source.contains("::") {
      path = String(source[source.index(after: separator)...])
    } else {
      return nil
    }
    guard var leaf = path.split(separator: "/").last.map(String.init) else { return nil }
    if leaf.hasSuffix(".git") { leaf.removeLast(4) }
    guard !leaf.isEmpty, leaf != ".", leaf != "..",
      leaf.rangeOfCharacter(from: CharacterSet(charactersIn: "\\:*?\"<>|").union(.controlCharacters)) == nil else { return nil }
    return leaf
  }

  func selectPublishForge(_ forge: DraftForge?) {
    publishForge = forge
    rebuildRows()
  }

  private func cloneDestination(_ remote: String, repository: String? = nil) -> String {
    guard let root, let name = Self.repositoryName(remote) else { return "" }
    guard ghqCloneLayout else { return (root as NSString).appendingPathComponent(name) }
    let host: String?
    let path: String?
    if let parts = URLComponents(string: remote), parts.host != nil {
      host = parts.host
      path = parts.path
    } else if let separator = remote.firstIndex(of: ":") {
      host = remote[..<separator].split(separator: "@").last.map(String.init)
      path = String(remote[remote.index(after: separator)...])
    } else {
      host = nil
      path = nil
    }
    let relative = repository ?? path?.trimmingCharacters(in: CharacterSet(charactersIn: "/")) ?? ""
    var components = relative.split(separator: "/").map(String.init)
    if !components.isEmpty { components[components.count - 1] = name }
    let unsafe = CharacterSet(charactersIn: "\\:*?\"<>|").union(.controlCharacters)
    guard let host, !components.isEmpty, ([host] + components).allSatisfy({
      !$0.isEmpty && $0 != "." && $0 != ".." && $0.rangeOfCharacter(from: unsafe) == nil
    }) else { return (root as NSString).appendingPathComponent(name) }
    return (root as NSString).appendingPathComponent(([host] + components).joined(separator: "/"))
  }

  private func browseDestination() {
    guard case .destination(let url) = step, let browse = actions.browse, !busy else { return }
    let resolved = resolvedCloneDestination(input)
    let initial = resolved.map { ($0 as NSString).deletingLastPathComponent } ?? ""
    browse(initial.isEmpty ? "~/" : initial + "/") { [weak self] folder in
      guard let self, step == .destination(url) else { return }
      let name = Self.repositoryName(url) ?? (input as NSString).lastPathComponent
      field.stringValue = (folder as NSString).appendingPathComponent(name)
      rebuildRows()
      window?.makeFirstResponder(field)
    }
  }

  private func resolvedCloneDestination(_ value: String) -> String? {
    let root = actions.activeProjectPath
    let windows = root.map { !$0.hasPrefix("/") && ($0.contains("\\") || $0.dropFirst().hasPrefix(":")) } ?? false
    let relativePrefixes = ["./", "../", ".\\", "..\\"]
    guard value == "." || value == ".." || relativePrefixes.contains(where: { value.hasPrefix($0) }) else { return value }
    guard let root else { return nil }
    let separator = windows ? "\\" : "/"
    let normalized = windows ? root.replacingOccurrences(of: "/", with: "\\") : root
    let prefix = normalized.hasPrefix(separator + separator) ? separator + separator
      : normalized.hasPrefix(separator) ? separator : ""
    var parts = normalized.components(separatedBy: separator).filter { !$0.isEmpty }
    let rootComponents = windows ? (prefix.isEmpty ? 1 : 2) : 0
    for part in value.split(whereSeparator: { $0 == "/" || (windows && $0 == "\\") }) {
      if part == ".." {
        if parts.count > rootComponents { parts.removeLast() }
      } else if part != "." { parts.append(String(part)) }
    }
    let path = prefix + parts.joined(separator: separator)
    return windows && parts.count == 1 ? path + separator : path
  }

  private static func reason(_ error: any Error) -> String {
    if case .rejected(let words) = error as? FoxClientError, !words.isEmpty, words != "RPC" { return words }
    return error.localizedDescription
  }

  func cloneStarted(cancel: @escaping () async throws -> Void) {
    cancelClone = cancel
    rebuildRows()
  }

  func cloneProgress(_ stage: String) {
    cloneStage = stage
    status.stringValue = stage
  }

  @discardableResult
  private func stopClone() -> Task<Void, Never>? {
    guard let cancel = cancelClone else { return nil }
    cancelClone = nil
    cloneProgress(text("Stopping…"))
    return Task { [weak self] in
      do { try await cancel() }
      catch {
        guard let self, busy else { return }
        cancelClone = cancel
        cloneProgress(error.localizedDescription)
      }
    }
  }

  @discardableResult
  func runPrimary() -> Task<Void, Never>? {
    guard !busy, !input.isEmpty else { return nil }
    let value = input
    switch step {
    case .start, .computers, .folderPlace:
      chooseSelected()
      return nil
    case .repository:
      let url = Self.normalizedCloneURL(value)
      guard actions.canClone else {
        error = text("This connection cannot clone repositories.")
        rebuildRows()
        return nil
      }
      guard Self.repositoryName(url) != nil else {
        error = text("Enter a valid Git clone URL.")
        rebuildRows()
        return nil
      }
      repository = value
      foundRepository = nil
      open(.destination(url), input: cloneDestination(url))
      return nil
    case .forge(let forge):
      guard let lookup = actions.lookup else { return nil }
      forgeInput = value
      busy = true
      error = nil
      rebuildRows()
      return Task { [self] in
        do {
          let result = try await lookup(forge.kind, value)
          busy = false
          foundRepository = result
          open(.destination(result.cloneURL), input: cloneDestination(result.cloneURL, repository: result.nameWithOwner))
        } catch {
          busy = false
          self.error = error.localizedDescription
          rebuildRows()
        }
      }
    case .newProject, .destination:
      let make = actions.makeFolder
      let chosenPlace = folderParent ?? actions.lastFolderPlace
      let parent = chosenPlace ?? root
      if step == .newProject {
        guard make == nil || folderSupported == true else { return nil }
        guard (make == nil ? root : parent) != nil else { return nil }
        if make != nil, !ProjectFolder.validName(value) {
          error = text("Choose a different folder name.")
          rebuildRows()
          return nil
        }
      }
      let initializeGit = startsGit
      let destination = resolvedCloneDestination(value)
      if case .destination = step, destination == nil {
        error = text("Choose an absolute path or open a project to use a relative path.")
        rebuildRows()
        return nil
      }
      busy = true
      error = nil
      rebuildRows()
      let step = self.step
      return Task { [self] in
        do {
          let result: (Project, String?)
          if case .destination(let url) = step, let destination {
            result = (try await actions.clone(url, destination, self), nil)
          } else if let make {
            result = try await make(value, chosenPlace, initializeGit)
          } else {
            result = try await actions.create(value)
          }
          var notice = result.1
          if step == .newProject, initializeGit, let forge = publishForge, let publish = actions.publish {
            let owner = forge.auth.account?.value
            let folder = result.0.path.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? value
            let repository = owner.map { $0 + "/" + folder } ?? folder
            do { try await publish(forge.kind, result.0.path, repository) }
            catch { notice = "Could not create the " + forge.label + " repository. " + error.localizedDescription }
          }
          actions.pick(result.0, notice)
          dismiss?()
        } catch {
          if step == .newProject, make != nil, let parent {
            self.error = ProjectFolder.message(for: error, path: ProjectFolder.path(in: parent, named: value),
              computer: selectedComputerName, translate: NativeStrings.text)
          } else { self.error = Self.reason(error) }
        }
        busy = false
        cancelClone = nil
        cloneStage = nil
        rebuildRows()
        window?.makeFirstResponder(field)
      }
    }
  }
}

extension Conversation {
  func openDraftProjectDialog() { workspace?.showProjectPanel(for: self) }
}

extension Workspace {
  func showProjectPanel(for chat: Conversation? = nil, step: DraftProjectDialog.Step = .start,
    input: String? = nil, place requested: Place? = nil, in container: NSView? = nil,
    failed: ((String) -> Void)? = nil, picked: ((Project) -> Void)? = nil
  ) {
    let host = container ?? self
    let own = requested.map(\.id) ?? chat.map { ComputerID.computer($0.id) } ?? ComputerID.computer(hereID)
    let ordered = places.filter { $0.id == own } + places.filter { $0.id != own }.sorted { $0.name < $1.name }
    let fixed = requested ?? (chat?.place.connected == false ? ordered.first(where: { $0.id == own }) : nil)
    let available = (fixed.map { [$0] } ?? ordered).compactMap { place -> (Place, DraftProjectDialog.Machine)? in
      guard place.facts.canOperate,
        let remote = commandServer(for: ComputerID.any(place.id)) as? RemoteServer else { return nil }
      var actions = projectActions(place, remote: remote, chat: chat, host: host)
      if let picked {
        actions.folderOnly = true
        actions.pick = { [weak self] project, notice in
          self?.showProject(project)
          picked(project)
          if let notice { self?.report(notice) }
        }
      }
      return (place, .init(label: place.name, actions: actions, local: isThisMac(place)))
    }
    guard let (targetPlace, first) = available.first, targetPlace.id == own else {
      let place = ordered.first { $0.id == own }
      let connected = place?.facts.connected ?? false
      let name = place?.name ?? NativeStrings.text("This computer")
      let reason = place.flatMap { writeBlock($0.facts.permissions, requiring: "orchestration:operate") }
      let message = connected ? reason ?? NativeStrings.text("This connection cannot add projects.")
        : NativeStrings.format("%@ is disconnected.", name)
      if let failed { failed(message) }
      else if let chat { chat.showDraftFailure(.notice(message)) }
      else { report(message) }
      return
    }
    hidePalette()
    host.subviews.compactMap { $0 as? DraftProjectDialog }.forEach { $0.removeFromSuperview() }
    let away = fixed == nil ? ordered.filter { !$0.facts.connected }.map(\.name) : []
    let dialog = DraftProjectDialog(style: s, actions: first.actions, machines: available.map { $0.1 }, away: away)
    dialog.dismiss = { [weak self, weak dialog, weak chat, weak host] in
      dialog?.removeFromSuperview()
      guard let self, host === self else { return }
      if let chat, chat.window != nil { window?.makeFirstResponder(chat.editor) } else { focus(selected) }
    }
    host.addSubview(dialog)
    dialog.frame = host.bounds
    dialog.autoresizingMask = [.width, .height]
    if step != .start || input != nil { dialog.open(step, input: input) }
    host.window?.makeFirstResponder(dialog.field)
  }

  var projectPanel: DraftProjectDialog? { subviews.lazy.compactMap { $0 as? DraftProjectDialog }.first }

  func isThisMac(_ place: Place) -> Bool {
    guard let destination = place.id == nil ? owner?.root.destination : place.facts.destination else { return false }
    return destination.local || ["localhost", "127.0.0.1", "::1", "[::1]"].contains(destination.base.host ?? "")
  }

  func chooseMacFolder(startingAt path: String? = nil, in host: NSView? = nil, done: @escaping (String) -> Void) {
    guard let window = (host ?? self).window else { return }
    let panel = NSOpenPanel()
    panel.canChooseFiles = false
    panel.canChooseDirectories = true
    panel.canCreateDirectories = false
    panel.prompt = NativeStrings.text("Open")
    if let path { panel.directoryURL = URL(filePath: (path as NSString).expandingTildeInPath, directoryHint: .isDirectory) }
    panel.beginSheetModal(for: window) { answer in
      guard answer == .OK, let folder = panel.url else { return }
      #if FOX_STORE_ENGINE
        do { try FolderAccess.shared.keep(folder) } catch { self.report(error.localizedDescription) }
      #endif
      done(folder.path)
    }
  }

  func registerFolder(_ path: String, named title: String? = nil, on computer: String?, server: any FoxServer,
    createRoot: Bool = true
  ) async throws -> Project {
    if let known = try await listedProject(at: path, on: computer) { return known }
    let id = ComputerID.join(computer, UUID().uuidString)
    let name = title ?? path.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? path
    let project: Project
    if let remote = server as? RemoteServer {
      project = try await remote.registerDraftProject(id, title: name, path: path, createRoot: createRoot)
    } else {
      try await server.send(.newProject(id: id, title: name, path: path, commandID: id, createRoot: createRoot))
      var snapshots = server.shell().makeAsyncIterator()
      guard let state = try await snapshots.next(), let registered = state.projects.first(where: { $0.id == id }) else {
        throw FoxClientError.rejected("The project is unavailable.")
      }
      project = registered
    }
    showProject(project)
    return project
  }

  func awaitProject(_ id: String, from remote: RemoteServer) async throws -> Project {
    if let project = shell.projects.first(where: { $0.id == id }) { return project }
    return try await withThrowingTaskGroup(of: Project.self) { group in
      group.addTask {
        for try await shell in remote.shell() {
          if let project = shell.projects.first(where: { $0.id == id }) { return project }
        }
        throw FoxClientError.rejected("The project is unavailable.")
      }
      group.addTask {
        try await Task.sleep(for: .seconds(6))
        throw FoxClientError.rejected("The project is unavailable.")
      }
      defer { group.cancelAll() }
      guard let project = try await group.next() else { throw CancellationError() }
      return project
    }
  }

  func showProject(_ project: Project) {
    guard !shell.projects.contains(where: { $0.id == project.id }) else { return }
    var state = shell
    state.projects.append(project)
    update(state)
  }

  private func projectActions(_ place: Place, remote: RemoteServer, chat: Conversation?, host: NSView) -> DraftProjectDialogActions {
    let own = place.id == chat.flatMap { ComputerID.computer($0.id) }
    let findProject: (String) async throws -> Project = { [weak self] id in
      guard let self else { throw CancellationError() }
      return try await awaitProject(id, from: remote)
    }
    #if FOX_STORE
      let importWork: (() -> Void)? = nil
    #else
      let importWork: (() -> Void)? = { [weak self] in self?.openWorkLibrary(.importing) }
    #endif
    let canWriteSourceControl = place.facts.permissions.contains("source-control:write")
    let loadForges: (() async throws -> ([DraftForge], Bool))? = canWriteSourceControl ? {
      let result = try await remote.draftForges()
      return (result.forges, result.ghq)
    } : nil
    let lookup: ((String, String) async throws -> DraftForgeRepository)? = canWriteSourceControl ? {
      try await remote.draftLookupRepository($0, repository: $1)
    } : nil
    let publish: ((String, String, String) async throws -> Void)? = canWriteSourceControl ? {
      try await remote.draftPublishRepository($0, cwd: $1, repository: $2)
    } : nil
    let local = isThisMac(place)
    let computerKey = place.id ?? place.facts.destination?.environmentID ?? owner?.destination?.environmentID ?? "local"
    let last = ProjectFolder.lastPlace(on: computerKey)
    let browse: (String, @escaping (String) -> Void) -> Void = { [weak self, weak host] initial, picked in
      if local { self?.chooseMacFolder(startingAt: initial, in: host, done: picked) }
      else { self?.browseServerFolders(remote, initial: initial, register: picked, choiceTitle: "Select") }
    }
    let chooseFolder: ((@escaping () -> Bool, @escaping (String) -> Void) -> Void)? = local ? {
      [weak self, weak host] current, done in
      Task { [weak self, weak host] in
        let base = try? await remote.hostPreferences().addProjectBaseDirectory
        guard current() else { return }
        self?.chooseMacFolder(startingAt: last ?? base.flatMap { $0.isEmpty ? nil : $0 }, in: host, done: done)
      }
    } : nil
    let initialProject = chat?.draft.newChat?.projectID
    return DraftProjectDialogActions(root: { try await remote.draftProjectsRoot() },
      create: { name in
        let result = try await remote.createPaletteProject(named: name)
        return (try await findProject(result.id), result.commitError)
      }, clone: { url, destination, dialog in
        let project = try await remote.clonePaletteProject(remoteURL: url, to: destination)
        dialog.cloneStarted { try await remote.cancelDraftClone(project) }
        try await Conversation.waitForLinkedClone(project, remote: remote, limit: .seconds(6 * 3600)) { [weak dialog] in
          dialog?.cloneProgress($0)
        }
        return try await findProject(project)
      }, pick: { [weak self, weak chat] project, commitError in
        guard let self else { return }
        showProject(project)
        if let chat {
          guard chat.draft.newChat != nil, chat.workspace === self, focused === chat,
            chat.draft.newChat?.projectID == initialProject else { return }
          if own {
            let model = chat.draft.selection
            chat.setDraftFolder(project.path)
            chat.draft.selection = model
            chat.refresh()
          } else { chat.moveComposer(to: place.id, matching: project, exact: true) }
          if let commitError { focused?.showDraftFailure(.notice(commitError)) }
        } else {
          openAddedProject(project.id)
          if let commitError { report(commitError) }
        }
      }, chooseFolder: chooseFolder, add: { [weak self] path in
        guard let self else { throw CancellationError() }
        let project = try await registerFolder(path, on: place.id, server: remote, createRoot: false)
        if let parent = ProjectFolder.parent(of: project.path) { ProjectFolder.remember(parent, on: computerKey) }
        return project
      }, folders: { try await remote.browseFolders($0) }, found: { [weak self] in
        let candidates = try await remote.agentImportCandidates()
        let own = (self?.shell.projects ?? []).filter { ComputerID.computer($0.id) == place.id }
        let known = Set(own.filter { $0.archivedAt == nil }.map(\.path)), removed = Set(own.map(\.path)).subtracting(known)
        return candidates.filter { ($0.projectId == nil || removed.contains($0.path)) && !known.contains($0.path) && !$0.path.contains("/.") }
          .sorted { ($0.lastActiveAt ?? "") > ($1.lastActiveAt ?? "") }
          .map { FoundFolder(title: $0.title, path: $0.path) }
      }, importWork: importWork, loadForges: loadForges, lookup: lookup, publish: publish, browse: browse,
      canClone: canWriteSourceControl,
      activeProjectPath: own ? chat?.draftProject?.path ?? chat?.draft.newChat?.folder : nil,
      makeFolder: { name, parent, initializeGit in
        let result = try await remote.createProjectFolder(name, in: parent, initializeGit: initializeGit)
        if let parent = ProjectFolder.parent(of: result.project.path) { ProjectFolder.remember(parent, on: computerKey) }
        return (result.project, result.commitError)
      }, lastFolderPlace: last, folderSettings: { try await remote.projectFolderSettings() })
  }
}
