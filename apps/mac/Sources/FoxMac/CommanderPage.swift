import AppKit
import FoxKit

@MainActor enum PlanWords {
  static func view(_ view: Plan.View) -> String {
    let words = switch view {
    case .draft: "Not turned on"
    case .trying: "Trying once"
    case .running: "Running"
    case .on: "On"
    case .blocked: "Waiting"
    case .paused: "Paused"
    case .off: "Off"
    }
    return NativeStrings.text(words)
  }

  static func status(_ status: Plan.Status) -> String {
    let words = switch status {
    case .waiting: "Waiting"
    case .checkingBefore: "Checking the present state"
    case .working: "Agent is working"
    case .checking: "Fox is checking"
    case .passed: "Checks passed"
    case .passedTestsChanged: "Checks passed, but tests or check settings were changed"
    case .failed: "Checks failed"
    case .unchanged: "Nothing to change, checks passed"
    case .notChecked: "Not checked"
    case .notFinished: "Not finished"
    case .unreachable: "Folder not reachable"
    }
    return NativeStrings.text(words)
  }

  static func problem(_ problem: Plan.Problem) -> String {
    let words = switch problem {
    case .agentFailed: "The agent stopped early."
    case .agentStuck: "The agent needs you."
    case .noCommit: "The agent said it was done, but there is no such commit."
    case .unnamedCommit: "The agent made a commit but did not name it."
    case .otherCommit: "The agent named another commit than the one in its folder copy."
    case .uncommitted: "The agent left changes that are not committed."
    case .notBased: "The commit does not build on the project as it was."
    case .moved: "The project has another folder now. Turn the plan on again to use it."
    case .git: "Git reported a problem."
    case .stopped: "The run was stopped before this project was done."
    }
    return NativeStrings.text(words)
  }

  static func check(_ status: String) -> String {
    let words = switch status {
    case "passed": "Passed"
    case "failed": "Failed"
    case "timed-out": "Took too long"
    default: "Could not run"
    }
    return NativeStrings.text(words)
  }

  static func passed(_ plan: Plan) -> String? {
    plan.runs.isEmpty ? nil : said("%1$@ of %2$@ passed", String(plan.passed), String(plan.results.count))
  }

  static func notes(_ plan: Plan) -> [String] {
    var notes = [String]()
    let branch = plan.body.when.branch
    if plan.state == .on, let approved = plan.approved, approved.version != plan.version {
      notes.append(said("Version %1$@ goes on until you turn on this version.", String(approved.version)))
    }
    if plan.state == .paused {
      notes.append(NativeStrings.text("Paused, because the same check failed in two runs. Turn it on again to go on with newer changes."))
    }
    switch plan.problem {
    case nil: break
    case "no-branch": notes.append(said("The branch %1$@ is gone. Fox looks again each minute.", branch))
    case "moved": notes.append(NativeStrings.text("The project whose branch starts the plan has another folder now. Turn the plan on again to use it."))
    default: notes.append(said("Fox cannot read the branch %1$@ now. It tries again each minute.", branch))
    }
    if plan.state == .on, plan.look?.held == true {
      notes.append(NativeStrings.text("A change waits, because the runs of the last 24 hours are used up."))
    }
    return notes
  }
}

extension Style {
  func plan(_ view: Plan.View) -> NSColor {
    switch view { case .on: green; case .blocked, .paused: amber; default: muted }
  }
  func plan(_ status: Plan.Status) -> NSColor {
    switch status {
    case .passed, .unchanged: green
    case .failed: red
    case .passedTestsChanged, .notChecked, .notFinished, .unreachable: amber
    default: muted
    }
  }
}

struct PlanSource {
  let id: String?
  let name: String
  let host: any PlansHost
  var providers = [Provider]()
}

final class CommanderPage: WorkspacePage {
  struct Entry { let source: PlanSource; let plan: Plan; let list: PlanList }

  private let places: () -> [PlanSource]
  private(set) var lists = [String: PlanList]()
  private var problems = [String: String]()
  private var watchers = [String: Task<Void, Never>]()
  private var news: AsyncStream<Void>.Continuation?
  private var flat = [Entry]()
  private var words = ""
  private let askers = PageColumn()
  private var askerProblem: String?
  private var answering = false
  private var awaited: String?
  /// The plans whose action still runs, and what the server said to the last one. A view of a plan can be made again meanwhile.
  private var acting = Set<String>()
  private var refusals = [String: String]()

  init(_ style: Style, workspace: Workspace?, places: @escaping () -> [PlanSource]) {
    self.places = places
    super.init(style, workspace: workspace, sources: { [] }, cache: nil)
    addSubview(askers)
  }
  required init?(coder: NSCoder) { fatalError() }

  override var name: String { "Commander" }
  override var prompt: String { NativeStrings.text("Search plans") }
  override var showsSearch: Bool { !words.isEmpty || lists.values.contains { !$0.plans.isEmpty } }
  override var loadingText: String { NativeStrings.text("Loading…") }
  override var query: String { get { words } set { words = newValue } }

  override func toolbar() -> [PageControl] {
    workspace?.commanderComputers.isEmpty == false && !(rows.isEmpty && words.isEmpty) ? [openChat(.outline)] : []
  }

  /// An empty page has the same button in its middle.
  override func refreshRows() {
    super.refreshRows()
    if tools.count != toolbar().count { rebuildToolbar() }
  }

  private func openChat(_ look: PageControl.Look) -> PageControl {
    PageControl(s, NativeStrings.text("Open Commander"), symbol: "bubble.left", look: look) { [weak self] in
      guard let workspace = self?.workspace else { return }
      workspace.openCommander(on: workspace.commanderComputers.first ?? nil)
    }
  }

  override func hidden() {
    super.hidden()
    watchers.values.forEach { $0.cancel() }
    watchers = [:]
  }

  override func shownAgain() {
    super.shownAgain()
    places().forEach(watch)
  }

  func isActing(_ id: String) -> Bool { acting.contains(id) }
  func refusal(_ id: String) -> String? { refusals[id] }
  func clearRefusal(_ id: String) { refusals[id] = nil }

  func perform(_ id: String, on host: any PlansHost, _ work: @escaping (any PlansHost) async throws -> Void) {
    guard acting.insert(id).inserted else { return }
    refusals[id] = nil
    rebuild(id)
    Task { [weak self] in
      do { try await work(host) } catch { self?.refusals[id] = pageMessage(error) }
      self?.acting.remove(id)
      self?.rebuild(id)
    }
  }
  private func rebuild(_ id: String) { (details.first { $0.id == id }?.view as? PlanView)?.build() }

  override func closeDetail(_ id: String) {
    super.closeDetail(id)
    if !acting.contains(id) { refusals[id] = nil }
  }

  private func watch(_ source: PlanSource) {
    let id = source.id ?? ""
    guard watchers[id] == nil else { return }
    watchers[id] = Task { [weak self] in
      do {
        for try await list in source.host.plans(of: nil) {
          guard let self, !Task.isCancelled else { return }
          lists[id] = list
          problems[id] = nil
          received()
        }
      } catch {
        guard let self, !Task.isCancelled else { return }
        problems[id] = pageMessage(error)
        received()
      }
      guard !Task.isCancelled else { return }
      self?.watchers[id] = nil
    }
  }

  private func received() {
    news?.yield()
    refreshRows()
    let here = Set(places().map { $0.id ?? "" }).intersection(lists.keys)
    for (id, view) in details {
      let found = entry(id)
      // A computer that is away for a moment has not removed its plans.
      if found != nil || here.contains(ComputerID.computer(id) ?? "") { (view as? PlanView)?.show(found) }
    }
    if let awaited { reveal(awaited) }
  }

  override func fetch(more: Bool) async {
    let found = places()
    problem = found.isEmpty ? "offline" : nil
    let known = Set(found.map { $0.id ?? "" })
    lists = lists.filter { known.contains($0.key) }
    problems = [:]
    for id in watchers.keys where !known.contains(id) { watchers.removeValue(forKey: id)?.cancel() }
    let (arrivals, sink) = AsyncStream<Void>.makeStream()
    news = sink
    found.forEach(watch)
    func answered() -> Bool { found.allSatisfy { lists[$0.id ?? ""] != nil || problems[$0.id ?? ""] != nil } }
    if !answered() { for await _ in arrivals where answered() { break } }
  }

  private func id(_ source: PlanSource, _ plan: Plan) -> String { ComputerID.join(source.id, plan.planId) }
  private var entries: [Entry] {
    places().flatMap { source in
      lists[source.id ?? ""].map { list in list.plans.map { Entry(source: source, plan: $0, list: list) } } ?? []
    }
  }
  func entry(_ id: String) -> Entry? { entries.first { self.id($0.source, $0.plan) == id } }

  override func arrange() -> [PageRow] {
    let words = PageText.fold(words).split(separator: " ")
    let all = entries
    flat = all.filter { entry in
      let hay = PageText.fold(([entry.plan.body.title] + entry.plan.body.apps.map(\.name)).joined(separator: " "))
      return words.allSatisfy { hay.contains($0) }
    }
    buildAskers()
    return problems.sorted { $0.key < $1.key }.map { .note($0.value) } + flat.indices.map { .entry($0) }
  }

  override func model(_ index: Int) -> PageRowModel {
    let entry = flat[index], plan = entry.plan, view = plan.view(workflows: entry.list.workflows)
    var facts = [(text: PlanWords.view(view), color: s.plan(view))]
    if let passed = PlanWords.passed(plan) { facts.append((passed, s.muted)) }
    if lists.count > 1 { facts.append((entry.source.name, s.muted)) }
    return PageRowModel(glyph: "point.3.connected.trianglepath.dotted", tint: s.plan(view), title: plan.body.title, number: "",
      facts: facts, labels: [], age: PageText.age(plan.updatedAt))
  }
  override func itemID(_ index: Int) -> String { id(flat[index].source, flat[index].plan) }
  override func tabTitle(_ id: String) -> String { entry(id)?.plan.body.title ?? NativeStrings.text("Plan") }
  override func detail(_ id: String) -> PageDetail? { entry(id).map { PlanView(self, $0) } }

  /// Opens the plan now, or when its computer has sent it.
  func reveal(_ id: String) {
    awaited = nil
    if entry(id) != nil { open(id) } else { awaited = id }
  }

  override func emptyState() -> PageEmpty? {
    let retry = PageControl(s, NativeStrings.text("Retry"), symbol: "arrow.clockwise") { [weak self] in self?.reload() }
    if problem == "offline" {
      return PageEmpty(s, symbol: "wifi.slash", offlineWords, NativeStrings.text("Plans need a computer with a newer Fox server."), [retry])
    }
    if let first = problems.values.first, lists.isEmpty {
      return PageEmpty(s, symbol: "exclamationmark.triangle", NativeStrings.text("Could not load the plans"), first, [retry])
    }
    if !words.isEmpty {
      return PageEmpty(s, symbol: "magnifyingglass", NativeStrings.text("Nothing matches that."), "",
        [PageControl(s, NativeStrings.text("Clear search")) { [weak self] in self?.field.stringValue = ""; self?.search(now: true) }])
    }
    return PageEmpty(s, symbol: "point.3.connected.trianglepath.dotted", NativeStrings.text("No plans yet"),
      NativeStrings.text("A plan carries a change of one project into your others. Describe it to an agent in Commander, and turn it on here."),
      workspace?.commanderComputers.isEmpty == false ? [openChat(.primary)] : [])
  }

  private func buildAskers() {
    askers.clear()
    askers.inset = 16
    for source in places() {
      for asker in lists[source.id ?? ""]?.askers ?? [] {
        let app = asker.address.map { "\(asker.label) (\($0))" } ?? asker.label
        askers.add(PageNote.make(said("%1$@ asks to try plans and turn them on. Allow it only if you asked for it there yourself.", app),
          s.font(-1), s.text), gap: 12)
        func answer(_ title: String, _ look: PageControl.Look, _ allow: Bool) -> PageControl {
          let button = PageControl(s, NativeStrings.text(title), look: look) { [weak self] in
            self?.answer(source, asker.sessionId, allow: allow)
          }
          button.isEnabled = !answering
          return button
        }
        askers.add(PageFlow([answer("Allow", .outline, true), answer("Refuse", .quiet, false)]), gap: 8)
      }
    }
    if let askerProblem { askers.add(PageNote.make(askerProblem, s.font(-2), s.red), gap: 8) }
  }

  private func answer(_ source: PlanSource, _ session: String, allow: Bool) {
    answering = true
    askerProblem = nil
    refreshRows()
    Task { [weak self] in
      do { try await source.host.answerPlanAsker(session, allow: allow) } catch { self?.askerProblem = pageMessage(error) }
      self?.answering = false
      self?.refreshRows()
    }
  }

  override func apply(_ style: Style) { super.apply(style); addSubview(askers) }

  override func layout() {
    super.layout()
    let list = scroll.frame, tall = askers.rows.isEmpty ? 0 : askers.height(for: list.width) + 12
    askers.isHidden = scroll.isHidden || tall == 0
    guard !askers.isHidden else { return }
    put(askers, list.minX, list.minY, list.width, tall)
    put(scroll, list.minX, list.minY + tall, list.width, list.height - tall)
  }
}

final class PlanBox: Surface, Fitted {
  let column = PageColumn()
  init(_ style: Style) {
    super.init(frame: .zero)
    paint(style.panel, style.corner(12), style.windowLine)
    column.inset = 16
    column.padding = 14
    addSubview(column)
  }
  required init?(coder: NSCoder) { fatalError() }
  func height(for width: CGFloat) -> CGFloat { column.height(for: width) }
  override func layout() { super.layout(); put(column, 0, 0, bounds.width, bounds.height) }
}

final class PlanLine: Surface, Fitted {
  private let term: PageNote
  private let column = PageColumn()
  init(_ style: Style, _ term: String, _ rows: [(any Fitted, CGFloat)]) {
    self.term = .make(NativeStrings.text(term), style.font(-1), style.muted)
    super.init(frame: .zero)
    for (view, gap) in rows { add(view, gap) }
    addSubview(self.term)
    addSubview(column)
  }
  required init?(coder: NSCoder) { fatalError() }
  private func add<V: Fitted>(_ view: V, _ gap: CGFloat) { column.add(view, gap: gap) }
  private func side(_ width: CGFloat) -> CGFloat { width < 380 ? 0 : 104 }
  func height(for width: CGFloat) -> CGFloat {
    let side = side(width)
    return side == 0 ? term.height(for: width) + 3 + column.height(for: width)
      : max(term.height(for: side - 12), column.height(for: width - side))
  }
  override func layout() {
    super.layout()
    let side = side(bounds.width), label = term.height(for: side == 0 ? bounds.width : side - 12)
    put(term, 0, 0, side == 0 ? bounds.width : side - 12, label)
    let top = side == 0 ? label + 3 : 0
    put(column, side, top, bounds.width - side, bounds.height - top)
  }
}

final class PlanFold: Surface, Fitted {
  private final class Header: ActionButton {
    override func hitTest(_ point: NSPoint) -> NSView? { super.hitTest(point) == nil ? nil : self }
    override func draw(_ dirtyRect: NSRect) {}
  }
  private let style: Style
  private let header = Header(title: "", target: nil, action: nil)
  private let arrow = NSImageView()
  private let name, status: PageNote
  private let content: () -> PageColumn
  private let changed: (Bool) -> Void
  private var column: PageColumn?
  var open: Bool { column != nil }

  init(_ style: Style, _ name: String, mono: Bool = false, _ status: String, _ color: NSColor, open: Bool,
    changed: @escaping (Bool) -> Void, content: @escaping () -> PageColumn)
  {
    self.style = style
    self.name = .make(name, style.font(mono ? -2 : -1, mono ? .regular : .medium, mono: mono), style.text)
    self.status = .make(status, style.font(-2), color, alignment: .right)
    self.content = content
    self.changed = changed
    super.init(frame: .zero)
    header.isBordered = false
    header.run = { [weak self] in self?.toggle() }
    header.target = header
    header.action = #selector(ActionButton.invoke)
    header.setChromeFocus(style.accent)
    header.setInteraction(hover: style.hover, pressed: style.pressed)
    header.setAccessibilityRole(.disclosureTriangle)
    header.setAccessibilityLabel(name + ", " + status)
    arrow.contentTintColor = style.muted
    for view in [arrow, self.name, self.status] as [NSView] {
      view.setAccessibilityElement(false)
      header.addSubview(view)
    }
    addSubview(header)
    set(open)
  }
  required init?(coder: NSCoder) { fatalError() }

  private func set(_ open: Bool) {
    column?.removeFromSuperview()
    column = open ? content() : nil
    if let column { addSubview(column) }
    arrow.image = style.symbol(open ? "chevron.down" : "chevron.right", size: 9)
    header.setAccessibilityValue(open ? 1 : 0)
    needsLayout = true
  }
  func toggle() {
    set(!open)
    changed(open)
    var parent = superview
    while let view = parent, !(view is PageScroll) { (view as? PageColumn)?.needsLayout = true; parent = view.superview }
    parent?.needsLayout = true
  }

  private func measure(_ width: CGFloat) -> (status: CGFloat, name: CGFloat, height: CGFloat) {
    let side = min(ceil(status.intrinsicContentSize.width) + 4, floor(width * 0.5))
    let room = width - 20 - side - 14
    return (side, room, max(28, max(name.height(for: room), status.height(for: side)) + 10))
  }
  func height(for width: CGFloat) -> CGFloat {
    measure(width).height + (column.map { $0.height(for: width - 20) + 8 } ?? 0)
  }
  override func layout() {
    super.layout()
    let size = measure(bounds.width)
    put(header, 0, 0, bounds.width, size.height)
    func center(_ view: PageNote, _ x: CGFloat, _ width: CGFloat) {
      let tall = view.height(for: width)
      view.frame = NSRect(x: x, y: floor((size.height - tall) / 2), width: width, height: tall)
    }
    arrow.frame = NSRect(x: 3, y: floor((size.height - 12) / 2), width: 12, height: 12)
    center(name, 20, size.name)
    center(status, bounds.width - size.status - 6, size.status)
    if let column { put(column, 20, size.height + 2, bounds.width - 20, bounds.height - size.height - 2) }
  }
}

final class PlanView: PageDetail {
  private weak var page: CommanderPage?
  private(set) var entry: CommanderPage.Entry
  private let s: Style
  let body = PageScroll()
  let foot = PageColumn()
  private let rule = Surface()
  private var unfolded = Set<String>()
  private var id: String { ComputerID.join(entry.source.id, entry.plan.planId) }
  private var busy: Bool { page?.isActing(id) == true }
  var problem: String? { page?.refusal(id) }
  private var controls = [String: PageControl]()
  func control(_ title: String) -> PageControl? { controls[title] }

  init(_ page: CommanderPage, _ entry: CommanderPage.Entry) {
    self.page = page
    self.entry = entry
    s = page.s
    super.init(frame: .zero)
    body.maximum = 720
    body.column.padding = 18
    foot.inset = 20
    foot.padding = 12
    rule.paint(s.windowLine)
    [body, rule, foot].forEach(addSubview)
    build()
  }
  required init?(coder: NSCoder) { fatalError() }

  override func adopt(_ old: PageDetail) {
    guard let old = old as? PlanView else { return }
    unfolded = old.unfolded
    build()
  }

  func show(_ next: CommanderPage.Entry?) {
    guard let next else { page?.closeDetail(id); return }
    let same = next.plan == entry.plan && next.list.workflows == entry.list.workflows
      && next.list.mayApprove == entry.list.mayApprove && next.list.ask == entry.list.ask
    let moved = next.plan.state != entry.plan.state || next.plan.runs != entry.plan.runs
    if moved { page?.clearRefusal(id) }
    entry = next
    if !same { build() }
  }

  private func t(_ text: String) -> String { NativeStrings.text(text) }
  private func text(_ text: String, _ color: NSColor? = nil, mono: Bool = false) -> PageNote {
    .make(text, s.font(mono ? -2 : -1, mono: mono), color ?? s.text, selectable: true)
  }

  func build() {
    let place = body.contentView.bounds.origin
    buildBody()
    buildFoot()
    body.needsLayout = true
    needsLayout = true
    body.layoutSubtreeIfNeeded()
    body.contentView.scroll(to: place)
    body.reflectScrolledClipView(body.contentView)
  }

  private func buildBody() {
    let plan = entry.plan, view = plan.view(workflows: entry.list.workflows), column = body.column
    column.clear()
    let title = column.add(PageNote.make(plan.body.title, s.font(5, .semibold), s.text, selectable: true))
    title.setAccessibilityRole(.staticText)
    let state = [PlanWords.view(view), PlanWords.passed(plan)].compactMap { $0 }.joined(separator: " · ")
    column.add(PageNote.make(state, s.font(-1, .medium), s.plan(view)), gap: 4)
    for note in PlanWords.notes(plan) { column.add(text(note, s.amber), gap: 8) }
    if !plan.runs.isEmpty { buildResults(plan) }
    let box = column.add(PlanBox(s), gap: 16).column
    for (index, line) in lines(plan).enumerated() {
      if index > 0 { box.add(PageRule(s), gap: 12) }
      box.add(line, gap: index > 0 ? 12 : 0)
    }
    column.add(PageSpace(8))
  }

  private func project(_ id: String) -> String {
    let id = ComputerID.join(entry.source.id, id)
    return page?.workspace?.shell.projects.first { $0.id == id }?.name ?? ComputerID.local(id)
  }

  private func lines(_ plan: Plan) -> [PlanLine] {
    let body = plan.body
    let when = said(body.when.commits == "pushed" ? "New commits are pushed to %1$@ of %2$@" : "New commits are on %1$@ in the folder of %2$@",
      body.when.branch, project(body.when.project))
    var projects = [(any Fitted, CGFloat)]()
    for app in body.apps {
      projects.append((PageNote.make(app.name, s.font(-1, .medium), s.text, selectable: true), projects.isEmpty ? 0 : 12))
      projects.append((text(app.folder ?? app.project, s.muted, mono: true), 2))
      for command in [app.prepare].compactMap({ $0 }) + app.checks { projects.append((text(command, mono: true), 4)) }
      if let names = app.env, !names.isEmpty {
        projects.append((text(said("May read %1$@", names.joined(separator: ", ")), s.muted), 4))
      }
      if let note = app.note { projects.append((text(note, s.muted), 4)) }
    }
    return [
      PlanLine(s, "When", [(text(when), 0)] + (body.when.folder.map { [(text($0, s.muted, mono: true), 2)] } ?? [])),
      PlanLine(s, "Task", [(text(body.task), 0)]),
      PlanLine(s, "Projects", projects),
      PlanLine(s, "Agent", [(text(agent(body)), 0)]),
      PlanLine(s, "Limits", [(text(said("%1$@ at a time, %2$@ min per project, %3$@ runs in 24 hours",
        String(body.limits.atOnce), String(body.limits.minutes), String(body.limits.runsPerDay))), 0)]),
      PlanLine(s, "Result", [(text(t("Each project gets its own folder copy. Fox runs the commands above on the agent's commit. You add the results yourself.")), 0)]),
    ]
  }

  private func agent(_ body: Plan.Body) -> String {
    let provider = entry.source.providers.first { $0.instanceId == body.agent.instanceId }
    let model = provider?.models.first { $0.slug == body.agent.model }
    let options = (body.agent.options ?? []).map { option in
      let known = model?.options.first { $0.id == option.id }
      let value = switch option.value {
      case .toggle(let on): t(on ? "On" : "Off")
      case .choice(let name): known?.options?.first { $0.id == name }?.label ?? name
      }
      return "\(known?.label ?? option.id): \(value)"
    }
    let mode = zip(NewChatChoices.permissions, NewChatChoices.permissionNames).first { $0.0 == body.mode }.map { t($0.1) } ?? body.mode
    return ([provider?.displayName ?? body.agent.instanceId, model?.name ?? body.agent.model] + options + [mode]).joined(separator: " · ")
  }

  private func buildResults(_ plan: Plan) {
    guard let run = plan.runs.first else { return }
    let results = plan.results, column = body.column
    column.add(PageNote.make(t(run.kind == "try" ? "Trial" : "Last run"), s.font(0, .semibold), s.text), gap: 18)
    if run.kind == "try", run.state == "ended", results.allSatisfy({ $0.status == .unchanged }) {
      column.add(text(t("The last change was there already, so only the checks were tried."), s.muted), gap: 4)
    }
    let box = column.add(PlanBox(s), gap: 8).column
    box.padding = 6
    box.inset = 10
    for result in results {
      box.add(fold(result.project, result.name, PlanWords.status(result.status), s.plan(result.status)) { [weak self] in
        self?.content(result) ?? PageColumn()
      })
    }
  }

  private func fold(_ key: String, _ name: String, mono: Bool = false, _ status: String, _ color: NSColor,
    content: @escaping () -> PageColumn) -> PlanFold
  {
    PlanFold(s, name, mono: mono, status, color, open: unfolded.contains(key), changed: { [weak self] open in
      if open { self?.unfolded.insert(key) } else { self?.unfolded.remove(key) }
    }, content: content)
  }

  private func content(_ result: Plan.Result) -> PageColumn {
    let column = PageColumn()
    if let problem = result.problem { column.add(text(PlanWords.problem(problem)), gap: 2) }
    if let detail = result.detail { column.add(text(detail, s.muted), gap: 4) }
    if !result.changedTests.isEmpty {
      column.add(PageNote.make(t("Changed tests or check settings"), s.font(-1, .medium), s.amber), gap: 8)
      for file in result.changedTests { column.add(text(file, s.amber, mono: true), gap: 2) }
    }
    for (title, checks) in [("Before the change", result.before), ("On the agent's commit", result.after)] where !checks.isEmpty {
      column.add(text(t(title), s.muted), gap: 8)
      for (index, check) in checks.enumerated() {
        column.add(fold("\(result.project) \(title) \(index)", check.name, mono: true, PlanWords.check(check.status),
          check.status == "passed" ? s.muted : s.amber) { [weak self] in self?.output(check) ?? PageColumn() })
      }
    }
    if let thread = result.threadId {
      column.add(PageFlow([PageControl(s, t("Open chat"), symbol: "bubble.left") { [weak self] in
        self?.page?.workspace?.open(thread)
      }]), gap: 8)
    }
    column.add(PageSpace(4))
    return column
  }

  private func output(_ check: Plan.Check) -> PageColumn {
    let column = PageColumn()
    let time = Duration.milliseconds(check.durationMs).formatted(.units(allowed: [.minutes, .seconds], width: .narrow,
      fractionalPart: .show(length: check.durationMs < 10_000 ? 1 : 0)).locale(NativeStrings.locale))
    column.add(text([check.exitCode.map { said("Exit code %1$@", String($0)) }, time].compactMap { $0 }.joined(separator: " · "), s.muted), gap: 2)
    let lines = check.output.split(separator: "\n", omittingEmptySubsequences: false).suffix(40).joined(separator: "\n")
    column.add(check.output.isEmpty ? text(t("No output"), s.muted) : text(lines, mono: true), gap: 4)
    return column
  }

  private func buildFoot() {
    let plan = entry.plan, list = entry.list
    foot.clear()
    controls = [:]
    if let problem { foot.add(text(problem, s.red)) }
    func add(_ view: PageNote) { foot.add(view, gap: foot.rows.isEmpty ? 0 : 8) }
    guard page?.workspace?.mayOperate(ComputerID.any(entry.source.id)) != false else { return }
    if !list.mayApprove {
      switch list.ask {
      case "possible":
        add(text(t("Fox does not know that this app is yours, because an agent can connect one too. To try and turn on plans here, press Ask for permission. Then choose Allow in the Fox window on the computer itself."), s.muted))
      case "sent": add(text(t("Now go to the computer itself. Open Commander in its Fox window, or Workflows if it has no Commander page, and choose Allow.")))
      default: add(text(t("This app cannot try plans or turn them on. Use the Fox window on the computer itself."), s.muted))
      }
    }
    if !list.workflows { add(text(t("Plans need Workflows, which are off."), s.muted)) }
    var buttons = [PageControl]()
    func button(_ title: String, _ look: PageControl.Look = .outline, enabled: Bool = true, _ run: @escaping (PlanView) -> Void) {
      let control = PageControl(s, t(title), look: look) { [weak self] in if let self { run(self) } }
      control.isEnabled = enabled && !busy
      buttons.append(control)
      controls[title] = control
    }
    if !list.workflows {
      button("Turn on Workflows") { view in view.perform { try await $0.turnOnWorkflows() } }
    }
    if list.mayApprove {
      if plan.needsApproval || plan.state != .on { button("Turn on", .primary, enabled: list.workflows) { $0.act("turn-on") } }
      button("Try once", enabled: list.workflows && !plan.going) { $0.act("try") }
    } else if list.ask == "possible" {
      button("Ask for permission") { view in view.perform { try await $0.askToApprovePlans() } }
    }
    if plan.threadId != nil { button("Change") { $0.change() } }
    if plan.state == .on || plan.going {
      button(plan.state == .on ? "Turn off" : "Stop") { $0.act("turn-off") }
    } else if list.mayApprove {
      button("Remove", .quiet) { $0.act("remove") }
    }
    foot.add(PageFlow(buttons, gap: 8), gap: foot.rows.isEmpty ? 0 : 10)
    foot.needsLayout = true
  }

  private func act(_ action: String) {
    let plan = entry.plan
    perform { try await $0.plan(action, plan) }
  }

  private func perform(_ work: @escaping (any PlansHost) async throws -> Void) {
    page?.perform(id, on: entry.source.host, work)
  }

  private func change() {
    guard let thread = entry.plan.threadId, let workspace = page?.workspace else { return }
    workspace.write(said("Change the plan \"%1$@\" (%2$@): ", entry.plan.body.title, entry.plan.planId), to: thread)
  }

  override func layout() {
    super.layout()
    let tall = foot.height(for: bounds.width)
    put(body, 0, 0, bounds.width, bounds.height - tall)
    put(rule, 0, bounds.height - tall, bounds.width, Measures.hairline(in: window))
    put(foot, 0, bounds.height - tall, bounds.width, tall)
  }
}

extension Workspace {
  static let commander = "Commander"
  static var commanderPrompt: String {
    NativeStrings.text("You are my Commander. Use t3_project_list to find the projects and t3_commander_plan for help, list, show, and draft. Pick the source branch, agent, model, and project checks. Save an inactive draft and show its card. I can Try once or turn it on. Write a plan for this request: ")
  }

  var planSources: [PlanSource] {
    places.compactMap { place in
      guard place.facts.connected, place.facts.serverInfo?.plans == true,
        let host = server(for: ComputerID.any(place.id)) as? any PlansHost else { return nil }
      return PlanSource(id: place.id, name: place.name, host: host, providers: place.facts.providers)
    }
  }

  /// The computers where a person can have plans made.
  var commanderComputers: [String?] {
    places.filter { $0.facts.serverInfo?.plans == true && mayOperate(ComputerID.any($0.id)) }.map(\.id)
  }

  private func commanderChat(on computer: String?) -> Chat? {
    shell.chats.first {
      ComputerID.computer($0.id) == computer && $0.title == Self.commander && $0.pinnedAt != nil && $0.archivedAt == nil
    }
  }

  func openCommander(on computer: String?) {
    if let chat = commanderChat(on: computer) {
      guard let host = server(for: chat.id) as? any PlansHost else {
        open(chat.id)
        return
      }
      Task { [weak self] in
        do {
          try await host.registerCommander(ComputerID.local(chat.id))
        } catch {
          self?.report(pageMessage(error))
        }
        self?.open(chat.id)
      }
      return
    }
    newChat(on: computer) { draft in
      draft.newChat?.projectID = nil
      draft.newChat?.commander = true
      draft.newChat?.permission = "approval-required"
    }
    focused?.startWithoutProject()
  }

  func nameCommander(_ chat: String, sent text: String) {
    guard text.hasPrefix(Self.commanderPrompt.trimmingCharacters(in: .whitespaces)),
      commanderChat(on: ComputerID.computer(chat)) == nil else { return }
    let server = server(for: chat)
    Task { [weak self] in
      do {
        try await server.send(.rename(chat, title: Self.commander))
        try await self?.sidebarShelfRequest?("thread.pin", chat, nil)
      } catch { self?.report(pageMessage(error)) }
    }
  }

  func openPlan(_ id: String) {
    openPage(.commander)
    (page as? CommanderPage)?.reveal(id)
  }

  func write(_ text: String, to chat: String) {
    open(chat)
    guard let view = focused, view.id == chat else { return }
    let written = view.draft.text
    let whole = written.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? text : written + "\n\n" + text
    view.draft.text = whole
    view.replaceComposerPrompt(whole)
  }
}
