import AppKit
import SwiftUI

class OverlayScroll: NSScrollView {
  override init(frame: NSRect) {
    super.init(frame: frame)
    configureOverlay()
  }

  required init?(coder: NSCoder) {
    super.init(coder: coder)
    configureOverlay()
  }

  override var scrollerStyle: NSScroller.Style {
    get { super.scrollerStyle }
    set { super.scrollerStyle = .overlay }
  }

  private func configureOverlay() {
    scrollerStyle = .overlay
    autohidesScrollers = true
    NotificationCenter.default.addObserver(
      self, selector: #selector(restoreOverlay),
      name: NSScroller.preferredScrollerStyleDidChangeNotification,
      object: nil)
  }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    restoreOverlay()
  }

  @objc private func restoreOverlay() { scrollerStyle = .overlay }

  func fitScrollers(horizontal: Bool, vertical: Bool) {
    guard let documentView else { return }
    hasHorizontalScroller = horizontal && documentView.frame.width > contentSize.width + 0.5
    hasVerticalScroller = vertical && documentView.frame.height > contentSize.height + 0.5
  }

  func setWordWrap(_ wrap: Bool) {
    guard let text = documentView as? NSTextView, let container = text.textContainer else { return }
    text.isHorizontallyResizable = !wrap
    text.autoresizingMask = wrap ? [.width] : []
    container.widthTracksTextView = wrap
    container.containerSize.width = wrap ? max(1, contentSize.width - text.textContainerInset.width * 2)
      : .greatestFiniteMagnitude
    if let manager = text.layoutManager {
      manager.ensureLayout(for: container)
      let used = manager.usedRect(for: container)
      text.setFrameSize(NSSize(
        width: wrap ? contentSize.width : max(contentSize.width, used.maxX + text.textContainerInset.width * 2),
        height: max(contentSize.height, used.maxY + text.textContainerInset.height * 2)))
    }
    hasHorizontalScroller = !wrap
  }

  static func forText(_ text: NSTextView = MaskingText(usingTextLayoutManager: false), wrap: Bool = true) -> OverlayScroll {
    let scroll = OverlayScroll()
    text.isVerticallyResizable = true
    text.autoresizingMask = wrap ? [.width] : []
    text.isHorizontallyResizable = !wrap
    text.maxSize = NSSize(
      width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
    text.textContainer?.widthTracksTextView = wrap
    if !wrap { text.textContainer?.containerSize.width = .greatestFiniteMagnitude }
    scroll.hasHorizontalScroller = !wrap
    scroll.hasVerticalScroller = true
    scroll.documentView = text
    return scroll
  }
}

final class SidewaysScroll: OverlayScroll {
  override init(frame: NSRect) {
    super.init(frame: frame)
    drawsBackground = false
    hasHorizontalScroller = true
    verticalScrollElasticity = .none
  }

  required init?(coder: NSCoder) { fatalError() }

  override func scrollWheel(with event: NSEvent) {
    if abs(event.scrollingDeltaY) > abs(event.scrollingDeltaX) { nextResponder?.scrollWheel(with: event) }
    else { super.scrollWheel(with: event) }
  }
}

struct OverlayScrollers: NSViewRepresentable {
  func makeNSView(context: Context) -> NSView { Probe() }
  func updateNSView(_ view: NSView, context: Context) {}

  private final class Probe: NSView {
    override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      NotificationCenter.default.removeObserver(self)
      guard window != nil else { return }
      NotificationCenter.default.addObserver(self, selector: #selector(applyOverlay),
        name: NSScroller.preferredScrollerStyleDidChangeNotification, object: nil)
      applyOverlay()
    }

    @objc private func applyOverlay() {
      enclosingScrollView?.scrollerStyle = .overlay
      enclosingScrollView?.autohidesScrollers = true
    }
  }
}
