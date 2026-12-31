import AppKit

// The one sign for work in progress. The window server turns it, and it rests while nobody can see it.
@MainActor final class WorkingSign: NSView {
  private let ring = CAShapeLayer()
  private var observers = [NSObjectProtocol]()
  var tint = NSColor.secondaryLabelColor { didSet { ring.strokeColor = tint.cgColor } }
  var turning: Bool { ring.animation(forKey: Self.turn) != nil }
  private static let turn = "working.turn"
  private static let began = CACurrentMediaTime()
  private static let animation = {
    let animation = CABasicAnimation(keyPath: "transform.rotation.z")
    animation.byValue = -2 * Double.pi
    animation.duration = 3
    animation.beginTime = began
    animation.repeatCount = .infinity
    return animation
  }()

  override init(frame: NSRect) {
    super.init(frame: frame)
    wantsLayer = true
    ring.fillColor = nil
    ring.lineCap = .round
    ring.lineWidth = 1.5
    ring.strokeColor = tint.cgColor
    layer?.addSublayer(ring)
    setAccessibilityElement(false)
  }

  required init?(coder: NSCoder) { fatalError() }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  override func layout() {
    super.layout()
    let side = max(4, min(bounds.width, bounds.height) - 3)
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    ring.isHidden = min(bounds.width, bounds.height) < 8
    ring.bounds = CGRect(x: 0, y: 0, width: side, height: side)
    ring.position = CGPoint(x: bounds.midX, y: bounds.midY)
    ring.path = CGPath(ellipseIn: ring.bounds, transform: nil)
    ring.lineDashPattern = [0.01, NSNumber(value: Double.pi * side / 8)]
    CATransaction.commit()
  }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    observers.forEach(NotificationCenter.default.removeObserver)
    observers = []
    if let window {
      observers = [NotificationCenter.default.addObserver(
        forName: NSWindow.didChangeOcclusionStateNotification, object: window, queue: .main
      ) { [weak self] _ in MainActor.assumeIsolated { self?.refresh() } }]
    }
    refresh()
  }
  override func viewDidHide() { super.viewDidHide(); refresh() }
  override func viewDidUnhide() { super.viewDidUnhide(); refresh() }

  func refresh() {
    let turns = !isHiddenOrHasHiddenAncestor && Motion.runs(in: self)
    guard turns != turning else { return }
    guard turns else { return ring.removeAnimation(forKey: Self.turn) }
    ring.add(Self.animation, forKey: Self.turn)
  }
}

extension NSImageView {
  func showsWorking(_ working: Bool, tint: NSColor) {
    let sign = subviews.lazy.compactMap { $0 as? WorkingSign }.first
    guard working else { sign?.removeFromSuperview(); return }
    image = nil
    let shown = sign ?? WorkingSign(frame: bounds)
    shown.autoresizingMask = [.width, .height]
    shown.tint = tint
    if sign == nil { addSubview(shown) }
    shown.refresh()
  }
}
