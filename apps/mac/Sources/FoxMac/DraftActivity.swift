import AppKit
import FoxKit

struct AwayChat {
  enum Status: String {
    case answer = "Needs an answer"
    case ready = "Ready to merge"
    case failed = "Failed"
    case done = "Done"
  }
  let id, title: String
  let at: Date
  let status: Status
  let proof: String?

  init?(_ chat: Chat, ready: Bool? = nil, proof: String? = nil, visited: Date? = nil) {
    guard chat.parentID == nil else { return nil }
    if chat.requestID != nil {
      status = .answer
      at = chat.requestAt ?? chat.updatedAt
    } else {
      guard chat.unread, let result = chat.resultAt, chat.status == .done || chat.failed == true else { return nil }
      status = chat.failed == true ? .failed : (ready ?? chat.readyToMerge ?? false) ? .ready : .done
      at = result
    }
    if max(visited ?? .distantPast, chat.visitedAt ?? .distantPast) >= at { return nil }
    id = chat.id
    title = chat.title
    self.proof = proof
  }
}

final class AwayChatRows: Surface {
  private let style: Style
  private let caption: NSTextField
  private let scroll = OverlayScroll()
  private let list = Surface()
  private var rows = [(SidebarAction, NSTextField)]()
  private var snapshot = [String]()
  var height: CGFloat { rows.isEmpty ? 0 : CGFloat(rows.count * 25 + 25) }

  init(_ style: Style) {
    self.style = style
    caption = style.label(NativeStrings.text("While you were away"), -2, style.muted, .medium)
    super.init(frame: .zero)
    scroll.documentView = list
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    scroll.autohidesScrollers = true
    subviews = [caption, scroll]
  }

  required init?(coder: NSCoder) { fatalError() }

  func show(_ entries: [AwayChat], open: @escaping (String) -> Void) {
    let keys = entries.map { [$0.id, $0.title, $0.status.rawValue, $0.proof ?? ""].joined(separator: "\u{0}") }
    guard keys != snapshot else { return }
    snapshot = keys
    for (button, detail) in rows { button.removeFromSuperview(); detail.removeFromSuperview() }
    rows = entries.map { entry in
      let button = SidebarAction(entry.title, nil, style) { open(entry.id) }
      button.setAccessibilityLabel("\(entry.title), \(entry.status.rawValue)")
      let text = [entry.status.rawValue, entry.proof].compactMap { $0 }.joined(separator: "  ·  ")
      let detail = style.label(text, -2, style.muted)
      detail.alignment = .right
      detail.toolTip = text
      return (button, detail)
    }
    needsLayout = true
  }

  override func layout() {
    super.layout()
    put(caption, 8, 2, bounds.width - 16, 19)
    put(scroll, 0, 22, bounds.width, max(0, bounds.height - 22))
    list.frame.size = NSSize(width: bounds.width, height: CGFloat(rows.count * 25))
    for (index, row) in rows.enumerated() {
      let y = CGFloat(index * 25)
      let detailWidth = min(bounds.width * 0.5, ceil(row.1.intrinsicContentSize.width) + 8)
      list.put(row.0, 0, y, bounds.width, 24)
      row.0.trailingInset = detailWidth + 8
      list.put(row.1, bounds.width - detailWidth - 8, y + 4, detailWidth, 19)
    }
  }
}

struct TriageDraft: Codable, Equatable {
  static let command = "fox-app triage"
  let machine: String
  let version: String?

  func label(connected: Bool) -> String {
    guard let version, !version.isEmpty else { return machine }
    return connected ? "\(machine)  v\(version)" : "\(machine)  Last known host version \(version)"
  }
}

extension Workspace {
  func becameActiveForComposer(at now: Date = .now) {
    if let previous = awayLastActive, now.timeIntervalSince(previous) >= 30 * 60 {
      awayWindow = DateInterval(start: previous, end: now)
    }
    awayLastActive = now
    focused?.refreshAwayChats()
    changed?()
  }

  func openAwayChat(_ id: String) {
    awayVisits[id] = .now
    open(id)
    if connected && unreadSubmitted.insert(id).inserted {
      Task {
        do { try await server.send(.markRead(id, true)) }
        catch {
          unreadSubmitted.remove(id)
          report(error.localizedDescription)
        }
      }
    }
  }

  func startTriageDraft() {
    guard let remote = server as? RemoteServer else { return }
    newChat()
    focused?.prepareTriage { try await (remote.prepareTriage(), remote.ensureScratchProject()) }
  }
}

extension Conversation {
  func prepareTriage(_ prepare: @escaping () async throws -> (String, String)) {
    guard let workspace, draft.newChat != nil else { return }
    draft.newChat?.triage = TriageDraft(machine: workspace.here.name ?? "This computer",
      version: workspace.here.serverInfo?.version)
    showDraftFailure(.notice("Starting triage…"))
    Task {
      do {
        let (prompt, project) = try await prepare()
        guard let visible = draft.visible, draft.newChat?.triage != nil else { return }
        draft.newChat?.projectID = project
        draft.newChat?.scratch = true
        draft.newChat?.pick(nil)
        if draft.text.isEmpty {
          visible.editor.setPrompt(prompt, style: s)
          visible.editor.didChangeText()
        }
        visible.showDraftFailure(nil)
      } catch {
        draft.visible?.showDraftFailure(.failed(error.localizedDescription)) { [weak draft = self.draft] in
          draft?.visible?.prepareTriage(prepare)
        }
      }
    }
  }

  func copyTriageCommand(write: (String) -> Bool = { value in
    NSPasteboard.general.clearContents()
    return NSPasteboard.general.setString(value, forType: .string)
  }) {
    if write(TriageDraft.command) {
      triageCommand.title = "Copied"
      triageCommand.needsDisplay = true
    }
  }

  func refreshAwayChats() {
    guard isHero, let workspace, let window = workspace.awayWindow else {
      awayRows.show([]) { _ in }
      return
    }
    let chats = workspace.shell.chats
    let entries = Array(chats.compactMap { chat -> AwayChat? in
      let result = chat.resultID.flatMap { workspace.awayProofs[$0] }
      guard let entry = AwayChat(chat, proof: result, visited: workspace.awayVisits[chat.id]),
        entry.at > window.start, entry.at <= window.end else { return nil }
      return entry
    }.sorted { $0.at == $1.at ? $0.id < $1.id : $0.at > $1.at }.prefix(5))
    awayRows.show(entries) { [weak workspace] in workspace?.openAwayChat($0) }
    if let remote = server as? RemoteServer {
      for entry in entries {
        guard let run = chats.first(where: { $0.id == entry.id })?.resultID,
          workspace.requestedAwayProofs.insert(run).inserted else { continue }
        Task { [weak workspace] in
          if let proof = try? await remote.composerRunProof(entry.id, run: run) {
            workspace?.awayProofs[run] = proof
            workspace?.focused?.refreshAwayChats()
          }
        }
      }
    }
  }
}
