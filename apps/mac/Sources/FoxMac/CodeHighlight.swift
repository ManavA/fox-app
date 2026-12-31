import AppKit
import FoxKit

extension Style {
  func highlight(_ input: String, language: String, inlineShell: Bool = false)
    -> NSAttributedString
  {
    let source = input.monospacedTextPresentation
    let value = NSMutableAttributedString(
      string: source,
      attributes: [
        .font: font(-1, mono: true), .foregroundColor: code["foreground"] ?? text,
      ])
    let range = NSRange(location: 0, length: value.length)
    let language =
      language.lowercased().split(whereSeparator: \.isWhitespace).first.map(String.init) ?? ""
    if Self.shellLanguages.contains(language) {
      highlightShell(source, value, range, inline: inlineShell)
    } else if ["diff", "patch"].contains(language) {
      (source as NSString).enumerateSubstrings(in: range, options: .byLines) {
        line, lineRange, _, _ in
        guard let line else { return }
        let color =
          line.hasPrefix("+++") || line.hasPrefix("---")
          ? code["type"]
          : line.hasPrefix("+")
            ? codeAdded
            : line.hasPrefix("-")
              ? codeRemoved
              : line.hasPrefix("@@") ? code["keyword"] : code["foreground"]
        value.addAttribute(.foregroundColor, value: color ?? text, range: lineRange)
      }
    } else if let grammar = Self.grammars[language] {
      let input = source as NSString
      grammar.tokens.enumerateMatches(in: source, range: range) { match, _, _ in
        guard let match else { return }
        for (index, role) in grammar.roles.enumerated() {
          let token = match.range(at: index + 1)
          guard token.location != NSNotFound else { continue }
          let color: String
          if role == "identifier" {
            let word = input.substring(with: token)
            let next = token.location + token.length
            let previous = token.location > 0 ? input.character(at: token.location - 1) : 0
            if grammar.keywords.contains(word) {
              color = "keyword"
            } else if grammar.types.contains(word) {
              color = "type"
            } else if grammar.builtins.contains(word) {
              color = "variable.builtin"
            } else if previous == 46 {
              color = "property"
            } else if next < input.length && input.character(at: next) == 40 {
              color = "function"
            } else if word.first?.isUppercase == true {
              color = "type"
            } else {
              color = "variable"
            }
          } else {
            color = role
          }
          if let ink = code[color] {
            value.addAttribute(.foregroundColor, value: ink, range: token)
          }
          break
        }
      }
    }
    return value
  }

  private static let shellLanguages: Set<String> = [
    "sh", "bash", "zsh", "shell", "console", "fish", "shellsession",
  ]
  private static let shellTokens = try! NSRegularExpression(
    pattern:
      #"(#[^\r\n]*)|("(?:\\.|[^"\\])*"|'[^']*'|`[^`]*`)|(\$(?:\{[^}\r\n]*\}|[\w@*#?$!\-]+))|(--?[A-Za-z0-9][\w-]*)|([&|;<>]+|[()=])|([^\s&|;<>()=$"'`]+)|(\n)"#
  )
  private static let shellVariables = try! NSRegularExpression(
    pattern:
      #"\\.|\$(?:\{[^}]*\}|[\w@*#?$!\-]+)"#)

  private func highlightShell(
    _ source: String, _ value: NSMutableAttributedString, _ range: NSRange, inline: Bool
  ) {
    let input = source as NSString
    var position = 0
    var pendingAssignment = false
    let starters: Set<String> = [
      "if", "then", "else", "elif", "while", "until", "do", "!", "command", "sudo", "env", "time",
      "exec",
    ]
    Self.shellTokens.enumerateMatches(in: source, range: range) { match, _, _ in
      guard let match else { return }
      func paint(_ role: String, _ token: NSRange) {
        if let color = code[role] {
          value.addAttribute(.foregroundColor, value: color, range: token)
        }
      }
      let token = input.substring(with: match.range)
      switch (1...7).first(where: { match.range(at: $0).location != NSNotFound }) {
      case 1: paint("comment", match.range)
      case 2:
        paint("string", match.range)
        if token.hasPrefix("\"") || token.hasPrefix("`") {
          Self.shellVariables.enumerateMatches(in: source, range: match.range) { variable, _, _ in
            if let variable {
              paint(
                input.character(at: variable.range.location) == 36 ? "variable" : "string.escape",
                variable.range)
            }
          }
        }
      case 3: paint("variable", match.range)
      case 4: paint("attribute", match.range)
      case 5:
        paint("operator", match.range)
        if token.contains(where: { "&|;(".contains($0) }) { position = 0 }
      case 6:
        let end = NSMaxRange(match.range)
        if position == 0, end < input.length, input.character(at: end) == 61 {
          paint("variable", match.range)
          pendingAssignment = true
        } else if pendingAssignment {
          paint("string", match.range)
        } else if position == 0 && starters.contains(token) {
          paint("keyword", match.range)
        } else if position == 0 {
          paint(inline ? "property" : "function", match.range)
          position = 1
        } else if inline, Double(token) != nil {
          paint("number", match.range)
          position = 2
        } else if token.contains("/") || token.hasPrefix("~") || token.contains(".") {
          paint(inline ? "type" : "string", match.range)
          position = 2
        } else if position == 1 {
          paint("keyword", match.range)
          position = 2
        }
      case 7: position = 0
      default: break
      }
      if pendingAssignment, let next = UnicodeScalar(endCharacter(input, match.range)),
        CharacterSet.whitespacesAndNewlines.contains(next)
      {
        pendingAssignment = false
      }
    }
  }

  private func endCharacter(_ input: NSString, _ range: NSRange) -> UInt16 {
    let end = NSMaxRange(range)
    return end < input.length ? input.character(at: end) : 32
  }
}

private struct CodeGrammar {
  let tokens: NSRegularExpression
  let roles: [String]
  let keywords, types, builtins: Set<String>

  init(
    comments: String, keywords: String = "", types: String = "", builtins: String = "",
    extra: [(String, String)] = [], identifiers: Bool = true
  ) {
    let rules =
      [("comment", comments)] + extra + [
        (
          "string",
          #""{3}[\s\S]*?"{3}|'''[\s\S]*?'''|"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|`(?:\\.|[^`\\])*`"#
        ),
        (
          "number", #"\b(?:0[xX][\da-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?)\b"#
        ),
      ] + (identifiers ? [("identifier", #"[\p{L}_$][\p{L}\p{N}_$]*"#)] : []) + [
        ("operator", #"[+*/%=&|!<>~^?-]+"#), ("punctuation", #"[{}\[\](),;:.]"#),
      ]
    roles = rules.map(\.0)
    tokens = try! NSRegularExpression(
      pattern: rules.map { "(" + $0.1 + ")" }.joined(separator: "|"))
    self.keywords = Set(keywords.split(separator: " ").map(String.init))
    self.types = Set(types.split(separator: " ").map(String.init))
    self.builtins = Set(builtins.split(separator: " ").map(String.init))
  }
}

extension Style {
  private static let grammars: [String: CodeGrammar] = {
    let c = #"//[^\r\n]*|/\*[\s\S]*?(?:\*/|$)"#
    let hash = #"#[^\r\n]*"#
    let key = #""(?:\\.|[^"\\\r\n])*"(?=\s*:)"#
    let js = CodeGrammar(
      comments: c,
      keywords:
        "abstract as async await break case catch class const continue debugger declare default delete do else enum export extends false finally for from function get if implements import in infer instanceof interface keyof let module namespace new null of private protected public readonly return satisfies set static super switch throw true try type typeof var void while with yield",
      types: "any bigint boolean never number object string symbol undefined unknown",
      builtins:
        "Array ArrayBuffer BigInt Boolean Date Error Function JSON Map Math Number Object Promise Proxy Reflect RegExp Set String Symbol WeakMap WeakSet console document globalThis parseFloat parseInt process require window",
      extra: [
        ("property", #"(?<![\w$])[\p{L}_$][\w$]*(?=\s*\??:(?!:))"#), ("attribute", #"@[\w$]+"#),
      ])
    let swift = CodeGrammar(
      comments: c,
      keywords:
        "actor as associatedtype async await break case catch class continue defer deinit do else enum extension false fileprivate for func guard if import in init inout internal is let mutating nil nonisolated open operator override private protocol public repeat return self some static struct subscript super switch throw throws true try typealias var where while",
      types: "Any AnyObject Bool Character Double Float Int String UInt Void",
      builtins: "Array Dictionary Optional Result Set assertionFailure fatalError print",
      extra: [("attribute", #"[@#]\w+"#)])
    let python = CodeGrammar(
      comments: hash,
      keywords:
        "and as assert async await break case class continue def del elif else except False finally for from global if import in is lambda match None nonlocal not or pass raise return True try while with yield",
      types: "bool bytes dict float int list object set str tuple",
      builtins:
        "Exception abs all any enumerate len max min open print range self sorted sum super type zip",
      extra: [("attribute", #"@[\w.]+"#)])
    let rust = CodeGrammar(
      comments: c,
      keywords:
        "as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self static struct super trait true type unsafe use where while",
      types: "bool char f32 f64 i8 i16 i32 i64 i128 isize str u8 u16 u32 u64 u128 usize",
      builtins: "Box None Ok Err Option Result Some String Vec",
      extra: [("function", #"\b\w+(?=!\s*[(\[{])"#), ("attribute", #"#\!?\[[^\]\r\n]*\]"#)])
    let go = CodeGrammar(
      comments: c,
      keywords:
        "break case chan const continue default defer else fallthrough false for func go goto if import interface map nil package range return select struct switch true type var",
      types:
        "any bool byte comparable error float32 float64 int int32 int64 rune string uint uint64 uintptr",
      builtins:
        "append cap clear close copy delete len make max min new panic print println recover")
    let json = CodeGrammar(comments: c, keywords: "true false null", extra: [("property", key)])
    let html = CodeGrammar(
      comments: #"<!--[\s\S]*?(?:-->|$)"#,
      extra: [
        ("tag", #"</?[A-Za-z][\w:-]*|/?>"#), ("attribute", #"\b[\w:-]+(?=\s*=)"#),
        ("string.escape", #"&(?:#\w+|\w+);"#),
      ], identifiers: false)
    let css = CodeGrammar(
      comments: #"/\*[\s\S]*?(?:\*/|$)"#,
      extra: [
        ("keyword", #"@[\w-]+|!important\b"#), ("property", #"(?<![\w-])[\w-]+(?=\s*:)"#),
        ("variable", #"--[\w-]+"#), ("type", #"[.#][\w-]+"#),
      ])
    let yaml = CodeGrammar(
      comments: hash, keywords: "true false null yes no on off",
      extra: [
        ("property", #"(?m:^[ \t]*(?:- +)?[^\s,\[\]{}:#][^\r\n,\[\]{}:#]*?(?=\s*:(?:\s|$)))"#),
        ("variable", #"[&*][\w-]+"#), ("tag", #"!\S+"#),
      ])
    let markdown = CodeGrammar(
      comments: #"<!--[\s\S]*?(?:-->|$)"#,
      extra: [
        ("keyword", #"(?m:^\s*#{1,6}\s[^\r\n]*)|\*\*[^*]+\*\*"#),
        ("property", #"!?\[[^\]\r\n]*\]\([^\)\r\n]*\)"#),
      ], identifiers: false)
    return [
      "ts": js, "tsx": js, "typescript": js, "js": js, "jsx": js, "javascript": js,
      "mjs": js, "cjs": js, "swift": swift, "python": python, "py": python,
      "rust": rust, "rs": rust, "go": go, "golang": go, "json": json, "jsonc": json,
      "html": html, "xml": html, "css": css, "yaml": yaml, "yml": yaml,
      "markdown": markdown, "md": markdown,
    ]
  }()
}
