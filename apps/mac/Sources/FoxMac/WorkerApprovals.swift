import AppKit
import FoxKit

extension ChatMessage {
  var isOpenRequest: Bool {
    guard requestID != nil, !responses.isEmpty else { return false }
    switch detail {
    case .approval(_, _, _, nil), .questions: return true
    default: return false
    }
  }
}

extension ComposerRequestCard {
  /// Sends what the person chose. `sent` runs at once, then `accepted` or `failed` with the word of the server.
  func answers(
    _ server: @escaping () -> (any FoxServer, ChatID)?, sent: @escaping (ChatMessage) -> Void,
    accepted: @escaping (ChatID, ChatMessage) -> Void = { _, _ in }, failed: @escaping (ChatMessage, String) -> Void
  ) {
    func send(_ row: ChatMessage, _ command: @escaping (ChatID, String) -> FoxCommand) {
      guard message == row, enabled, let request = row.requestID, let (server, chat) = server() else { return }
      sent(row)
      Task {
        do {
          try await server.send(command(chat, request))
          accepted(chat, row)
        } catch { failed(row, error.localizedDescription) }
      }
    }
    onApproval = { [weak self] row, decision in
      guard case .approval(_, _, let choices, nil) = row.detail,
        let choice = choices.first(where: { $0.decision == decision }) else { return }
      confirmApproval(choice, in: self?.window) { send(row) { .approve($0, requestID: $1, decision: decision) } }
    }
    onAnswer = { row, answers in send(row) { .respond($0, requestID: $1, answers: answers) } }
    onDismiss = { row in send(row) { .dismissQuestion($0, requestID: $1) } }
  }
}

final class WorkerApprovals: Surface {
  struct Request {
    let worker: String
    let row: ChatMessage
    var key: String { worker + "/" + row.id }
  }
  private let server: any FoxServer
  let card: ComposerRequestCard
  private var workers = [String: String]()
  private var requests = [String: [String: ChatMessage]]()
  private var tasks = [String: Task<Void, Never>]()
  private var answered = Set<String>()
  private var chosen: String?
  private var held = false
  private var shown = ContinuousClock.now
  var openWorker: ((String) -> Void)?
  var errors: ((String) -> Void)?
  var edited: (() -> Void)?
  var height: CGFloat { height(for: bounds.width > 0 ? bounds.width : 600) }
  var count: Int { waiting.count }
  var enabled = true { didSet { card.enabled = enabled } }

  init(_ style: Style, server: any FoxServer) {
    self.server = server
    card = ComposerRequestCard(style, standalone: true)
    card.takesNumbers = false
    super.init(frame: .zero)
    addSubview(card)
    setAccessibilityRole(.group)
    setAccessibilityLabel(NativeStrings.text("Requests from workers"))
    isHidden = true
    card.changed = { [weak self] in self?.edited?() }
    card.onOpen = { [weak self] in if let current = self?.current { self?.openWorker?(current.worker) } }
    card.onNext = { [weak self] in self?.showNext() }
    card.answers({ [weak self] in
      guard let self, let current else { return nil }
      return (self.server, current.worker)
    },
      sent: { [weak self] row in self?.answer(row) },
      failed: { [weak self] row, text in self?.restore(row, text) })
  }

  required init?(coder: NSCoder) { fatalError() }
  deinit { tasks.values.forEach { $0.cancel() } }

  /// The request that waits longest comes first.
  var waiting: [Request] {
    requests.flatMap { worker, rows in rows.values.map { Request(worker: worker, row: $0) } }
      .filter { !answered.contains($0.key) }
      .sorted { ($0.row.createdAt, $0.key) < ($1.row.createdAt, $1.key) }
  }

  /// A card stays while someone can be reading it. Only in its first second can an older request take its place.
  var current: Request? {
    let all = waiting
    guard held || shown.duration(to: .now) > .seconds(1) else { return all.first }
    return all.first { $0.key == chosen } ?? all.first
  }

  private func height(for width: CGFloat) -> CGFloat {
    current == nil ? 0 : min(340, card.height(for: width))
  }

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
    guard let name = workers[worker] else { return }
    let before = requests[worker] ?? [:]
    switch change {
    case .snapshot(let rows):
      requests[worker] = Dictionary(rows.filter(\.isOpenRequest).map { ($0.id, $0) },
        uniquingKeysWith: { _, latest in latest })
    case .upsert(let row):
      requests[worker, default: [:]][row.id] = row.isOpenRequest ? row : nil
    case .remove(let id):
      requests[worker]?[id] = nil
    }
    let open = Set(requests.flatMap { worker, rows in rows.keys.map { worker + "/" + $0 } })
    answered.formIntersection(open)
    refresh()
    if window?.isKeyWindow == true, NSWorkspace.shared.isVoiceOverEnabled,
      requests[worker]?.keys.contains(where: { before[$0] == nil }) == true
    {
      NSAccessibility.post(element: self, notification: .announcementRequested, userInfo: [
        .announcement: NativeStrings.text("%@ needs an answer").replacingOccurrences(of: "%@", with: name),
        .priority: NSAccessibilityPriorityLevel.high.rawValue,
      ])
    }
  }

  private func refresh() {
    let current = current
    if current?.key != chosen {
      if chosen == nil || !waiting.contains(where: { $0.key == chosen }) { shown = .now }
      held = false
      chosen = current?.key
    }
    isHidden = current == nil
    if let current {
      card.source = [workers[current.worker], place(of: current.worker)].compactMap { $0 }.joined(separator: " · ")
      card.position = (index: (waiting.firstIndex { $0.key == current.key } ?? 0) + 1, count: count)
    }
    card.show(current?.row)
    needsLayout = true
    edited?()
  }

  private func place(of worker: String) -> String? {
    guard ComputerID.computer(worker) != nil else { return nil }
    var view = superview
    while let next = view, !(next is Conversation) { view = next.superview }
    return (view as? Conversation)?.workspace?.markStyle(for: worker)?.name
  }

  func showNext() {
    let all = waiting
    guard all.count > 1, let index = all.firstIndex(where: { $0.key == chosen }) else { return }
    chosen = all[(index + 1) % all.count].key
    held = true
    refresh()
  }

  private func answer(_ row: ChatMessage) {
    guard let current, current.row == row else { return }
    answered.insert(current.key)
    refresh()
  }

  private func restore(_ row: ChatMessage, _ text: String) {
    answered = answered.filter { !$0.hasSuffix("/" + row.id) }
    refresh()
    errors?(text)
  }

  func openFirst() {
    if let current { openWorker?(current.worker) }
  }

  override func layout() {
    super.layout()
    put(card, 0, 0, bounds.width, bounds.height)
    if !isHidden, abs(height(for: bounds.width) - bounds.height) > 0.5 { edited?() }
  }
}
