import AppKit
import CoreText
import FoxKit
import Metal

struct Glyph: Hashable {
  let text: String
  let width: Int
  let traits: UInt16

  /// Lines, blocks and prompt arrows that have to touch their neighbours.
  var fillsCell: Bool {
    guard let value = text.unicodeScalars.first?.value else { return false }
    return 0x2500...0x259F ~= value || 0xE0B0...0xE0D7 ~= value || 0x1FB00...0x1FBAF ~= value
  }
}

final class GlyphAtlas {
  static let side = 1024
  private var slots = [Glyph: Int]()
  private let fonts: [CTFont]
  private let bitmap = CGContext(
    data: nil, width: 36, height: 38, bitsPerComponent: 8, bytesPerRow: 144,
    space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  private var images = [CGImage]()
  private var tints = [UInt64: CGImage]()

  func tinted(_ index: Int, glyph: Glyph, color: UInt32) -> CGImage {
    let key = UInt64(index) << 32 | UInt64(color)
    if let cached = tints[key] { return cached }
    let width = glyph.width * 18
    let rect = CGRect(x: 0, y: 0, width: 36, height: 38)
    let target = CGRect(x: 0, y: 0, width: width, height: 38)
    let c = CGContext(
      data: nil, width: width, height: 38, bitsPerComponent: 8,
      bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    let presentation = glyph.text.monospacedTextPresentation.unicodeScalars
    if !presentation.contains("\u{FE0E}") && presentation.contains(where: {
      $0.properties.isEmojiPresentation || $0.value == 0xFE0F
    }) {
      c.draw(images[index], in: rect)
    } else {
      c.clip(to: rect, mask: images[index])
      c.setFillColor(
        red: CGFloat(color >> 16) / 255, green: CGFloat(color >> 8 & 255) / 255,
        blue: CGFloat(color & 255) / 255, alpha: 1)
      c.fill(target)
    }
    let result = c.makeImage()!
    if tints.count >= 1024 { tints.removeAll(keepingCapacity: true) }
    tints[key] = result
    return result
  }
  private(set) var texture: MTLTexture?
  private let device: MTLDevice?
  init(_ device: MTLDevice?, family: String = "Menlo", grayscale: Bool = true) {
    self.device = device
    bitmap.setShouldSmoothFonts(!grayscale)
    let font = CTFontCreateWithName(family as CFString, 28, nil)
    let bold = CTFontSymbolicTraits.traitBold
    let italic = CTFontSymbolicTraits.traitItalic
    fonts = [CTFontSymbolicTraits(), bold, italic, [bold, italic]].map { traits in
      CTFontCreateCopyWithSymbolicTraits(font, 28, nil, traits, [bold, italic]) ?? font
    }
    reset()
  }
  private func reset() {
    tints.removeAll(keepingCapacity: true)
    slots.removeAll(keepingCapacity: true)
    images.removeAll(keepingCapacity: true)
    let d = MTLTextureDescriptor.texture2DDescriptor(
      pixelFormat: .rgba8Unorm, width: Self.side, height: Self.side, mipmapped: false)
    d.storageMode = .shared
    texture = device?.makeTexture(descriptor: d)
  }
  static func origin(_ i: Int) -> (Int, Int) { (i % 28 * 36, i / 28 * 38) }
  func prepare(_ glyphs: [Glyph]) {
    if slots.count + Set(glyphs.filter { slots[$0] == nil }).count > 28 * 26 { reset() }
    for g in glyphs where slots[g] == nil && slots.count < 28 * 26 {
      let i = slots.count
      slots[g] = i
      draw(g)
      if let texture {
        let (x, y) = Self.origin(i)
        texture.replace(
          region: MTLRegionMake2D(x, y, 36, 38), mipmapLevel: 0, withBytes: bitmap.data!,
          bytesPerRow: 144)
      } else {
        images.append(bitmap.makeImage()!)
      }
    }
  }
  func slot(_ g: Glyph) -> Int? { slots[g] }
  private func draw(_ g: Glyph) {
    let c = bitmap
    c.clear(CGRect(x: 0, y: 0, width: 36, height: 38))
    c.saveGState()
    defer { c.restoreGState() }
    c.setFillColor(gray: 1, alpha: 1)
    c.setStrokeColor(gray: 1, alpha: 1)
    let width = CGFloat(18 * g.width)
    if let u = g.text.unicodeScalars.first, drawSymbol(u, c, width) { return }
    let font = fonts[Int(g.traits & 3)]
    let line = CTLineCreateWithAttributedString(
      NSAttributedString(
        string: g.text.monospacedTextPresentation,
        attributes: [
          .font: font, .ligature: 0,
          NSAttributedString.Key(kCTForegroundColorFromContextAttributeName as String): true,
        ]))
    let advance = CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil))
    let scale = min(1, width / max(1, advance))
    c.translateBy(x: round((width - advance * scale) / 2), y: 9)
    c.scaleBy(x: scale, y: scale)
    c.textPosition = .zero
    CTLineDraw(line, c)
  }

  private func drawSymbol(_ u: Unicode.Scalar, _ c: CGContext, _ w: CGFloat) -> Bool {
    let n = u.value
    if (0xe0b0...0xe0b7).contains(n) {
      if n & 2 != 0 {
        c.translateBy(x: w, y: 0)
        c.scaleBy(x: -1, y: 1)
      }
      c.move(to: .zero)
      if n < 0xe0b4 {
        c.addLine(to: CGPoint(x: w, y: 19))
        c.addLine(to: CGPoint(x: 0, y: 38))
      } else {
        c.addCurve(
          to: CGPoint(x: 0, y: 38), control1: CGPoint(x: w * 4 / 3, y: 0),
          control2: CGPoint(x: w * 4 / 3, y: 38))
      }
      c.setLineWidth(2)
      if n & 1 == 0 { c.fillPath() } else { c.strokePath() }
      return true
    }
    guard (0x2500...0x257f).contains(n), let name = u.properties.name else { return false }
    let x = w / 2
    c.setLineWidth(2)
    func line(_ a: CGFloat, _ b: CGFloat, _ d: CGFloat, _ e: CGFloat) {
      c.move(to: CGPoint(x: a, y: b))
      c.addLine(to: CGPoint(x: d, y: e))
      c.strokePath()
    }
    if name.contains("DIAGONAL") {
      if n != 0x2572 { line(0, 0, w, 38) }
      if n != 0x2571 { line(0, 38, w, 0) }
      return true
    }
    if name.contains("ARC") {
      c.move(to: CGPoint(x: name.contains("LEFT") ? 0 : w, y: 19))
      c.addArc(
        tangent1End: CGPoint(x: x, y: 19),
        tangent2End: CGPoint(x: x, y: name.contains("UP") ? 38 : 0), radius: x - 1)
      c.addLine(to: CGPoint(x: x, y: name.contains("UP") ? 38 : 0))
      c.strokePath()
      return true
    }
    if [0x2554, 0x2557, 0x255a, 0x255d].contains(n) {
      let dx: CGFloat = name.contains("LEFT") ? -1 : 1
      let dy: CGFloat = name.contains("UP") ? 1 : -1
      for d: CGFloat in [-2, 2] {
        c.move(to: CGPoint(x: x + x * dx, y: 19 + d * dy))
        c.addLine(to: CGPoint(x: x + d * dx, y: 19 + d * dy))
        c.addLine(to: CGPoint(x: x + d * dx, y: 19 + 19 * dy))
        c.strokePath()
      }
      return true
    }
    let spec = name.dropFirst("BOX DRAWINGS ".count)
    let parts = spec.components(separatedBy: " AND ")
    let dash = spec.contains("DASH")
    let count: CGFloat = spec.contains("TRIPLE") ? 3 : spec.contains("QUADRUPLE") ? 4 : 2
    if dash {
      let pitch = (spec.contains("VERTICAL") ? 38 : w) / count
      c.setLineDash(phase: 0, lengths: [pitch * 0.65, pitch * 0.35])
    }
    for part in parts {
      let double = !dash && (part.contains("DOUBLE") || spec.hasPrefix("DOUBLE "))
      let heavy = part.contains("HEAVY") || spec.hasPrefix("HEAVY ")
      c.setLineWidth(heavy ? 4 : 2)
      for offset: CGFloat in double ? [-2, 2] : [0] {
        if part.contains("HORIZONTAL") { line(0, 19 + offset, w, 19 + offset) }
        if part.contains("VERTICAL") { line(x + offset, 0, x + offset, 38) }
        let join: CGFloat = double ? 3 : 1
        if part.contains("LEFT") { line(0, 19 + offset, x + join, 19 + offset) }
        if part.contains("RIGHT") { line(x - join, 19 + offset, w, 19 + offset) }
        if part.contains("UP") { line(x + offset, 19 - join, x + offset, 38) }
        if part.contains("DOWN") { line(x + offset, 0, x + offset, 19 + join) }
      }
    }
    return true
  }
}
