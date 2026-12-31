import AppKit
import QuartzCore

@MainActor enum FirstRunMotion {
  static var duration: CFTimeInterval { 0.22 * Motion.pace }

  private static func seen(_ view: NSView) -> Bool {
    guard let window = view.window, !Motion.starting, Motion.style != .off else { return false }
    return Motion.drawsUnseenWindows || window.isVisible && window.occlusionState.contains(.visible)
  }

  private static func add(_ path: String, from: Any, to: Any, on layer: CALayer, stays: Bool = false) {
    let animation = CABasicAnimation(keyPath: path)
    animation.fromValue = from
    animation.toValue = to
    animation.isAdditive = true
    animation.duration = duration
    animation.timingFunction = CAMediaTimingFunction(controlPoints: 0.2, 0.8, 0.2, 1)
    if stays {
      animation.fillMode = .forwards
      animation.isRemovedOnCompletion = false
    }
    layer.add(animation, forKey: nil)
  }

  /// The old group leaves as a picture, so a new change can start before this one ends.
  static func turn(from old: NSView, to new: NSView, by distance: CGFloat) {
    guard distance != 0, seen(old), let layer = old.layer, let parent = old.superview?.layer, let next = new.layer
    else { return old.removeFromSuperview() }
    let moves = !Motion.reduceMotion()
    old.removeFromSuperview()
    CATransaction.begin()
    CATransaction.setCompletionBlock { layer.removeFromSuperlayer() }
    parent.addSublayer(layer)
    add("opacity", from: 0, to: -1, on: layer, stays: true)
    if moves { add("position.x", from: 0, to: -distance, on: layer, stays: true) }
    CATransaction.commit()
    add("opacity", from: -1, to: 0, on: next)
    if moves { add("position.x", from: distance, to: 0, on: next) }
  }

  static func pop(_ view: NSView) {
    guard seen(view), let layer = view.layer else { return }
    guard !Motion.reduceMotion() else { return Motion.fadeIn(view) }
    let middle = CGPoint(x: view.bounds.midX, y: view.bounds.midY)
    let animation = CAKeyframeAnimation(keyPath: "transform")
    animation.values = [0.2, 1.25, 0.94, 1].map { scale in
      let move = CATransform3DMakeTranslation(middle.x * (1 - scale), middle.y * (1 - scale), 0)
      return NSValue(caTransform3D: CATransform3DScale(move, scale, scale, 1))
    }
    animation.keyTimes = [0, 0.5, 0.78, 1]
    animation.duration = 0.32 * Motion.pace
    layer.add(animation, forKey: "firstRun.pop")
  }
}
