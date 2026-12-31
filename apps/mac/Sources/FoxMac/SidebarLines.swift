import AppKit
import FoxKit

/// Lets the last row of the list run out softly instead of cutting it.
final class SidebarFade: NSView {
  static let height: CGFloat = 26
  var ground = NSColor.clear { didSet { needsDisplay = true } }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
  override func draw(_ dirtyRect: NSRect) {
    NSGradient(starting: ground, ending: ground.withAlphaComponent(0))?.draw(in: bounds, angle: isFlipped ? -90 : 90)
  }
}

/// Says what happened to a chat, with Undo as a button. It moves to the window when the side list is closed.
final class SidebarUndoLine: Surface {
  static let height: CGFloat = 30
  static let lines = 3
  let label: NSTextField
  private(set) var undo: SoftButton
  private let action: () -> Void

  init(_ s: Style, _ action: @escaping () -> Void) {
    self.action = action
    label = s.label("", -2, s.sidebarText)
    undo = SoftButton("", style: s, height: 24, action: action)
    super.init(frame: .zero)
    setAccessibilityRole(.group)
  }
  required init?(coder: NSCoder) { fatalError() }

  var width: CGFloat { ceil(label.intrinsicContentSize.width) + undo.intrinsicContentSize.width + 26 }

  func show(_ text: String, _ s: Style, floating: Bool) {
    if undo.superview == nil || undo.contentTintColor != s.accent || undo.title != NativeStrings.text("Undo") {
      undo = SoftButton(NativeStrings.text("Undo"), .plain, style: s, height: 24, action: action)
      subviews = [label, undo]
    }
    label.stringValue = text
    label.font = s.font(-2)
    label.textColor = floating ? s.text : s.sidebarText
    label.toolTip = text
    label.maximumNumberOfLines = floating ? 1 : Self.lines
    label.cell?.wraps = !floating
    label.cell?.truncatesLastVisibleLine = true
    setAccessibilityLabel(text)
    paint(floating ? s.panel : s.softFill, floating ? s.corner(Self.height / 2) : s.corner(8))
    layer?.masksToBounds = !floating
    layer?.zPosition = floating ? 3 : 0
    layer?.shadowColor = NSColor.black.cgColor
    layer?.shadowOpacity = floating ? s.dark ? 0.45 : 0.18 : 0
    layer?.shadowRadius = 10
    layer?.shadowOffset = CGSize(width: 0, height: 3)
    needsLayout = true
  }

  private func textHeight(_ width: CGFloat) -> CGFloat {
    ceil(label.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: width, height: 400)).height ?? 0)
  }

  /// Shows the text in the side list and answers how high it is. A text over three lines gives way to the short one.
  func fit(_ text: String, short: String?, _ s: Style, width: CGFloat) -> CGFloat {
    show(text, s, floating: false)
    let wide = max(0, width - undo.intrinsicContentSize.width - 20)
    if let short {
      label.maximumNumberOfLines = 0
      let lines = (textHeight(wide) / ceil(NSLayoutManager().defaultLineHeight(for: label.font ?? .systemFont(ofSize: 11)))).rounded(.down)
      if Int(lines) > Self.lines { show(short, s, floating: false) }
      label.maximumNumberOfLines = Self.lines
      return max(Self.height, textHeight(wide) + 14)
    }
    label.maximumNumberOfLines = 1
    return Self.height
  }

  override func layout() {
    super.layout()
    let button = undo.intrinsicContentSize.width, wide = max(0, bounds.width - button - 20)
    let high = min(bounds.height, textHeight(wide))
    put(label, 12, floor((bounds.height - high) / 2), wide, high)
    put(undo, bounds.width - button - 4, floor((bounds.height - 24) / 2), button, 24)
  }
}

/// Says once that Fox ended by itself. The report opens only on a click.
final class CrashLine: Surface {
  static let height: CGFloat = 80
  let label: NSTextField
  private(set) var details: SoftButton
  private(set) var close: SoftButton
  private let actions: (details: () -> Void, close: () -> Void)

  init(_ s: Style, details: @escaping () -> Void, close: @escaping () -> Void) {
    actions = (details, close)
    label = s.label("", -2, s.sidebarText)
    self.details = SoftButton("", style: s, height: 24, action: details)
    self.close = SoftButton("", style: s, height: 24, action: close)
    super.init(frame: .zero)
    setAccessibilityRole(.group)
    apply(s)
  }
  required init?(coder: NSCoder) { fatalError() }

  func apply(_ s: Style) {
    paint(s.softFill, s.corner(10))
    label.font = s.font(-2)
    label.textColor = s.sidebarText
    label.maximumNumberOfLines = 2
    label.lineBreakMode = .byWordWrapping
    label.cell?.truncatesLastVisibleLine = true
    details = SoftButton(NativeStrings.text("Show report"), .second, style: s, height: 24, action: actions.details)
    close = SoftButton(NativeStrings.text("Close"), .plain, style: s, height: 24, action: actions.close)
    subviews = [label, details, close]
    needsLayout = true
  }

  func show(_ text: String) {
    label.stringValue = text
    label.toolTip = text
    setAccessibilityLabel(text)
  }

  override func layout() {
    super.layout()
    put(label, 10, 8, bounds.width - 20, 36)
    put(details, 8, 48, details.intrinsicContentSize.width, 24)
    put(close, details.frame.maxX + 4, 48, close.intrinsicContentSize.width, 24)
  }
}

extension Workspace {
  /// The one place in the active pane for "Undo", above the message box.
  func undoSpot(width: CGFloat, height: CGFloat) -> NSRect {
    let pane = selected.flatMap { panes[$0] }.flatMap { $0.isHidden ? nil : $0 }
    let room = pane?.frame ?? canvas.bounds
    var floor = room.maxY - 16
    if let chat = pane?.content as? Conversation, !chat.isHidden {
      floor = canvas.convert(NSPoint(x: 0, y: chat.noticeFloor(height)), from: chat).y
    }
    return NSRect(x: (room.midX - width / 2).rounded(.down), y: (floor - height).rounded(.down), width: width, height: height)
  }

  /// With the side list closed the line stands in the active pane.
  func placeFloatingUndo() {
    guard sidebarUndoLine.superview === canvas else { return }
    let room = selected.flatMap { panes[$0] }.flatMap { $0.isHidden ? nil : $0.frame } ?? canvas.bounds
    let spot = undoSpot(width: min(room.width - 24, sidebarUndoLine.width), height: SidebarUndoLine.height)
    canvas.put(sidebarUndoLine, spot.minX, spot.minY, spot.width, spot.height)
    canvas.addSubview(sidebarUndoLine, positioned: .above, relativeTo: nil)
  }
}
