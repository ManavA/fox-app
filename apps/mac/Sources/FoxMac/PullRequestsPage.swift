import AppKit
import FoxKit

extension Style {
  func mark(_ name: String, size: CGFloat = Measures.compactSymbol) -> NSImage? {
    guard name == "arrow.triangle.pull" else { return symbol(name, size: size) }
    let image = Workspace.footerSymbol(pullRequest: true)
    image.size = NSSize(width: size, height: size)
    return image
  }
  func color(_ tone: PullRequestEntry.Tone) -> NSColor {
    switch tone { case .good: green; case .bad: red; case .waiting: amber; case .asks: accent; case .quiet: muted }
  }
  func pullRequestGlyph(_ state: String, draft: Bool) -> (symbol: String, color: NSColor) {
    switch state {
    case "merged": ("arrow.triangle.merge", accent)
    case "closed": ("xmark.circle", red)
    default: draft ? ("circle.dashed", muted) : ("arrow.triangle.pull", green)
    }
  }
}

@MainActor func pageMenu(_ style: Style) -> NSMenu {
  let menu = NSMenu()
  menu.autoenablesItems = false
  menu.appearance = style.appearance
  return menu
}

extension NSMenu {
  @MainActor func choices(_ title: String, _ options: [(String, String?)], chosen: String?, _ pick: @escaping (String?) -> Void) {
    let item = NSMenuItem(title: title, action: nil, keyEquivalent: ""), list = NSMenu()
    list.appearance = appearance
    for (name, value) in options {
      list.chatAction(name) { pick(value) }
      list.items.last?.state = value == chosen ? .on : .off
    }
    item.submenu = list
    addItem(item)
  }
}

@MainActor func openWeb(_ address: String) {
  if let url = URL(string: address), ["https", "http"].contains(url.scheme) { Outside.open(url) }
}

@MainActor func pageProjects(_ workspace: Workspace?) -> [Project] {
  (workspace?.root.shell.projects ?? []).filter { $0.archivedAt == nil && workspace?.isScratch($0) != true }
}

final class PullRequestsPage: WorkspacePage {
  private(set) var listing: PullRequestListing? {
    didSet { arrangedView = nil }
  }
  private(set) var groups = [PullRequestGroup]()
  private var flat = [PullRequestEntry]()
  private var arrangedView: PullRequestListPreferences?
  private var groupRows = [PageRow]()
  private var asked = PullRequestListPreferences()
  private var viewID: String?
  private var failures = [String: String]()
  private var held = [String: PullRequestListing]()

  override var name: String { "Pull requests" }
  override var prompt: String { "Search pull requests, or label:bug" }
  override var loadingText: String { "Loading pull requests…" }
  override var moreText: String { "Load more pull requests" }
  override var query: String {
    get { view.q ?? "" }
    set { view.q = newValue.isEmpty ? nil : newValue }
  }

  var view: PullRequestListPreferences {
    get { workspace?.root.p.pullRequestList ?? asked }
    set {
      asked = newValue
      workspace?.root.p.pullRequestList = newValue
      workspace?.root.changed?()
    }
  }
  private var views: [SavedPageView<PullRequestListPreferences>] {
    get { workspace?.root.p.pullRequestViews ?? [] }
    set { workspace?.root.p.pullRequestViews = newValue; workspace?.root.changed?() }
  }

  func change(_ edit: (inout PullRequestListPreferences) -> Void) {
    var next = view
    edit(&next)
    view = next
    field.stringValue = next.q ?? ""
    rebuildToolbar()
    reload()
  }

  override var showsSearch: Bool { !(query.isEmpty && view.activeFilterCount == 0 && listing?.entries.isEmpty != false) }
  override func showsTool(_ tool: PageControl) -> Bool { showsSearch || tool.caption.isEmpty }

  override func toolbar() -> [PageControl] {
    let filters = PageControl(s, "Filters", symbol: "line.3.horizontal.decrease") {}
    filters.badge = view.activeFilterCount
    filters.setAccessibilityLabel(view.activeFilterCount == 0 ? "Filters" : "Filters, \(view.activeFilterCount) active")
    filters.run = { [weak self, weak filters] in if let self, let filters { filters.drop(filterMenu(filters)) } }
    let sort = PageControl(s, "Sort", symbol: "arrow.up.arrow.down") {}
    sort.run = { [weak self, weak sort] in if let self, let sort { sort.drop(sortMenu()) } }
    let saved = views.first { $0.id == viewID }
    let changed = saved.map { $0.preferences != view } ?? false
    let list = PageControl(s, (saved?.name ?? "Views") + (changed ? " *" : ""), symbol: "bookmark") {}
    list.disclosure = true
    list.run = { [weak self, weak list] in if let self, let list { list.drop(viewMenu(list)) } }
    let refresh = PageControl.icon(s, "Refresh", "arrow.clockwise") { [weak self] in self?.refreshAll("pullRequests.invalidate") }
    return [sort, filters, list, refresh]
  }

  func sortMenu() -> NSMenu {
    let menu = pageMenu(s)
    for (value, title) in PullRequestListPreferences.sorts {
      menu.chatAction(title) { [weak self] in self?.change { $0.sort = value } }
      menu.items.last?.state = (view.sort ?? "ready") == value ? .on : .off
    }
    return menu
  }

  func filterMenu(_ anchor: NSView) -> NSMenu {
    let menu = pageMenu(s)
    func choose(_ title: String, _ options: [(String, String?)], _ key: WritableKeyPath<PullRequestListPreferences, String?>, word: String) {
      let typed = PullRequestQuery.parse(view.q ?? "").filters
      let now = switch word {
      case "draft": typed.draft ?? view.draft
      case "review": typed.review ?? view.review
      case "checks": typed.checks ?? view.checks
      default: view[keyPath: key]
      }
      menu.choices(title, options, chosen: now) { [weak self] value in
        self?.change {
          $0[keyPath: key] = value
          let rest = PullRequestQuery.removing(word, from: $0.q ?? "")
          $0.q = rest.isEmpty ? nil : rest
        }
      }
    }
    menu.choices("State", [("All", "all"), ("Open", "open"), ("Closed", "closed"), ("Merged", "merged")], chosen: view.state) { [weak self] value in
      self?.change { $0.state = value ?? "open" }
    }
    menu.choices("Involvement", [("All", "all"), ("Reviewing", "reviewing"), ("Authored", "authored")], chosen: view.involvement) { [weak self] value in
      self?.change { $0.involvement = value ?? "all" }
    }
    menu.addItem(.separator())
    menu.chatAction(view.author.map { "Author: " + $0 } ?? "Author…") { [weak self, weak anchor] in
      if let anchor { self?.pick("authors", from: anchor) }
    }
    menu.chatAction(view.labels?.isEmpty == false ? "Labels: \(view.labels!.count) selected" : "Labels…") { [weak self, weak anchor] in
      if let anchor { self?.pick("labels", from: anchor) }
    }
    choose("Draft", [("All", nil), ("Drafts only", "only"), ("Hide drafts", "hide")], \.draft, word: "draft")
    choose("Review", [("All", nil), ("Approved", "approved"), ("Changes requested", "changes-requested"),
      ("Review required", "review-required"), ("No reviews", "none")], \.review, word: "review")
    choose("Checks", [("All", nil), ("Passing", "passing"), ("Failing", "failing")], \.checks, word: "checks")
    menu.addItem(.separator())
    menu.choices("Project", [("All projects", nil)] + pageProjects(workspace).map { ($0.name, $0.id) }, chosen: view.projectId) { [weak self] value in
      self?.change { $0.projectId = value }
    }
    let hosts = Set((listing?.providers ?? []).map(\.host)).sorted()
    if hosts.count > 1 {
      menu.choices("Host", [("All hosts", nil)] + hosts.map { ($0, $0) }, chosen: view.host) { [weak self] value in
        self?.change { $0.host = value }
      }
    }
    let servers = sources()
    if servers.count > 1 {
      menu.choices("Computer", [("All computers", nil)] + servers.map { ($0.name, $0.id ?? "home") }, chosen: view.environmentId) { [weak self] value in
        self?.change { $0.environmentId = value }
      }
    }
    if view.activeFilterCount > 0 {
      menu.addItem(.separator())
      menu.chatAction("Clear filters") { [weak self] in self?.change { $0.clearFilters() } }
    }
    return menu
  }

  private struct Options: Decodable, Sendable {
    let labels: [PageLabel]
    let authors: [PagePerson]
  }

  private func pick(_ kind: String, from anchor: NSView) {
    let hosts = sources(), project = view.projectId, host = view.host
    let labels = kind == "labels"
    let known = labels
      ? Dictionary(grouping: (listing?.entries ?? []).flatMap(\.labels), by: \.name).map { ($0.key, $0.value.first?.color) }
      : Set((listing?.entries ?? []).compactMap { $0.author?.login }).map { ($0, nil) }
    let picker = PagePicker(s, prompt: labels ? "Search labels" : "Search authors",
      empty: labels ? "No labels." : "No authors.", missing: labels ? "No labels match." : "No authors match."
    ) { [weak self] text in
      var input: [String: JSONValue] = ["kind": .string(kind)]
      input["projectId"] = project.map(JSONValue.string)
      input["host"] = host.map(JSONValue.string)
      if !text.isEmpty { input["query"] = .string(text) }
      var found = known.filter { text.isEmpty || PageText.fold($0.0).contains(PageText.fold(text)) }
        .map { (value: $0.0, name: String?.none, color: $0.1) }
      for source in hosts where project == nil || ComputerID.computer(project) == source.id {
        if let more: Options = try? await source.host.page("pullRequests.filterOptions", input) {
          found += labels ? more.labels.map { ($0.name, $0.description, $0.color) } : more.authors.map { ($0.login, $0.name, nil) }
        }
      }
      var seen = Set<String>()
      let view = self?.view
      let rows = found.filter { seen.insert($0.value.lowercased()).inserted }.sorted { $0.value.localizedStandardCompare($1.value) == .orderedAscending }
        .map { item in
          PagePicker.Row(id: item.value, title: item.value,
            detail: item.name?.isEmpty == false ? item.name : nil, color: labels ? PageChip.color(item.color) ?? .gray : nil,
            on: labels ? view?.labels?.contains(item.value) == true : view?.author == item.value)
        }
      let any = PagePicker.Row(id: "", title: labels ? "Any" : "Anyone",
        on: labels ? view?.labels?.isEmpty != false : view?.author == nil)
      return (text.isEmpty ? [any] : []) + rows
    } choose: { [weak self] row in
      self?.change {
        if !labels { $0.author = row.id.isEmpty ? nil : row.id }
        else if row.id.isEmpty { $0.labels = nil }
        else {
          var chosen = $0.labels ?? []
          if let index = chosen.firstIndex(of: row.id) { chosen.remove(at: index) } else { chosen.append(row.id) }
          $0.labels = chosen.isEmpty ? nil : chosen
        }
        let rest = PullRequestQuery.removing(labels ? "label" : "author", from: $0.q ?? "")
        $0.q = rest.isEmpty ? nil : rest
      }
    }
    picker.show(from: anchor)
  }

  func viewMenu(_ anchor: NSView) -> NSMenu {
    savedViewMenu(s, views, selected: viewID, now: view, suggestion: view.involvement == "reviewing" ? "PRs Requesting My Review" : "",
      choose: { [weak self] saved in
        self?.viewID = saved.id
        self?.change { $0 = saved.preferences }
      }, save: { [weak self] in self?.views = $0; self?.viewID = $1; self?.rebuildToolbar() },
      ask: { [weak self] title, value, taken, done in self?.askName(title, value, taken, done) })
  }

  override func submitted(_ text: String) -> Bool {
    guard let link = PullRequestQuery.pullRequestURL(text) else { return false }
    if let entry = listing?.entries.first(where: {
      $0.host == link.host && $0.repository.lowercased() == link.repository.lowercased() && $0.number == link.number
    }) { open(entry.key); return true }
    let name = link.repository.split(separator: "/").last.map(String.init) ?? ""
    let near = listing?.entries.first { $0.repository.lowercased() == link.repository.lowercased() }
    guard let project = near?.projectId ?? pageProjects(workspace).first(where: { $0.name == name })?.id else {
      workspace?.report("Add the project of this pull request first.")
      return true
    }
    openLinked(link, project)
    return true
  }

  /// Opens the pull request of a chat with the project, the computer and so the account of that chat.
  func open(_ url: String, project: String?) -> Bool {
    guard let project else { return submitted(url) }
    guard let link = PullRequestQuery.pullRequestURL(url) else { return false }
    if let entry = listing?.entries.first(where: {
      $0.host == link.host && $0.repository.lowercased() == link.repository.lowercased() && $0.number == link.number
        && ComputerID.computer($0.projectId) == ComputerID.computer(project)
    }) { open(entry.key) } else { openLinked(link, project) }
    return true
  }

  private func openLinked(_ link: (host: String, repository: String, number: Int), _ project: String) {
    open(note(link, project))
  }
  private func note(_ link: (host: String, repository: String, number: Int), _ project: String) -> String {
    let key = "\(ComputerID.computer(project) ?? ""):\(link.host):\(link.repository)#\(link.number)"
    linked[key] = ["projectId": .string(project), "host": .string(link.host), "repository": .string(link.repository),
      "number": .number(Double(link.number))]
    return key
  }

  /// A view of its own for a pane beside a chat. The page keeps its own tabs.
  func beside(_ url: String, project: String) -> PullRequestView? {
    PullRequestQuery.pullRequestURL(url).flatMap { detail(note($0, project)) as? PullRequestView }
  }
  private var linked = [String: [String: JSONValue]]()

  func entry(_ key: String) -> PullRequestEntry? { listing?.entries.first { $0.key == key } }

  override func detail(_ id: String) -> PageDetail? {
    guard let ref = entry(id)?.ref ?? linked[id] else { return nil }
    let computer = { if case .string(let project)? = ref["projectId"] { ComputerID.computer(project) } else { String?.none } }()
    guard let source = sources().first(where: { $0.id == computer }) else { return nil }
    return PullRequestView(self, id, ref, entry(id), source.host)
  }
  override func tabTitle(_ id: String) -> String { "#" + (id.split(separator: "#").last.map(String.init) ?? id) }
  override func itemID(_ index: Int) -> String { flat[index].key }

  func updated(_ key: String, _ edit: (inout PullRequestEntry) -> Void) {
    guard let index = listing?.entries.firstIndex(where: { $0.key == key }) else { return }
    edit(&listing!.entries[index])
    refreshRows()
  }

  override func model(_ index: Int) -> PageRowModel {
    let entry = flat[index], glyph = s.pullRequestGlyph(entry.state, draft: entry.isDraft)
    var facts = [(text: String, color: NSColor)]()
    if let author = entry.author { facts.append((author.login, s.muted)) }
    facts.append((entry.repository, s.muted))
    if let computer = ComputerID.computer(entry.projectId), let place = sources().first(where: { $0.id == computer }) {
      facts.append((place.name, s.muted))
    }
    let word = entry.status
    var row = PageRowModel(glyph: glyph.symbol, tint: glyph.color, alert: entry.state == "open" && entry.mergeability == "conflicting",
      title: entry.title, number: "#\(entry.number)", added: entry.size == 0 ? nil : entry.additions,
      removed: entry.size == 0 ? nil : entry.deletions, facts: facts, labels: entry.labels,
      status: word.map { ($0.text, s.color($0.tone)) }, age: PageText.age(entry.updatedAt))
    if entry.state == "open" {
      row.actions.append(.init(title: "Close", symbol: "xmark", question: "Confirm close?", danger: true) { [weak self] in self?.quick("close", entry) })
      if entry.isDraft {
        row.actions.append(.init(title: "Ready for review", symbol: "eye") { [weak self] in self?.quick("ready", entry) })
      } else if entry.readiness == 0, entry.checksState != "failing" {
        row.actions.append(.init(title: "Merge", symbol: "arrow.triangle.merge", question: "Confirm merge?") { [weak self] in self?.quick("merge", entry) })
      }
    } else if entry.state == "closed" {
      row.actions.append(.init(title: "Reopen", symbol: "arrow.uturn.backward") { [weak self] in self?.quick("reopen", entry) })
    }
    return row
  }

  func quick(_ action: String, _ entry: PullRequestEntry) {
    guard let host = sources().first(where: { $0.id == ComputerID.computer(entry.projectId) })?.host else { return }
    Task { [weak self] in
      do {
        try await host.write("pullRequests.runAction", entry.ref.merging(["action": .string(action)]) { $1 })
        self?.updated(entry.key) {
          switch action { case "merge": $0.state = "merged"; case "close": $0.state = "closed"; case "reopen": $0.state = "open"; default: $0.isDraft = false }
        }
        self?.reload()
      } catch { self?.workspace?.report(pageMessage(error)) }
    }
  }

  override func itemMenu(_ index: Int) -> NSMenu? {
    let entry = flat[index], menu = pageMenu(s)
    menu.chatAction("Open") { [weak self] in self?.open(entry.key) }
    menu.chatAction("Open on \(entry.provider == "gitlab" ? "GitLab" : "GitHub")") { openWeb(entry.url) }
    menu.addItem(.separator())
    menu.chatAction("Copy link") { SourceList.copy(entry.url) }
    menu.chatAction("Copy PR number") { SourceList.copy("\(entry.number)") }
    menu.chatAction("Copy branch name") { SourceList.copy(entry.headBranch) }
    return menu
  }

  private struct Stats: Decodable, Sendable {
    struct One: Decodable, Sendable { let projectId, repository: String; let host: String?; let number, additions, deletions: Int }
    let stats: [One]
  }

  override func reload() {
    if listing == nil { listing = cache?.load("pulls") }
    super.reload()
  }

  override func fetch(more: Bool) async {
    let view = view
    let hosts = sources().filter { view.environmentId == nil || view.environmentId == ($0.id ?? "home") }
      .filter { view.projectId == nil || ComputerID.computer(view.projectId) == $0.id }
    problem = nil
    guard !hosts.isEmpty else { problem = "offline"; return }
    var next = more ? listing : nil
    let cursors = more ? listing?.nextCursors : nil
    var failed = [String: String]()
    for source in hosts {
      if Task.isCancelled { return }
      do {
        let page: PullRequestListing = try await source.host.page("pullRequests.list", view.input(cursors: cursors))
        if Task.isCancelled { return }
        if next == nil { next = page } else {
          let earlier = more && hosts.count == 1 ? [] : next!.errors
          let left = more && hosts.count == 1 ? [:] : next!.nextCursors.filter { cursors?[$0.key] == nil }
          next!.append(page)
          next!.errors = earlier + page.errors.filter { !earlier.contains($0) }
          next!.nextCursors.merge(left) { new, _ in new }
          let known = Set(next!.providers.map(\.host))
          next!.providers += page.providers.filter { !known.contains($0.host) }
        }
      } catch {
        if Task.isCancelled { return }
        failed[source.name] = pageMessage(error)
      }
    }
    failures = failed
    if let next, !(failed.count == hosts.count) { listing = next } else { problem = failed.values.first ?? "" }
    if failed.isEmpty, !more, view == PullRequestListPreferences(), let listing { cache?.save(listing, as: "pulls") }
    await fillSizes(hosts)
  }

  private func fillSizes(_ hosts: [PageSource]) async {
    let missing = (listing?.entries ?? []).filter { $0.size == 0 }
    guard !missing.isEmpty else { return }
    refreshRows()
    for source in hosts {
      let own = missing.filter { ComputerID.computer($0.projectId) == source.id }
      for start in stride(from: 0, to: min(own.count, 500), by: 100) {
        let refs = own[start..<min(own.count, start + 100)].map { JSONValue.object($0.ref) }
        guard let answer: Stats = try? await source.host.page("pullRequests.listStats", ["refs": .array(refs)]), !Task.isCancelled,
          var next = listing else { break }
        let sizes = Dictionary(answer.stats.map { ("\($0.projectId) \($0.repository)#\($0.number)", $0) }) { first, _ in first }
        for index in next.entries.indices {
          let one = next.entries[index]
          guard let size = sizes["\(one.projectId) \(one.repository)#\(one.number)"] else { continue }
          next.entries[index].additions = size.additions
          next.entries[index].deletions = size.deletions
        }
        listing = next
      }
    }
  }

  override func arrange() -> [PageRow] {
    guard let listing else { return [] }
    let view = view
    if arrangedView != view {
      arrangedView = view
      groups = view.groups(listing)
      flat = groups.flatMap(\.entries)
      groupRows = []
      groupRows.reserveCapacity(flat.count + groups.count)
      var index = 0
      for group in groups {
        if let title = group.title, groups.count > 1 || title != "Others" {
          groupRows.append(.heading("\(title) (\(group.entries.count))"))
        }
        groupRows.append(contentsOf: (index..<(index + group.entries.count)).map(PageRow.entry))
        index += group.entries.count
      }
    }
    var rows = [PageRow]()
    if let problem, problem != "offline", !flat.isEmpty { rows.append(.note(problem + " Showing the last pull requests loaded.")) }
    else if problem == "offline", !flat.isEmpty { rows.append(.note("Not connected. Showing the last pull requests loaded.")) }
    if problem == nil {
      rows += failures.sorted { $0.key < $1.key }.map { .note("\($0.key): \($0.value)") }
      rows += listing.errors.map { .note("\($0.projectTitle): \($0.message)") }
    }
    rows += groupRows
    if !flat.isEmpty, !listing.nextCursors.isEmpty { rows.append(.more) }
    else if !flat.isEmpty, listing.truncated { rows.append(.note("Narrow your search to find more pull requests.")) }
    return rows
  }

  override func emptyState() -> PageEmpty? {
    let retry = PageControl(s, "Check again", symbol: "arrow.clockwise") { [weak self] in self?.reload() }
    if problem == "offline" {
      return PageEmpty(s, symbol: "wifi.slash", offlineWords, "Pull requests appear here when a computer is connected.", [retry])
    }
    if let problem { return failed(problem) }
    if pageProjects(workspace).isEmpty, workspace?.hasShell == true {
      return PageEmpty(s, symbol: "folder.badge.plus", "No projects in this workspace",
        "Add a project, and the pull requests from its repository appear here.",
        [PageControl(s, "Add project", look: .primary) { [weak self] in self?.workspace?.closePage(); self?.workspace?.addProject() }])
    }
    let providers = listing?.providers ?? []
    if !providers.isEmpty, !providers.contains(where: \.configured) {
      return failed(providers.first?.detail ?? "Sign in to \(providers.first?.host ?? "the host") first.", signIn: true)
    }
    if listing?.entries.isEmpty != false, let first = listing?.errors.first { return failed(first.message, signIn: first.reason == "auth") }
    let text = view.searchText
    if !text.isEmpty {
      return PageEmpty(s, symbol: "magnifyingglass", "Nothing matches “\(text)”",
        "The hosts were searched for it. Try fewer words, or search by number, author or branch.",
        [PageControl(s, "Clear search") { [weak self] in self?.field.stringValue = ""; self?.search(now: true) }])
    }
    if view.narrowed {
      return PageEmpty(s, symbol: "line.3.horizontal.decrease", "Nothing under these filters",
        "Widen the state, involvement or project filter to see more.",
        [PageControl(s, "Clear filters") { [weak self] in self?.change { $0.clearFilters() } }])
    }
    return PageEmpty(s, symbol: "arrow.triangle.pull", "No pull requests",
      "Pull requests from every project in this workspace appear here.", [retry])
  }

  private func failed(_ message: String, signIn: Bool = false) -> PageEmpty {
    let lowered = message.lowercased()
    let auth = signIn || ["sign in", "auth", "log in", "login", "token"].contains { lowered.contains($0) }
    let retry = PageControl(s, "Retry", symbol: "arrow.clockwise") { [weak self] in self?.reload() }
    let settings = PageControl(s, "Open settings") { [weak self] in self?.workspace?.owner?.root.openSettings(.sourceControl) }
    return PageEmpty(s, symbol: "exclamationmark.triangle", "Could not load pull requests", message, auth ? [settings, retry] : [retry])
  }
}

extension WorkspacePage {
  func askName(_ title: String, _ value: String, _ problem: @escaping (String) -> String?, _ done: @escaping (String) -> Void) {
    guard let window else { return }
    let dialog = GeneralDialog(s)
    dialog.note(title, heading: true)
    let field = LiteralSearchField()
    (field.cell as? NSSearchFieldCell)?.searchButtonCell = nil
    field.stringValue = value
    field.placeholderString = "Name of the view"
    field.setAccessibilityLabel("Name of the view")
    dialog.add(field, height: 28)
    let note = dialog.note("")
    let cancel = dialog.button("Cancel", footer: true) { [weak dialog] in dialog?.close() }
    cancel.keyEquivalent = "\u{1b}"
    let save = dialog.button("Save", primary: true, footer: true) { [weak dialog, weak field] in
      let name = field?.stringValue.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      if let text = problem(name) { note.stringValue = text; dialog?.resizeNote(note); return }
      dialog?.close()
      done(name)
    }
    save.keyEquivalent = "\r"
    dialog.present(on: window)
    dialog.panel.makeFirstResponder(field)
  }
}

@MainActor func savedViewMenu<P: Codable & Equatable & Sendable>(_ s: Style, _ views: [SavedPageView<P>], selected: String?, now: P,
  suggestion: String, choose: @escaping (SavedPageView<P>) -> Void, save: @escaping ([SavedPageView<P>], String?) -> Void,
  ask: @escaping (String, String, @escaping (String) -> String?, @escaping (String) -> Void) -> Void) -> NSMenu
{
  let menu = pageMenu(s)
  for one in views {
    menu.chatAction(one.name) { choose(one) }
    menu.items.last?.state = one.id == selected ? .on : .off
  }
  if !views.isEmpty { menu.addItem(.separator()) }
  menu.chatAction("Save current view…") {
    ask("Save current view", suggestion, { SavedPageView.nameError($0, in: views) }) { name in
      let made = SavedPageView(name: name, preferences: now)
      save(views + [made], made.id)
    }
  }
  if let index = views.firstIndex(where: { $0.id == selected }) {
    let one = views[index]
    if one.preferences != now {
      menu.chatAction("Update saved view") {
        var next = views
        next[index].preferences = now
        save(next, one.id)
      }
    }
    menu.chatAction("Rename view…") {
      ask("Rename view", one.name, { SavedPageView.nameError($0, in: views, editing: one.id) }) { name in
        var next = views
        next[index].name = name
        save(next, one.id)
      }
    }
    menu.chatAction("Delete view") { save(views.filter { $0.id != one.id }, nil) }
  }
  return menu
}
