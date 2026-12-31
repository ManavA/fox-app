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

  enum Name: String, CaseIterable {
    case chevronRight = "<path d='m9 18 6-6-6-6'/>"
    case chevronDown = "<path d='m6 9 6 6 6-6'/>"
    case check = "<path d='M20 6 9 17l-5-5'/>"
    case close = "<path d='M18 6 6 18'/><path d='m6 6 12 12'/>"
    case hammer = "<path d='m15 12-9.373 9.373a1 1 0 0 1-3.001-3L12 9'/><path d='m18 15 4-4'/><path d='m21.5 11.5-1.914-1.914A2 2 0 0 1 19 8.172v-.344a2 2 0 0 0-.586-1.414l-1.657-1.657A6 6 0 0 0 12.516 3H9l1.243 1.243A6 6 0 0 1 12 8.485V10l2 2h1.172a2 2 0 0 1 1.414.586L18.5 14.5'/>"
    case squarePen = "<path d='M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7'/><path d='M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z'/>"
    case terminal = "<path d='M12 19h8'/><path d='m4 17 6-6-6-6'/>"
    case stop = "<circle cx='12' cy='12' r='10'/><rect x='9' y='9' width='6' height='6' rx='1'/>"
    case gitBranch = "<path d='M15 6a9 9 0 0 0-9 9V3'/><circle cx='18' cy='6' r='3'/><circle cx='6' cy='18' r='3'/>"
    case columns = "<rect x='3' y='3' width='18' height='18' rx='2'/><path d='M12 3v18'/>"
    case folder = "<path d='M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z'/>"
    case copy = "<rect x='8' y='8' width='14' height='14' rx='2'/><path d='M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2'/>"
    case lock = "<rect x='3' y='11' width='18' height='11' rx='2' ry='2'/><path d='M7 11V7a5 5 0 0 1 10 0v4'/>"
    case eye = "<path d='M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0'/><circle cx='12' cy='12' r='3'/>"
    case search = "<path d='m21 21-4.34-4.34'/><circle cx='11' cy='11' r='8'/>"
    case globe = "<circle cx='12' cy='12' r='10'/><path d='M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20'/><path d='M2 12h20'/>"
    case wrench = "<path d='M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.106-3.105c.32-.322.863-.22.983.218a6 6 0 0 1-8.259 7.057l-7.91 7.91a1 1 0 0 1-2.999-3l7.91-7.91a6 6 0 0 1 7.057-8.259c.438.12.54.662.219.984z'/>"
    case brain = "<path d='M12 18V5'/><path d='M15 13a4.17 4.17 0 0 1-3-4 4.17 4.17 0 0 1-3 4'/><path d='M17.598 6.5A3 3 0 1 0 12 5a3 3 0 1 0-5.598 1.5'/><path d='M17.997 5.125a4 4 0 0 1 2.526 5.77'/><path d='M18 18a4 4 0 0 0 2-7.464'/><path d='M19.967 17.483A4 4 0 1 1 12 18a4 4 0 1 1-7.967-.517'/><path d='M6 18a4 4 0 0 1-2-7.464'/><path d='M6.003 5.125a4 4 0 0 0-2.526 5.77'/>"
    case screen = "<rect x='2' y='3' width='20' height='14' rx='2'/><path d='M8 21h8'/><path d='M12 17v4'/>"
    case bot = "<path d='M12 8V4H8'/><rect x='4' y='8' width='16' height='12' rx='2'/><path d='M2 14h2'/><path d='M20 14h2'/><path d='M15 13v2'/><path d='M9 13v2'/>"
  }

  private static var drawings = [Name: NSImage]()

  static func shared(_ name: Name, size: CGFloat, leading: CGFloat = 0, trailing: CGFloat = 0) -> NSImage {
    let drawing = drawings[name] ?? NSImage(data: Data(
      "<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24' fill='none' stroke='#000' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'>\(name.rawValue)</svg>".utf8))
      ?? NSImage()
    drawings[name] = drawing
    let image = NSImage(size: NSSize(width: leading + size + trailing, height: size), flipped: false) { _ in
      drawing.draw(in: NSRect(x: leading, y: 0, width: size, height: size))
      return true
    }
    image.isTemplate = true
    return image
  }

  static func spaced(_ symbol: NSImage?, trailing: CGFloat) -> NSImage? {
    guard let symbol else { return nil }
    let size = symbol.size
    let image = NSImage(size: NSSize(width: size.width + trailing, height: size.height), flipped: false) { _ in
      symbol.draw(in: NSRect(origin: .zero, size: size))
      return true
    }
    image.isTemplate = true
    return image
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
