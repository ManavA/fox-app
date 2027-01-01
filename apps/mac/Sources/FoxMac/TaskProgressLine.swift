import AppKit
import FoxKit

final class TaskProgressLine: Surface {
  private struct Section {
    let title: String
    let view: NSView
    var hint: String? = nil
    let height: (CGFloat) -> CGFloat
  }

  private let style: Style
  private let changed: () -> Void
  private let list: WorkspaceItemPanel
  private let scroll = NSScrollView()
  private let content = Surface()
  private var item: ChatMessage?
  private var sections = [Section]()
  private var headings = [NSTextField]()
  private(set) var expanded = false
  private lazy var disclosure = style.button("", "chevron.right") { [weak self] in self?.toggle() }
  private(set) var summary = ""
  private var compactSummary = ""
  private static let header: CGFloat = 26

  init(_ style: Style, changed: @escaping () -> Void) {
    self.style = style
    self.changed = changed
    list = WorkspaceItemPanel(style)
    super.init(frame: .zero)
    scroll.documentView = content
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    scroll.scrollerStyle = .overlay
    scroll.autohidesScrollers = true
    disclosure.alignment = .left
    disclosure.imagePosition = .imageLeading
    disclosure.lineBreakMode = .byTruncatingTail
    disclosure.contentTintColor = style.muted
    disclosure.setInteraction(hover: style.hover, pressed: style.pressed)
    disclosure.setChromeFocus(style.accent)
    subviews = [disclosure, scroll]
  }
  required init?(coder: NSCoder) { fatalError() }

  func show(_ item: ChatMessage?, queue: ComposerQueue? = nil, groups: [RaceCard] = [],
            workflow: [String] = [], commander: [Plan] = []) {
    var next = [Section]()
    var parts = [String]()
    var compactTask: String?
    if let item, let progress = item.taskProgress {
      if self.item != item { list.renderPlan(item) }
      let digits = IntegerFormatStyle<Int>.number.locale(NativeStrings.locale)
      let count = NativeStrings.format("%1$@ of %2$@", progress.position.formatted(digits), progress.total.formatted(digits))
      let nextTask = progress.next.map { NativeStrings.format("Next: %1$@", $0.text) }
      let task = [progress.current.text, count].joined(separator: ", ")
      compactTask = task
      parts.append([task, nextTask].compactMap { $0 }.joined(separator: ", "))
      next.append(Section(title: NativeStrings.text("Tasks"), view: list, height: list.taskHeight(for:)))
    }
    self.item = item
    if let queue, !queue.summary.isEmpty {
      let digits = IntegerFormatStyle<Int>.number.locale(NativeStrings.locale)
      parts.append(queue.count == 1 ? NativeStrings.text("1 message waits")
        : NativeStrings.format("%1$@ messages wait", queue.count.formatted(digits)))
      let heading = [NativeStrings.text("Queued messages"), queue.nextPrompt].compactMap { $0 }.joined(separator: " · ")
      next.append(Section(title: heading, view: queue, hint: queue.summary, height: { _ in queue.height }))
    }
    let hasSwarmAndRace = Set(groups.map { $0.group.race != nil }).count == 2
    for racing in [false, true] {
      let cards = groups.filter { ($0.group.race != nil) == racing }
      guard !cards.isEmpty else { continue }
      let kind = NativeStrings.text(racing ? "Race" : "Swarm")
      let workers = RaceCard.progressWords(cards.flatMap(\.workerStates))
      parts.append(workers.isEmpty ? kind : hasSwarmAndRace ? kind + " · " + workers : workers)
      for card in cards {
        card.inProgressLine = true
        let title = [kind, card.group.title, RaceCard.progressWords(card.workerStates)].filter { !$0.isEmpty }
          .joined(separator: " · ")
        next.append(Section(title: title, view: card, height: { _ in card.height }))
      }
    }
    if let current = workflow.first {
      let title = NativeStrings.text("Workflow")
      parts.append(workflow.dropFirst().isEmpty ? current : workflow.dropFirst().prefix(2).joined(separator: ", "))
      next.append(words(title, workflow))
    }
    if let first = commander.first {
      let title = NativeStrings.text("Commander")
      parts.append(title + " · " + first.body.title)
      next.append(words(title, commander.flatMap { plan in
        [plan.body.title] + (plan.runs.first?.apps ?? []).map { $0.name + " · " + PlanWords.status($0.status) }
      }))
    }
    sections = next
    if parts.isEmpty { expanded = false }
    summary = Self.summaryWords(parts)
    if let compactTask { parts[0] = compactTask }
    compactSummary = Self.summaryWords(parts)
    updateDisclosure()
    needsLayout = true
  }

  private static func summaryWords(_ parts: [String]) -> String {
    parts.joined(separator: "  ·  ").split(whereSeparator: \.isNewline).joined(separator: " ")
  }

  private func words(_ title: String, _ lines: [String]) -> Section {
    let body = Surface(frame: NSRect(x: 0, y: 0, width: 24, height: 0))
    for (index, line) in lines.enumerated() {
      let label = style.label(line, -2)
      label.toolTip = line
      label.autoresizingMask = [.width]
      body.put(label, 12, CGFloat(index) * 22, 0, 22)
    }
    return Section(title: title, view: body, height: { _ in CGFloat(lines.count) * 22 })
  }

  func reveal() {
    guard !expanded else { return }
    expanded = true
    updateDisclosure()
    changed()
  }

  func toggle() {
    guard !sections.isEmpty else { return }
    expanded.toggle()
    updateDisclosure()
    changed()
  }

  func updateTime() {
    if expanded { list.updateTaskTimes() }
  }

  private func updateDisclosure() {
    disclosure.image = style.symbol(expanded ? "chevron.down" : "chevron.right", size: 11)
    disclosure.setAccessibilityLabel(summary)
    disclosure.setAccessibilityExpanded(expanded)
    disclosure.toolTip = summary
  }

  private func sectionHeight(for width: CGFloat) -> CGFloat {
    sections.reduce(0) { $0 + 24 + $1.height(width) }
  }

  func height(for width: CGFloat) -> CGFloat {
    guard !sections.isEmpty else { return 0 }
    return Self.header + (expanded ? min(208, sectionHeight(for: width)) : 0)
  }

  override func layout() {
    super.layout()
    let width = bounds.width
    let headerY = max(0, bounds.height - Self.header)
    let titleWidth = (summary as NSString).size(withAttributes: [.font: style.font(-2)]).width
    disclosure.title = titleWidth + 22 > width ? compactSummary : summary
    put(disclosure, 0, headerY, width, Self.header)
    scroll.isHidden = !expanded
    // Preserve controls and focus when the server updates an open group.
    let visible = expanded ? sections : []
    for old in content.subviews where !headings.contains(where: { $0 === old })
      && !visible.contains(where: { $0.view === old }) {
      old.removeFromSuperview()
    }
    guard expanded else { return }
    put(scroll, 0, 0, width, headerY)
    content.frame.size.height = sectionHeight(for: scroll.contentView.bounds.width)
    scroll.tile()
    let contentWidth = scroll.contentView.bounds.width
    content.frame.size = NSSize(width: contentWidth, height: sectionHeight(for: contentWidth))
    while headings.count < sections.count {
      headings.append(style.label("", -3, style.muted, .medium))
    }
    for heading in headings.dropFirst(sections.count) { heading.removeFromSuperview() }
    var y: CGFloat = 0
    for (section, heading) in zip(sections, headings) {
      heading.stringValue = section.title
      heading.toolTip = section.hint
      content.put(heading, 8, y + 2, max(0, contentWidth - 16), 20)
      let height = section.height(contentWidth)
      content.put(section.view, 0, y + 22, contentWidth, height)
      y += 24 + height
    }
  }
}

extension Conversation {
  func watchWorkflowProgress() {
    workflowProgressTask?.cancel()
    workflowProgressTask = nil
    workflowProgress = []
    guard live, window != nil, let origin = workflowOrigin else { return }
    let root = workspace?.root
    let host: (any FoxServer)?
    if let place = root?.places.first(where: { root?.environment(of: $0.id) == origin.environmentId }) {
      host = root?.server(for: ComputerID.any(place.id))
    } else if place.serverInfo?.environmentID == origin.environmentId {
      host = server
    } else {
      host = nil
    }
    guard let host = host as? any WorkflowHost else { return }
    workflowProgressTask = Task { [weak self] in
      var detailTask: Task<Void, Never>?
      defer { detailTask?.cancel() }
      do {
        for try await change in host.workflowUpdates() {
          guard !Task.isCancelled, self != nil else { return }
          let run: WorkflowRun?
          switch change {
          case .whole(let list):
            run = list.runs.first { $0.runId == origin.runId }
          case .changed(let change):
            run = change.runs.first { $0.runId == origin.runId }
            if run == nil, !change.removed.contains(origin.runId) { continue }
          }
          detailTask?.cancel()
          guard let run, run.endedAt == nil, ["running", "waiting", "paused"].contains(run.status) else {
            self?.workflowProgress = []
            continue
          }
          self?.workflowProgress = Self.workflowWords(run, detail: nil)
          if run.plannedSteps != nil {
            detailTask = Task { [weak self] in
              let detail: WorkflowDetail? = try? await host.page("workflows.get", ["runId": .string(origin.runId)])
              guard !Task.isCancelled, let detail, detail.run.updatedAt == run.updatedAt else { return }
              self?.workflowProgress = Self.workflowWords(run, detail: detail)
            }
          }
        }
      } catch {}
      if !Task.isCancelled { self?.workflowProgress = [] }
    }
  }

  static func workflowWords(_ run: WorkflowRun, detail: WorkflowDetail?) -> [String] {
    // The definition describes an expected order. Show it only while the steps actually seen follow it.
    let current = run.progress?.step?.name
    let status = NativeStrings.text(run.status == "paused" ? "Paused" : run.status == "waiting" ? "Waiting" : "Running")
    var words = [run.title, current ?? status]
    if let planned = run.plannedSteps, let detail, detail.run.updatedAt == run.updatedAt {
      let seen = detail.steps.map(\.name)
      if planned.starts(with: seen), !planned.isEmpty {
        let digits = IntegerFormatStyle<Int>.number.locale(NativeStrings.locale)
        if current != nil, !seen.isEmpty {
          words[1] = NativeStrings.format("Step %1$@ of %2$@", seen.count.formatted(digits), planned.count.formatted(digits)) + ", " + words[1]
        }
        if let next = planned.dropFirst(seen.count).first {
          words.append(NativeStrings.format("Next: %1$@", next))
        }
      }
    }
    return words
  }
}
