import AppKit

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

  static func forText(wrap: Bool = true) -> OverlayScroll {
    let scroll = OverlayScroll()
    let text = NSTextView()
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
