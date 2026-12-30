import AppKit

enum AppearanceMath {
  private static let delimiters = try! NSRegularExpression(
    pattern: #"(?<![\\$])\$\$([^$]+)\$\$(?!\$)|(?<![\\$])\$([^\s$](?:[^$\n]*?[^\s$])?)\$(?![0-9$])|\\\[([^\]]+)\\\]|\\\(([^)]+)\\\)"#)
  private static let symbols = [
    "alpha": "α", "beta": "β", "gamma": "γ", "delta": "δ", "epsilon": "ε", "theta": "θ",
    "lambda": "λ", "mu": "μ", "pi": "π", "sigma": "σ", "phi": "φ", "omega": "ω",
    "Gamma": "Γ", "Delta": "Δ", "Theta": "Θ", "Lambda": "Λ", "Sigma": "Σ", "Omega": "Ω",
    "times": "×", "div": "÷", "cdot": "·", "pm": "±", "neq": "≠", "le": "≤", "leq": "≤",
    "ge": "≥", "geq": "≥", "infty": "∞", "sum": "∑", "prod": "∏", "int": "∫", "sqrt": "√",
    "partial": "∂", "nabla": "∇", "to": "→", "in": "∈", "approx": "≈",
  ]

  static func segments(_ line: String) -> [(text: String, equation: Bool)] {
    let input = line as NSString
    var result: [(String, Bool)] = []
    var end = 0
    for match in delimiters.matches(in: line, range: NSRange(location: 0, length: input.length)) {
      let before = NSRange(location: end, length: match.range.location - end)
      // Let the Markdown renderer handle TeX delimiters inside inline code.
      if input.substring(to: match.range.location).filter({ $0 == "`" }).count % 2 != 0 { continue }
      if before.length > 0 { result.append((input.substring(with: before), false)) }
      let body = (1...4).map { match.range(at: $0) }.first { $0.location != NSNotFound }!
      result.append((input.substring(with: body), true))
      end = NSMaxRange(match.range)
    }
    if end < input.length { result.append((input.substring(from: end), false)) }
    return result
  }

  @MainActor
  static func render(_ source: String, font: NSFont, attributes: [NSAttributedString.Key: Any])
    -> NSAttributedString
  {
    var base = attributes
    base[.font] = NSFont(name: "STIX Two Math", size: font.pointSize)
      ?? NSFontManager.shared.convert(font, toHaveTrait: .italicFontMask)
    return typeset(source[...], attributes: base, depth: 0)
  }

  private static let accents = [
    "hat": "\u{0302}", "widehat": "\u{0302}", "bar": "\u{0304}", "overline": "\u{0305}",
    "vec": "\u{20D7}", "dot": "\u{0307}", "ddot": "\u{0308}", "tilde": "\u{0303}",
  ]

  private static func argument(_ input: inout Substring) -> Substring? {
    var remaining = input.drop(while: \.isWhitespace)
    guard let first = remaining.popFirst() else { return nil }
    if first != "{" {
      if first == "\\" {
        if remaining.first?.isLetter == true { remaining = remaining.drop(while: \.isLetter) }
        else if !remaining.isEmpty { remaining.removeFirst() }
        else { return nil }
      }
      let consumed = input[input.startIndex..<remaining.startIndex].drop(while: \.isWhitespace)
      input = remaining
      return consumed
    }
    let body = remaining
    var nesting = 1
    var escaped = false
    for index in body.indices {
      let character = body[index]
      if !escaped {
        if character == "{" { nesting += 1 }
        if character == "}" { nesting -= 1 }
      }
      if nesting == 0 {
        input = body[body.index(after: index)...]
        return body[..<index]
      }
      escaped = character == "\\" && !escaped
    }
    return nil
  }

  @MainActor
  private static func typeset(
    _ source: Substring, attributes: [NSAttributedString.Key: Any], depth: Int
  ) -> NSAttributedString {
    let result = NSMutableAttributedString()
    func append(_ text: String) {
      result.append(NSAttributedString(string: text, attributes: attributes))
    }
    guard depth < 32, let font = attributes[.font] as? NSFont else {
      append(String(source))
      return result
    }
    func render(_ source: Substring, scale: CGFloat = 1, rise: CGFloat = 0) {
      var styled = attributes
      styled[.font] = NSFontManager.shared.convert(font, toSize: font.pointSize * scale)
      styled[.baselineOffset] = (attributes[.baselineOffset] as? CGFloat ?? 0) + font.pointSize * rise
      result.append(typeset(source, attributes: styled, depth: depth + 1))
    }
    var input = source
    while let character = input.popFirst() {
      switch character {
      case "\\":
        let name = String(input.prefix(while: \.isLetter))
        input = input.dropFirst(name.count)
        var tail = input
        if name.isEmpty, let escaped = input.first, "{}_$%#&".contains(escaped) {
          append(String(input.removeFirst()))
        } else if ["frac", "dfrac", "tfrac", "binom"].contains(name),
          let numerator = argument(&tail), let denominator = argument(&tail) {
          if name == "binom" { append("(") }
          render(numerator, scale: 0.8, rise: 0.28)
          append(name == "binom" ? " " : "⁄")
          render(denominator, scale: 0.8, rise: -0.19)
          if name == "binom" { append(")") }
          input = tail
        } else if let accent = accents[name], let body = argument(&tail) {
          render(body)
          append(accent)
          input = tail
        } else if ["sqrt", "text", "mathrm", "mathbf", "mathit"].contains(name),
          let body = argument(&tail) {
          if name == "sqrt" { append("√") }
          let needsParentheses = name == "sqrt" && body.count > 1
          if needsParentheses { append("(") }
          render(body)
          if needsParentheses { append(")") }
          input = tail
        } else if let symbol = symbols[name], name != "sqrt" {
          append(symbol)
        } else {
          append("\\" + name)
          while input.first == "{", let body = argument(&input) {
            append("{" + body + "}")
          }
        }
      case "^", "_":
        if let body = argument(&input) { render(body, scale: 0.72, rise: character == "^" ? 0.35 : -0.22) }
        else { append(String(character)) }
      case "{":
        var tail = source[source.index(before: input.startIndex)...]
        if let body = argument(&tail) {
          render(body)
          input = tail
        } else { append("{") }
      default: append(String(character))
      }
    }
    return result
  }
}
