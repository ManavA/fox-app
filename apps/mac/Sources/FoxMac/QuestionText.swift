import AppKit
import FoxKit

/// What a person has chosen, written and attached for one question card. It lives with the chat, so leaving the chat keeps it.
@MainActor final class AnswerDraft {
  var index = 0
  var selected = [String: Set<String>]()
  var written = [String: String]()
  private(set) var files = [String: Draft]()

  func files(_ question: String) -> Draft {
    if let known = files[question] { return known }
    let fresh = Draft(Preferences())
    files[question] = fresh
    return fresh
  }
  func count(_ question: String) -> Int { files[question]?.files.count ?? 0 }
  var loading: Bool { files.values.contains { $0.loadingFiles > 0 } }
}

extension Style {
  /// Text of an agent in a card: bold, code, lists and code blocks, in the size of the card.
  func cardText(_ text: String, step: CGFloat, ink: NSColor) -> NSAttributedString {
    let result = NSMutableAttributedString()
    var prose = [String](), code: [String]?, language = ""
    func add(_ part: NSAttributedString) {
      guard part.length > 0 else { return }
      if result.length > 0 { result.append(NSAttributedString(string: "\n", attributes: [.font: font(step)])) }
      result.append(part)
    }
    func addProse() {
      let words = prose.joined(separator: "\n").trimmingCharacters(in: .newlines)
      prose = []
      if !words.isEmpty { add(cardProse(words, step: step, ink: ink)) }
    }
    for line in text.components(separatedBy: "\n") {
      if line.trimmingCharacters(in: .whitespaces).hasPrefix("```") {
        if let lines = code {
          add(cardCode(lines.joined(separator: "\n"), language: language, step: step))
          code = nil
        } else {
          addProse()
          language = String(line.trimmingCharacters(in: .whitespaces).dropFirst(3))
          code = []
        }
      } else if code != nil { code?.append(line) } else { prose.append(line) }
    }
    if let code { add(cardCode(code.joined(separator: "\n"), language: language, step: step)) }
    addProse()
    return result
  }

  private func cardCode(_ text: String, language: String, step: CGFloat) -> NSAttributedString {
    let value = NSMutableAttributedString(attributedString: highlight(text, language: language.isEmpty ? "text" : language))
    value.addAttribute(.font, value: font(step - 1, mono: true), range: NSRange(location: 0, length: value.length))
    return value
  }

  private func cardProse(_ text: String, step: CGFloat, ink: NSColor) -> NSAttributedString {
    let value = NSMutableAttributedString(attributedString:
      rich(.words(text)))
    let all = NSRange(location: 0, length: value.length)
    let plain = self.text, scale = font(step).pointSize / font().pointSize
    value.enumerateAttributes(in: all) { look, range, _ in
      if let face = look[.font] as? NSFont {
        value.addAttribute(.font, value: NSFontManager.shared.convert(face, toSize: face.pointSize * scale), range: range)
      }
      if look[.foregroundColor] as? NSColor == plain { value.addAttribute(.foregroundColor, value: ink, range: range) }
      if let lines = (look[.paragraphStyle] as? NSParagraphStyle)?.mutableCopy() as? NSMutableParagraphStyle {
        lines.minimumLineHeight = 0
        lines.paragraphSpacingBefore *= 0.6
        value.addAttribute(.paragraphStyle, value: lines, range: range)
      }
    }
    return value
  }
}

extension NSTextField {
  /// The words without the thin spaces that pad a code chip.
  var spokenWords: String { stringValue.replacing("\u{202F}", with: "") }
}
