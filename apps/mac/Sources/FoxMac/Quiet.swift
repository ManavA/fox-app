import AppKit
import ObjectiveC

/// Where the pointer is now. Views that move away under it get no exit event.
@MainActor enum Pointer {
  static var place: (NSWindow) -> NSPoint = { $0.mouseLocationOutsideOfEventStream }
  /// A drag of a pane or tab is on its way: nothing else lights up.
  static var carries = false

  static func isOver(_ view: NSView) -> Bool {
    guard let window = view.window, !view.isHiddenOrHasHiddenAncestor else { return false }
    return view.bounds.intersection(view.visibleRect).contains(view.convert(place(window), from: nil))
  }
}

// Shows controls while the pointer or the keyboard is in their region. They stay in place for clicks, keys and VoiceOver.
@MainActor final class Quiet: NSResponder {
  private weak var region: NSView?
  private let controls: () -> [NSView]
  private var area: NSTrackingArea?
  private var observers = [NSKeyValueObservation]()
  private var pointer = false
  private(set) var shown = false
  private static var key: UInt8 = 0
  static var rests = true

  @discardableResult
  static func attach(_ region: NSView, _ controls: @escaping () -> [NSView]) -> Quiet {
    let quiet = Quiet(region, controls)
    objc_setAssociatedObject(region, &key, quiet, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
    return quiet
  }

  private init(_ region: NSView, _ controls: @escaping () -> [NSView]) {
    self.region = region
    self.controls = controls
    super.init()
    let area = NSTrackingArea(rect: .zero, options: [.activeInKeyWindow, .inVisibleRect, .mouseEnteredAndExited], owner: self)
    region.addTrackingArea(area)
    self.area = area
    observers = [
      region.observe(\.window) { [weak self] _, _ in MainActor.assumeIsolated { self?.watchFocus() } },
      NSWorkspace.shared.observe(\.isVoiceOverEnabled) { [weak self] _, _ in Task { @MainActor in self?.refresh() } },
    ]
    watchFocus()
    apply(reveals)
  }

  required init?(coder: NSCoder) { fatalError() }

  private func watchFocus() {
    observers.removeSubrange(min(2, observers.count)...)
    guard let window = region?.window else { return }
    observers.append(window.observe(\.firstResponder) { [weak self] _, _ in
      MainActor.assumeIsolated { self?.refresh() }
    })
  }

  private var reveals: Bool {
    if !Self.rests || NSWorkspace.shared.isVoiceOverEnabled { return true }
    if Pointer.carries { return false }
    if pointer { return true }
    guard let focus = region?.window?.firstResponder as? NSView else { return false }
    return controls().contains { focus === $0 || focus.isDescendant(of: $0) }
  }

  override func mouseEntered(with event: NSEvent) { pointer = true; refresh() }
  override func mouseExited(with event: NSEvent) { pointer = false; refresh() }

  func look() {
    pointer = region.map(Pointer.isOver) ?? false
    refresh()
  }

  func refresh() {
    let value = reveals
    if value != shown { apply(value, fading: value) }
  }

  // Layout may bring a control back or change which ones rest.
  func settle() { apply(reveals) }

  private func apply(_ value: Bool, fading: Bool = false) {
    shown = value
    for control in controls() {
      control.alphaValue = value ? 1 : 0
      if fading, !control.isHidden { Motion.fadeIn(control) }
    }
  }
}

extension NSView {
  var visibleControlCount: Int {
    guard !isHidden, alphaValue > 0.01, !visibleRect.isEmpty else { return 0 }
    let inner = subviews.reduce(0) { $0 + $1.visibleControlCount }
    if self is NSScroller || self is NSImageView || self is NSTextField && (self as? NSTextField)?.isEditable != true { return 0 }
    if self is NSControl || (self as? NSTextView)?.isEditable == true { return max(1, inner) }
    return inner
  }
}
