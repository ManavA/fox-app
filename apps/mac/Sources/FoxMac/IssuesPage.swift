import AppKit
import FoxKit

final class IssuesPage: WorkspacePage {
  private(set) var listing: IssueListing?
  private var flat = [IssueEntry]()
  private var asked = IssueListPreferences()
  private var viewID: String?
  private var failures = [String: String]()

  override var name: String { "Issues" }
  override var prompt: String { "Search issues" }
  override var loadingText: String { "Loading issues…" }
  override var query: String {
    get { view.q ?? "" }
    set { view.q = newValue.isEmpty ? nil : newValue }
  }
  var view: IssueListPreferences {
    get { workspace?.root.p.issueList ?? asked }
    set {
      asked = newValue
      workspace?.root.p.issueList = newValue
      workspace?.root.changed?()
    }
  }
  private var views: [SavedPageView<IssueListPreferences>] {
    get { workspace?.root.p.issueViews ?? [] }
    set { workspace?.root.p.issueViews = newValue; workspace?.root.changed?() }
  }
  func change(_ edit: (inout IssueListPreferences) -> Void) {
    var next = view
    edit(&next)
    view = next
    field.stringValue = next.q ?? ""
    rebuildToolbar()
    reload()
  }

  override func toolbar() -> [PageControl] {
    let saved = views.first { $0.id == viewID }
    let filter = PageControl(s, saved?.name ?? NativeStrings.text("Filter"), symbol: "line.3.horizontal.decrease") {}
    filter.badge = view.activeFilterCount
    filter.setAccessibilityLabel(view.activeFilterCount == 0 ? filter.title
      : NativeStrings.text("%1$@, %2$@ active").replacingOccurrences(of: "%1$@", with: filter.title)
        .replacingOccurrences(of: "%2$@", with: String(view.activeFilterCount)))
    filter.run = { [weak self, weak filter] in if let self, let filter { filter.drop(filterMenu(filter)) } }
    return [filter]
  }
  private var fresh = false

  private func refreshNow() {
    fresh = true
    reload()
  }

  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    guard event.modifierFlags.intersection([.command, .shift, .option, .control]) == .command, event.charactersIgnoringModifiers == "r",
      window?.attachedSheet == nil, !isHiddenOrHasHiddenAncestor else { return super.performKeyEquivalent(with: event) }
    refreshNow()
    return true
  }

  private func submenu(_ title: String, _ menu: NSMenu) -> NSMenuItem {
    let item = NSMenuItem(title: NativeStrings.text(title), action: nil, keyEquivalent: "")
    item.submenu = menu
    return item
  }

  func filterMenu(_ anchor: NSView) -> NSMenu {
    let menu = pageMenu(s)
    menu.choices("State", [("Open", "open"), ("Closed", "closed"), ("All", "all")], chosen: view.status) { [weak self] value in
      self?.change { $0.status = value ?? "open" }
    }
    menu.choices("Involvement", [("Everyone", "all"), ("Assigned to me", "assigned"), ("Opened by me", "authored"), ("Mentions me", "mentioned")],
      chosen: view.who) { [weak self] value in self?.change { $0.who = value ?? "all" } }
    menu.addItem(.separator())
    menu.chatAction(view.label?.isEmpty == false ? "Labels: \(view.label!.count) selected" : "Labels…") { [weak self, weak anchor] in
      if let anchor { self?.pick(labels: true, from: anchor) }
    }
    menu.chatAction(view.assignee.map { "Assignee: " + $0 } ?? "Assignee…") { [weak self, weak anchor] in
      if let anchor { self?.pick(labels: false, from: anchor) }
    }
    let hosts = Set((listing?.trackers ?? []).map(\.host)).sorted()
    if hosts.count > 1 {
      menu.choices("Host", [("All hosts", nil)] + hosts.map { ($0, $0) }, chosen: view.host) { [weak self] value in self?.change { $0.host = value } }
    }
    let item = NSMenuItem(title: "Projects", action: nil, keyEquivalent: ""), list = pageMenu(s)
    for project in pageProjects(workspace) {
      list.chatAction(project.name) { [weak self] in
        self?.change {
          var hidden = $0.hideProjects ?? []
          if let index = hidden.firstIndex(of: project.id) { hidden.remove(at: index) } else { hidden.append(project.id) }
          $0.hideProjects = hidden.isEmpty ? nil : hidden
        }
      }
      list.items.last?.state = view.hideProjects?.contains(project.id) == true ? .off : .on
    }
    item.submenu = list
    menu.addItem(item)
    if view.activeFilterCount > 0 {
      menu.addItem(.separator())
      menu.chatAction("Clear filters") { [weak self] in self?.change { $0.clearFilters() } }
    }
    menu.addItem(.separator())
    let sort = pageMenu(s)
    for (value, title) in [("updated", "Recently updated"), ("created", "Newest")] {
      sort.chatAction(title) { [weak self] in self?.change { $0.order = value } }
      sort.items.last?.state = (view.order ?? "updated") == value ? .on : .off
    }
    menu.addItem(submenu("Sort", sort))
    menu.addItem(submenu("Views", savedViewMenu(s, views, selected: viewID, now: view, suggestion: view.who == "assigned" ? "Issues Assigned to Me" : "",
      choose: { [weak self] saved in self?.viewID = saved.id; self?.change { $0 = saved.preferences } },
      save: { [weak self] in self?.views = $0; self?.viewID = $1; self?.rebuildToolbar() },
      ask: { [weak self] in self?.askName($0, $1, $2, $3) })))
    menu.addItem(.separator())
    menu.chatAction("Refresh") { [weak self] in self?.refreshNow() }
    menu.items.last?.keyEquivalent = "r"
    menu.items.last?.keyEquivalentModifierMask = .command
    return menu
  }

  private func pick(labels: Bool, from anchor: NSView) {
    let entries = listing?.entries ?? []
    let names = labels
      ? Dictionary(entries.flatMap(\.labels).map { ($0.name, $0.color) }) { first, _ in first }
      : Dictionary(entries.flatMap(\.assignees).map { ($0.login, String?.none) }) { first, _ in first }
    let view = view
    PagePicker(s, prompt: labels ? "Search labels" : "Search people", empty: labels ? "No labels." : "Nobody is assigned.",
      missing: labels ? "No labels match." : "Nobody matches.") { text in
      let rows = names.filter { text.isEmpty || PageText.fold($0.key).contains(PageText.fold(text)) }
        .sorted { $0.key.localizedStandardCompare($1.key) == .orderedAscending }
        .map { PagePicker.Row(id: $0.key, title: $0.key, color: labels ? PageChip.color($0.value) ?? .gray : nil,
          on: labels ? view.label?.contains($0.key) == true : view.assignee == $0.key) }
      return (text.isEmpty ? [PagePicker.Row(id: "", title: labels ? "Any" : "Anyone", on: labels ? view.label?.isEmpty != false : view.assignee == nil)] : []) + rows
    } choose: { [weak self] row in
      self?.change {
        if !labels { $0.assignee = row.id.isEmpty ? nil : row.id; return }
        guard !row.id.isEmpty else { $0.label = nil; return }
        var chosen = $0.label ?? []
        if let index = chosen.firstIndex(of: row.id) { chosen.remove(at: index) } else { chosen.append(row.id) }
        $0.label = chosen.isEmpty ? nil : chosen
      }
    }.show(from: anchor)
  }

  override func detail(_ id: String) -> PageDetail? {
    guard let entry = listing?.entries.first(where: { $0.id == id }) ?? remembered[id],
      let source = sources().first(where: { $0.id == ComputerID.computer(entry.projectId) }) else { return nil }
    remembered[id] = entry
    return IssueView(self, entry, source.host)
  }
  private var remembered = [String: IssueEntry]()
  override func tabTitle(_ id: String) -> String { remembered[id]?.displayKey ?? "Issue" }
  override func itemID(_ index: Int) -> String { flat[index].id }

  func updated(_ id: String, _ edit: (inout IssueEntry) -> Void) {
    guard let index = listing?.entries.firstIndex(where: { $0.id == id }) else { return }
    edit(&listing!.entries[index])
    refreshRows()
  }

  static func glyph(_ state: IssueState, _ s: Style) -> (symbol: String, color: NSColor) {
    switch state.category {
    case "closed", "done", "completed": state.closeReason == "not-planned" ? ("slash.circle", s.muted) : ("checkmark.circle", s.accent)
    case "canceled", "cancelled": ("slash.circle", s.muted)
    default: ("smallcircle.filled.circle", s.green)
    }
  }

  override func model(_ index: Int) -> PageRowModel {
    let entry = flat[index], glyph = Self.glyph(entry.state, s)
    var facts = [(text: String, color: NSColor)]()
    if let author = entry.author { facts.append((author.login, s.muted)) }
    facts.append((entry.scope, s.muted))
    if !entry.assignees.isEmpty { facts.append(("assigned to " + entry.assignees.map(\.login).joined(separator: ", "), s.muted)) }
    if entry.commentCount > 0 { facts.append(("\(entry.commentCount) \(entry.commentCount == 1 ? "comment" : "comments")", s.muted)) }
    return PageRowModel(glyph: glyph.symbol, tint: glyph.color, title: entry.title, number: entry.displayKey, facts: facts,
      labels: entry.labels, status: ["open", "closed"].contains(entry.state.name.lowercased()) ? nil : (entry.state.name, s.muted),
      age: PageText.age(view.order == "created" ? entry.createdAt : entry.updatedAt))
  }

  override func itemMenu(_ index: Int) -> NSMenu? {
    let entry = flat[index], menu = pageMenu(s)
    menu.chatAction("Open") { [weak self] in self?.open(entry.id) }
    menu.chatAction("Open on the web") { openWeb(entry.url) }
    menu.addItem(.separator())
    menu.chatAction("Copy link") { SourceList.copy(entry.url) }
    menu.chatAction("Copy issue number") { SourceList.copy(entry.displayKey) }
    return menu
  }

  override func fetch(more: Bool) async {
    let view = view, fresh = fresh
    self.fresh = false
    if listing == nil, !more, let saved: IssueListing = cache?.load("issues") {
      listing = saved
      refreshRows()
    }
    let hosts = sources()
    problem = nil
    guard !hosts.isEmpty else { problem = "offline"; return }
    let cursors = more ? listing?.nextCursors : nil
    var next = more ? listing : nil, failed = [String: String]()
    for source in hosts {
      if Task.isCancelled { return }
      do {
        let page: IssueListing = try await source.host.page("issues.list", view.input(cursors: cursors, refresh: fresh))
        if Task.isCancelled { return }
        guard var all = next else { next = page; continue }
        let left = hosts.count == 1 ? [:] : all.nextCursors.filter { cursors?[$0.key] == nil }
        let earlier = hosts.count == 1 ? [] : all.errors
        let trackers = all.trackers
        all.append(page)
        all.nextCursors.merge(left) { new, _ in new }
        all.errors = earlier + page.errors.filter { !earlier.contains($0) }
        all.trackers = trackers + page.trackers.filter { one in !trackers.contains { $0.tracker == one.tracker && $0.host == one.host } }
        next = all
      } catch {
        if Task.isCancelled { return }
        failed[source.name] = pageMessage(error)
      }
    }
    failures = failed
    if let next, failed.count < hosts.count { listing = next } else { problem = failed.values.first ?? "" }
    if failed.isEmpty, !more, view == IssueListPreferences(), let listing { cache?.save(listing, as: "issues") }
  }

  override func arrange() -> [PageRow] {
    guard let listing else { return [] }
    let words = PageText.fold(view.q ?? "").split(separator: " ")
    var shown = listing
    shown.entries = listing.entries.filter { entry in
      let hay = PageText.fold([entry.title, entry.displayKey, entry.scope, entry.author?.login ?? "", entry.labels.map(\.name).joined(separator: " ")].joined(separator: " "))
      return (busy ? words.allSatisfy { hay.contains($0) } : true) && view.hideProjects?.contains(entry.projectId) != true
        && (view.host == nil || view.host == entry.host)
        && (view.assignee == nil || entry.assignees.contains { $0.login == view.assignee })
        && (view.label ?? []).allSatisfy { label in entry.labels.contains { $0.name == label } }
    }
    let groups = shown.groups(sort: view.order)
    flat = groups.flatMap(\.entries)
    var rows = [PageRow](), index = 0
    if let problem, !flat.isEmpty { rows.append(.note((problem == "offline" ? "Not connected." : problem) + " Showing the last issues loaded.")) }
    if problem == nil {
      rows += failures.sorted { $0.key < $1.key }.map { .note("\($0.key): \($0.value)") }
      rows += listing.errors.map { .note("\($0.projectTitle): \($0.message)") }
    }
    for group in groups {
      if let title = group.title { rows.append(.heading(title)) }
      for _ in group.entries { rows.append(.entry(index)); index += 1 }
    }
    if !flat.isEmpty, !listing.nextCursors.isEmpty { rows.append(.more) }
    return rows
  }

  override func emptyState() -> PageEmpty? {
    let retry = PageControl(s, "Retry", symbol: "arrow.clockwise") { [weak self] in self?.reload() }
    let settings = PageControl(s, "Open settings") { [weak self] in self?.workspace?.owner?.root.openSettings(.sourceControl) }
    if problem == "offline" {
      return PageEmpty(s, symbol: "wifi.slash", "Not connected", "Issues appear here when a computer is connected.", [retry])
    }
    if let problem { return PageEmpty(s, symbol: "exclamationmark.triangle", "Could not load issues", problem, [settings, retry]) }
    let projects = pageProjects(workspace)
    if !projects.isEmpty, projects.allSatisfy({ view.hideProjects?.contains($0.id) == true }) {
      return PageEmpty(s, symbol: "eye.slash", "Every project is hidden", "Show a project to read its issues.",
        [PageControl(s, "Show all projects") { [weak self] in self?.change { $0.hideProjects = nil } }])
    }
    let trackers = listing?.trackers ?? []
    if let broken = trackers.first(where: { !$0.configured }), !trackers.contains(where: \.configured) {
      return PageEmpty(s, symbol: "exclamationmark.triangle", "Could not load issues", broken.detail ?? "Sign in to \(broken.host) first.", [settings, retry])
    }
    if listing != nil, trackers.isEmpty {
      return PageEmpty(s, symbol: "smallcircle.filled.circle", "No trackers to read", "Add a project whose remote is on a supported tracker.", [settings])
    }
    if listing?.entries.isEmpty != false, let first = listing?.errors.first {
      return PageEmpty(s, symbol: "exclamationmark.triangle", "Could not load issues", first.message, [settings, retry])
    }
    if view.q?.isEmpty == false {
      return PageEmpty(s, symbol: "magnifyingglass", "Nothing matches that.", "Try fewer words, or search by number.",
        [PageControl(s, "Clear search") { [weak self] in self?.field.stringValue = ""; self?.search(now: true) }])
    }
    return PageEmpty(s, symbol: "smallcircle.filled.circle", view.narrowed ? "No issues under these filters." : "No issues",
      view.narrowed ? "Widen the filters to see more." : "Issues from every project in this workspace appear here.",
      view.narrowed ? [PageControl(s, "Clear filters") { [weak self] in self?.change { $0.clearFilters() } }] : [retry])
  }
}

final class IssueView: PageDetail {
  let page: IssuesPage
  private var entry: IssueEntry
  let host: any PagesHost
  private(set) var issue: IssueDetail?
  private var problem: String?, note: String?
  private var editing: String?
  private var editors = [String: PageEditor]()
  private var drafts = [String: String]()
  private var linked = [(id: String, title: String)]()
  private var loaded: Date?
  private var busy = false
  private var tasks = [Task<Void, Never>]()
  let body = PageScroll()
  private var s: Style { page.s }
  private var ref: [String: JSONValue] { entry.ref }

  init(_ page: IssuesPage, _ entry: IssueEntry, _ host: any PagesHost) {
    self.page = page
    self.entry = entry
    self.host = host
    super.init(frame: .zero)
    paint(page.s.canvas)
    body.maximum = 860
    body.column.padding = 14
    addSubview(body)
    issue = page.cache?.load(cacheName)
    rebuild()
  }
  required init?(coder: NSCoder) { fatalError() }
  private var cacheName: String { "issue-" + entry.id.map { $0.isLetter || $0.isNumber ? String($0) : "-" }.joined() }

  override func adopt(_ old: PageDetail) {
    guard let old = old as? IssueView else { return }
    issue = old.issue
    editing = old.editing
    linked = old.linked
    loaded = old.loaded
    for (name, editor) in old.editors { drafts[name] = editor.text.string }
    rebuild()
  }
  override func appeared() { if loaded.map({ Date.now.timeIntervalSince($0) > 30 }) ?? true { load() } }

  func load(refresh: Bool = false) {
    loaded = .now
    tasks.append(Task { [weak self] in
      guard let self else { return }
      do {
        let next: IssueDetail = try await host.page("issues.detail", ref.merging(refresh ? ["refresh": .bool(true)] : [:]) { $1 })
        issue = next
        problem = nil
        page.cache?.save(next, as: cacheName)
      } catch { problem = pageMessage(error) }
      rebuild()
      struct Linked: Decodable, Sendable { struct One: Decodable, Sendable { let id, title: String }; let threads: [One] }
      if let answer: Linked = try? await host.page("issues.linkedThreads", ref) {
        linked = answer.threads.map { ($0.id, $0.title) }
        rebuild()
      }
    })
  }

  func send(_ method: String, _ extra: [String: JSONValue], _ failure: String, then done: @escaping (IssueView) -> Void) {
    guard !busy else { return }
    busy = true
    note = nil
    tasks.append(Task { [weak self] in
      guard let self else { return }
      do {
        try await host.write(method, ref.merging(extra) { $1 })
        busy = false
        done(self)
        rebuild()
        load()
      } catch {
        busy = false
        note = "\(failure) \(pageMessage(error))"
        rebuild()
      }
    })
  }

  private func editor(_ name: String, _ prompt: String, value: String = "", action: String, lines: CGFloat = 4, cancel: Bool = true,
    allowsEmpty: Bool = false, _ perform: @escaping (String) async throws -> Void) -> PageEditor
  {
    if let held = editors[name] { return held }
    let made = PageEditor(s, prompt, value: drafts[name] ?? value, action: action, cancel: !cancel ? nil : { [weak self] in self?.finished(name) },
      allowsEmpty: allowsEmpty, perform: perform)
    made.lines = lines
    editors[name] = made
    return made
  }
  private func finished(_ name: String) {
    editing = nil
    editors[name] = nil
    drafts[name] = nil
    rebuild()
  }
  private func label(_ words: String, _ color: NSColor? = nil) -> NSTextField { s.label(words, -2, color ?? s.muted) }

  func rebuild() {
    let focus = (window?.firstResponder as? NSTextView).flatMap { $0.isDescendant(of: self) && !$0.isFieldEditor ? $0 : nil }
    let place = body.contentView.bounds.origin, column = body.column
    column.clear()
    column.add(PageFlow([PageControl(s, "\(entry.scope) \(entry.displayKey)", symbol: "arrow.up.right", look: .quiet) { [entry] in openWeb(entry.url) }]))
    if editing == "title", let issue {
      column.add(editor("title", "Title", value: issue.title, action: "Save", lines: 2) { [weak self] value in
        guard let self else { return }
        try await host.write("issues.update", ref.merging(["title": .string(PageText.field(value))]) { $1 })
        self.issue?.title = PageText.field(value)
        page.updated(entry.id) { $0.title = PageText.field(value) }
        finished("title")
      }, gap: 4)
    } else { column.add(PageNote.make(issue?.title ?? entry.title, s.font(3, .semibold), s.text, selectable: true), gap: 4) }
    if let issue { build(issue) }
    else if let problem {
      column.add(PageEmpty(s, symbol: "exclamationmark.triangle", "Could not load this issue", problem,
        [PageControl(s, "Retry", symbol: "arrow.clockwise") { [weak self] in self?.load() }]), gap: 30)
    } else { column.add(PageNote.make("Loading issue…", s.font(-1), s.muted), gap: 12) }
    body.needsLayout = true
    needsLayout = true
    layoutSubtreeIfNeeded()
    body.contentView.scroll(to: place)
    if let focus, focus.window != nil { window?.makeFirstResponder(focus) }
  }

  private func build(_ issue: IssueDetail) {
    let column = body.column, glyph = IssuesPage.glyph(issue.state, s), may = issue.viewerPermissions
    let state = PageControl(s, issue.state.name.capitalized, symbol: glyph.symbol) {}
    state.ink = glyph.color
    state.disclosure = may.setState && !issue.otherStates.isEmpty
    state.isEnabled = state.disclosure && !busy
    state.run = { [weak self, weak state] in if let self, let state { state.drop(stateMenu(issue)) } }
    let more = PageControl.icon(s, "More actions", "ellipsis") {}
    more.run = { [weak self, weak more] in
      guard let self, let more else { return }
      let menu = pageMenu(s)
      for chat in linked.prefix(8) { menu.chatAction("Open chat: " + chat.title) { [weak self] in self?.page.workspace?.open(chat.id) } }
      if !linked.isEmpty { menu.addItem(.separator()) }
      menu.chatAction("Refresh issue") { [weak self] in self?.load(refresh: true) }
      if may.edit, issue.capabilities.edit { menu.chatAction("Edit title") { [weak self] in self?.editing = "title"; self?.rebuild() } }
      menu.chatAction("Open on the web") { openWeb(issue.url) }
      menu.chatAction("Copy link") { SourceList.copy(issue.url) }
      menu.chatAction("Copy issue number") { SourceList.copy(issue.displayKey) }
      more.drop(menu)
    }
    column.add(PageFlow([state, PageControl(s, "Start a chat about it", symbol: "bubble.left", look: .primary) { [weak self] in
      self?.page.workspace?.startPageChat(PullRequestHandoff.issue(issue), project: issue.projectId)
    }, more]), gap: 8)
    let who = issue.author?.login ?? "Someone"
    let facts = ["\(who) opened \(PageText.ago(issue.createdAt))", issue.closedAt.map { "closed " + PageText.ago($0) }, issue.writable ? nil : "Read-only",
      linked.isEmpty ? nil : "Linked from \(linked.count) \(linked.count == 1 ? "chat" : "chats")"]
    column.add(PageNote.make(facts.compactMap { $0 }.joined(separator: " · "), s.font(-2), s.muted), gap: 8)
    if let note { column.add(PageNote.make(note, s.font(-2), s.red, selectable: true), gap: 6) }
    if let problem { column.add(PageNote.make(problem + " Showing the last answer.", s.font(-2), s.amber), gap: 6) }

    var labels: [NSView] = [label("Labels")] + (issue.labels.isEmpty ? [label("None")] : issue.labels.map { PageChip(s, $0.name, dot: PageChip.color($0.color) ?? s.muted) })
    if may.labels, issue.capabilities.labels {
      let edit = PageControl.icon(s, "Change labels", "pencil") {}
      edit.run = { [weak self, weak edit] in if let self, let edit { pick(issue, labels: true, edit) } }
      labels.append(edit)
    }
    column.add(PageFlow(labels), gap: 14)
    var people: [NSView] = [label("Assignees")] + (issue.assignees.isEmpty ? [label("None")] : issue.assignees.map { PageChip(s, $0.login) })
    if may.assignees, issue.capabilities.assignees {
      let edit = PageControl.icon(s, "Change assignees", "pencil") {}
      edit.run = { [weak self, weak edit] in if let self, let edit { pick(issue, labels: false, edit) } }
      people.append(edit)
    }
    column.add(PageFlow(people), gap: 6)

    let edits = may.edit && issue.capabilities.edit && editing != "body"
    section("Description", edits ? [PageControl.icon(s, "Edit description", "pencil") { [weak self] in self?.editing = "body"; self?.rebuild() }] : [])
    if editing == "body" {
      column.add(editor("body", "Description", value: issue.body, action: "Save", lines: 12, allowsEmpty: true) { [weak self] value in
        guard let self else { return }
        try await host.write("issues.update", ref.merging(["body": .string(value)]) { $1 })
        self.issue?.body = value
        finished("body")
      }, gap: 8)
    } else if PageText.readable(issue.body) != nil {
      column.add(PageMarkdown.make(issue.body, s), gap: 8)
      for address in pagePictures(issue.body) { column.add(PagePicture(s, address), gap: 8) }
    } else { column.add(PageNote.make("No description provided.", s.font(-1), s.muted), gap: 8) }
    if issue.capabilities.reactions { column.add(reactions(issue.reactions ?? [], nil), gap: 8) }

    if !issue.linkedPullRequests.isEmpty {
      section("Linked pull requests")
      for link in issue.linkedPullRequests {
        let mark = s.pullRequestGlyph(link.state, draft: link.isDraft)
        let open = PageControl(s, "\(link.title) #\(link.number)", symbol: mark.symbol, look: .quiet) { [weak self] in
          guard let workspace = self?.page.workspace else { openWeb(link.url); return }
          workspace.openPage(.pulls)
          if (workspace.page as? PullRequestsPage)?.submitted(link.url) != true { openWeb(link.url) }
        }
        open.ink = mark.color
        column.add(PageFlow([open] + (link.closesIssue ? [label("Closes this issue")] : [])), gap: 4)
      }
    }
    section("Activity (\(issue.commentCount))")
    if issue.commentsUnavailable == true { column.add(PageNote.make("Comments could not be loaded.", s.font(-1), s.red), gap: 6) }
    if let cursor = issue.commentsCursor {
      column.add(PageFlow([PageControl(s, "Load older comments") { [weak self] in self?.older(cursor) }]), gap: 8)
    }
    if issue.activity.isEmpty, issue.commentsUnavailable != true { column.add(PageNote.make("Nothing has happened here yet.", s.font(-1), s.muted), gap: 6) }
    for item in issue.activity {
      switch item {
      case .event(let event):
        column.add(PageNote.make("\(event.text) · \(PageText.ago(event.createdAt))", s.font(-2), s.muted), gap: 8)
      case .comment(let one):
        let box = PageColumn()
        box.paint(s.panel, s.corner(Measures.controlRadius), s.windowLine)
        box.inset = 12
        box.padding = 10
        var line: [NSView] = [s.label(one.author?.login ?? "ghost", -1, s.text, .medium), label(PageText.ago(one.createdAt))]
        if one.internal == true { line.append(PageChip(s, "Internal note", dot: s.amber)) }
        if let url = one.url { line.append(PageControl.icon(s, "Copy link", "link") { SourceList.copy(url) }) }
        box.add(PageFlow(line, gap: 8))
        box.add(PageMarkdown.make(one.body, s), gap: 6)
        for address in pagePictures(one.body) { box.add(PagePicture(s, address), gap: 8) }
        if issue.capabilities.reactions { box.add(reactions(one.reactions ?? [], one.id), gap: 6) }
        column.add(box, gap: 10)
      }
    }
    if issue.capabilities.comment, may.comment {
      column.add(editor("comment", issue.commentAudiences == true ? "Leave a public comment" : "Leave a comment", action: "Comment", lines: 3, cancel: false) { [weak self] value in
        guard let self else { return }
        try await host.write("issues.comment", ref.merging(["body": .string(value)]
          .merging(issue.commentAudiences == true ? ["audience": .string("public")] : [:]) { $1 }) { $1 })
        load(refresh: true)
      }, gap: 14)
    } else { column.add(PageNote.make("You cannot comment here.", s.font(-1), s.muted), gap: 14) }
  }

  private func section(_ title: String, _ tools: [NSView] = []) {
    body.column.add(PageFlow([s.label(title, 0, s.text, .semibold)] + tools, gap: 10), gap: 20)
  }

  func stateMenu(_ issue: IssueDetail) -> NSMenu {
    let menu = pageMenu(s)
    for state in issue.otherStates {
      menu.chatAction(state.name.capitalized) { [weak self] in
        self?.send("issues.setState", ["state": .string(state.name)], "The state could not be changed.") { view in
          view.issue?.state = state
          view.page.updated(view.entry.id) { $0.state = state }
        }
      }
    }
    return menu
  }

  private func reactions(_ list: [PageReaction], _ subject: String?) -> PageFlow {
    reactionRow(s, list) { [weak self] content, reacted in
      var input: [String: JSONValue] = ["content": .string(content), "reacted": .bool(reacted)]
      input["subjectId"] = subject.map(JSONValue.string)
      self?.send("issues.react", input, "The tracker refused it.") { view in
        guard var next = view.issue else { return }
        if let index = next.comments.firstIndex(where: { $0.id == subject }) {
          next.comments[index].reactions = PageReaction.toggled(next.comments[index].reactions ?? [], content)
        } else if subject == nil { next.reactions = PageReaction.toggled(next.reactions ?? [], content) }
        view.issue = next
      }
    }
  }

  private func older(_ cursor: String) {
    tasks.append(Task { [weak self] in
      guard let self else { return }
      do {
        let page: IssueComments = try await host.page("issues.comments", ref.merging(["cursor": .string(cursor)]) { $1 })
        let later = issue?.comments ?? []
        issue?.comments = page.comments + later
        issue?.commentsCursor = page.nextCursor
      } catch { note = "Comments could not be loaded. " + pageMessage(error) }
      rebuild()
    })
  }

  private struct Candidates: Decodable, Sendable {
    struct Person: Decodable, Sendable { let id, login: String; let name: String? }
    let labels: [PageLabel]
    let assignees: [Person]
  }

  private func pick(_ issue: IssueDetail, labels: Bool, _ anchor: NSView) {
    let scope = ref.filter { $0.key != "key" }
    PagePicker(s, prompt: labels ? "Search labels" : "Search people", empty: labels ? "This repository has no labels." : "Nobody can be assigned.",
      missing: labels ? "No labels match." : "Nobody matches.") { [host] text in
      let answer: Candidates = try await host.page("issues.candidates", scope.merging(text.isEmpty || labels ? [:] : ["query": .string(text)]) { $1 })
      let fits = { (name: String) in text.isEmpty || PageText.fold(name).contains(PageText.fold(text)) }
      return labels
        ? answer.labels.filter { fits($0.name) }.map { one in
          PagePicker.Row(id: one.name, title: one.name, color: PageChip.color(one.color) ?? .gray, on: issue.labels.contains { $0.name == one.name })
        }
        : answer.assignees.filter { fits($0.login + " " + ($0.name ?? "")) }.map { one in
          PagePicker.Row(id: one.id, title: one.login, detail: one.name, on: issue.assignees.contains { $0.login == one.login })
        }
    } choose: { [weak self] row in
      if labels {
        var next = issue.labels
        if row.on { next.removeAll { $0.name == row.id } } else { next.append(PageLabel(name: row.id, color: row.color?.hexText)) }
        self?.send("issues.update", ["labels": .array(next.map { .string($0.name) })], "The issue could not be updated.") { view in
          view.issue?.labels = next
          view.page.updated(view.entry.id) { $0.labels = next }
        }
      } else {
        var next = issue.assignees
        if row.on { next.removeAll { $0.login == row.title } } else { next.append(PagePerson(row.title)) }
        self?.send("issues.update", ["assignees": .array(next.map { .string($0.login) })], "The issue could not be updated.") { view in
          view.issue?.assignees = next
          view.page.updated(view.entry.id) { $0.assignees = next }
        }
      }
    }.show(from: anchor)
  }

  override func layout() {
    super.layout()
    put(body, 0, 0, bounds.width, bounds.height)
  }
}
