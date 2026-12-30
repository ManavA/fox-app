import AppKit

@MainActor enum ChromeGlyph {
  static let folderTree = image(size: Measures.compactSymbol) { path in
    path.move(to: CGPoint(x: 2, y: 2))
    path.line(to: CGPoint(x: 2, y: 11))
    path.line(to: CGPoint(x: 6, y: 11))
    path.move(to: CGPoint(x: 2, y: 4))
    path.line(to: CGPoint(x: 6, y: 4))
    path.appendRoundedRect(NSRect(x: 6, y: 2, width: 6, height: 4), xRadius: 0.7, yRadius: 0.7)
    path.appendRoundedRect(NSRect(x: 6, y: 9, width: 6, height: 4), xRadius: 0.7, yRadius: 0.7)
  }

  static let outline = image(size: Measures.compactSymbol) { path in
    path.move(to: CGPoint(x: 2, y: 2.5))
    path.line(to: CGPoint(x: 2, y: 11.5))
    for y in [2.5, 7.0, 11.5] {
      path.move(to: CGPoint(x: 2, y: y))
      path.line(to: CGPoint(x: 4.5, y: y))
      path.move(to: CGPoint(x: 7, y: y))
      path.line(to: CGPoint(x: 12.5, y: y))
    }
  }

  static let issues: NSImage = {
    let size = Measures.utilitySymbol
    let mark = NSImage(size: .init(width: size, height: size), flipped: true) { _ in
      let outline = NSBezierPath(ovalIn: .init(x: 1.25, y: 1.25, width: size - 2.5, height: size - 2.5))
      outline.lineWidth = 1.6
      NSColor.black.setStroke()
      outline.stroke()
      NSColor.black.setFill()
      NSBezierPath(ovalIn: .init(x: size / 2 - 1.65, y: size / 2 - 1.65, width: 3.3, height: 3.3)).fill()
      return true
    }
    mark.isTemplate = true
    return mark
  }()

  static let addFolder = image(size: Measures.standardSymbol, stroke: 1.15) { path in
    path.move(to: CGPoint(x: 1.5, y: 12.5))
    path.line(to: CGPoint(x: 1.5, y: 3.5))
    path.line(to: CGPoint(x: 6, y: 3.5))
    path.line(to: CGPoint(x: 8, y: 5.5))
    path.line(to: CGPoint(x: 14, y: 5.5))
    path.line(to: CGPoint(x: 14, y: 12.5))
    path.close()
    path.move(to: CGPoint(x: 5.75, y: 9.25))
    path.line(to: CGPoint(x: 9.75, y: 9.25))
    path.move(to: CGPoint(x: 7.75, y: 7.35))
    path.line(to: CGPoint(x: 7.75, y: 11.15))
  }

  static let branch = image(size: Measures.compactSymbol) { path in
    path.appendOval(in: NSRect(x: 2, y: 1, width: 3.5, height: 3.5))
    path.appendOval(in: NSRect(x: 2, y: 9.5, width: 3.5, height: 3.5))
    path.appendOval(in: NSRect(x: 9, y: 1, width: 3.5, height: 3.5))
    path.move(to: CGPoint(x: 3.75, y: 4.5))
    path.line(to: CGPoint(x: 3.75, y: 9.5))
    path.move(to: CGPoint(x: 10.75, y: 4.5))
    path.curve(to: CGPoint(x: 3.75, y: 8),
      controlPoint1: CGPoint(x: 10.75, y: 8), controlPoint2: CGPoint(x: 6.75, y: 6))
  }

  static func search(_ ink: NSColor) -> NSImage {
    image(size: Measures.compactSymbol, ink: ink) { path in
      path.appendOval(in: NSRect(x: 1.5, y: 1.5, width: 8.5, height: 8.5))
      path.move(to: CGPoint(x: 9, y: 9))
      path.line(to: CGPoint(x: 12.5, y: 12.5))
    }
  }

  private static func image(size: CGFloat, ink: NSColor? = nil, stroke: CGFloat = Measures.thinStroke,
    draw: @escaping (NSBezierPath) -> Void
  ) -> NSImage {
    let image = NSImage(size: NSSize(width: size, height: size), flipped: true) { _ in
      let path = NSBezierPath()
      path.lineWidth = stroke
      path.lineJoinStyle = .round
      path.lineCapStyle = .round
      draw(path)
      (ink ?? NSColor.black).setStroke()
      path.stroke()
      return true
    }
    image.isTemplate = ink == nil
    return image
  }
}
