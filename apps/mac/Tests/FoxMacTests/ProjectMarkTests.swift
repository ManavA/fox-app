import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor struct ProjectMarkTests {
  static func icon(_ letters: String, old: Bool = false) -> String {
    let size = letters.count > 1 ? 26 : 32
    return """
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
        <rect width="64" height="64" rx="14" fill="#2563eb"/>
        <text x="32" \(old ? #"y="32" dy="0.35em""# : "y=\"\(letters.count > 1 ? "41.1" : "43.2")\"") text-anchor="middle" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="\(size)" font-weight="600" fill="#ffffff">\(letters)</text>
      </svg>

      """
  }

  private func draw(_ image: NSImage, side: CGFloat, scale: CGFloat) throws -> NSBitmapImageRep {
    let pixels = Int(side * scale)
    let rep = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels, bitsPerSample: 8,
      samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
    rep.size = NSSize(width: side, height: side)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    image.draw(in: NSRect(x: 0, y: 0, width: side, height: side))
    NSGraphicsContext.restoreGraphicsState()
    return rep
  }

  /// The box around the pixels that count, in points, from the top.
  private func ink(_ rep: NSBitmapImageRep, _ counts: (NSColor) -> Bool) -> NSRect {
    var box = NSRect.null
    let point = rep.size.width / CGFloat(rep.pixelsWide)
    for x in 0..<rep.pixelsWide {
      for y in 0..<rep.pixelsHigh {
        guard let color = rep.colorAt(x: x, y: y), counts(color) else { continue }
        box = box.union(NSRect(x: CGFloat(x) * point, y: CGFloat(y) * point, width: point, height: point))
      }
    }
    return box
  }

  @Test(arguments: ["P", "PS"]) func anIconMadeByFoxHasItsLettersInTheMiddle(_ letters: String) throws {
    func middle(old: Bool) throws -> CGFloat {
      let image = try #require(NSImage(data: Data(Self.icon(letters, old: old).utf8)))
      return ink(try draw(image, side: 64, scale: 4)) { $0.redComponent > 0.7 && $0.alphaComponent > 0.9 }.midY
    }
    let now = try middle(old: false), before = try middle(old: true)
    #expect(abs(now - 32) < 1, "\(now)")
    #expect(before < 27, "AppKit still ignores an em dy")
  }

  @Test func anIconMadeByFoxGivesWayToTheMark() {
    let project = Project(id: UUID().uuidString, name: "pinball-stats", path: "/sample/p")
    for text in [Self.icon("PS"), Self.icon("P"), Self.icon("PS", old: true), Self.icon("&amp;"), Self.icon("PS").replacing("\n", with: "\r\n")] {
      ProjectPictures.shared.keep(Data(text.utf8), for: project)
      #expect(ProjectPictures.shared.image(project) == nil, "\(text)")
    }
    for text in [Self.icon("PS").replacing("rx=\"14\"", with: "rx=\"10\""), Self.icon("PS").replacing("</svg>", with: "<circle r=\"9\"/></svg>")] {
      ProjectPictures.shared.keep(Data(text.utf8), for: project)
      #expect(ProjectPictures.shared.image(project) != nil, "\(text)")
    }
  }

  static func picture(_ width: CGFloat, _ height: CGFloat, edge: CGFloat = 0) -> Data {
    let image = NSImage(size: NSSize(width: width, height: height), flipped: false) { rect in
      NSColor.systemTeal.setFill()
      rect.insetBy(dx: edge, dy: edge).fill()
      return true
    }
    return NSBitmapImageRep(data: image.tiffRepresentation!)!.representation(using: .png, properties: [:])!
  }

  static func marks(_ style: Style) -> [(name: String, image: NSImage, size: NSSize)] {
    func chosen(_ kind: String, _ key: String, _ value: String) -> Project {
      Project(id: value, name: "sample", path: "/sample/" + value,
        projectIcon: .object(["kind": .string(kind), "color": .string("blue"), key: .string(value)]))
    }
    func own(_ id: String, _ data: Data) -> Project {
      let project = Project(id: id, name: id, path: "/sample/" + id)
      ProjectPictures.shared.keep(data, for: project)
      return project
    }
    let full = NSSize(width: 16, height: 16)
    return [
      ("letters", ProjectMark.image(chosen("monogram", "text", "PS"), style: style), full),
      ("wide letters", ProjectMark.image(chosen("monogram", "text", "WM"), style: style), full),
      ("one letter", ProjectMark.image(chosen("monogram", "text", "P"), style: style), full),
      ("made by Fox", ProjectMark.image(own("test-shop", Data(icon("TS", old: true).utf8)), style: style), full),
      ("icon", ProjectMark.image(chosen("lucide", "name", "box"), style: style), NSSize(width: 14, height: 15)),
      ("emoji", ProjectMark.image(chosen("emoji", "emoji", "🦊"), style: style), NSSize(width: 13, height: 12.5)),
      ("own picture", ProjectMark.image(own("square", picture(256, 256)), style: style), full),
      ("wide picture", ProjectMark.image(own("wide", picture(400, 200)), style: style), NSSize(width: 16, height: 8)),
      ("tall picture", ProjectMark.image(own("tall", picture(200, 400)), style: style), NSSize(width: 8, height: 16)),
      ("transparent edge", ProjectMark.image(own("edge", picture(256, 256, edge: 40)), style: style), full),
      ("no project", ProjectMark.none(style), NSSize(width: 13.5, height: 13.5)),
    ]
  }

  @Test(arguments: [1.0, 2.0]) func everyMarkStandsInTheMiddleOfTheSameBox(_ scale: CGFloat) throws {
    for (name, image, size) in Self.marks(Style(Preferences(), offscreen: true)) {
      #expect(image.size == NSSize(width: 16, height: 16), "\(name)")
      let rep = try draw(image, side: 16, scale: scale)
      // At 1x the edge of a thin line is a faint pixel, and the tile behind letters is faint too.
      let box = ink(rep) { $0.alphaComponent > (name == "no project" ? 0.25 : 0.08) }
      #expect(abs(box.midX - 8) <= 0.75 && abs(box.midY - 8) <= 0.75, "\(name) \(box)")
      #expect(abs(box.width - size.width) <= 1.6 && abs(box.height - size.height) <= 1.6, "\(name) \(box)")
    }
  }

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_PROJECT_PICTURES"] != nil))
  func pictures() throws {
    let root = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_PROJECT_PICTURES"]))
    for (name, mode, terminal) in [("light", Mode.light, false), ("dark", .dark, false), ("terminal", .dark, true)] {
      var preferences = Preferences()
      preferences.mode = mode
      if terminal { preferences.appLook = .terminal }
      let style = Style(preferences, offscreen: true)
      let sheet = Surface(frame: NSRect(x: 0, y: 0, width: 180, height: 11 * 24))
      sheet.appearance = style.appearance
      sheet.paint(style.sidebar)
      for (index, mark) in Self.marks(style).enumerated() {
        let view = NSImageView(image: mark.image)
        view.contentTintColor = style.sidebarMuted
        sheet.put(view, 12, CGFloat(index) * 24 + 4, 16, 16)
        sheet.put(style.label(mark.name, -2, style.sidebarText), 36, CGFloat(index) * 24 + 4, 140, 16)
      }
      sheet.layoutSubtreeIfNeeded()
      for scale in [1, 2] {
        let rep = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 180 * scale, pixelsHigh: 264 * scale, bitsPerSample: 8,
          samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        rep.size = sheet.bounds.size
        sheet.cacheDisplay(in: sheet.bounds, to: rep)
        try #require(rep.representation(using: .png, properties: [:])).write(to: root.appending(path: "marks-\(name)-\(scale)x.png"))
      }
    }
  }
}
