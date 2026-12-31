import AppKit
import FoxKit

final class SidebarIssueList: Surface {
  typealias Fetch = (String, String?, [String: String]?) async throws -> SidebarIssues
  private let fetch: Fetch
  private let style: Style
  private let state = NSSegmentedControl(labels: ["Open", "Closed", "All"], trackingMode: .selectOne, target: nil, action: nil)
  private let search = LiteralSearchField()
  private let scroll = OverlayScroll()
  private let rows = NSStackView()
  private var entries = [SidebarIssues.Entry]()
  private var cursors = [String: String]()
  private var request: Task<Void, Never>?
  private var error: String?
  private var loading = false

  init(_ style: Style, fetch: @escaping Fetch) {
    self.style = style
    self.fetch = fetch
    super.init(frame: NSRect(x: 0, y: 0, width: 520, height: 430))
    appearance = style.appearance
    paint(style.canvas)
    state.selectedSegment = 0
    state.target = self
    state.action = #selector(refresh)
    search.placeholderString = "Search issues"
    search.sendsWholeSearchString = true
    search.target = self
    search.action = #selector(refresh)
    rows.orientation = .vertical
    rows.alignment = .leading
    rows.spacing = 4
    let document = Surface()
    document.addSubview(rows)
    rows.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      rows.leadingAnchor.constraint(equalTo: document.leadingAnchor, constant: 8),
      rows.trailingAnchor.constraint(equalTo: document.trailingAnchor, constant: -8),
      rows.topAnchor.constraint(equalTo: document.topAnchor, constant: 2),
      rows.bottomAnchor.constraint(equalTo: document.bottomAnchor, constant: -2),
    ])
    scroll.documentView = document
    scroll.hasVerticalScroller = true
    scroll.drawsBackground = false
    addSubview(state)
    addSubview(search)
    addSubview(scroll)
    refresh()
  }

  required init?(coder: NSCoder) { fatalError() }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    if window == nil { request?.cancel() }
  }

  override func layout() {
    super.layout()
    put(state, 14, 12, 174, 26)
    put(search, 202, 12, bounds.width - 216, 26)
    put(scroll, 8, 48, bounds.width - 16, bounds.height - 55)
    layoutRows()
  }

  @objc private func refresh() { load(more: false) }

  private func load(more: Bool) {
    request?.cancel()
    if !more {
      entries = []
      cursors = [:]
    }
    error = nil
    loading = true
    drawRows()
    let query = String(search.stringValue.trimmingCharacters(in: .whitespacesAndNewlines).prefix(200))
    let currentState = ["open", "closed", "all"][max(0, state.selectedSegment)]
    request = Task { [weak self, fetch, cursors] in
      do {
        let result = try await fetch(currentState, query.isEmpty ? nil : query, more ? cursors : nil)
        guard !Task.isCancelled, let self else { return }
        var seen = Set(entries.map(\.url))
        entries += result.entries.filter { seen.insert($0.url).inserted }
        self.cursors = result.nextCursors
        error = result.errors.map { $0.projectTitle + ": " + $0.message }.joined(separator: "\n")
        loading = false
        drawRows()
      } catch {
        guard !Task.isCancelled, let self else { return }
        self.error = error.localizedDescription
        loading = false
        drawRows()
      }
    }
  }

  private func drawRows() {
    for row in rows.arrangedSubviews {
      rows.removeArrangedSubview(row)
      row.removeFromSuperview()
    }
    for entry in entries {
      let row = SidebarAction(entry.displayKey + "  " + entry.title, "circle.dot", style) {
        guard let url = webAddress(entry.url) else { return }
        NSWorkspace.shared.open(url)
      }
      row.toolTip = entry.projectTitle
      row.heightAnchor.constraint(equalToConstant: 32).isActive = true
      rows.addArrangedSubview(row)
      row.widthAnchor.constraint(equalTo: rows.widthAnchor).isActive = true
    }
    if let error, !error.isEmpty {
      rows.addArrangedSubview(style.label(error, -2, style.amber))
      rows.addArrangedSubview(style.button("Try again") { [weak self] in self?.refresh() })
    } else if loading {
      rows.addArrangedSubview(style.label("Loading issues…", -2, style.muted))
    } else if entries.isEmpty {
      rows.addArrangedSubview(style.label("No issues found", -2, style.muted))
    }
    if !loading && !cursors.isEmpty {
      rows.addArrangedSubview(style.button("Show more") { [weak self] in self?.load(more: true) })
    }
    layoutRows()
  }

  private func layoutRows() {
    scroll.documentView?.frame.size = NSSize(width: scroll.contentSize.width,
      height: ceil(rows.fittingSize.height) + 4)
  }
}

extension Workspace {
  func showSidebarIssues() {
    guard let issues = sidebarIssueFetch, connected else { return }
    if sidebarIssuesPopover?.isShown == true {
      sidebarIssuesPopover?.close()
      return
    }
    let controller = NSViewController()
    controller.view = SidebarIssueList(s, fetch: issues)
    let popover = NSPopover()
    popover.animates = Motion.enabled
    popover.behavior = .transient
    popover.appearance = appearance
    popover.contentViewController = controller
    popover.contentSize = controller.view.bounds.size
    sidebarIssuesPopover = popover
    let button = footerButtons[1]
    if button.isHiddenOrHasHiddenAncestor {
      popover.show(relativeTo: NSRect(x: 12, y: bounds.maxY - 24, width: 24, height: 24),
        of: self, preferredEdge: .maxY)
    } else {
      popover.show(relativeTo: button.bounds, of: button, preferredEdge: .maxY)
    }
  }
}
