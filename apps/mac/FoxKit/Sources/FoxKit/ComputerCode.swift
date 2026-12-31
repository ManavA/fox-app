import Foundation

/// What an earlier step put in a variable.
struct ComputerVariable: Equatable, Sendable {
  var place: ComputerPlace?
  var text: String?
}

struct ReadComputerCode {
  var actions = [ComputerAction]()
  var variables = [String: ComputerVariable]()
  var typed = [String]()
  /// Where typed texts stand in the code, counted in Unicode scalars.
  var spans = [Range<Int>]()
  var places = [ComputerPlace]()
}

/// Reads the calls in a computer or browser script by simple rules. Nothing is run.
struct ComputerCodeReader {
  private struct Token {
    enum Kind { case name, text, number, sign }
    let kind: Kind
    let value: String
    let range: Range<Int>
    /// A template with `${}` in it: its value is not known.
    var open = false
  }
  private indirect enum Value {
    case text(String), number(Double), known(ComputerVariable), record([String: Value]), list([Value])

    var words: String? {
      switch self {
      case .text(let text): text
      case .known(let value): value.text
      case .record(let fields): if case .text(let text)? = fields["text"] { text } else { nil }
      default: nil
      }
    }
    var place: ComputerPlace? {
      switch self {
      case .text(let text): ComputerPlace(text)
      case .known(let value): value.place ?? value.text.flatMap(ComputerPlace.init)
      case .record: words.flatMap(ComputerPlace.init)
      default: nil
      }
    }
    var isObject: Bool {
      switch self {
      case .known, .record, .list: true
      default: false
      }
    }
    func json(_ depth: Int = 0) -> JSONValue {
      switch self {
      case .text(let text): return .string(text)
      case .number(let number): return .number(number)
      case .known(let value):
        if depth <= 2, let text = value.text { return .string(text) }
        return .object(value.text.map { ["text": .string($0)] } ?? ["place": .null])
      case .list(let list): return .array(list.map { $0.json(depth + 1) })
      case .record(let fields):
        if depth == 1, let words { return .string(words) }
        return .object(fields.mapValues { $0.json(depth + 1) })
      }
    }
  }

  private var tokens: [Token]
  private var declared = [String: Token]()
  private var got = [ComputerPlace]()
  private var result = ReadComputerCode()

  static func read(_ code: String, _ earlier: [String: ComputerVariable] = [:]) -> ReadComputerCode {
    var reader = ComputerCodeReader(tokens: tokens(code))
    reader.result.variables = earlier
    reader.read(0, reader.tokens.count, 0)
    if reader.result.actions.isEmpty, let place = reader.got.first {
      reader.result.actions.append(.init(.open, place: place))
    }
    return reader.result
  }

  private init(tokens: [Token]) { self.tokens = tokens }

  private static func tokens(_ code: String) -> [Token] {
    let signs = Array(code.unicodeScalars.prefix(20_000))
    var tokens = [Token](), at = 0
    func isName(_ sign: Unicode.Scalar, first: Bool) -> Bool {
      sign == "_" || sign == "$" || sign.properties.isAlphabetic && sign.properties.generalCategory.isLetter
        || !first && sign.properties.numericType != nil
    }
    func isDigit(_ sign: Unicode.Scalar) -> Bool { ("0"..."9").contains(sign) }
    func text(_ range: Range<Int>) -> String {
      var value = String.UnicodeScalarView()
      value.append(contentsOf: signs[range])
      return String(value)
    }
    while at < signs.count, tokens.count < 4_000 {
      let sign = signs[at], next = at + 1 < signs.count ? signs[at + 1] : nil
      if sign.properties.isWhitespace { at += 1; continue }
      if sign == "/", next == "/" {
        while at < signs.count, signs[at] != "\n" { at += 1 }
        continue
      }
      if sign == "/", next == "*" {
        at += 2
        while at < signs.count, !(signs[at] == "*" && at + 1 < signs.count && signs[at + 1] == "/") { at += 1 }
        at = min(signs.count, at + 2)
        continue
      }
      if sign == "\"" || sign == "'" || sign == "`" {
        var end = at + 1
        while end < signs.count, signs[end] != sign, sign == "`" || signs[end] != "\n" {
          end += signs[end] == "\\" ? 2 : 1
        }
        if end < signs.count, signs[end] == sign {
          let inner = text(at + 1..<end)
          tokens.append(Token(kind: .text, value: unescaped(inner), range: at..<end + 1,
            open: sign == "`" && inner.contains("${")))
          at = end + 1
          continue
        }
      }
      var end = at + 1
      if isName(sign, first: true) {
        while end < signs.count, isName(signs[end], first: false) { end += 1 }
        tokens.append(Token(kind: .name, value: text(at..<end), range: at..<end))
      } else if isDigit(sign) {
        while end < signs.count, isDigit(signs[end]) || signs[end] == "_" { end += 1 }
        if end + 1 < signs.count, signs[end] == ".", isDigit(signs[end + 1]) {
          end += 1
          while end < signs.count, isDigit(signs[end]) { end += 1 }
        }
        tokens.append(Token(kind: .number, value: text(at..<end), range: at..<end))
      } else {
        for long in ["??=", "||=", "===", "!==", "=>", "==", "!=", "?."] where text(at..<min(signs.count, at + long.count)) == long {
          end = at + long.count
          break
        }
        tokens.append(Token(kind: .sign, value: text(at..<end), range: at..<end))
      }
      at = end
    }
    return tokens
  }

  private static func unescaped(_ text: String) -> String {
    guard text.contains("\\") else { return text }
    let signs = Array(text.unicodeScalars)
    var out = String.UnicodeScalarView(), at = 0
    func hex(_ range: Range<Int>) -> Unicode.Scalar? {
      guard range.upperBound <= signs.count, !range.isEmpty, signs[range].allSatisfy(\.properties.isASCIIHexDigit) else { return nil }
      return UInt32(String(String.UnicodeScalarView(signs[range])), radix: 16).flatMap(Unicode.Scalar.init)
    }
    while at < signs.count {
      guard signs[at] == "\\", at + 1 < signs.count else { out.append(signs[at]); at += 1; continue }
      let sign = signs[at + 1]
      if sign == "u", at + 2 < signs.count, signs[at + 2] == "{", let end = signs[at...].firstIndex(of: "}"), let value = hex(at + 3..<max(at + 3, end)) {
        out.append(value)
        at = end + 1
      } else if sign == "u", let value = hex(at + 2..<at + 6) {
        out.append(value)
        at += 6
      } else if sign == "x", let value = hex(at + 2..<at + 4) {
        out.append(value)
        at += 4
      } else {
        out.append(["n": "\n", "t": "\t", "r": "\r"][sign] ?? sign)
        at += 2
      }
    }
    return String(out)
  }

  private func token(_ at: Int) -> Token? { tokens.indices.contains(at) ? tokens[at] : nil }
  private func isSign(_ at: Int, _ values: String...) -> Bool {
    guard let token = token(at), token.kind == .sign else { return false }
    return values.contains(token.value)
  }

  /// Where the bracket at `from` closes, or the end when the code was cut.
  private func closing(_ from: Int, _ to: Int) -> Int {
    var depth = 0, at = from
    while at < to {
      if isSign(at, "(", "[", "{") { depth += 1 } else if isSign(at, ")", "]", "}") {
        depth -= 1
        if depth == 0 { return at }
      }
      at += 1
    }
    return to
  }

  private func split(_ from: Int, _ to: Int) -> [(Int, Int)] {
    var parts = [(Int, Int)](), start = from, at = from
    while at < to {
      if isSign(at, "(", "[", "{") { at = closing(at, to) } else if isSign(at, ",") {
        parts.append((start, at))
        start = at + 1
      }
      at += 1
    }
    if start < to { parts.append((start, to)) }
    return parts
  }

  private func value(_ start: Int, _ to: Int, _ depth: Int) -> Value? {
    var from = start
    while let token = token(from), token.kind == .name, token.value == "await" { from += 1 }
    guard from < to, let first = token(from) else { return nil }
    if isSign(from, "{"), closing(from, to) == to - 1 {
      var fields = [String: Value]()
      for (start, end) in split(from + 1, to - 1) {
        guard let key = token(start), key.kind != .sign else { continue }
        fields[key.value] = isSign(start + 1, ":") ? depth > 4 ? nil : value(start + 2, end, depth + 1)
          : end == start + 1 ? value(start, end, depth + 1) : nil
      }
      return .record(fields)
    }
    if isSign(from, "["), closing(from, to) == to - 1 {
      return depth > 4 ? nil : .list(split(from + 1, to - 1).compactMap { value($0.0, $0.1, depth + 1) })
    }
    guard to == from + 1 else { return nil }
    switch first.kind {
    case .text: return first.open ? nil : .text(first.value)
    case .number: return Double(first.value.replacingOccurrences(of: "_", with: "")).map(Value.number)
    case .name: return result.variables[first.value].map(Value.known)
    case .sign: return nil
    }
  }

  private mutating func hide(_ from: Int, _ to: Int, typed text: String?) {
    if let text, !result.typed.contains(text) { result.typed.append(text) }
    for at in from..<min(max(from, to), tokens.count) {
      let token = tokens[at]
      if token.kind == .text, token.open || token.value == text { result.spans.append(token.range) }
      if token.kind == .name, let text, let source = declared[token.value], source.value == text {
        result.spans.append(source.range)
      }
    }
  }

  /// Bases whose calls never act on an app.
  private static let plainBases: Set = ["console", "Math", "JSON", "Array", "Object", "Number", "String"]
  private static let finders = Pattern(
    "^(?:getby|locator|find|query|element|button|link|field|textfield|menuitem|frame|row|cell|tab$)", [])
  private static let getApp: Set = ["getapp", "app", "openapp", "launchapp", "getapplication"]
  private static let appKeys = ["app", "appName", "application", "bundleId", "appId", "app_name", "bundle_id"]

  /// One `base.a().b()` chain from `at`. Answers where it ends and what it stands for.
  private mutating func chain(_ at: Int, _ to: Int, _ depth: Int) -> (Int, ComputerVariable?) {
    let base = tokens[at].value
    var place = result.variables[base].flatMap { Value.known($0).place }
    var finder: String?
    var secret = false
    var next = at + 1
    var call: String? = isSign(next, "(") ? base : nil
    while true {
      if isSign(next, ".", "?.") {
        guard let member = token(next + 1), member.kind == .name else { break }
        next += 2
        call = member.value
        if !isSign(next, "(") {
          if call == "keyboard" || call == "mouse" { finder = nil }
          continue
        }
      }
      if next >= to { break }
      if isSign(next, "[") {
        next = closing(next, to) + 1
        continue
      }
      guard isSign(next, "("), let name = call?.plainName else { break }
      let start = next + 1, end = closing(next, to)
      next = end + 1
      call = nil
      read(start, end, depth + 1)
      if Self.plainBases.contains(base) { continue }
      let args = split(start, end).map { value($0.0, $0.1, 0) }
      let record = args.lazy.compactMap { arg -> [String: Value]? in
        if case .record(let fields)? = arg { fields } else { nil }
      }.first
      let named = Self.appKeys.lazy.compactMap { record?[$0] }.first.flatMap(\.place)
      let first = args.first ?? nil
      if Self.getApp.contains(name) {
        guard let found = first?.place ?? named else { continue }
        place = found
        result.places.append(found)
        if name == "openapp" || name == "launchapp" { result.actions.append(.init(.open, place: found)) } else { got.append(found) }
        continue
      }
      if Self.finders.matches(name), ComputerWords.kinds[name] == nil {
        let texts = args.compactMap { $0?.words }
        let names = [record?["name"]?.words, record?["hasText"]?.words] + texts.reversed().map(Optional.some)
        finder = names.lazy.compactMap { ComputerWords.label($0.map(JSONValue.string)) }.first ?? finder
        secret = secret || (texts + [record?["name"]?.words].compactMap { $0 }).contains(where: ComputerWords.isPrivate)
        continue
      }
      guard var done = ComputerWords.action(name, args.map { $0?.json() }, finder: finder, secret: secret) else { continue }
      let givesApp = (base == "sky" || first?.place != nil && first?.isObject == true)
        && [.read, .look, .open].contains(done.action.kind)
      let around = named ?? done.place ?? place ?? (givesApp ? first?.place : nil)
      if done.action.kind == .type { hide(start, end, typed: done.typed) }
      if done.action.kind == .open {
        guard let around else { continue }
        place = around
      }
      if let around { result.places.append(around) }
      done.action.place = around
      result.actions.append(done.action)
    }
    return (next, place.map { ComputerVariable(place: $0) })
  }

  private mutating func read(_ from: Int, _ to: Int, _ depth: Int) {
    guard depth <= 24 else { return }
    var at = from
    while at < to {
      guard let token = token(at) else { return }
      if token.kind != .name || isSign(at - 1, ".") { at += 1; continue }
      var name = at
      if token.value == "globalThis" || token.value == "window", isSign(at + 1, "."), self.token(at + 2)?.kind == .name {
        name = at + 2
      }
      if isSign(name + 1, "=", "??=", "||=") {
        var start = name + 2
        while self.token(start)?.value == "await" || isSign(start, "(") { start += 1 }
        guard start < to, let value = self.token(start) else { return }
        let key = tokens[name].value
        if value.kind == .text {
          if value.open { result.variables[key] = nil } else {
            result.variables[key] = ComputerVariable(text: value.value)
            declared[key] = value
          }
          at = start + 1
        } else if value.kind == .name, value.value != "function", value.value != "async" {
          let known = result.variables[value.value]
          let (end, found) = chain(start, to, depth)
          if let copied = end == start + 1 ? known : found { result.variables[key] = copied } else if isSign(name + 1, "=") {
            result.variables[key] = nil
          }
          at = end
        } else { at = start }
        continue
      }
      if name != at {
        at = max(chain(name, to, depth).0, at + 1)
      } else if isSign(at + 1, ".", "?.", "(") {
        at = chain(at, to, depth).0
      } else { at += 1 }
    }
  }
}

extension Unicode.GeneralCategory {
  fileprivate var isLetter: Bool {
    [.uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter].contains(self)
  }
}
