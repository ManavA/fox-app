import AppKit

struct ComposerMarkdownMarker {
  let range: NSRange
  let symbol: String
  let attributes: [NSAttributedString.Key: Any]
}

extension Editor {
  private static let blockPrefix = try! NSRegularExpression(
    pattern: #"^[ \t]*(`{3,}|~{3,}|[-+*](?=[ \t])|>(?=[ \t]|$))"#)

  private static let markup = try! NSRegularExpression(
    pattern: #"(?m)(^#{1,6} +)([^\n]+)|(`{1,2})([^`\n]+)\3|(\*\*)([^*\n]+)\5|(\*)([^*\n]+)\7"#)

  func styleMarkdown(_ style: Style) {
    guard let layoutManager, !hasMarkedText() else { return }
    let range = NSRange(location: 0, length: (string as NSString).length)
    layoutManager.removeTemporaryAttribute(.font, forCharacterRange: range)
    layoutManager.removeTemporaryAttribute(.foregroundColor, forCharacterRange: range)
    layoutManager.removeTemporaryAttribute(.backgroundColor, forCharacterRange: range)
    markdownMarkers.removeAll()
    needsDisplay = true
    guard showsMarkdown, range.length > 0 else { return }
    let source = string as NSString
    var fence: (delimiter: String, language: String)?
    var code = IndexSet()
    var start = 0
    while start < range.length {
      let line = source.lineRange(for: NSRange(location: start, length: 0))
      start = NSMaxRange(line)
      let match = Self.blockPrefix.firstMatch(in: source.substring(with: line),
        range: NSRange(location: 0, length: line.length))?.range(at: 1)
      let marker = match.map { NSRange(location: line.location + $0.location, length: $0.length) }
      let prefix = marker.map { source.substring(with: $0) } ?? ""
      if let open = fence {
        code.insert(integersIn: line.location..<NSMaxRange(line))
        if prefix.first == open.delimiter.first, prefix.count >= open.delimiter.count, let marker,
          source.substring(with: NSRange(location: NSMaxRange(marker), length: NSMaxRange(line) - NSMaxRange(marker)))
            .trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
          fence = nil
          layoutManager.addTemporaryAttribute(.foregroundColor, value: NSColor.clear, forCharacterRange: line)
        } else {
          let highlighted = style.highlight(source.substring(with: line), language: open.language)
          highlighted.enumerateAttributes(in: NSRange(location: 0, length: highlighted.length)) { attributes, local, _ in
            var attributes = attributes
            attributes[.backgroundColor] = style.inlineCodeSurface
            layoutManager.addTemporaryAttributes(attributes,
              forCharacterRange: NSRange(location: line.location + local.location, length: local.length))
          }
        }
      } else if prefix.count >= 3, let marker {
        let suffix = NSRange(location: NSMaxRange(marker), length: NSMaxRange(line) - NSMaxRange(marker))
        let language = source.substring(with: suffix).trimmingCharacters(in: .whitespacesAndNewlines)
        fence = (prefix, language)
        code.insert(integersIn: line.location..<NSMaxRange(line))
        layoutManager.addTemporaryAttribute(.foregroundColor, value: NSColor.clear, forCharacterRange: marker)
        layoutManager.addTemporaryAttributes(
          [.font: style.font(-2, mono: true), .foregroundColor: style.muted], forCharacterRange: suffix)
      } else if let marker {
        let quote = prefix == ">"
        layoutManager.addTemporaryAttribute(.foregroundColor, value: quote ? style.muted : style.text,
          forCharacterRange: line)
        layoutManager.addTemporaryAttribute(.foregroundColor, value: NSColor.clear, forCharacterRange: marker)
        markdownMarkers.append(ComposerMarkdownMarker(range: marker, symbol: quote ? "│" : "•",
          attributes: [.font: style.promptFont(), .foregroundColor: quote ? style.muted : style.text]))
      }
    }
    for match in Self.markup.matches(in: string, range: range) where !code.contains(match.range.location) {
      for group in stride(from: 2, through: 8, by: 2) {
        let styled = match.range(at: group)
        guard styled.location != NSNotFound else { continue }
        let weight: NSFont.Weight = group == 2 || group == 6 ? .semibold : .regular
        let base = group == 4 ? style.font(0, weight, mono: true)
          : NSFontManager.shared.convert(style.promptFont(), toSize: style.promptSize + (group == 2 ? 2 : 0))
        let font = group == 8 ? NSFontManager.shared.convert(base, toHaveTrait: .italicFontMask)
          : weight == .semibold ? NSFontManager.shared.convert(base, toHaveTrait: .boldFontMask) : base
        layoutManager.addTemporaryAttributes(
          [.font: font, .foregroundColor: group == 4 ? style.inlineCode : style.text],
          forCharacterRange: styled)
      }
    }
  }

  func drawMarkdownMarkers(in dirtyRect: NSRect) {
    guard let layoutManager, let textContainer, !markdownMarkers.isEmpty else { return }
    let origin = textContainerOrigin
    let visible = layoutManager.glyphRange(forBoundingRect: dirtyRect.offsetBy(dx: -origin.x, dy: -origin.y),
      in: textContainer)
    let characters = layoutManager.characterRange(forGlyphRange: visible, actualGlyphRange: nil)
    for marker in markdownMarkers where NSIntersectionRange(characters, marker.range).length > 0 {
      let glyphs = layoutManager.glyphRange(forCharacterRange: marker.range, actualCharacterRange: nil)
      guard glyphs.length > 0 else { continue }
      let glyph = layoutManager.location(forGlyphAt: glyphs.location)
      let line = layoutManager.lineFragmentRect(forGlyphAt: glyphs.location, effectiveRange: nil)
      let font = marker.attributes[.font] as? NSFont
      (marker.symbol as NSString).draw(at: NSPoint(x: origin.x + line.minX + glyph.x,
        y: origin.y + line.minY + glyph.y - (font?.ascender ?? 0)), withAttributes: marker.attributes)
    }
  }
}
