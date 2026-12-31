import AppKit
import QuartzCore

enum MotionStyle: String, CaseIterable, Codable {
  case snappy, natural, off
  var title: String {
    switch self {
    case .snappy: "Snappy (default)"
    case .natural: "Natural"
    case .off: "Off"
    }
  }
}

@MainActor enum Motion {
  static var style = MotionStyle.snappy
  static var reduceMotion = { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }
  static var drawsUnseenWindows = false
  static var pace = 1.0
  static var fade: CFTimeInterval { 0.12 * pace }
  static let popScale: CGFloat = 0.98
  private static var serial = 0

  static var starting = false
  static var enabled: Bool { style != .off && !starting && !reduceMotion() }

  static func runs(in view: NSView) -> Bool {
    guard enabled, let window = view.window, !window.inLiveResize else { return false }
    return drawsUnseenWindows || window.isVisible && window.occlusionState.contains(.visible)
  }

  static var layoutDuration: CFTimeInterval {
    style == .natural ? spring("position").settlingDuration : 0.16 * pace
  }

  private static func spring(_ path: String) -> CASpringAnimation {
    let spring = CASpringAnimation(perceptualDuration: 0.34, bounce: 0.14)
    spring.keyPath = path
    return spring
  }

  static func layout(_ path: String) -> CABasicAnimation {
    if style == .natural {
      let animation = spring(path)
      animation.duration = animation.settlingDuration
      return animation
    }
    let animation = CABasicAnimation(keyPath: path)
    animation.duration = 0.16 * pace
    animation.timingFunction = CAMediaTimingFunction(controlPoints: 0.2, 0.8, 0.2, 1)
    return animation
  }

  static func appearance(_ path: String) -> CABasicAnimation {
    let animation = CABasicAnimation(keyPath: path)
    animation.duration = fade
    animation.timingFunction = CAMediaTimingFunction(name: .easeOut)
    return animation
  }

  // Additive offsets fall to zero, so a second change starts from what is on the screen.
  static func offset(_ layer: CALayer, _ animation: CABasicAnimation, from value: Any, to zero: Any) {
    animation.fromValue = value
    animation.toValue = zero
    animation.isAdditive = true
    serial += 1
    layer.add(animation, forKey: "motion.\(serial)")
  }

  static func slide(_ layer: CALayer, by delta: CGPoint) {
    guard abs(delta.x) > 0.25 || abs(delta.y) > 0.25 else { return }
    offset(layer, layout("position"), from: NSValue(point: delta), to: NSValue(point: .zero))
  }

  static func grow(_ layer: CALayer, by delta: CGSize) {
    guard abs(delta.width) > 0.25 || abs(delta.height) > 0.25 else { return }
    offset(layer, layout("bounds.size"), from: NSValue(size: delta), to: NSValue(size: .zero))
  }

  static func fadeIn(_ view: NSView) {
    guard runs(in: view), let layer = view.layer else { return }
    offset(layer, appearance("opacity"), from: -1, to: 0)
  }

  static func vanish(_ view: NSView) {
    guard runs(in: view), !view.isHidden, view.bounds.width > 0, let layer = view.layer, let parent = layer.superlayer,
      let picture = view.bitmapImageRepForCachingDisplay(in: view.bounds)
    else { return }
    view.cacheDisplay(in: view.bounds, to: picture)
    let ghost = CALayer()
    ghost.frame = layer.frame
    ghost.zPosition = layer.zPosition
    ghost.contents = picture.cgImage
    parent.addSublayer(ghost)
    fadeOut(ghost)
  }

  static func pop(_ view: NSView) {
    guard runs(in: view), let layer = view.layer else { return }
    fadeIn(view)
    scaleUp(view, layer)
  }

  static func scaleUp(_ view: NSView) {
    guard runs(in: view), let layer = view.layer else { return }
    scaleUp(view, layer)
  }

  private static func scaleUp(_ view: NSView, _ layer: CALayer) {
    let animation = appearance("transform")
    animation.fromValue = NSValue(caTransform3D: shrunk(view))
    animation.toValue = NSValue(caTransform3D: CATransform3DIdentity)
    layer.add(animation, forKey: "motion.pop")
  }

  private static func shrunk(_ view: NSView) -> CATransform3D {
    let inset = (1 - popScale) / 2
    let move = CATransform3DMakeTranslation(view.bounds.width * inset, view.bounds.height * inset, 0)
    return CATransform3DScale(move, popScale, popScale, 1)
  }

  // The layer stays behind as a picture, so the view is gone for clicks, keys and VoiceOver at once.
  static func leave(_ view: NSView, scaling: Bool = false) {
    guard runs(in: view), let layer = view.layer, let parent = view.superview?.layer, !view.isHidden,
      view.bounds.width > 0
    else { return view.removeFromSuperview() }
    let shrink = shrunk(view)
    view.removeFromSuperview()
    let ghost = CALayer()
    ghost.frame = parent.bounds
    ghost.bounds = parent.bounds
    ghost.zPosition = layer.zPosition
    ghost.addSublayer(layer)
    parent.addSublayer(ghost)
    fadeOut(ghost, layer: scaling ? layer : nil, to: shrink)
  }

  static func depart(_ view: NSView, by distance: CGPoint) {
    guard runs(in: view), let layer = view.layer, let parent = view.superview?.layer else {
      return view.removeFromSuperview()
    }
    view.removeFromSuperview()
    CATransaction.begin()
    CATransaction.setCompletionBlock { if layer.superlayer === parent { layer.removeFromSuperlayer() } }
    parent.addSublayer(layer)
    let animation = layout("position")
    animation.fromValue = NSValue(point: .zero)
    animation.toValue = NSValue(point: distance)
    animation.isAdditive = true
    animation.fillMode = .forwards
    animation.isRemovedOnCompletion = false
    layer.add(animation, forKey: "motion.depart")
    CATransaction.commit()
  }

  static func fadeOut(_ ghost: CALayer, layer: CALayer? = nil, to shrink: CATransform3D = CATransform3DIdentity) {
    CATransaction.begin()
    CATransaction.setCompletionBlock { ghost.removeFromSuperlayer() }
    let animation = appearance("opacity")
    animation.fromValue = 1
    animation.toValue = 0
    animation.fillMode = .forwards
    animation.isRemovedOnCompletion = false
    ghost.add(animation, forKey: "motion.leave")
    if let layer {
      let scale = appearance("transform")
      scale.toValue = NSValue(caTransform3D: shrink)
      scale.fillMode = .forwards
      scale.isRemovedOnCompletion = false
      layer.add(scale, forKey: "motion.shrink")
    }
    CATransaction.commit()
  }

  // A filled shape travels from one place to another while both places show their content only.
  static func glide(_ shape: CALayer, in parent: CALayer, from start: CGRect, below: Bool = true) {
    let end = shape.frame
    guard start != end else { return }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    CATransaction.setCompletionBlock { shape.removeFromSuperlayer() }
    if below { parent.insertSublayer(shape, at: 0) } else { parent.addSublayer(shape) }
    slide(shape, by: CGPoint(x: start.midX - end.midX, y: start.midY - end.midY))
    grow(shape, by: CGSize(width: start.width - end.width, height: start.height - end.height))
    CATransaction.commit()
  }

  static func keep(_ layer: CALayer, _ path: String, _ value: Any, for duration: CFTimeInterval, key: String) {
    let animation = CABasicAnimation(keyPath: path)
    animation.fromValue = value
    animation.toValue = value
    animation.duration = duration
    layer.add(animation, forKey: key)
  }

  // A thing in motion lies above the others with a surface that nothing shines through.
  static func lift(_ layer: CALayer, _ surface: NSColor, for duration: CFTimeInterval) {
    keep(layer, "backgroundColor", surface.cgColor, for: duration, key: "motion.lift.surface")
    keep(layer, "zPosition", 2, for: duration, key: "motion.lift.level")
    keep(layer, "shadowOpacity", 0.33, for: duration, key: "motion.lift.shadow")
    keep(layer, "shadowRadius", 4, for: duration, key: "motion.lift.radius")
  }

  static func lower(_ layer: CALayer) {
    for part in ["surface", "level", "shadow", "radius"] { layer.removeAnimation(forKey: "motion.lift." + part) }
  }

  static func conceal(_ layer: CALayer, _ paths: [String]) {
    for path in paths {
      let animation = CABasicAnimation(keyPath: path)
      animation.duration = layoutDuration
      let hidden: Any = path == "opacity" ? 0 : NSColor.clear.cgColor
      animation.fromValue = hidden
      animation.toValue = hidden
      layer.add(animation, forKey: "motion.conceal." + path)
    }
  }
}

@MainActor final class Flight {
  struct Mover {
    let view: NSView
    let frame: CGRect
    let shown: Bool
    var scroll: CGPoint = .zero
  }
  struct Piece {
    let layer: CALayer
    let offset: CGPoint
    let growth: CGSize
    let fades: Bool
    var origin = CGPoint.zero
    var leaves = false
  }
  let start: [ObjectIdentifier: Mover]
  private(set) var pieces = [Piece]()

  init(_ views: [NSView]) {
    start = Dictionary(views.map { (ObjectIdentifier($0), Self.place($0)) }, uniquingKeysWith: { first, _ in first })
  }

  static func place(_ view: NSView) -> Mover {
    let clip = view.superview as? NSClipView
    return Mover(view: view, frame: view.frame, shown: view.superview != nil && !view.isHidden,
      scroll: clip?.bounds.origin ?? .zero)
  }

  func land(_ views: [NSView], entering: [ObjectIdentifier: CGPoint] = [:], rigid: Set<ObjectIdentifier> = [],
    still: Set<ObjectIdentifier> = []
  ) {
    pieces = views.compactMap { view in
      guard let layer = view.layer, !view.isHidden else { return nil }
      let id = ObjectIdentifier(view)
      let end = Self.place(view)
      guard let old = start[id], old.shown || entering[id] != nil else {
        return Piece(layer: layer, offset: entering[id] ?? .zero, growth: .zero, fades: entering[id] == nil)
      }
      let from = entering[id].map { CGPoint(x: end.frame.minX + $0.x, y: end.frame.minY + $0.y) }
        ?? CGPoint(x: old.frame.minX - old.scroll.x + end.scroll.x, y: old.frame.minY - old.scroll.y + end.scroll.y)
      let growth = entering[id] == nil && !rigid.contains(id)
        ? CGSize(width: old.frame.width - end.frame.width, height: old.frame.height - end.frame.height) : .zero
      var offset = CGPoint(x: from.x - end.frame.minX, y: from.y - end.frame.minY)
      if still.contains(id), hypot(offset.x, offset.y) <= PaneView.gap * 1.5 { offset = .zero }
      guard offset != .zero || growth != .zero else { return nil }
      return Piece(layer: layer, offset: offset, growth: growth, fades: false)
    }
  }

  func append(_ piece: Piece) { pieces.append(piece) }

  func play(from remaining: CGFloat = 1) {
    release()
    for piece in pieces {
      if piece.leaves {
        let gone = 1 - remaining
        Motion.offset(piece.layer, Motion.layout("position"),
          from: NSValue(point: CGPoint(x: piece.offset.x * gone, y: piece.offset.y * gone)), to: NSValue(point: piece.offset))
        Motion.offset(piece.layer, Motion.layout("opacity"), from: -Float(gone), to: Float(-1))
        continue
      }
      Motion.slide(piece.layer, by: CGPoint(x: piece.offset.x * remaining, y: piece.offset.y * remaining))
      Motion.grow(piece.layer, by: CGSize(width: piece.growth.width * remaining, height: piece.growth.height * remaining))
      if piece.origin != .zero {
        Motion.offset(piece.layer, Motion.layout("bounds.origin"),
          from: NSValue(point: CGPoint(x: piece.origin.x * remaining, y: piece.origin.y * remaining)), to: NSValue(point: .zero))
      }
      if piece.fades {
        Motion.offset(piece.layer, Motion.appearance("opacity"), from: -Float(remaining), to: Float(0))
      }
    }
  }

  // Keeps the pieces at one point of the way while fingers decide.
  func hold(at remaining: CGFloat) {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    for piece in pieces {
      let remaining = piece.leaves ? 1 - remaining : remaining
      pin(piece.layer, "position", NSValue(point: CGPoint(x: piece.offset.x * remaining, y: piece.offset.y * remaining)))
      pin(piece.layer, "bounds.size",
        NSValue(size: CGSize(width: piece.growth.width * remaining, height: piece.growth.height * remaining)))
      pin(piece.layer, "bounds.origin", NSValue(point: CGPoint(x: piece.origin.x * remaining, y: piece.origin.y * remaining)))
      if piece.fades { pin(piece.layer, "opacity", -Float(remaining)) }
    }
    CATransaction.commit()
  }

  func release() {
    for piece in pieces {
      for path in ["position", "bounds.size", "bounds.origin", "opacity"] { piece.layer.removeAnimation(forKey: "motion.hold." + path) }
    }
  }

  private func pin(_ layer: CALayer, _ path: String, _ value: Any) {
    let animation = CABasicAnimation(keyPath: path)
    animation.fromValue = value
    animation.toValue = value
    animation.isAdditive = true
    animation.duration = 3600
    layer.add(animation, forKey: "motion.hold." + path)
  }
}
