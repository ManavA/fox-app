import AppKit
import FoxKit

final class WorkflowsPage: WorkspacePage {
  private(set) var list: WorkflowList?
  private(set) var nodes = [WorkflowNode]()
  private var flat = [(node: WorkflowNode, question: WorkflowQuestion?)]()
  private var watching: Task<Void, Never>?
  private var words = ""
  private var turnedOff = false
  private var chosen: String?
  private(set) var waitingOnly = false
  private var workflow: String?
  private var newestFirst = false
  private var showsSkipped = false

  override var name: String { "Workflows" }
  override var prompt: String { waitingOnly ? "Filter what needs you" : "Filter runs" }
  override var showsSearch: Bool { !turnedOff && (!words.isEmpty || !nodes.isEmpty || list?.questions.isEmpty == false) }
  override func showsTool(_ tool: PageControl) -> Bool { showsSearch || !turnedOff && tool.caption == "Definitions" }
  override var loadingText: String { "Loading workflow runs…" }
  override var query: String { get { words } set { words = newValue } }

  var source: PageSource? {
    let all = sources().filter { $0.host is any WorkflowHost }
    return all.first { $0.id == chosen } ?? all.first
  }

  override func toolbar() -> [PageControl] {
    let waiting = PageControl(s, "Needs you", look: .quiet) { [weak self] in self?.showWaiting(true) }
    waiting.on = waitingOnly
    let all = PageControl(s, "All runs", look: .quiet) { [weak self] in self?.showWaiting(false) }
    all.on = !waitingOnly
    let filter = PageControl(s, "Filter", symbol: "line.3.horizontal.decrease") {}
    filter.badge = waitingOnly ? 0 : (workflow == nil ? 0 : 1) + (showsSkipped ? 1 : 0)
    filter.run = { [weak self, weak filter] in if let self, let filter { filter.drop(filterMenu()) } }
    return [waiting, all, filter, PageControl(s, "Definitions", symbol: "doc.text") { [weak self] in self?.open("definitions") }]
  }

  func showWaiting(_ on: Bool) {
    waitingOnly = on
    field.placeholderString = prompt
    field.setAccessibilityLabel(prompt)
    rebuildToolbar()
    refreshRows()
  }

  func filterMenu() -> NSMenu {
    let menu = pageMenu(s), hosts = sources().filter { $0.host is any WorkflowHost }
    if hosts.count > 1 {
      menu.choices("Computer", hosts.map { ($0.name, $0.id ?? "") }, chosen: source?.id ?? "") { [weak self] id in
        guard let self else { return }
        stop()
        chosen = id?.isEmpty == true ? nil : id
        list = nil
        details.map(\.id).forEach(closeDetail)
        reload()
      }
    }
    if !waitingOnly {
      let names = Set((list?.workflows.map(\.name) ?? []) + (list?.runs.map(\.workflow) ?? [])).sorted()
      menu.choices("Workflow", [("All workflows", nil)] + names.map { ($0, $0) }, chosen: workflow) { [weak self] in self?.workflow = $0; self?.narrowed() }
      let skipped = nodes.filter { $0.run.status == "skipped" }.count
      if skipped > 0 {
        menu.chatAction(showsSkipped ? "Hide skipped" : "Show \(skipped) skipped") { [weak self] in self?.showsSkipped.toggle(); self?.narrowed() }
      }
    } else {
      menu.choices("Order", [("Oldest first", "old"), ("Newest first", "new")], chosen: newestFirst ? "new" : "old") { [weak self] in
        self?.newestFirst = $0 == "new"
        self?.narrowed()
      }
    }
    return menu
  }
  private func narrowed() { rebuildToolbar(); refreshRows() }

  override func shownAgain() {
    super.shownAgain()
    if watching == nil, !busy { reload() }
  }
  override func hidden() { super.hidden(); stop() }
  private func stop() { watching?.cancel(); watching = nil }

  override func fetch(more: Bool) async {
    guard let source, let host = source.host as? any WorkflowHost else { problem = "offline"; return }
    if watching != nil, problem == nil { return }
    stop()
    problem = nil
    struct Settings: Decodable, Sendable { let workflowsEnabled: Bool? }
    if let settings: Settings = try? await host.page("server.getSettings", [:]), settings.workflowsEnabled != true {
      turnedOff = true
      return
    }
    turnedOff = false
    guard !Task.isCancelled else { return }
    let first = AsyncStream<Void>.makeStream()
    watching = Task { [weak self] in
      do {
        for try await update in host.workflowUpdates() {
          guard let self, !Task.isCancelled else { return }
          take(update)
          first.continuation.yield()
        }
        if !Task.isCancelled { self?.lost("The connection to this computer was lost.") }
      } catch { if !Task.isCancelled { self?.lost(pageMessage(error)) } }
      first.continuation.finish()
    }
    for await _ in first.stream { break }
  }

  private func lost(_ message: String) {
    problem = message
    watching = nil
    refreshRows()
  }

  private func take(_ update: WorkflowUpdate) {
    problem = nil
    var next = list ?? WorkflowList.empty
    next.apply(update)
    list = next
    nodes = WorkflowNode.ordered(WorkflowNode.tree(next))
    refreshRows()
    details.forEach { ($0.view as? WorkflowRunView)?.listChanged() }
  }

  override func arrange() -> [PageRow] {
    guard let list, !turnedOff else { flat = []; return [] }
    let wanted = PageText.fold(words).split(separator: " ")
    func fits(_ node: WorkflowNode, _ title: String) -> Bool {
      let hay = PageText.fold(([title, node.run.title, node.run.workflow] + (node.run.tags ?? [])).joined(separator: " "))
      return wanted.allSatisfy { hay.contains($0) }
    }
    let every = nodes.flatMap(\.all)
    if waitingOnly {
      let asked = list.questions.compactMap { question in every.first { $0.run.runId == question.runId }.map { (node: $0, question: Optional(question)) } }
      let held = every.filter(\.waitsForResume).map { (node: $0, question: WorkflowQuestion?.none) }
      let waiting = (asked + held).sorted { PageText.date($0.question?.askedAt ?? $0.node.run.updatedAt) ?? .now < PageText.date($1.question?.askedAt ?? $1.node.run.updatedAt) ?? .now }
      flat = (newestFirst ? waiting.reversed() : waiting).filter { fits($0.node, $0.question?.title ?? "") }
    } else {
      flat = nodes.filter { node in
        (showsSkipped || node.run.status != "skipped") && (workflow == nil || node.all.contains { $0.run.workflow == workflow }) && fits(node, "")
      }.map { ($0, nil) }
    }
    var rows = [PageRow]()
    if let problem { rows.append(.note((problem == "offline" ? "Not connected." : problem) + " Showing the last runs loaded.")) }
    if list.definition?.problem != nil { rows.append(.note("A workflow file has a problem. Open Definitions to read it.")) }
    return rows + flat.indices.map { .entry($0) }
  }

  override func emptyState() -> PageEmpty? {
    let retry = PageControl(s, "Retry", symbol: "arrow.clockwise") { [weak self] in self?.reload() }
    if turnedOff {
      return PageEmpty(s, symbol: "point.3.connected.trianglepath.dotted", "Workflows are off",
        "Fox can watch a page or price, or run a job in steps, and ask you only when it needs you. You can turn this off in Settings, Labs.",
        [PageControl(s, "Turn on Workflows", look: .primary) { [weak self] in self?.turnOn() }])
    }
    if let problem, list == nil {
      return problem == "offline"
        ? PageEmpty(s, symbol: "bolt.horizontal", "No computer connected", "Connect a computer to see its workflow runs.", [retry])
        : PageEmpty(s, symbol: "exclamationmark.triangle", "Could not load workflow runs", problem, [retry])
    }
    guard let list else { return nil }
    if waitingOnly {
      return PageEmpty(s, symbol: "checkmark.circle", list.questions.isEmpty && !nodes.flatMap(\.all).contains(where: \.waitsForResume) ? "Nothing waits on you." : "Nothing matches the filter.", "",
        [PageControl(s, "Show all") { [weak self] in self?.showWaiting(false) }])
    }
    if !list.runs.isEmpty || workflow != nil || !words.isEmpty {
      let skipped = list.runs.allSatisfy { $0.status == "skipped" } && workflow == nil && words.isEmpty
      return PageEmpty(s, symbol: "line.3.horizontal.decrease", skipped ? "Only skipped runs" : "No run matches the filter.", "",
        [PageControl(s, skipped ? "Show skipped" : "Clear filters") { [weak self] in
          self?.showsSkipped = skipped
          self?.workflow = nil
          self?.words = ""
          self?.field.stringValue = ""
          self?.narrowed()
        }])
    }
    return PageEmpty(s, symbol: "point.3.connected.trianglepath.dotted", "No workflow runs yet",
      "A workflow ties agents, code, schedules and questions to you into one run that survives restarts.",
      [PageControl(s, "Definitions") { [weak self] in self?.open("definitions") }])
  }

  func turnOn() {
    guard let source else { return }
    Task { [weak self] in
      do {
        try await source.host.write("server.updateSettings", ["patch": .object(["workflowsEnabled": .bool(true)])])
        self?.turnedOff = false
        self?.reload()
      } catch { self?.workspace?.report(pageMessage(error)) }
    }
  }

  static func look(_ tone: WorkflowNode.Tone, _ s: Style) -> (symbol: String, color: NSColor) {
    switch tone {
    case .input: ("questionmark.circle", s.amber)
    case .failed: ("exclamationmark.circle", s.red)
    case .working: ("circle.dotted", s.accent)
    case .quiet: ("circle", s.muted)
    case .done: ("checkmark.circle", s.green)
    }
  }

  override func model(_ index: Int) -> PageRowModel {
    let (node, question) = flat[index], state = node.state, look = Self.look(state.tone, s)
    return PageRowModel(glyph: look.symbol, tint: look.color, title: question?.title ?? node.run.title, number: "",
      facts: [(node.run.workflow, s.muted), (question == nil ? node.now : node.run.title, s.muted)], labels: [],
      status: (state.word, state.tone == .quiet || state.tone == .done ? s.muted : look.color),
      age: PageText.age(question?.askedAt ?? node.run.endedAt ?? node.run.updatedAt))
  }
  override func itemID(_ index: Int) -> String { "run:" + flat[index].node.run.runId }
  override func itemMenu(_ index: Int) -> NSMenu? {
    let menu = pageMenu(s), id = itemID(index)
    menu.chatAction("Open run") { [weak self] in self?.open(id) }
    if let url = flat[index].node.run.subject?.url { menu.chatAction("Open on the web") { openWeb(url) } }
    return menu
  }
  override func tabTitle(_ id: String) -> String {
    if id == "definitions" { return "Definitions" }
    return node(String(id.dropFirst(4)))?.run.title ?? "Run"
  }
  override func detail(_ id: String) -> PageDetail? {
    guard let source else { return nil }
    return id == "definitions" ? WorkflowFilesView(self, source) : WorkflowRunView(self, String(id.dropFirst(4)), source)
  }
  func node(_ id: String) -> WorkflowNode? { nodes.flatMap(\.all).first { $0.run.runId == id } }

  func openChat(_ thread: String, environment: String?, from source: PageSource) {
    guard let workspace else { return }
    guard let environment else { workspace.open(source.id.map { ComputerID.join($0, thread) } ?? thread); return }
    guard let place = workspace.root.places.first(where: { $0.facts.destination?.environmentID == environment }) else {
      workspace.report("The computer with this chat is not connected.")
      return
    }
    workspace.open(place.id.map { ComputerID.join($0, thread) } ?? thread)
  }
}

final class WorkflowRunView: PageDetail {
  let page: WorkflowsPage
  let id: String
  let source: PageSource
  let body = PageScroll()
  private(set) var detail: WorkflowDetail?
  private var problem: String?, note: String?
  private var busy = false, loading = false, again = false
  private struct Reason {
    let choice: String
    var draft = ""
    var editor: PageEditor?
    var words: String { editor?.text.string ?? draft }
  }
  /// The open reason field of each question, by the key of the question.
  private var reasons = [String: Reason]()
  private var opened = Set<Int>()
  /// Steps whose long words are shown to their end.
  private var unfolded = Set<String>()
  private var clock: Task<Void, Never>?
  private var s: Style { page.s }

  init(_ page: WorkflowsPage, _ id: String, _ source: PageSource) {
    self.page = page
    self.id = id
    self.source = source
    super.init(frame: .zero)
    paint(page.s.canvas)
    body.maximum = 860
    body.column.padding = 14
    addSubview(body)
    rebuild()
  }
  required init?(coder: NSCoder) { fatalError() }

  override func adopt(_ old: PageDetail) {
    guard let old = old as? WorkflowRunView else { return }
    detail = old.detail
    reasons = old.reasons.mapValues { Reason(choice: $0.choice, draft: $0.words) }
    opened = old.opened
    unfolded = old.unfolded
    old.clock?.cancel()
    rebuild()
  }
  override func appeared() { load() }
  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    clock?.cancel()
    guard window != nil else { return }
    clock = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(for: .seconds(15))
        guard let self, !Task.isCancelled else { return }
        if detail?.run.endedAt == nil, detail != nil { rebuild() }
      }
    }
  }
  func listChanged() {
    guard superview != nil else { return }
    if let detail, detail.run.endedAt != nil, page.node(id)?.run.updatedAt ?? detail.run.updatedAt == detail.run.updatedAt { return }
    load()
  }

  func load() {
    if loading { again = true; return }
    loading = true
    Task { [weak self] in
      guard let self else { return }
      do {
        detail = try await source.host.page("workflows.get", ["runId": .string(id)])
        problem = nil
      } catch { problem = pageMessage(error) }
      loading = false
      rebuild()
      if again { again = false; load() }
    }
  }

  func send(_ method: String, _ input: [String: JSONValue], _ failure: String, then done: (() -> Void)? = nil) {
    guard !busy else { return }
    busy = true
    note = nil
    rebuild()
    Task { [weak self] in
      guard let self else { return }
      do {
        try await source.host.write(method, input)
        busy = false
        done?()
        load()
      } catch { busy = false; note = failure + " " + pageMessage(error) }
      rebuild()
    }
  }

  func cancelRun() {
    guard let window, let run = detail?.run else { return }
    GeneralDialog.confirmation(s, title: "Stop \(run.title)?", message: "Its agents stop and the run cannot be resumed.", action: "Stop run",
      destructive: true) { [weak self] in
      guard let self else { return }
      send("workflows.cancel", ["runId": .string(id)], "Could not stop the run.")
    }.present(on: window)
  }

  private func input(_ question: WorkflowQuestion, _ choice: String) -> [String: JSONValue] {
    ["runId": .string(question.runId), "name": .string(question.name), "choice": .string(choice)]
  }
  func answer(_ question: WorkflowQuestion, _ choice: String) {
    send("workflows.answer", input(question, choice), "Could not answer the question.") { [weak self] in self?.reasons[question.key] = nil }
  }
  /// A refusal stays in the field, with the words of the person.
  func answer(_ question: WorkflowQuestion, _ choice: String, reason: String) async throws {
    var input = input(question, choice)
    input["reason"] = .string(reason.trimmingCharacters(in: .whitespacesAndNewlines))
    do { try await source.host.write("workflows.answer", input) }
    catch { throw FoxClientError.rejected("Could not answer the question. " + pageMessage(error)) }
    reasons[question.key] = nil
    load()
  }
  /// The words in an open field belong to its choice, whichever of the two buttons sends them.
  private func press(_ question: WorkflowQuestion, _ choice: WorkflowQuestion.Choice) {
    if let reason = reasons[question.key], reason.choice == choice.value, let editor = reason.editor,
      !reason.words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { editor.submit() }
    else if choice.needsReason { explain(question, choice.value) }
    else { answer(question, choice.value) }
  }

  private func line(_ words: String, _ color: NSColor? = nil, _ step: CGFloat = -2) -> PageNote {
    PageNote.make(words, s.font(step), color ?? s.muted, selectable: true)
  }

  func rebuild() {
    let typing = reasons.values.lazy.compactMap(\.editor).first { $0.text === self.window?.firstResponder }
    let place = body.contentView.bounds.origin, column = body.column
    column.clear()
    defer {
      body.needsLayout = true
      needsLayout = true
      layoutSubtreeIfNeeded()
      body.contentView.scroll(to: place)
      if let typing, typing.window != nil { window?.makeFirstResponder(typing.text) }
    }
    guard let detail else {
      if let problem {
        column.add(PageEmpty(s, symbol: "exclamationmark.triangle", "This run is not here", problem,
          [PageControl(s, "Retry", symbol: "arrow.clockwise") { [weak self] in self?.load() }]), gap: 30)
      } else { column.add(line("Loading the run…", nil, -1)) }
      return
    }
    let live = page.node(id), run = detail.run, questions = detail.questions ?? live?.questions ?? []
    let children = (detail.children ?? []).map { child in page.node(child.runId) ?? WorkflowNode(run: child, children: [], questions: []) }
    let node = WorkflowNode(run: run, children: children, questions: questions)
    head(run, node)
    if let problem { column.add(line(problem + " Showing the last answer.", s.amber), gap: 6) }
    if let note { column.add(line(note, s.red), gap: 6) }
    touched(detail.references)
    for question in questions { ask(question) }
    for child in children where child.needsPerson {
      card("Needs you", "\(child.run.title): \(child.now)", s.amber,
        [PageControl(s, "Go to decision") { [weak self] in self?.page.open("run:" + child.run.runId) }])
    }
    if run.status == "paused" { paused(run) }
    section("What happened")
    let rows = WorkflowRow.rows(detail)
    if rows.isEmpty { column.add(line("Nothing yet.", nil, -1), gap: 8) }
    for (index, row) in rows.enumerated() { add(row, index, questions) }
    if run.endedAt != nil {
      let lines = run.result?.resultLines ?? []
      section(node.state.word)
      let words = lines.isEmpty ? run.detail ?? "" : lines.joined(separator: "\n")
      column.add(line(words.isEmpty ? "Nothing was written down." : words, s.text, -1), gap: 6)
    }
  }

  private func section(_ title: String) { body.column.add(PageFlow([s.label(title, 0, s.text, .semibold)], gap: 10), gap: 20) }

  private func head(_ run: WorkflowRun, _ node: WorkflowNode) {
    let column = body.column, look = WorkflowsPage.look(node.state.tone, s)
    if let parent = run.parentRunId {
      let title = page.node(parent)?.run.title ?? "another run"
      column.add(PageFlow([PageControl(s, "Part of \(title)", symbol: "arrow.turn.left.up", look: .quiet) { [weak self] in self?.page.open("run:" + parent) }]))
    }
    column.add(PageNote.make(run.title, s.font(3, .semibold), s.text, selectable: true), gap: 4)
    let state = PageChip(s, node.state.word, dot: look.color)
    let stop = PageControl(s, "Stop", symbol: "stop.fill", look: .danger) { [weak self] in self?.cancelRun() }
    stop.toolTip = "Stop run"
    stop.isEnabled = !busy
    column.add(PageFlow(run.endedAt == nil ? [state, stop] : [state]), gap: 8)
    let took = WorkflowText.length(from: run.startedAt, to: run.endedAt)
    column.add(line([run.workflow, "started " + PageText.ago(run.startedAt), run.endedAt == nil ? "\(took) so far" : "took \(took)",
      run.retired ? "its version is no longer registered" : nil].compactMap { $0 }.joined(separator: " · ")), gap: 8)
    if run.endedAt == nil { column.add(line(node.now, s.text, -1), gap: 6) }
  }

  private func touched(_ references: [WorkflowDetail.Reference]) {
    guard !references.isEmpty else { return }
    let buttons = references.map { reference -> PageControl in
      let words = [reference.title.isEmpty ? reference.key : reference.title, reference.state].compactMap { $0 }.joined(separator: " · ")
      let symbol = ["pullRequest": "arrow.triangle.pull", "issue": "smallcircle.filled.circle", "thread": "bubble.left"][reference.kind] ?? "link"
      return PageControl(s, words, symbol: symbol) { [weak self] in self?.follow(reference) }
    }
    let flow = PageFlow(buttons)
    flow.setAccessibilityElement(true)
    flow.setAccessibilityRole(.group)
    flow.setAccessibilityLabel("What the run touched")
    body.column.add(flow, gap: 10)
  }
  private func follow(_ reference: WorkflowDetail.Reference) {
    if reference.kind == "thread", let thread = reference.address[field: "threadId"]?.phrase { page.openChat(thread, environment: nil, from: source); return }
    guard let url = reference.url else { return }
    if reference.kind == "pullRequest", PullRequestQuery.pullRequestURL(url) != nil, let workspace = page.workspace {
      workspace.openPage(.pulls)
      let project = reference.address[field: "projectId"]?.phrase.map { id in source.id.map { ComputerID.join($0, id) } ?? id }
      if (workspace.page as? PullRequestsPage)?.open(url, project: project) == true { return }
    }
    openWeb(url)
  }

  private func card(_ title: String, _ words: String, _ color: NSColor, _ buttons: [PageControl]) {
    let card = PageColumn()
    card.inset = 14
    card.padding = 12
    card.paint(s.panel, s.corner(Measures.controlRadius), s.windowLine)
    card.add(PageNote.make(title, s.font(-2, .semibold), color))
    card.add(line(words, s.text, -1), gap: 6)
    if !buttons.isEmpty { card.add(PageFlow(buttons), gap: 10) }
    body.column.add(card, gap: 12)
  }

  private func ask(_ question: WorkflowQuestion) {
    let card = PageColumn()
    card.inset = 14
    card.padding = 12
    card.paint(s.panel, s.corner(Measures.controlRadius), s.windowLine)
    card.add(PageNote.make("Needs you · asked \(PageText.ago(question.askedAt))", s.font(-2, .semibold), s.amber))
    card.add(PageNote.make(question.title, s.font(1, .semibold), s.text, selectable: true), gap: 6)
    if let text = question.body { card.add(PageMarkdown.make(text, s), gap: 8) }
    if !question.links.isEmpty {
      card.add(PageFlow(question.links.map { link in PageControl(s, link.label, symbol: "arrow.up.right", look: .quiet) { openWeb(link.url) } }), gap: 8)
    }
    for choice in question.choices {
      let button = PageControl(s, choice.value, look: choice == question.choices.first ? .primary : .outline) { [weak self] in
        self?.press(question, choice)
      }
      button.isEnabled = !busy
      let why = PageControl(s, "Add a reason", look: .quiet) { [weak self] in self?.explain(question, choice.value) }
      why.setAccessibilityLabel("Add a reason for \(choice.value)")
      why.isEnabled = !busy
      card.add(PageFlow(choice.needsReason ? [button] : [button, why]), gap: 10)
      if let text = choice.description { card.add(line(text), gap: 3) }
      if let reason = reasons[question.key], reason.choice == choice.value {
        let editor = reason.editor ?? PageEditor(s, "Why, in a sentence.", value: reason.draft, action: choice.value, cancel: { [weak self] in
          self?.reasons[question.key] = nil
          self?.rebuild()
        }) { [weak self] in try await self?.answer(question, choice.value, reason: $0) }
        editor.lines = 2
        reasons[question.key]?.editor = editor
        card.add(editor, gap: 8)
        if choice.needsReason { card.add(line("\(choice.value) needs a reason."), gap: 4) }
      }
    }
    if question.choices.isEmpty { card.add(line("This question has no choices to pick from here."), gap: 8) }
    body.column.add(card, gap: 12)
  }
  func explain(_ question: WorkflowQuestion, _ choice: String) {
    reasons[question.key] = Reason(choice: choice, draft: reasons[question.key]?.words ?? "")
    rebuild()
    if let editor = reasons[question.key]?.editor { window?.makeFirstResponder(editor.text) }
  }

  private func paused(_ run: WorkflowRun) {
    let wakes = PageText.date(run.resumesAt).map { $0.timeIntervalSinceNow }
    let next = run.retired ? "It cannot go on until its workflow version is registered again."
      : wakes.map { $0 > 0 ? "It tries again by itself in \(WorkflowText.length($0))." : "It is about to try again by itself." } ?? "It waits for you to resume it."
    let resume = PageControl(s, "Resume", symbol: "play.fill", look: .primary) { [weak self] in
      guard let self else { return }
      send("workflows.resume", ["runId": .string(id)], "Could not resume the run.")
    }
    resume.isEnabled = !busy && !run.retired
    card("Paused", [run.detail ?? "A step failed", next, "Only the failed step runs again; what finished before it is kept."].joined(separator: "\n"), s.red, [resume])
  }

  private func stepRow(_ step: WorkflowStep, _ questions: [WorkflowQuestion], _ tools: [PageControl] = []) -> WorkflowStepRow {
    let words = WorkflowText.told(step, questions), id = step.name + " " + step.startedAt, whole = unfolded.contains(id)
    guard words.count > WorkflowStepRow.fold else { return WorkflowStepRow(s, step, words, tools) }
    let more = PageControl(s, whole ? "Show less" : "Show more", look: .quiet) { [weak self] in
      self?.unfolded.formSymmetricDifference([id])
      self?.rebuild()
    }
    return WorkflowStepRow(s, step, whole ? words : words.prefix(WorkflowStepRow.fold) + "…", tools + [more])
  }

  private func add(_ row: WorkflowRow, _ index: Int, _ questions: [WorkflowQuestion]) {
    let column = body.column
    switch row {
    case .quick(let steps):
      let names = steps.map(\.name), more = names.count - 2
      let open = opened.contains(index)
      let button = PageControl(s, names.prefix(2).joined(separator: ", ") + (more > 0 ? " and \(more) more" : ""),
        symbol: open ? "chevron.down" : "chevron.right", look: .quiet) { [weak self] in
        self?.opened.formSymmetricDifference([index])
        self?.rebuild()
      }
      button.setAccessibilityLabel("Quick steps: " + button.caption)
      button.setAccessibilityExpanded(open)
      column.add(PageFlow([button]), gap: 8)
      if open { for step in steps { column.add(stepRow(step, questions), gap: 2) } }
    case .step(let step):
      var tools = [PageControl]()
      if let thread = step.threadId {
        tools = [PageControl(s, step.status == "running" ? "Watch live" : "Transcript", look: .quiet) { [weak self] in
          guard let self else { return }
          page.openChat(thread, environment: step.environmentId, from: source)
        }]
      }
      column.add(stepRow(step, questions, tools), gap: 8)
    case .run(let step, let child):
      let node = page.node(child.runId) ?? WorkflowNode(run: child, children: [], questions: [])
      column.add(WorkflowStepRow(s, step, "\(node.state.word) · \(node.now)", title: child.title,
        [PageControl(s, "Open run", look: .quiet) { [weak self] in self?.page.open("run:" + child.runId) }]), gap: 8)
    }
  }

  override func layout() {
    super.layout()
    put(body, 0, 0, bounds.width, bounds.height)
  }
}

enum WorkflowText {
  static func length(_ seconds: TimeInterval) -> String {
    let whole = Int(seconds.rounded())
    if whole < 1 { return "under 1s" }
    if whole < 60 { return "\(whole)s" }
    if whole < 3600 { return whole % 60 == 0 ? "\(whole / 60)m" : "\(whole / 60)m \(whole % 60)s" }
    if whole < 86400 { return whole / 60 % 60 == 0 ? "\(whole / 3600)h" : "\(whole / 3600)h \(whole / 60 % 60)m" }
    return whole / 3600 % 24 == 0 ? "\(whole / 86400)d" : "\(whole / 86400)d \(whole / 3600 % 24)h"
  }
  static func length(from start: String, to end: String?, now: Date = .now) -> String {
    guard let start = PageText.date(start) else { return "" }
    return length(max(0, (PageText.date(end) ?? now).timeIntervalSince(start)))
  }

  static func told(_ step: WorkflowStep, _ questions: [WorkflowQuestion], now: Date = .now) -> String {
    let length = step.seconds(now: now).map { Self.length($0) } ?? ""
    let tries = step.attempts > 1 ? "try \(step.attempts)" : nil
    func said(_ words: String?...) -> String { (words + [tries]).compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ") }
    if step.status == "failed" { return said(step.detail ?? "failed", length) }
    guard step.status == "running" else {
      switch step.kind {
      case "ask":
        if let choice = step.result?[field: "choice"]?.phrase {
          let who = step.result?[field: "answeredBy"]?.phrase ?? "You", why = step.result?[field: "reason"]?.phrase
          return said("\(who) said \(choice)" + (why.map { ": " + $0 } ?? ""), length)
        }
        if let by = step.result?[field: "withdrawn"]?[field: "by"]?.phrase { return said("withdrawn by \(by)", length) }
        return said("nobody answered", length)
      case "sleep": return said("slept", length)
      case "wait": return said("waited", length)
      case "queue": return said("queued", length)
      default: return said(step.said ?? step.result?.resultLines.joined(separator: ", "), length)
      }
    }
    switch step.kind {
    case "agent": return said("working", length)
    case "ask": return said("Asks you", questions.first { $0.name == step.name }?.title)
    case "sleep":
      let left = PageText.date(step.detail).map { $0.timeIntervalSince(now) } ?? 0
      return said(left > 0 ? "wakes in \(Self.length(left))" : "about to wake")
    case "queue": return said(step.ahead.map { $0 == 0 ? "next in line" : "\($0) ahead" } ?? "waiting", length)
    case "wait": return said("\(length) so far")
    default: return said("running for \(length)")
    }
  }
}

final class WorkflowStepRow: Surface, Fitted {
  static let fold = 400
  private let icon = NSImageView()
  private let name: NSTextField
  let told: PageNote
  private let tools: PageFlow

  init(_ s: Style, _ step: WorkflowStep, _ words: String, title: String? = nil, _ buttons: [PageControl] = []) {
    name = s.label(title ?? step.name, -1, s.text, .medium)
    told = .make(words, s.font(-2), step.status == "failed" ? s.red : s.muted, selectable: true)
    tools = PageFlow(buttons)
    super.init(frame: .zero)
    let look: (String, NSColor) = step.status == "failed" ? ("xmark.circle", s.red)
      : step.status == "completed" ? ("checkmark.circle", s.green)
      : step.kind == "ask" ? ("questionmark.circle", s.amber) : step.kind == "sleep" ? ("moon", s.muted)
      : step.kind == "wait" || step.kind == "queue" ? ("hourglass", s.muted) : ("circle.dotted", s.accent)
    icon.image = s.mark(look.0, size: 13)
    icon.contentTintColor = look.1
    icon.setAccessibilityElement(false)
    setAccessibilityElement(false)
    name.setAccessibilityLabel("\(title ?? step.name), \(step.status)")
    [icon, name, told, tools].forEach(addSubview)
  }
  required init?(coder: NSCoder) { fatalError() }
  private var side: CGFloat { tools.items.reduce(0) { $0 + $1.intrinsicContentSize.width + 6 } }
  func height(for width: CGFloat) -> CGFloat { max(28, 20 + told.height(for: width - 26 - side)) }
  override func layout() {
    super.layout()
    let wide = bounds.width - 26 - side
    put(icon, 0, 1, 16, 16)
    put(name, 24, 0, wide, 18)
    put(told, 24, 19, wide, told.height(for: wide))
    put(tools, bounds.width - side, 0, side, 28)
  }
}

final class WorkflowFilesView: PageDetail {
  let page: WorkflowsPage
  let source: PageSource
  let body = PageScroll()
  private(set) var files: WorkflowFiles?
  private var problem: String?
  private var opened = Set<String>()
  private var s: Style { page.s }

  init(_ page: WorkflowsPage, _ source: PageSource) {
    self.page = page
    self.source = source
    super.init(frame: .zero)
    paint(page.s.canvas)
    body.maximum = 860
    body.column.padding = 14
    addSubview(body)
    rebuild()
  }
  required init?(coder: NSCoder) { fatalError() }
  override func adopt(_ old: PageDetail) {
    guard let old = old as? WorkflowFilesView else { return }
    files = old.files
    opened = old.opened
    rebuild()
  }
  override func appeared() { load() }

  func load() {
    Task { [weak self] in
      guard let self else { return }
      do {
        files = try await source.host.page("workflows.getDefinition", [:])
        problem = nil
      } catch { problem = pageMessage(error) }
      rebuild()
    }
  }

  func edit(_ file: String, line: Int? = nil) {
    guard let files else { return }
    page.workspace?.openInEditor(file, line: line, cwd: files.directory, chat: source.id.map { ComputerID.join($0, "page") })
  }
  func toggle(_ name: String) { opened.formSymmetricDifference([name]); rebuild() }

  private func troubles(_ list: [WorkflowFiles.Problem], in file: String?) {
    for one in list {
      let words = (one.line.map { "Line \($0): " } ?? "") + one.message
      body.column.add(PageNote.make(words, s.font(-2), s.red, selectable: true), gap: 4)
      if let name = one.file ?? file, let line = one.line {
        body.column.add(PageFlow([PageControl(s, "Open line \(line)", look: .quiet) { [weak self] in self?.edit(name, line: line) }]), gap: 2)
      }
    }
  }

  func rebuild() {
    let place = body.contentView.bounds.origin, column = body.column
    column.clear()
    column.add(PageFlow([s.label("Definitions", 3, s.text, .semibold),
      PageControl.icon(s, "Refresh", "arrow.clockwise") { [weak self] in self?.load() }], gap: 10))
    if let problem { column.add(PageNote.make("Could not read the workflow files. " + problem, s.font(-1), s.red, selectable: true), gap: 8) }
    if let files {
      column.add(PageNote.make("Every file in \(files.directory) defines workflows.", s.font(-2), s.muted, selectable: true), gap: 8)
      if !files.problems.isEmpty {
        column.add(PageNote.make("These files do not fit together. What ran before keeps running.", s.font(-1, .medium), s.red), gap: 10)
        troubles(files.problems, in: nil)
      }
      if files.files.isEmpty {
        column.add(PageNote.make("No workflows yet. Ask an agent to write one in that folder.", s.font(-1), s.muted), gap: 14)
      }
      for file in files.files {
        let open = opened.contains(file.name)
        let name = PageControl(s, file.name, symbol: open ? "chevron.down" : "chevron.right", look: .quiet) { [weak self] in self?.toggle(file.name) }
        name.setAccessibilityExpanded(open)
        column.add(PageFlow([name, PageControl(s, "Open in editor", symbol: "square.and.pencil") { [weak self] in self?.edit(file.name) }]), gap: 14)
        let words = !file.problems.isEmpty ? "Does not load. The last version that did keeps running."
          : file.workflows.isEmpty ? "Defines no workflows" : file.workflows.joined(separator: ", ")
        column.add(PageNote.make(words, s.font(-2), file.problems.isEmpty ? s.muted : s.red), gap: 2)
        troubles(file.problems, in: file.name)
        if open {
          let text = PageNote.make(file.source, s.font(-2, mono: true), s.text, selectable: true)
          text.attributedStringValue = s.highlight(file.source, language: "typescript")
          text.setAccessibilityLabel("Text of \(file.name)")
          let box = PageColumn()
          box.inset = 12
          box.padding = 10
          box.paint(s.codeBackground, s.corner(Measures.controlRadius))
          box.add(text)
          column.add(box, gap: 8)
        }
      }
    } else if problem == nil { column.add(PageNote.make("Loading the workflow files…", s.font(-1), s.muted), gap: 12) }
    body.needsLayout = true
    needsLayout = true
    layoutSubtreeIfNeeded()
    body.contentView.scroll(to: place)
  }

  override func layout() {
    super.layout()
    put(body, 0, 0, bounds.width, bounds.height)
  }
}
