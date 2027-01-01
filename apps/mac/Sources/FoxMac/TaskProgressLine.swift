import AppKit
import FoxKit

final class TaskProgressLine: Surface {
  private let style: Style
  private let changed: () -> Void
  private let list: WorkspaceItemPanel
  private let scroll = NSScrollView()
  private let current: NSTextField
  private let count: NSTextField
  private let next: NSTextField
  private var item: ChatMessage?
  private(set) var expanded = false
  private lazy var disclosure = style.button("", "chevron.right") { [weak self] in self?.toggle() }

  init(_ style: Style, changed: @escaping () -> Void) {
    self.style = style
    self.changed = changed
    list = WorkspaceItemPanel(style)
    current = style.label("", -2)
    count = style.label("", -3, style.muted)
    next = style.label("", -3, style.muted)
    super.init(frame: .zero)
    scroll.documentView = list
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    scroll.autohidesScrollers = true
    disclosure.contentTintColor = style.muted
    disclosure.setChromeFocus(style.accent)
    for label in [current, count, next] { label.setAccessibilityElement(false) }
    subviews = [disclosure, current, count, next, scroll]
  }
  required init?(coder: NSCoder) { fatalError() }

  func show(_ item: ChatMessage?) {
    guard self.item != item else { return }
    if self.item?.id != item?.id { expanded = false }
    self.item = item
    if let item, let progress = item.taskProgress {
      current.stringValue = progress.current.text
      count.stringValue = NativeStrings.format("%1$@ of %2$@",
        progress.position.formatted(.number.locale(NativeStrings.locale)),
        progress.total.formatted(.number.locale(NativeStrings.locale)))
      next.stringValue = progress.next.map { NativeStrings.text("Next") + " · " + $0.text } ?? ""
      list.renderPlan(item)
    }
    updateDisclosure()
    needsLayout = true
  }

  func toggle() {
    guard item != nil else { return }
    expanded.toggle()
    updateDisclosure()
    changed()
  }

  func updateTime() {
    if expanded { list.updateTaskTimes() }
  }

  private func updateDisclosure() {
    disclosure.image = style.symbol(expanded ? "chevron.down" : "chevron.right", size: 11)
    let label = [current.stringValue, count.stringValue, next.stringValue].filter { !$0.isEmpty }.joined(separator: ", ")
    disclosure.setAccessibilityLabel(label)
    disclosure.setAccessibilityExpanded(expanded)
    disclosure.toolTip = label
  }

  func height(for width: CGFloat) -> CGFloat {
    guard item != nil else { return 0 }
    return 26 + (expanded ? min(160, list.taskHeight(for: width)) : 0)
  }

  override func hitTest(_ point: NSPoint) -> NSView? {
    guard let hit = super.hitTest(point) else { return nil }
    return convert(point, from: superview).y < 26 ? disclosure : hit
  }

  override func layout() {
    super.layout()
    let width = bounds.width
    let countWidth = min(width / 2, SourceList.wholeWidth(count))
    let freeWidth = max(0, width - countWidth - 34)
    let currentWidth = min(SourceList.wholeWidth(current),
      next.stringValue.isEmpty ? freeWidth : freeWidth * 0.60)
    put(disclosure, 0, 1, 20, 24)
    put(current, 21, 4, currentWidth, 18)
    put(count, 27 + currentWidth, 5, countWidth, 17)
    let nextX = 35 + currentWidth + countWidth
    put(next, nextX, 5, max(0, width - nextX), 17)
    scroll.isHidden = !expanded
    if expanded {
      put(scroll, 0, 26, width, max(0, bounds.height - 26))
      let contentWidth = scroll.contentView.bounds.width
      list.frame = NSRect(x: 0, y: 0, width: contentWidth, height: list.taskHeight(for: contentWidth))
    }
  }
}
