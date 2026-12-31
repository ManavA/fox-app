import AppKit
import FoxKit

final class WorkerApprovals: Surface {
  private struct Request {
    let worker: String
    let row: ChatMessage
  }
  private let style: Style
  private let server: any FoxServer
  private let scroller = OverlayScroll()
  private let document = Surface()
  private var workers = [String: String]()
  private var requests = [String: [String: ChatMessage]]()
  private var tasks = [String: Task<Void, Never>]()
  private var answering = Set<String>()
  var openWorker: ((String) -> Void)?
  var errors: ((String) -> Void)?
  var edited: (() -> Void)?
  var height: CGFloat { min(160, CGFloat(count) * 73) }
  var count: Int { requests.values.reduce(0) { $0 + $1.count } }
  var enabled = true { didSet { if enabled != oldValue { needsLayout = true } } }

  init(_ style: Style, server: any FoxServer) {
    self.style = style
    self.server = server
    super.init(frame: .zero)
    scroller.drawsBackground = false
    scroller.hasVerticalScroller = true
    scroller.documentView = document
    setAccessibilityRole(.group)
    setAccessibilityLabel("Worker approvals")
    isHidden = true
  }

  required init?(coder: NSCoder) { fatalError() }
  deinit { tasks.values.forEach { $0.cancel() } }

  func observe(_ children: [Chat], live: Bool) {
    let previous = workers
    workers = Dictionary(uniqueKeysWithValues: children.map { ($0.id, $0.title) })
    for id in Array(tasks.keys) where workers[id] == nil || !live {
      tasks.removeValue(forKey: id)?.cancel()
    }
    for id in Array(requests.keys) where workers[id] == nil { requests[id] = nil }
    if live {
      for id in workers.keys where tasks[id] == nil {
        tasks[id] = Task { [weak self, server] in
          do {
            for try await change in server.chat(id) {
              guard !Task.isCancelled else { return }
              self?.accept(change, worker: id)
            }
          } catch {
            if !Task.isCancelled { self?.errors?(error.localizedDescription) }
          }
        }
      }
    }
    if previous != workers { refresh() }
  }

  func accept(_ change: ChatUpdate, worker: String) {
    guard workers[worker] != nil else { return }
    let before = requests[worker] ?? [:]
    switch change {
    case .snapshot(let rows):
      requests[worker] = Dictionary(rows.filter(Self.isPending).map { ($0.id, $0) },
        uniquingKeysWith: { _, latest in latest })
    case .upsert(let row):
      if Self.isPending(row) { requests[worker, default: [:]][row.id] = row }
      else { requests[worker]?[row.id] = nil }
    case .remove(let id):
      requests[worker]?[id] = nil
    }
    refresh()
    if let name = workers[worker], window?.isKeyWindow == true,
      NSWorkspace.shared.isVoiceOverEnabled,
      requests[worker]?.keys.contains(where: { before[$0] == nil }) == true
    {
      NSAccessibility.post(element: self, notification: .announcementRequested,
        userInfo: [.announcement: approvalTitle(name), .priority: NSAccessibilityPriorityLevel.high.rawValue])
    }
  }

  private func approvalTitle(_ worker: String) -> String {
    NativeStrings.text("Approval needed from %@").replacingOccurrences(of: "%@", with: worker)
  }

  private static func isPending(_ row: ChatMessage) -> Bool {
    if case .approval(_, _, _, nil) = row.detail {
      return row.requestID != nil && !row.responses.isEmpty
    }
    return false
  }

  private func refresh() {
    isHidden = count == 0
    needsLayout = true
    edited?()
  }

  func openFirst() {
    if let id = requests.keys.sorted().first(where: { requests[$0]?.isEmpty == false }) {
      openWorker?(id)
    }
  }

  override func layout() {
    super.layout()
    put(scroller, 0, 0, bounds.width, bounds.height)
    document.subviews = []
    let rows = requests.keys.sorted().flatMap { id in
      (requests[id]?.values.sorted { $0.createdAt < $1.createdAt } ?? []).map {
        Request(worker: id, row: $0)
      }
    }
    let width = scroller.contentSize.width
    document.frame.size = NSSize(width: width, height: CGFloat(rows.count) * 73)
    for (index, item) in rows.enumerated() {
      guard let title = workers[item.worker], case .approval(_, _, let choices, nil) = item.row.detail else { continue }
      let card = Surface()
      card.paint(style.panel, style.corner(7), style.line)
      document.put(card, 0, CGFloat(index) * 73, width, 68)
      let heading = style.button(approvalTitle(title)) { [weak self] in
        self?.openWorker?(item.worker)
      }
      heading.alignment = .left
      card.put(heading, 9, 3, width - 18, 22)
      let summary = style.label(item.row.displayText.components(separatedBy: .newlines).joined(separator: " "),
        -2, style.muted)
      summary.toolTip = item.row.displayText
      card.put(summary, 10, 24, width - 20, 19)
      var x: CGFloat = 8
      for choice in choices {
        let button = style.button(choice.label) { [weak self] in self?.respond(item, choice) }
        let span = ceil(button.intrinsicContentSize.width) + 12
        if x + span > width { break }
        button.isEnabled = enabled && !answering.contains(item.worker + "/" + item.row.id)
        button.paint(style.raised, style.corner(5))
        card.put(button, x, 45, span, 19)
        x += span + 5
      }
    }
  }

  private func respond(_ item: Request, _ choice: ApprovalChoice) {
    let key = item.worker + "/" + item.row.id
    guard enabled, !answering.contains(key), let request = item.row.requestID,
      requests[item.worker]?[item.row.id] == item.row
    else { return }
    confirmApproval(choice, in: window) { [weak self] in
      guard let self, requests[item.worker]?[item.row.id] == item.row, answering.insert(key).inserted else { return }
      needsLayout = true
      Task {
        defer {
          answering.remove(key)
          needsLayout = true
        }
        do {
          try await server.send(.approve(item.worker, requestID: request, decision: choice.decision))
        } catch { errors?(error.localizedDescription) }
      }
    }
  }
}
