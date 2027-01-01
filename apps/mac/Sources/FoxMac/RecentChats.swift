import AppKit
import FoxKit

/// The last chats, shown while the keys are held. Letting go opens the chosen one.
final class RecentChats: Surface {
  struct Row {
    let id, title, project: String
    var mark: NSImage?
    let state: TabAttention?
  }

  let rows: [Row]
  private(set) var index: Int
  private let style: Style
  private var lines = [Surface]()

  init(_ rows: [Row], index: Int, style: Style) {
    self.rows = rows
    self.index = index
    self.style = style
    super.init(frame: NSRect(x: 0, y: 0, width: 420, height: CGFloat(rows.count) * 34 + 12))
    paint(style.panel, style.corner(12))
    layer?.zPosition = 12
    layer?.shadowColor = NSColor.black.cgColor
    layer?.shadowOpacity = style.dark ? 0.5 : 0.22
    layer?.shadowRadius = 18
    layer?.shadowOffset = CGSize(width: 0, height: 6)
    setAccessibilityRole(.list)
    setAccessibilityLabel(NativeStrings.text("Recent chats"))
    for (place, row) in rows.enumerated() {
      let line = Surface()
      let project = style.label(row.project, -3, style.muted)
      let width = min(130, ceil(project.cell?.cellSize.width ?? 0) + 8)
      let title = style.label(row.title, -1, style.text)
      title.lineBreakMode = .byTruncatingTail
      put(line, 6, 6 + CGFloat(place) * 34, 408, 34)
      if let state = row.state,
        let image = NSImage(systemSymbolName: state.symbol, accessibilityDescription: state.label)?
          .withSymbolConfiguration(.init(pointSize: 12, weight: .medium))
      {
        let mark = NSImageView(image: image)
        mark.contentTintColor = state.tint(style)
        line.put(mark, 10, 9, 16, 16)
      }
      let left: CGFloat = 56
      if let image = row.mark {
        let mark = NSImageView(image: image)
        mark.setAccessibilityElement(false)
        line.put(mark, 32, 9, 16, 16)
      }
      line.put(title, left, 8, 408 - left - width - 22, 18)
      line.put(project, 408 - width - 12, 9, width, 16)
      line.setAccessibilityElement(true)
      line.setAccessibilityRole(.staticText)
      line.setAccessibilityLabel([row.title, row.project, row.state?.label].compactMap { $0 }.joined(separator: ", "))
      lines.append(line)
    }
    mark()
  }

  required init?(coder: NSCoder) { fatalError() }

  func step(_ direction: Int) {
    index = (index + direction + rows.count) % rows.count
    mark()
    NSAccessibility.post(element: lines[index], notification: .focusedUIElementChanged)
  }

  private func mark() {
    for (place, line) in lines.enumerated() {
      line.paint(place == index ? style.sidebarSelected : .clear, style.corner(7))
    }
  }
}

@MainActor final class RecentChatsRun {
  let view: RecentChats
  let held: NSEvent.ModifierFlags
  var monitor: Any?
  var timer: Timer?

  init(_ view: RecentChats, held: NSEvent.ModifierFlags) {
    self.view = view
    self.held = held
  }

  func stop() {
    timer?.invalidate()
    if let monitor { NSEvent.removeMonitor(monitor) }
    monitor = nil
    if view.superview != nil { Motion.leave(view) }
  }
}

extension Workspace {
  static let recentKeys: NSEvent.ModifierFlags = [.command, .control, .option]

  /// The chat in view first, then the chats by their last visit. Unsent drafts count too.
  func recentChatRows() -> [RecentChats.Row] {
    let visits = owner?.root.recentPaletteChats ?? [:]
    let here = selected.flatMap { $0.isConversation ? $0.chatID : nil }
    let sent = Set(shell.chats.map(\.id))
    let waiting = drafts.filter { !sent.contains($0.key) && $0.value.newChat != nil && !$0.value.text.isEmpty }.map(\.key)
    let ids = shell.chats.map { ($0.id, visits[$0.id] ?? .distantPast, $0.updatedAt) }
      + waiting.map { ($0, visits[$0] ?? .distantPast, Date.distantPast) }
    return ids.sorted {
      ($0.0 == here ? 1 : 0, $0.1, $0.2) > ($1.0 == here ? 1 : 0, $1.1, $1.2)
    }.prefix(8).map { id, _, _ in
      let project = shell.chats.first { $0.id == id }?.projectID ?? drafts[id]?.newChat?.projectID
      let known = shell.projects.first { $0.id == project }
      return .init(id: id, title: paneTitle(.chat(id)), project: known?.name ?? "",
        mark: known.flatMap { isScratch($0) ? nil : ProjectMark.image($0, style: s) },
        state: attention(for: .chat(id)))
    }
  }

  func stepRecentChats(_ direction: Int, held: NSEvent.ModifierFlags) {
    if let recentRun { recentRun.view.step(direction); return }
    let rows = recentChatRows()
    let inView = rows.first?.id == selected?.chatID && selected?.isConversation == true
    guard rows.count > (inView ? 1 : 0) else { return }
    let index = inView ? (direction > 0 ? 1 : rows.count - 1) : (direction > 0 ? 0 : rows.count - 1)
    guard !held.isEmpty else { open(rows[index].id); return }
    let run = RecentChatsRun(RecentChats(rows, index: index, style: s), held: held)
    recentRun = run
    run.timer = Timer.scheduledTimer(withTimeInterval: 0.2, repeats: false) { [weak self, weak run] _ in
      MainActor.assumeIsolated { if let self, let run { self.showRecentChats(run) } }
    }
    run.monitor = NSEvent.addLocalMonitorForEvents(matching: [.flagsChanged, .keyDown, .leftMouseDown]) { [weak self] value in
      nonisolated(unsafe) let event = value
      return MainActor.assumeIsolated { self?.routeRecentChats(event) == true } ? nil : event
    }
  }

  private func showRecentChats(_ run: RecentChatsRun) {
    guard recentRun === run else { return }
    let size = run.view.frame.size
    put(run.view, floor((bounds.width - size.width) / 2), max(60, floor((bounds.height - size.height) * 0.4)), size.width, size.height)
    Motion.pop(run.view)
  }

  /// True when the key belongs to the list.
  func routeRecentChats(_ event: NSEvent) -> Bool {
    guard let run = recentRun else { return false }
    switch event.type {
    case .flagsChanged:
      if !event.modifierFlags.isSuperset(of: run.held) { finishRecentChats(opening: true) }
      return false
    case .keyDown:
      switch event.keyCode {
      case 53: finishRecentChats(opening: false); return true
      case 36, 76: finishRecentChats(opening: true); return true
      case 125: run.view.step(1); return true
      case 126: run.view.step(-1); return true
      default: return false
      }
    default:
      finishRecentChats(opening: false)
      return false
    }
  }

  func finishRecentChats(opening: Bool) {
    guard let run = recentRun else { return }
    recentRun = nil
    run.stop()
    if opening { open(run.view.rows[run.view.index].id) }
  }
}
