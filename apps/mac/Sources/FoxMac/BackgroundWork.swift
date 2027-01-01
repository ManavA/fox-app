import AppKit
import FoxKit

/// Work that goes on although no tab shows it.
struct BackgroundWork: Equatable {
  enum Kind: Equatable { case chat(String), terminal(TerminalRef) }
  let kind: Kind
  let name: String
  let computer: String?
  var since: Date?

  @MainActor static func find(chats: [Chat], terminals: [TerminalInfo], shown: Set<Pane>) -> [BackgroundWork] {
    let children = Set(chats.map(\.id))
    let agents = chats.filter {
      ($0.status == .working || $0.activeRunID != nil) && !shown.contains(.chat($0.id)) && $0.parentID.map(children.contains) != true
    }.map {
      BackgroundWork(kind: .chat($0.id), name: $0.title, computer: ComputerID.computer($0.id), since: $0.latestUserAuthoredMessageAt)
    }
    let programs = terminals.filter {
      $0.hasRunningSubprocess == true && ["running", "starting"].contains($0.status)
        && !shown.contains($0.isChatProgram ? .chat($0.threadId) : .terminal($0.ref.chatID, $0.ref.terminalID))
    }.map { BackgroundWork(kind: .terminal($0.ref), name: $0.label, computer: ComputerID.computer($0.threadId)) }
    return agents + programs
  }
}

/// The list behind the line at the bottom of the side list.
final class BackgroundWorkList: Surface {
  static let width: CGFloat = 320
  static let row: CGFloat = 34
  let groups: [(name: String, rows: [BackgroundWorkRow])]
  let stopAll: SoftButton
  private let scroll = OverlayScroll(), content = Surface()

  init(_ work: [BackgroundWork], _ s: Style, name: (String?) -> String, open: @escaping (BackgroundWork) -> Void,
    stop: @escaping ([BackgroundWork]) -> Void
  ) {
    var order = [String?]()
    for item in work where !order.contains(item.computer) { order.append(item.computer) }
    groups = order.map { computer in
      (name(computer), work.filter { $0.computer == computer }.map { item in
        BackgroundWorkRow(item, s, open: { open(item) }, stop: { stop([item]) })
      })
    }
    stopAll = SoftButton(NativeStrings.text("Stop all"), .second, style: s, height: 26) { stop(work) }
    super.init(frame: .zero)
    paint(s.panel)
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    scroll.documentView = content
    var y: CGFloat = 0
    for group in groups {
      let title = s.label(group.name, -3, s.muted)
      content.put(title, 12, y + 6, Self.width - 24, 16)
      y += 26
      for row in group.rows {
        content.put(row, 6, y, Self.width - 12, Self.row)
        y += Self.row
      }
    }
    content.setFrameSize(NSSize(width: Self.width, height: y))
    let shown = min(y, 340)
    setFrameSize(NSSize(width: Self.width, height: shown + 50))
    put(scroll, 0, 4, Self.width, shown)
    let button = stopAll.intrinsicContentSize.width
    put(stopAll, Self.width - button - 12, shown + 14, button, 26)
  }
  required init?(coder: NSCoder) { fatalError() }
}

final class BackgroundWorkRow: Surface {
  let name, since: NSTextField
  let open = ActionButton()
  let stop: ActionButton
  private let style: Style

  init(_ work: BackgroundWork, _ s: Style, open run: @escaping () -> Void, stop end: @escaping () -> Void) {
    style = s
    name = s.label(work.name, -2, s.text)
    since = s.label(work.since.map {
      NativeStrings.text("Since {time}").replacing("{time}", with: $0.formatted(date: .omitted, time: .shortened))
    } ?? "", -3, s.muted)
    stop = s.button("Stop", "stop.fill", end)
    super.init(frame: .zero)
    open.title = ""
    open.isBordered = false
    open.target = open
    open.action = #selector(ActionButton.invoke)
    open.run = run
    open.setAccessibilityLabel([work.name, since.stringValue].filter { !$0.isEmpty }.joined(separator: ", "))
    name.lineBreakMode = .byTruncatingTail
    for label in [name, since] { label.setAccessibilityElement(false) }
    stop.isBordered = false
    stop.contentTintColor = s.muted
    stop.toolTip = NativeStrings.text("Stop")
    stop.setAccessibilityLabel(NativeStrings.text("Stop") + " " + work.name)
    stop.setInteraction(hover: s.hover, pressed: s.pressed)
    stop.alphaValue = 0
    stop.responderChanged = { [weak self] focused in self?.stop.alphaValue = focused ? 1 : 0 }
    subviews = [name, since, open, stop]
  }
  required init?(coder: NSCoder) { fatalError() }

  override func layout() {
    super.layout()
    let time = since.stringValue.isEmpty ? 0 : ceil(since.intrinsicContentSize.width) + 5
    let right = bounds.width - 32
    put(name, 6, 8, max(0, right - time - 14), 18)
    put(since, right - time, 9, time, 16)
    put(open, 0, 0, right, bounds.height)
    put(stop, right + 4, 5, 24, 24)
  }
  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    for area in trackingAreas where area.owner === self { removeTrackingArea(area) }
    addTrackingArea(NSTrackingArea(rect: .zero, options: [.activeInActiveApp, .inVisibleRect, .mouseEnteredAndExited], owner: self))
  }
  override func mouseEntered(with event: NSEvent) { hover(true) }
  override func mouseExited(with event: NSEvent) { hover(false) }
  func hover(_ on: Bool) {
    stop.alphaValue = on ? 1 : 0
    paint(on ? style.hover : .clear, style.corner(6))
  }
}

extension Workspace {
  var backgroundWork: [BackgroundWork] {
    let apps = owner.map { [$0.root] + $0.root.children } ?? []
    let shown = ([self] + apps.map(\.workspace)).flatMap { $0.tabs.layouts.values.flatMap(\.leaves) }
    return BackgroundWork.find(chats: shell.chats, terminals: terminals, shown: Set(shown)).filter { item in
      if case .terminal(let ref) = item.kind, tabs.presentedTerminal(.terminal(ref.chatID, ref.terminalID)) { return false }
      return facts(for: item.computer.map(ComputerID.any)).connected
    }
  }

  /// Nothing at all without such work. Returns the height the line takes.
  func placeBackgroundLine(bottom: CGFloat, width: CGFloat) -> CGFloat {
    let count = backgroundWork.count
    backgroundLine.isHidden = count == 0
    guard count > 0 else { return 0 }
    backgroundLine.label.stringValue = NativeStrings.counted(count, one: "1 running in the background", many: "{count} running in the background")
    backgroundLine.setAccessibilityLabel(backgroundLine.label.stringValue)
    backgroundLine.apply(s)
    backgroundLine.label.font = s.font(-2)
    backgroundLine.label.textColor = s.sidebarMuted
    backgroundLine.toolTip = backgroundLine.label.stringValue
    if ceil(backgroundLine.label.intrinsicContentSize.width) > width - 2 * Measures.sidebarInset - SidebarAction.projectLabelX - 8 {
      backgroundLine.label.stringValue = NativeStrings.text("{count} in background").replacing("{count}", with: String(count))
    }
    if backgroundLine.superview !== rail { rail.addSubview(backgroundLine) }
    rail.put(backgroundLine, Measures.sidebarInset, bottom - 28, width - 2 * Measures.sidebarInset, 28)
    return 32
  }

  func backgroundList() -> BackgroundWorkList {
    BackgroundWorkList(backgroundWork, s, name: { [weak self] computer in
      self?.facts(for: computer.map(ComputerID.any)).name ?? NativeStrings.text("This computer")
    }, open: { [weak self] item in
      self?.backgroundPopover?.close()
      switch item.kind {
      case .chat(let id): self?.open(id)
      case .terminal(let ref): self?.openBackgroundTerminal(ref)
      }
    }, stop: { [weak self] items in self?.stopBackground(items) })
  }

  func showBackgroundWork() {
    let popover = NSPopover()
    popover.behavior = .transient
    popover.appearance = appearance
    popover.contentViewController = NSViewController()
    popover.contentViewController?.view = backgroundList()
    popover.contentSize = popover.contentViewController?.view.frame.size ?? .zero
    backgroundPopover = popover
    popover.show(relativeTo: backgroundLine.bounds, of: backgroundLine, preferredEdge: .maxX)
  }

  func openBackgroundTerminal(_ ref: TerminalRef) {
    let pane = Pane.terminal(ref.chatID, ref.terminalID), previous = tabs.active
    closePage(focusing: false)
    zoomed = nil
    tabs.insert(.pane(pane))
    rememberPreviousTab(previous)
    displayTab()
    focus(pane)
    changed?()
  }

  func stopBackground(_ items: [BackgroundWork]) {
    backgroundPopover?.close()
    for item in items {
      switch item.kind {
      case .chat(let id): dispatch(.stop(id), for: id)
      case .terminal(let ref): dispatch(.closeTerminal(ref), for: ref.chatID)
      }
    }
  }
}
