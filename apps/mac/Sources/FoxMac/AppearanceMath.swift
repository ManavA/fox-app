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
    "langle": "⟨", "rangle": "⟩", "lvert": "|", "rvert": "|", "vert": "|",
    "lVert": "‖", "rVert": "‖", "Vert": "‖",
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
        if name.isEmpty, input.first == "|" {
          input.removeFirst()
          append("‖")
        } else if name.isEmpty, let escaped = input.first, "{}_$%#&".contains(escaped) {
          append(String(input.removeFirst()))
        } else if ["left", "right", "middle", "big", "Big", "bigl", "bigr", "Bigl", "Bigr",
          "bigg", "Bigg", "biggl", "biggr", "Biggl", "Biggr"].contains(name) {
          while input.first?.isWhitespace == true { input.removeFirst() }
          if input.first == "." { input.removeFirst() }
          else if let delimiter = input.first, "()[]|/".contains(delimiter) { append(String(input.removeFirst())) }
        } else if name == "boxed", let body = argument(&tail) {
          let cell = typeset(body, attributes: attributes, depth: depth + 1)
          result.append(grid([[cell]], font: font, attributes: attributes, delimiters: ("", ""), boxed: true))
          input = tail
        } else if ["frac", "dfrac", "tfrac", "binom"].contains(name),
          let numerator = argument(&tail), let denominator = argument(&tail) {
          var smaller = attributes
          smaller[.font] = NSFontManager.shared.convert(font, toSize: font.pointSize * 0.8)
          let rows = [numerator, denominator].map {
            [typeset($0, attributes: smaller, depth: depth + 1)]
          }
          result.append(grid(rows, font: font, attributes: attributes,
            delimiters: name == "binom" ? ("(", ")") : ("", ""), fraction: name != "binom"))
          input = tail
        } else if name == "begin", let environment = argument(&tail),
          let delimiters = matrixDelimiters[String(environment)],
          let end = tail.range(of: "\\end{" + environment + "}"),
          let cells = matrixCells(tail[..<end.lowerBound]) {
          let rows = cells.map { row in row.map { typeset($0, attributes: attributes, depth: depth + 1) } }
          result.append(grid(rows, font: font, attributes: attributes, delimiters: delimiters))
          input = tail[end.upperBound...]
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

  private static let matrixDelimiters = [
    "matrix": ("", ""), "pmatrix": ("(", ")"), "bmatrix": ("[", "]"),
    "Bmatrix": ("{", "}"), "vmatrix": ("|", "|"), "Vmatrix": ("‖", "‖"),
    "smallmatrix": ("", ""), "cases": ("{", ""), "aligned": ("", ""), "gathered": ("", ""),
  ]

  private static func matrixCells(_ body: Substring) -> [[Substring]]? {
    var rows: [[Substring]] = [[]]
    var cell = body.startIndex
    var index = cell
    var grouping = 0
    while index < body.endIndex {
      let next = body.index(after: index)
      switch body[index] {
      case "\\":
        if next < body.endIndex {
          if body[next] == "\\" && grouping == 0 {
            rows[rows.count - 1].append(body[cell..<index])
            rows.append([])
            cell = body.index(after: next)
            index = cell
            continue
          }
          index = next
        }
      case "{": grouping += 1
      case "}": grouping -= 1
      case "&" where grouping == 0:
        rows[rows.count - 1].append(body[cell..<index])
        cell = next
      default: break
      }
      index = body.index(after: index)
    }
    rows[rows.count - 1].append(body[cell...])
    if rows.count > 1 && rows.last?.count == 1 && rows.last?[0].allSatisfy(\.isWhitespace) == true {
      rows.removeLast()
    }
    guard grouping == 0, rows.count <= 24, rows.allSatisfy({ $0.count <= 24 }) else { return nil }
    return rows
  }

  @MainActor
  private static func grid(
    _ rows: [[NSAttributedString]], font: NSFont, attributes: [NSAttributedString.Key: Any],
    delimiters: (String, String), fraction: Bool = false, boxed: Bool = false
  ) -> NSAttributedString {
    let sizes = rows.map { $0.map { $0.size() } }
    let heights = sizes.map { max(font.pointSize, $0.map(\.height).max() ?? 0) }
    let columns = 0..<(sizes.map(\.count).max() ?? 0)
    let widths = columns.map { column in
      sizes.compactMap { $0.indices.contains(column) ? $0[column].width : nil }.max() ?? 0
    }
    let gap = fraction ? 3.0 : font.pointSize * 0.55
    let contentWidth = widths.reduce(0, +) + gap * CGFloat(max(0, widths.count - 1))
    let inset: CGFloat = boxed ? 3 : 0
    let height = ceil(heights.reduce(0, +) + 3 * CGFloat(max(0, rows.count - 1)) + 2 * inset)
    let delimiterWidth = ceil(font.pointSize * 0.48)
    let leading = delimiters.0.isEmpty ? 2 : delimiterWidth
    let trailing = delimiters.1.isEmpty ? 2 : delimiterWidth
    let width = ceil(contentWidth + leading + trailing)
    let ink = attributes[.foregroundColor] as? NSColor ?? .labelColor
    let image = NSImage(size: NSSize(width: width, height: height), flipped: true) { _ in
      var y = inset
      for (row, cells) in rows.enumerated() {
        var x = leading
        for (column, cell) in cells.enumerated() {
          let size = sizes[row][column]
          cell.draw(at: NSPoint(x: x + (widths[column] - size.width) / 2, y: y + (heights[row] - size.height) / 2))
          x += widths[column] + gap
        }
        y += heights[row] + 3
      }
      if boxed {
        ink.setStroke()
        NSBezierPath(rect: CGRect(x: 0.5, y: 0.5, width: width - 1, height: height - 1)).stroke()
      }
      if fraction {
        ink.setFill()
        NSBezierPath(rect: CGRect(x: 1, y: heights[0] + 1, width: width - 2, height: 1)).fill()
      }
      for (glyph, x) in [(delimiters.0, CGFloat.zero), (delimiters.1, width - trailing)] where !glyph.isEmpty {
        let text = NSAttributedString(string: glyph, attributes: [.font: font, .foregroundColor: ink])
        let size = text.size()
        NSGraphicsContext.saveGraphicsState()
        let transform = AffineTransform(translationByX: x, byY: 0)
        (transform as NSAffineTransform).concat()
        let scale = AffineTransform(scaleByX: delimiterWidth / max(1, size.width), byY: height / size.height)
        (scale as NSAffineTransform).concat()
        text.draw(at: .zero)
        NSGraphicsContext.restoreGraphicsState()
      }
      return true
    }
    let attachment = NSTextAttachment()
    attachment.image = image
    attachment.bounds = CGRect(x: 0, y: (font.pointSize * 0.45 - height) / 2, width: width, height: height)
    let result = NSMutableAttributedString(attachment: attachment)
    result.addAttributes(attributes, range: NSRange(location: 0, length: result.length))
    return result
  }

}
