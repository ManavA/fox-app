import AppKit
import FoxKit

/// Makes a project from a name, in the place of the project menu.
final class DraftNewProject: NSViewController, NSTextFieldDelegate {
  struct Place: Equatable {
    var folder: String?
    var computer: String?
    var canChange = false

    @MainActor var text: String {
      let folder = DraftProjectDialog.shortPath(folder ?? "")
      return computer.map {
        NativeStrings.text("in %@ on %@").replacingFirst("%@", with: folder).replacingFirst("%@", with: $0)
      } ?? NativeStrings.text("in %@").replacingFirst("%@", with: folder)
    }
  }

  private static let width: CGFloat = 288
  let field = LiteralTextField()
  let problem: NSTextField
  let placeLine: NSTextField
  private(set) var button: SoftButton!
  private(set) var change: ActionButton!
  private(set) var working = false
  private let style: Style
  private let create: (String) async throws -> Void
  private let changePlace: (NSView) -> Void
  private let back: () -> Void
  private let well = Surface()
  private var top: [NSView] = []
  var renamed: ((String) -> Void)?
  var place: Place { didSet { if isViewLoaded { arrange() } } }

  init(
    _ style: Style, name: String, place: Place, create: @escaping (String) async throws -> Void,
    changePlace: @escaping (NSView) -> Void, back: @escaping () -> Void
  ) {
    self.style = style
    self.place = place
    self.create = create
    self.changePlace = changePlace
    self.back = back
    problem = style.softLabel("", 12, wraps: true)
    placeLine = style.softLabel("", 12, muted: true)
    super.init(nibName: nil, bundle: nil)
    field.stringValue = name
  }

  required init?(coder: NSCoder) { fatalError() }

  override func loadView() {
    let surface = draftMenuSurface(style, width: Self.width, height: 134)
    surface.paintChrome(style.panel, radius: style.corner(9), edge: style.windowLine.withAlphaComponent(0.58))
    view = surface
    let title = NativeStrings.text("New project")
    let leave = style.button(NativeStrings.text("Back"), "chevron.left") { [weak self] in self?.goBack() }
    leave.imagePosition = .imageOnly
    leave.contentTintColor = style.muted
    let heading = style.softLabel(title, 13, .semibold)
    top = [leave, heading]
    well.paint(style.text.withAlphaComponent(0.08), style.corner(7))
    field.isBezeled = false
    field.drawsBackground = false
    field.focusRingType = .none
    field.font = style.soft(13)
    field.textColor = style.text
    field.placeholderString = NativeStrings.text("Project name")
    field.setAccessibilityLabel(NativeStrings.text("Project name"))
    field.delegate = self
    problem.textColor = style.red
    placeLine.lineBreakMode = .byTruncatingMiddle
    change = style.button(NativeStrings.text("Change")) { [weak self] in
      guard let self, !working else { return }
      changePlace(change)
    }
    change.font = style.soft(12, .medium)
    change.contentTintColor = style.accent
    button = SoftButton(NativeStrings.text("Create"), .primary, style: style, height: 24) { [weak self] in self?.submit() }
    button.keyEquivalent = ""
    for view in top + [well, field, problem, placeLine, change, button] as [NSView] { surface.addSubview(view) }
    arrange()
  }

  func focusName() {
    view.window?.makeFirstResponder(field)
    field.currentEditor()?.selectedRange = NSRange(location: field.stringValue.utf16.count, length: 0)
  }

  func goBack() {
    if !working { back() }
  }

  func controlTextDidChange(_ notification: Notification) {
    renamed?(field.stringValue)
    problem.stringValue = ""
    arrange()
  }

  func control(_ control: NSControl, textView: NSTextView, doCommandBy command: Selector) -> Bool {
    guard !textView.hasMarkedText() else { return false }
    switch command {
    case #selector(NSResponder.insertNewline(_:)): submit()
    case #selector(NSResponder.cancelOperation(_:)): goBack()
    default: return false
    }
    return true
  }

  static func fault(in name: String) -> String? {
    if name.count > 200 { return "This name is too long." }
    let slash = name.unicodeScalars.contains { "/\\".unicodeScalars.contains($0) || CharacterSet.controlCharacters.contains($0) }
    guard !slash, name.contains(where: { $0.isLetter || $0.isNumber }) else {
      return "A name needs a letter or a number, and no slash."
    }
    return ProjectFolder.validName(name) ? nil : "Choose a different folder name."
  }

  private var name: String { field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines) }

  @discardableResult func submit() -> Task<Void, Never>? {
    guard !working, !name.isEmpty, place.folder != nil else { return nil }
    if let fault = Self.fault(in: name) {
      show(NativeStrings.text(fault))
      return nil
    }
    problem.stringValue = ""
    working = true
    arrange()
    let name = name
    return Task { [weak self, create] in
      do { try await create(name) } catch { self?.show(error) }
      self?.working = false
      self?.arrange()
    }
  }

  func show(_ error: Error) {
    let reason = pageMessage(error)
    show(NativeStrings.text(reason == "RPC" ? "Couldn’t create the project." : reason))
  }

  func show(_ text: String) {
    problem.stringValue = text
    arrange()
    NSAccessibility.post(element: problem, notification: .announcementRequested, userInfo: [.announcement: text])
  }

  private func arrange() {
    guard isViewLoaded, let surface = view as? Surface else { return }
    let inside = Self.width - 24
    surface.put(top[0], 6, 7, 24, 24)
    surface.put(top[1], 34, 10, inside - 24, 18)
    surface.put(well, 12, 38, inside, 30)
    surface.put(field, 20, 44, inside - 16, 18)
    var y: CGFloat = 76
    problem.isHidden = problem.stringValue.isEmpty
    if !problem.isHidden {
      let height = ceil(problem.sizeThatFits(NSSize(width: inside, height: .greatestFiniteMagnitude)).height)
      surface.put(problem, 12, y, inside, height)
      y += height + 6
    }
    placeLine.stringValue = place.folder == nil ? "" : place.text
    placeLine.toolTip = place.folder
    change.isHidden = !place.canChange || place.folder == nil
    let side = change.isHidden ? 0 : ceil(change.intrinsicContentSize.width) + 8
    let words = min(ceil(placeLine.intrinsicContentSize.width) + 8, inside - side)
    surface.put(placeLine, 12, y, max(0, words), 17)
    surface.put(change, 12 + words, y - 2, side, 21)
    y += 26
    field.isEditable = !working
    change.isEnabled = !working
    button.title = NativeStrings.text(working ? "Creating…" : "Create")
    button.isEnabled = !working && !name.isEmpty && place.folder != nil
    let wide = button.intrinsicContentSize.width
    surface.put(button, Self.width - 12 - wide, y, wide, 24)
    surface.setFrameSize(NSSize(width: Self.width, height: y + 36))
    surface.superview?.needsLayout = true
  }
}

private extension String {
  func replacingFirst(_ part: String, with value: String) -> String {
    range(of: part).map { replacingCharacters(in: $0, with: value) } ?? self
  }
}

struct NewProjectDraft: Equatable {
  var name = ""
  /// Nil means the usual folder of the computer.
  var folder: String?
}

struct NewProjectPort {
  /// The usual folder for new projects, and whether the computer takes another one.
  let place: () async throws -> (folder: String?, canChange: Bool)
  let create: (_ name: String, _ folder: String?) async throws -> (Project, String?)
}

extension Conversation {
  private var newProjectPort: NewProjectPort? {
    if let draftProjectPort { return draftProjectPort }
    guard let remote = server as? RemoteServer, let workspace else { return nil }
    return NewProjectPort(place: { try await remote.newProjectPlace() }, create: { name, folder in
      let made = try await remote.createPaletteProject(named: name, parent: folder, exact: true)
      return (try await workspace.awaitProject(made.id, from: remote), made.commitError)
    })
  }

  func showNewProject(named name: String? = nil, anchor: NSView? = nil, backToMenu: Bool = false) {
    guard let workspace, draft.newChat != nil, !draft.sending, !draft.pendingLaunch else { return }
    if draftProjectPort == nil, server is RemoteServer, workspace.live {
      closeDraftFloatingMenu(restoreFocus: false)
      workspace.showProjectPanel(for: self, step: .newProject, input: name)
      return
    }
    guard online, let port = newProjectPort, place.permissions.contains("orchestration:operate") || draftProjectPort != nil else {
      showDraftFailure(.notice(online ? "This connection cannot add projects." : "The computer is disconnected."))
      return
    }
    if let name { newProject.name = name }
    let own = ComputerID.computer(id)
    let computers = workspace.places.filter { $0.facts.connected && $0.facts.permissions.contains("orchestration:operate") }
    let here = workspace.places.first { $0.id == own }
    let label = computers.count > 1 || here.map(workspace.isThisMac) == false ? here?.name : nil
    var folders = false
    let form = DraftNewProject(s, name: newProject.name,
      place: .init(folder: newProject.folder, computer: label),
      create: { [weak self] name in
        guard let self else { return }
        let (project, commitError) = try await port.create(name, newProject.folder)
        finishNewProject(project, commitError: commitError)
      }, changePlace: { [weak self] button in
        self?.chooseNewProjectPlace(from: button, folders: folders, computers: computers.filter { $0.id != own },
          backToMenu: backToMenu)
      }, back: { [weak self] in
        guard let self else { return }
        closeDraftFloatingMenu(restoreFocus: !backToMenu)
        if backToMenu { showDraftProjects() }
      })
    form.renamed = { [weak self] in self?.newProject.name = $0 }
    let anchor = anchor ?? (draftStart.isHidden ? heroProject : draftStart.create.isHidden ? draftStart.choose : draftStart.create)
    showDraftFloatingMenu(form, anchor: anchor, placement: .project)
    form.focusName()
    Task { [weak self, weak form] in
      do {
        let usual = try await port.place()
        guard let self, let form else { return }
        folders = usual.canChange
        if !folders { newProject.folder = nil }
        form.place = .init(folder: newProject.folder ?? usual.folder, computer: label, canChange: usual.canChange || computers.count > 1)
        if usual.folder == nil { form.show(NativeStrings.text("This computer cannot make projects.")) }
      } catch { form?.show(error) }
    }
  }

  private func finishNewProject(_ project: Project, commitError: String?) {
    newProject = NewProjectDraft(folder: newProject.folder)
    guard let workspace else { return }
    workspace.showProject(project)
    guard draft.newChat != nil, !draft.sending, !draft.pendingLaunch else { return }
    let model = draft.selection
    selectDraftProject(project, id: project.id)
    draft.selection = model
    closeDraftFloatingMenu()
    refresh()
    window?.makeFirstResponder(editor)
    if let commitError { showDraftFailure(.notice(commitError)) }
  }

  private func chooseNewProjectPlace(from button: NSView, folders: Bool, computers: [Workspace.Place], backToMenu: Bool) {
    guard !computers.isEmpty else { return browseNewProjectPlace(backToMenu: backToMenu) }
    let menu = NSMenu()
    menu.appearance = appearance
    if folders {
      menu.chatAction(NativeStrings.text("Choose a folder…")) { [weak self] in self?.browseNewProjectPlace(backToMenu: backToMenu) }
      menu.addItem(.separator())
    }
    for computer in computers {
      menu.chatAction(computer.name) { [weak self] in self?.moveNewProject(to: computer.id) }
    }
    menu.popUp(positioning: nil, at: NSPoint(x: 0, y: button.bounds.maxY + 2), in: button)
  }

  func moveNewProject(to computer: String?) {
    guard let workspace else { return }
    let name = newProject.name
    closeDraftFloatingMenu(restoreFocus: false)
    moveComposer(to: computer, matching: nil)
    guard let moved = workspace.focused, ComputerID.computer(moved.id) == computer else { return }
    workspace.layoutSubtreeIfNeeded()
    moved.showNewProject(named: name)
  }

  private func browseNewProjectPlace(backToMenu: Bool) {
    guard let workspace else { return }
    let start = newProject.folder
    let done: (String) -> Void = { [weak self] path in
      self?.newProject.folder = path
      self?.showNewProject(backToMenu: backToMenu)
    }
    if workspace.places.first(where: { $0.id == ComputerID.computer(id) }).map(workspace.isThisMac) == true {
      workspace.chooseMacFolder(startingAt: start, done: done)
    } else if let reader = server as? any ServerFolderReader {
      closeDraftFloatingMenu(restoreFocus: false)
      let from = start ?? "~"
      let separator = from.contains("\\") ? "\\" : "/"
      workspace.browseServerFolders(reader, initial: from.hasSuffix(separator) ? from : from + separator,
        register: done, choiceTitle: "Select")
    }
  }
}

extension Workspace {
  /// The command starts in the open new chat, or in a fresh one.
  func startNewProject() {
    hidePalette()
    if focused?.draft.newChat == nil || focused?.draft.newChat?.triage != nil || focused?.draft.sending == true
      || focused?.draft.pendingLaunch == true { newChat() }
    layoutSubtreeIfNeeded()
    focused?.showNewProject()
  }
}
