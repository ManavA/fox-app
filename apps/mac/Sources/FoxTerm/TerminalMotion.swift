import AppKit
import QuartzCore

extension TerminalView {
  package var hasPicture: Bool { hasSurface || layer?.contents != nil }

  func scrollSmoothly(by pixels: Float) {
    guard smoothScrolling, animates() else { return scrollPixels(pixels) }
    scrollRemainder += pixels
    guard scrollLink == nil else { return }
    let link = displayLink(target: self, selector: #selector(scrollTick))
    scrollLink = link
    link.add(to: .main, forMode: .common)
  }

  @objc private func scrollTick(_ link: CADisplayLink) {
    let share = 1 - pow(0.001, Float(link.duration) / 0.16)
    let step = abs(scrollRemainder) < 1 || window == nil ? scrollRemainder : scrollRemainder * share
    scrollRemainder -= step
    if step != 0 { scrollPixels(step) }
    if scrollRemainder == 0 { stopScrolling() }
  }

  func stopScrolling() {
    scrollLink?.invalidate()
    scrollLink = nil
    scrollRemainder = 0
  }

  func trail(to place: CGRect, color: NSColor) {
    let old = lastCursor
    lastCursor = place
    guard cursorTrail, let old, old.origin != place.origin, animates(), let layer,
      abs(old.minX - place.minX) > place.width * 1.5 || old.minY != place.minY
    else { return }
    let tail = CALayer()
    tail.backgroundColor = color.cgColor
    tail.cornerRadius = 2
    tail.opacity = 0
    let whole = old.union(place)
    tail.frame = place
    layer.addSublayer(tail)
    let shrink = CAAnimationGroup()
    let position = CABasicAnimation(keyPath: "position")
    position.fromValue = NSValue(point: CGPoint(x: whole.midX, y: whole.midY))
    let size = CABasicAnimation(keyPath: "bounds.size")
    size.fromValue = NSValue(size: whole.size)
    let fade = CABasicAnimation(keyPath: "opacity")
    fade.fromValue = 0.4
    fade.toValue = 0
    shrink.animations = [position, size, fade]
    shrink.duration = 0.16
    shrink.timingFunction = CAMediaTimingFunction(name: .easeOut)
    CATransaction.setCompletionBlock { tail.removeFromSuperlayer() }
    tail.add(shrink, forKey: "trail")
  }

  func flash(_ rects: [CGRect]) {
    guard copyFlash, animates(), let layer, let first = rects.first else { return }
    let area = rects.dropFirst().reduce(first) { $0.union($1) }
    let path = CGMutablePath()
    for rect in rects { path.addRect(rect.offsetBy(dx: -area.minX, dy: -area.minY)) }
    let mask = CAShapeLayer()
    mask.frame = CGRect(origin: .zero, size: area.size)
    mask.path = path
    let clip = CALayer()
    clip.frame = area
    clip.mask = mask
    let band = CAGradientLayer()
    let width = max(80, area.width * 0.35)
    band.colors = [NSColor.white.withAlphaComponent(0).cgColor, NSColor.white.withAlphaComponent(0.35).cgColor,
      NSColor.white.withAlphaComponent(0).cgColor]
    band.startPoint = CGPoint(x: 0, y: 0.5)
    band.endPoint = CGPoint(x: 1, y: 0.5)
    band.frame = CGRect(x: -width, y: 0, width: width, height: area.height)
    clip.addSublayer(band)
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    CATransaction.setCompletionBlock { clip.removeFromSuperlayer() }
    layer.addSublayer(clip)
    let sweep = CABasicAnimation(keyPath: "position.x")
    sweep.fromValue = -width / 2
    sweep.toValue = area.width + width / 2
    sweep.duration = 0.4
    sweep.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
    band.add(sweep, forKey: "sweep")
    CATransaction.commit()
  }
}
