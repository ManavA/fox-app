import AppKit

extension Editor {
  private static let markup = try! NSRegularExpression(
    pattern: #"(?m)(^#{1,6} +)([^\n]+)|(`{1,2})([^`\n]+)\3|(\*\*)([^*\n]+)\5|(\*)([^*\n]+)\7"#)

  func styleMarkdown(_ style: Style) {
    guard let layoutManager, !hasMarkedText() else { return }
    let range = NSRange(location: 0, length: (string as NSString).length)
    layoutManager.removeTemporaryAttribute(.font, forCharacterRange: range)
    layoutManager.removeTemporaryAttribute(.foregroundColor, forCharacterRange: range)
    guard showsMarkdown, range.length > 0 else { return }
    for match in Self.markup.matches(in: string, range: range) {
      for group in stride(from: 2, through: 8, by: 2) {
        let styled = match.range(at: group)
        guard styled.location != NSNotFound else { continue }
        let weight: NSFont.Weight = group == 2 || group == 6 ? .semibold : .regular
        let base = style.font(group == 2 ? 2 : 0, weight, mono: group == 4)
        let font = group == 8 ? NSFontManager.shared.convert(base, toHaveTrait: .italicFontMask) : base
        layoutManager.addTemporaryAttributes(
          [.font: font, .foregroundColor: group == 4 ? style.inlineCode : style.text],
          forCharacterRange: styled)
      }
    }
  }
}
