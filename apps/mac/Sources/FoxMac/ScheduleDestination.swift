import AppKit
import FoxKit

/// A button that shows its choice and opens a list to search in.
final class FormPicker: ActionButton {
  private let style: Style
  init(_ label: String, style: Style) {
    self.style = style
    super.init(frame: .zero)
    isBordered = false
    alignment = .left
    font = style.settingsRowFont
    lineBreakMode = .byTruncatingTail
    target = self
    action = #selector(invoke)
    paint(style.settingsControlFill, style.corner(13), style.settingsContrastEdge)
    setAccessibilityLabel(NativeStrings.text(label))
    setAccessibilityRole(.popUpButton)
  }
  required init?(coder: NSCoder) { fatalError() }

  override var title: String {
    didSet {
      setAccessibilityValue(title)
      needsDisplay = true
    }
  }

  override func draw(_ dirtyRect: NSRect) {
    let tint = isEnabled ? style.text : style.muted
    let height = ceil((title as NSString).size(withAttributes: [.font: style.settingsRowFont]).height)
    drawPageText(title, style.settingsRowFont, tint, 12, floor((bounds.height - height) / 2), bounds.width - 40)
    if let mark = NSImage(systemSymbolName: "chevron.up.chevron.down", accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: 9, weight: .semibold)) {
      PageControl.draw(mark, tint: style.muted.mixed(toward: style.text, amount: 0.55), in: NSRect(x: bounds.width - 20, y: bounds.midY - 6, width: 9, height: 12))
    }
  }
}

/// Where the folder of a task comes from: the base branch of a new copy, or the path of a folder.
final class ScheduleFolder: FormRows {
  enum Place: Int { case project, copy, other }
  /// `copies` is false when neither the project nor a folder in it is a Git repository, and nil without an answer.
  struct Source {
    var refs: [Branch]
    var copies: Bool?
  }
  static func answer(_ ask: (Int) async throws -> JSONValue) async throws -> (refs: [Branch], isRepo: Bool?) {
    var refs = [Branch](), cursor = 0, isRepo: Bool?
    while true {
      let page = try await ask(cursor)
      refs += page["refs"]?.decode([Branch].self) ?? []
      isRepo = page["isRepo"]?.bool
      guard let next = page["nextCursor"]?.number.map({ Int($0) }), next > cursor, refs.count < 10_000 else { return (refs, isRepo) }
      cursor = next
    }
  }

  static func answer(_ folder: String, from server: any ProjectSettingsHost) async throws -> (refs: [Branch], isRepo: Bool?) {
    try await answer { cursor in
      try await server.projectSettingsRequest("vcs.listRefs", ["cwd": .string(folder), "limit": .number(200), "cursor": .number(Double(cursor))])
    }
  }
  private(set) var canCopy = true
  var learned: () -> Void = {}
  /// The saved choice stays in view, also when the project has no Git repository.
  private var kept: Bool
  private var steppedAside = false
  private var reason: NSTextField?
  private let branch: FormPicker
  private(set) lazy var path = field("Folder path", hint: "/path/to/checkout")
  private let load: (String) async throws -> Source
  private var refs: DraftBranches = .loading
  private var task: Task<Void, Never>?
  private var popover: NSPopover?
  private var folder = ""
  private(set) var base: String?
  private(set) var place = Place.project
  var startsFromRemote = true

  init(_ strategy: JSONValue?, kept: Bool, style: Style, load: @escaping (String) async throws -> Source) {
    branch = FormPicker("Base branch", style: style)
    self.load = load
    self.kept = kept
    super.init(style)
    row("Base branch", branch) { [weak self] in self.map { $0.place == .copy && $0.canCopy } == true }
    row("Folder path", path) { [weak self] in self?.place == .other }
    reason = note()
    branch.run = { [weak self] in self?.choose() }
    restore(strategy, kept: kept)
  }
  required init?(coder: NSCoder) { fatalError() }
  deinit { task?.cancel() }

  static func place(_ strategy: JSONValue?) -> Place {
    switch strategy?["type"]?.string {
    case "worktree": .copy
    case "existing_worktree": .other
    default: .project
    }
  }

  func restore(_ strategy: JSONValue?, kept: Bool) {
    self.kept = kept
    steppedAside = false
    base = strategy?["baseRef"]?.string
    startsFromRemote = Self.place(strategy) == .copy ? strategy?["startFromOrigin"]?.bool ?? false : true
    path.stringValue = strategy?["worktreePath"]?.string ?? ""
    show(Self.place(strategy), in: folder)
  }

  func forget() {
    kept = false
    base = nil
    path.stringValue = ""
  }

  func show(_ place: Place, in folder: String) {
    let moved = folder != self.folder
    self.place = steppedAside && moved ? .copy : place
    steppedAside = false
    if moved {
      self.folder = folder
      task?.cancel()
      task = nil
      refs = .loading
      canCopy = true
    }
    if task == nil, !folder.isEmpty { read() }
    settle()
  }

  private func settle() {
    if !canCopy, place == .copy, !kept {
      place = .project
      steppedAside = true
    }
    reason?.stringValue = canCopy ? "" : NativeStrings.text(place == .copy
      ? "This project has no Git repository, so the task cannot make a folder copy. It runs in the project folder."
      : "This project has no Git repository")
    name()
    refresh()
    learned()
  }

  private func read() {
    task = Task { [weak self, load, folder] in
      let found: DraftBranches
      var copies: Bool?
      do {
        let source = try await load(folder)
        found = .ready(source.refs)
        copies = source.copies
      } catch { found = .failed(error.localizedDescription) }
      guard let self, !Task.isCancelled else { return }
      refs = found
      canCopy = copies != false
      settle()
      (popover?.contentViewController as? DraftBranchPicker)?.update(current: nil, state: listed)
    }
  }

  private var automatic: String? {
    guard case .ready(let found) = refs else { return nil }
    return found.first { $0.isDefault == true }?.name
      ?? ["main", "master"].lazy.compactMap { name in found.first { $0.name == name || $0.name == "origin/" + name }?.name }.first
  }

  private func name() { branch.title = base ?? automatic ?? NativeStrings.text("Default branch") }

  private var listed: DraftBranches {
    guard case .ready(let found) = refs else { return refs }
    return .ready(found.filter { $0.isRemote != true }.map {
      var ref = $0
      ref.current = false
      ref.worktreePath = nil
      return ref
    })
  }

  func branchPicker() -> DraftBranchPicker {
    DraftBranchPicker(style, current: nil, selected: base ?? automatic, state: listed, choose: { [weak self] ref in
      self?.popover?.close()
      self?.base = ref?.name
      self?.name()
    }, retry: { [weak self] in self?.read() }, startFromRemote: (startsFromRemote, { [weak self] in self?.startsFromRemote = $0 }))
  }

  private func choose() {
    let picker = branchPicker(), popover = NSPopover()
    popover.contentViewController = picker
    popover.contentSize = picker.view.frame.size
    popover.appearance = style.appearance
    popover.animates = Motion.enabled
    popover.behavior = .transient
    picker.resize = { [weak popover] in popover?.contentSize = $0 }
    self.popover = popover
    popover.show(relativeTo: branch.bounds, of: branch, preferredEdge: .maxY)
    picker.focusSearch()
  }

  var problem: String? {
    place == .other && path.stringValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      ? "Enter the path of the folder to run in." : nil
  }

  /// Without a base branch the save asks the computer for the default one.
  var strategy: JSONValue {
    switch place {
    case .project: return .object(["type": .string("root")])
    case .other: return .object(["type": .string("existing_worktree"),
      "worktreePath": .string(path.stringValue.trimmingCharacters(in: .whitespacesAndNewlines))])
    case .copy:
      var fields: [String: JSONValue] = ["type": .string("worktree"), "startFromOrigin": .bool(startsFromRemote)]
      fields["baseRef"] = (base ?? (kept ? nil : automatic)).map(JSONValue.string)
      return .object(fields)
    }
  }
}

/// The chat that a task writes into.
final class ScheduleDestination: FormRows {
  private static let modes = [("New chat each run", "new_thread"), ("One chat, continuing the conversation", "continue"),
    ("One chat, fresh session each run", "fresh_session")]
  private static let deliveries = [("Queue", "queue"), ("Steer or start", "auto")]

  private let mode: Choice, delivery: Choice
  private let chat: FormPicker
  private let detail: NSTextField, deliveryDetail: NSTextField
  private let chats: () -> [Chat]
  private let search: (String) async throws -> JSONValue
  private let sendsModes: Bool
  private let saved: (thread: String?, send: String)
  private var project: String
  private var title: String?
  private(set) var thread: String?
  var switched: () -> Void = {}
  /// The task no longer writes into the chat that it was bound to.
  var left: () -> Void = {}

  init(_ task: JSONValue?, project: String, sendsModes: Bool, style: Style, chats: @escaping () -> [Chat],
    search: @escaping (String) async throws -> JSONValue) {
    thread = task?["threadId"]?.string
    saved = (thread, task?["sendMode"]?.string ?? "queue")
    self.project = project
    self.sendsModes = sendsModes
    self.chats = chats
    self.search = search
    let now = Self.mode(task)
    mode = Choice(NativeStrings.text("Destination"), Self.modes.map(\.0), Self.modes.first { $0.1 == now }?.0 ?? Self.modes[0].0) { _ in }
    let send = saved.send
    delivery = Choice(NativeStrings.text("Delivery"), Self.deliveries.map(\.0), Self.deliveries.first { $0.1 == send }?.0 ?? Self.deliveries[0].0) { _ in }
    chat = FormPicker("Destination chat", style: style)
    detail = MaskingLabel(wrappingLabelWithString: "")
    deliveryDetail = MaskingLabel(wrappingLabelWithString: "")
    super.init(style)
    row("Destination", mode)
    row(nil, chat) { [weak self] in self?.oneChat == true }
    add(detail) { true }
    note("Deleting the chat also deletes this task.") { [weak self] in self?.oneChat == true }
    row("Delivery", delivery) { [weak self] in self?.choosesDelivery == true }
    add(deliveryDetail) { [weak self] in self?.choosesDelivery == true }
    mode.choose = { [weak self] _ in self?.update() }
    delivery.choose = { [weak self] _ in self?.update() }
    chat.run = { [weak self] in self?.choose() }
    update()
  }
  required init?(coder: NSCoder) { fatalError() }

  private func add(_ label: NSTextField, when shown: @escaping () -> Bool) {
    label.font = style.font(-2)
    label.textColor = style.muted
    label.isSelectable = false
    note(label, when: shown)
  }

  static func mode(_ task: JSONValue?) -> String {
    task?["threadMode"]?.string ?? (task?["threadId"]?.string == nil ? "new_thread" : "continue")
  }

  var threadMode: String { Self.modes[max(0, mode.indexOfSelectedItem)].1 }
  private var oneChat: Bool { threadMode != "new_thread" }
  private var choosesDelivery: Bool { sendsModes && threadMode == "continue" }

  private func update() {
    if !oneChat, thread != nil {
      leave()
      left()
    }
    chat.title = thread == nil ? NativeStrings.text("Started by the first run")
      : chats().first { $0.id == thread }.map(Self.name) ?? title ?? NativeStrings.text("Chat")
    let words = switch (threadMode, thread == nil) {
    case ("continue", true): "The first run starts a chat with the workspace and model below. Later runs continue that conversation."
    case ("continue", false): "Each run continues this conversation, in its workspace and with its current model."
    case ("fresh_session", true): "The first run starts a chat with the workspace and model below. Later runs post there, each in a fresh session without earlier runs' context."
    case ("fresh_session", false): "Each run starts a fresh session in this chat, without earlier runs' context."
    default: "Each run starts a new chat with the workspace and model below."
    }
    detail.stringValue = NativeStrings.text(words)
    deliveryDetail.stringValue = NativeStrings.text(delivery.indexOfSelectedItem == 1
      ? "Steers the current turn when it can take new input. Otherwise works like Queue, which starts a new turn when the chat is idle."
      : "Waits for the current turn to finish, then starts a new turn.")
    switched()
    refresh()
  }

  private func leave() {
    thread = nil
    title = nil
  }

  /// In its own project the saved chat comes back.
  func move(to project: String, saved: Bool) {
    self.project = project
    leave()
    if saved, oneChat { thread = self.saved.thread }
    update()
  }

  private static func name(_ chat: Chat) -> String { chat.title.isEmpty ? NativeStrings.text("Untitled chat") : chat.title }

  func rows(_ query: String) async throws -> [PagePicker.Row] {
    let found = chats().filter {
      $0.projectID == project && $0.archivedAt == nil && $0.parentID == nil && (query.isEmpty || $0.title.localizedStandardContains(query))
    }.sorted { $0.updatedAt > $1.updatedAt }
    var rows = found.map { PagePicker.Row(id: $0.id, title: Self.name($0), on: $0.id == thread) }
    guard (2...200).contains(query.count), let answer = try? await search(query) else { return rows }
    for older in answer["threads"]?.elements ?? [] where older["projectId"]?.string == project && older["archivedAt"]?.string == nil {
      guard let id = older["id"]?.string, let title = older["title"]?.string, title.localizedStandardContains(query),
        !rows.contains(where: { $0.id == id }) else { continue }
      rows.append(PagePicker.Row(id: id, title: title, on: id == thread))
    }
    return rows
  }

  func pick(_ row: PagePicker.Row) {
    thread = row.id
    title = row.title
    update()
  }

  private func choose() {
    PagePicker(style, prompt: NativeStrings.text("Search chats"), empty: NativeStrings.text("No chats found."),
      missing: NativeStrings.text("No chats found."), load: { [weak self] in try await self?.rows($0) ?? [] },
      choose: { [weak self] in self?.pick($0) }).show(from: chat)
  }

  var fields: [String: JSONValue] {
    var fields: [String: JSONValue] = ["threadMode": .string(threadMode), "threadId": thread.map(JSONValue.string) ?? .null]
    if thread == nil, saved.thread != nil { fields["unbindThread"] = .bool(true) }
    let send = Self.deliveries[max(0, delivery.indexOfSelectedItem)].1
    if choosesDelivery, send != saved.send { fields["sendMode"] = .string(send) }
    return fields
  }
}
