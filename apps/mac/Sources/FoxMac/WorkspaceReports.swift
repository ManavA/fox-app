import AppKit
import FoxKit

enum WorkspaceReport: String, Hashable {
  case pulls = "Pull requests"
  case usage = "Usage"
}

extension Workspace {
  func openReport(_ report: WorkspaceReport) {
    let root = owner?.root.workspace ?? self
    let window: NSWindow
    if let existing = root.reportWindows[report] {
      window = existing
    } else {
      window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 760, height: 540),
        styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
      window.title = report.rawValue
      window.appearance = s.appearance
      window.isReleasedWhenClosed = false
      window.contentView = WorkspaceReportView(report, workspace: self)
      root.reportWindows[report] = window
      if live { window.center() }
    }
    if live { window.makeKeyAndOrderFront(nil) }
  }
}

final class WorkspaceReportView: Surface {
  let report: WorkspaceReport
  weak var workspace: Workspace?
  let stack = NSStackView()
  let scroll = OverlayScroll()
  let rows = NSStackView()
  private let reader: (any WorkspaceReportReader)?
  let status: NSTextField
  private var task: Task<Void, Never>?
  private var viewPreferences: PullRequestListPreferences
  private var usageDays: Int
  private var showUsageCost: Bool?
  private var accessTask: Task<Void, Never>?

  init(_ report: WorkspaceReport, workspace: Workspace, reader: (any WorkspaceReportReader)? = nil) {
    self.report = report
    self.workspace = workspace
    self.reader = reader ?? (workspace.hereServer as? any WorkspaceReportReader)
    let style = workspace.s
    let root = workspace.owner?.root.workspace ?? workspace
    viewPreferences = root.p.pullRequestList ?? PullRequestListPreferences()
    usageDays = root.p.usageReportDays ?? 30
    status = style.label("", -2, style.muted)
    super.init(frame: .zero)
    paint(style.canvas)
    stack.spacing = 8
    rows.orientation = .vertical
    rows.alignment = .leading
    rows.spacing = 8
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    let document = Surface()
    scroll.documentView = document
    document.addSubview(rows)
    subviews = [stack, status, scroll]
    let refresh = style.button("Refresh", "arrow.clockwise") { [weak self] in self?.reload() }
    refresh.setChromeFocus(style.accent)
    stack.addArrangedSubview(refresh)
    if report == .pulls {
      let states = ["Open", "Closed", "Merged", "All"]
      let involvement = ["All", "Authored", "Reviewing"]
      stack.addArrangedSubview(Choice("State", states, viewPreferences.state.capitalized) { [weak self] value in
        self?.viewPreferences.state = value.lowercased()
        self?.saveAndReload()
      })
      stack.addArrangedSubview(Choice("Involvement", involvement, viewPreferences.involvement.capitalized) { [weak self] value in
        self?.viewPreferences.involvement = value.lowercased()
        self?.saveAndReload()
      })
      let query = LiteralSearchField()
      query.placeholderString = "Search pull requests"
      query.stringValue = viewPreferences.q ?? ""
      query.sendsWholeSearchString = true
      query.target = self
      query.action = #selector(searchPullRequests(_:))
      stack.addArrangedSubview(query)
      let sort = ["Ready", "Blocked", "Updated", "Newest", "Oldest", "Largest", "Smallest"]
      stack.addArrangedSubview(Choice("Sort", sort, (viewPreferences.sort ?? "ready").capitalized) { [weak self] value in
        self?.viewPreferences.sort = value.lowercased()
        self?.saveAndReload()
      })
      let filterButton = style.button("Filters", "line.3.horizontal.decrease") {}
      filterButton.setChromeFocus(style.accent)
      filterButton.run = { [weak self, weak filterButton] in
        guard let self, let filterButton else { return }
        pullFilters().popUp(positioning: nil, at: .zero, in: filterButton)
      }
      stack.addArrangedSubview(filterButton)
    } else {
      let windows = ["Past 24h", "7 days", "30 days", "90 days"]
      stack.addArrangedSubview(Choice("Period", windows, usageDays == 1 ? "Past 24h" : "\(usageDays) days") { [weak self] value in
        self?.usageDays = value == "Past 24h" ? 1 : Int(value.split(separator: " ").first ?? "") ?? 30
        self?.saveAndReload()
      })
    }
    reload()
  }

  required init?(coder: NSCoder) { fatalError() }

  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    if report == .usage, window?.attachedSheet == nil, workspace?.runSharedKeybinding(event) == true { return true }
    return super.performKeyEquivalent(with: event)
  }

  func setUsageMetric(cost: Bool) {
    guard report == .usage else { return }
    showUsageCost = cost
    reload()
  }

  func setUsagePeriod(_ days: Int) {
    guard report == .usage, [1, 7, 30, 90].contains(days) else { return }
    usageDays = days
    let picker = stack.arrangedSubviews.compactMap { $0 as? Choice }.first
    picker?.selectItem(withTitle: days == 1 ? "Past 24h" : "\(days) days")
    saveAndReload()
  }

  private func pullFilters() -> NSMenu {
    let menu = NSMenu()
    menu.appearance = workspace?.appearance
    func submenu(_ title: String, _ options: [(String, String?)], _ key: WritableKeyPath<PullRequestListPreferences, String?>) {
      let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
      let children = NSMenu()
      children.appearance = menu.appearance
      for (title, value) in options {
        children.chatAction(title) { [weak self] in
          self?.viewPreferences[keyPath: key] = value
          self?.saveAndReload()
        }
        children.items.last?.state = viewPreferences[keyPath: key] == value ? .on : .off
      }
      item.submenu = children
      menu.addItem(item)
    }
    submenu("Project", [("All projects", nil)] + (workspace?.shell.projects ?? []).map { ($0.name, $0.id) }, \.projectId)
    submenu("Draft", [("Any", nil), ("Only drafts", "only"), ("Hide drafts", "hide")], \.draft)
    submenu("Review", [("Any", nil), ("Approved", "approved"), ("Changes requested", "changes-requested"),
      ("Review required", "review-required"), ("No review", "none")], \.review)
    submenu("Checks", [("Any", nil), ("Passing", "passing"), ("Failing", "failing")], \.checks)
    for (title, key) in [("Host", \PullRequestListPreferences.host), ("Author", \.author)] {
      menu.chatAction(title + "…") { [weak self] in
        self?.editFilter(title, initial: self?.viewPreferences[keyPath: key]) { [weak self] value in
          self?.viewPreferences[keyPath: key] = value
        }
      }
    }
    menu.chatAction("Labels…") { [weak self] in
      self?.editFilter("Labels", initial: self?.viewPreferences.labels?.joined(separator: ", ")) { [weak self] value in
        self?.viewPreferences.labels = value?.split(separator: ",").prefix(10)
          .map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
      }
    }
    return menu
  }

  private func editFilter(_ title: String, initial: String?, save: @escaping (String?) -> Void) {
    guard let window else { return }
    let alert = NSAlert()
    alert.messageText = title
    let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 280, height: Measures.chromeControl))
    field.stringValue = initial ?? ""
    field.setAccessibilityLabel(title)
    alert.accessoryView = field
    alert.addButton(withTitle: "Apply")
    alert.addButton(withTitle: "Cancel")
    alert.beginSheetModal(for: window) { [weak self] response in
      guard response == .alertFirstButtonReturn else { return }
      let text = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      save(text.isEmpty ? nil : String(text.prefix(200)))
      self?.saveAndReload()
    }
  }

  @objc private func searchPullRequests(_ sender: NSSearchField) {
    let query = sender.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    viewPreferences.q = query.isEmpty ? nil : String(query.prefix(200))
    saveAndReload()
  }

  private func saveAndReload() {
    guard let workspace else { return }
    let root = workspace.owner?.root.workspace ?? workspace
    if report == .pulls { root.p.pullRequestList = viewPreferences }
    else { root.p.usageReportDays = usageDays }
    root.changed?()
    reload()
  }

  func apply(_ style: Style) {
    paint(style.canvas)
    status.textColor = style.muted
    for case let label as NSTextField in rows.arrangedSubviews { label.textColor = style.text }
    for case let button as ActionButton in rows.arrangedSubviews { button.contentTintColor = style.text }
  }

  func waitForReport() async { await task?.value }

  func reload() {
    task?.cancel()
    for row in rows.arrangedSubviews { row.removeFromSuperview() }
    guard let workspace, workspace.here.connected else {
      status.stringValue = "Disconnected"
      return
    }
    guard let reader else {
      status.stringValue = report.rawValue + " unavailable on this connection."
      return
    }
    status.stringValue = "Loading…"
    let preferences = viewPreferences
    let days = usageDays
    task = Task { [weak self] in
      do {
        switch self?.report {
        case .pulls:
          let result = try await reader.listPullRequests(preferences)
          if !Task.isCancelled { self?.renderPullRequests(result) }
        case .usage:
          let result = try await reader.usageReport(days: days)
          if !Task.isCancelled { self?.renderUsage(result) }
        case nil: break
        }
      } catch {
        if !Task.isCancelled { self?.status.stringValue = error.localizedDescription }
      }
      self?.needsLayout = true
    }
  }

  private func renderPullRequests(_ result: WorkspacePullRequests) {
    guard let style = workspace?.s else { return }
    let sorted = result.entries.sorted { left, right in
      switch viewPreferences.sort {
      case "newest": left.createdAt > right.createdAt
      case "oldest": left.createdAt < right.createdAt
      case "largest": left.additions + left.deletions > right.additions + right.deletions
      case "smallest": left.additions + left.deletions < right.additions + right.deletions
      default: left.updatedAt > right.updatedAt
      }
    }
    status.stringValue = sorted.isEmpty ? "No pull requests" : "\(sorted.count) pull request" + (sorted.count == 1 ? "" : "s")
    for error in result.errors {
      rows.addArrangedSubview(style.label(error.projectTitle + " · " + error.message, -2, style.amber))
    }
    for pull in sorted {
      let row = style.button(pull.title) {
        if let url = webAddress(pull.url) { NSWorkspace.shared.open(url) }
      }
      row.setChromeFocus(style.accent)
      row.contentTintColor = style.text
      row.setAccessibilityLabel("\(pull.title), \(pull.repository) #\(pull.number), \(pull.state)")
      rows.addArrangedSubview(row)
      let state = pull.isDraft ? "Draft" : pull.state.capitalized
      rows.addArrangedSubview(style.label("\(pull.repository) #\(pull.number) · \(state)", -3, style.muted))
    }
    if result.truncated { rows.addArrangedSubview(style.label("Some pull requests are omitted.", -2, style.muted)) }
  }

  private func renderUsage(_ result: WorkspaceUsage) {
    guard let style = workspace?.s else { return }
    let totalTokens = result.buckets.reduce(0) { $0 + $1.totals.tokens }
    let cost = result.buckets.reduce(0) { $0 + $1.costUsd }
    status.stringValue = result.buckets.isEmpty ? "No usage" : usageDetail(tokens: totalTokens, cost: cost)
    if result.sources.contains(where: { $0.status == "partial" || $0.status == "failed" }) {
      rows.addArrangedSubview(style.label("Some usage sources could not be read.", -2, style.amber))
    }
    if let requests = result.accessRequests, !requests.isEmpty {
      let access = style.button("Choose usage access…", "hand.raised") { [weak self] in self?.askForUsageAccess(requests) }
      access.setChromeFocus(style.accent)
      rows.addArrangedSubview(access)
    }
    for (provider, buckets) in Dictionary(grouping: result.buckets, by: \.provider).sorted(by: { $0.key < $1.key }) {
      let label = style.label(Self.providerName(provider), -1, style.text, .medium)
      rows.addArrangedSubview(label)
      for (model, values) in Dictionary(grouping: buckets, by: \.model).sorted(by: { $0.key < $1.key }) {
        let tokens = values.reduce(0) { $0 + $1.totals.tokens }
        let modelCost = values.reduce(0) { $0 + $1.costUsd }
        rows.addArrangedSubview(style.label(
          "\(model) · " + usageDetail(tokens: tokens, cost: modelCost), -2, style.muted))
      }
    }
  }

  static func providerName(_ provider: String) -> String {
    provider == "claudeAgent" ? "Claude" : provider.prefix(1).uppercased() + provider.dropFirst()
  }

  private func usageDetail(tokens: Int, cost: Double) -> String {
    let tokenLabel = "\(tokens.formatted()) tokens"
    let costLabel = cost.formatted(.currency(code: "USD"))
    guard let showUsageCost else { return tokenLabel + " · " + costLabel }
    return showUsageCost ? costLabel : tokenLabel
  }

  private func askForUsageAccess(_ requests: [WorkspaceUsage.AccessRequest]) {
    guard let window, let remote = workspace?.hereServer as? RemoteServer else { return }
    let alert = NSAlert()
    alert.messageText = "Allow Fox to read agent usage?"
    alert.informativeText = "Fox reads local usage records to calculate tokens and cost."
    let choices = NSStackView()
    choices.orientation = .vertical
    choices.alignment = .leading
    let checks = requests.map { request in
      let check = NSButton(checkboxWithTitle: request.provider.capitalized, target: nil, action: nil)
      check.toolTip = request.paths.joined(separator: "\n")
      check.state = .on
      choices.addArrangedSubview(check)
      return check
    }
    choices.frame.size = choices.fittingSize
    alert.accessoryView = choices
    alert.addButton(withTitle: "Allow selected")
    alert.addButton(withTitle: "Don't allow")
    alert.addButton(withTitle: "Cancel")
    alert.beginSheetModal(for: window) { [weak self] response in
      guard let self, response != .alertThirdButtonReturn else { return }
      accessTask?.cancel()
      accessTask = Task { [weak self] in
        do {
          for (request, check) in zip(requests, checks) {
            try Task.checkCancellation()
            try await remote.setUsageAccess(request.instanceId, driver: request.driver,
              allowed: response == .alertFirstButtonReturn && check.state == .on)
          }
          self?.reload()
        } catch {
          if !Task.isCancelled { self?.status.stringValue = error.localizedDescription }
        }
      }
    }
  }

  override func layout() {
    super.layout()
    let inset = Measures.composerTextInset
    let width = max(0, bounds.width - 2 * inset)
    put(stack, inset, inset, width, Measures.chromeControl)
    put(status, inset, inset + Measures.composerActionBaseline, width, Measures.sidebarEmptySettledHeight)
    let top = inset + Measures.composerActionBaseline + Measures.sidebarEmptySettledHeight
    put(scroll, inset, top, width, max(0, bounds.height - top - inset))
    if let document = scroll.documentView as? Surface {
      let height = ceil(rows.fittingSize.height)
      document.setFrameSize(NSSize(width: width, height: height))
      document.put(rows, 0, 0, width, height)
    }
  }
}
