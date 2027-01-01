import AppKit
import CFoxHighlights
import FoxKit

extension Style {
  nonisolated static func highlightLanguage(forPath path: String) -> String {
    let name = (path as NSString).lastPathComponent.lowercased()
    if name == "dockerfile" || name.hasPrefix("dockerfile.") ||
      name == "containerfile" || name.hasPrefix("containerfile.")
    {
      return "dockerfile"
    }
    switch name {
    case "makefile", "gnumakefile": return "makefile"
    case ".bashrc", ".bash_profile", ".zshrc", ".zprofile", ".profile": return "shell"
    case ".env": return "dotenv"
    default: return (name as NSString).pathExtension
    }
  }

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
      language.lowercased().split(whereSeparator: \.isWhitespace).first.map(String.init)
      ?? Self.inferredLanguage(source)
    if language == "git-status" {
      return capturedOutput(source, on: canvas)
    } else if language == "shell-transcript" {
      return highlightShellTranscript(source, background: value)
    } else if Self.shellLanguages.contains(language) {
      highlightShell(source, value, range, language: language, inline: inlineShell)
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
    } else if let lexer = highlightLanguages[language] {
      let colors = Self.lexerRoles.map { role in role.flatMap { code[$0] } }
      Self.withLexedTokens(source, language: lexer, length: value.length) { token, role in
        if role < colors.count, let color = colors[role] {
          value.addAttribute(.foregroundColor, value: color, range: token)
        }
      }
    }
    return value
  }

  private static let jsonStart = try! NSRegularExpression(
    pattern: #"^(?:\[\s*)?\{\s*"(?:\\.|[^"\\\r\n])*"\s*:"#)
  private static let htmlStart = try! NSRegularExpression(
    pattern: #"(?i)^<(a|article|body|button|div|form|head|main|p|pre|script|section|span|style|table|ul)\b[^>]*>"#)

  private static func inferredLanguage(_ source: String) -> String {
    let start = source.drop(while: \.isWhitespace)
    let prefix = String(start.prefix(512))
    let range = NSRange(location: 0, length: prefix.utf16.count)
    if shellPrompt.firstMatch(in: prefix, range: range) != nil { return "shell-transcript" }
    if prefix.hasPrefix("On branch ") || prefix.hasPrefix("HEAD detached ") {
      let sections = ["Changes to be committed:", "Changes not staged for commit:", "Untracked files:", "Unmerged paths:"]
      if prefix.split(whereSeparator: \.isNewline).contains(where: { sections.contains(String($0)) }) {
        return "git-status"
      }
    }
    if prefix.hasPrefix("diff --git ") ||
      prefix.hasPrefix("--- ") && prefix.contains("\n+++ ") && prefix.contains("\n@@ ")
    {
      return "diff"
    }
    if prefix.hasPrefix("{") || prefix.hasPrefix("["),
      jsonStart.firstMatch(in: prefix, range: range) != nil
    {
      return "json"
    }
    if prefix.hasPrefix("#!") {
      let words = prefix.dropFirst(2).prefix(while: { !$0.isNewline }).split(whereSeparator: \.isWhitespace)
      if let first = words.first {
        let executable = (String(first) as NSString).lastPathComponent
        let interpreter = executable == "env"
          ? words.dropFirst().first { !$0.hasPrefix("-") }.map(String.init) : executable
        switch interpreter {
        case "bash", "dash", "ksh", "sh", "zsh": return "shell"
        case "fish", "python", "ruby", "perl", "awk": return interpreter ?? "text"
        case "python2", "python3": return "python"
        case "node", "bun", "deno": return "javascript"
        default: break
        }
      }
    }
    if prefix.hasPrefix("<") {
      let lower = prefix.lowercased()
      if lower.hasPrefix("<!doctype html") || lower.hasPrefix("<html>") || lower.hasPrefix("<html ") {
        return "html"
      }
      if lower.hasPrefix("<?xml ") { return "xml" }
      if let match = htmlStart.firstMatch(in: prefix, range: range) {
        let tag = (prefix as NSString).substring(with: match.range(at: 1))
        if start.range(of: "</\(tag)>", options: .caseInsensitive) != nil { return "html" }
      }
    }
    return "text"
  }

  private static let shellPrompt = try! NSRegularExpression(pattern: #"^[ \t]*\$[ \t]+(?=\S)"#)

  private func highlightShellTranscript(_ source: String, background: NSAttributedString) -> NSAttributedString {
    let value = NSMutableAttributedString(attributedString: background)
    var outputStart = 0
    func paintOutput(before end: Int) {
      let range = NSRange(location: outputStart, length: end - outputStart)
      guard range.length > 0 else { return }
      let output = capturedOutput((source as NSString).substring(with: range), on: canvas)
      guard output.length == range.length else { return }
      let plain = text.readable(on: [canvas])
      output.enumerateAttributes(in: NSRange(location: 0, length: output.length)) { attributes, span, _ in
        var attributes = attributes
        attributes.removeValue(forKey: .font)
        if attributes[.foregroundColor] as? NSColor == plain {
          attributes.removeValue(forKey: .foregroundColor)
        }
        value.addAttributes(attributes, range: NSRange(location: outputStart + span.location, length: span.length))
      }
    }
    (source as NSString).enumerateSubstrings(in: NSRange(location: 0, length: value.length), options: .byLines) {
      line, lineRange, enclosingRange, _ in
      guard let line, let prompt = Self.shellPrompt.firstMatch(in: line,
        range: NSRange(location: 0, length: lineRange.length)) else { return }
      paintOutput(before: lineRange.location)
      let command = NSRange(location: lineRange.location + prompt.range.length,
        length: lineRange.length - prompt.range.length)
      let highlighted = highlight((source as NSString).substring(with: command), language: "shell")
      value.replaceCharacters(in: command, with: highlighted)
      outputStart = NSMaxRange(enclosingRange)
    }
    paintOutput(before: value.length)
    return value
  }

  private static let quotedShellExpansion = try! NSRegularExpression(
    pattern: #"\\[^\r\n]|(\$(?:\{)?(?:[A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!\-]))"#)

  private static let shellLanguages: Set<String> = [
    "sh", "bash", "zsh", "shell", "shellscript", "console", "fish", "shellsession",
  ]
  private static let shellTokens = try! NSRegularExpression(
    pattern:
      #"(#[^\r\n]*)|("(?:\\.|[^"\\])*"|'[^']*'|`[^`]*`)|(\$(?:\{[^}\r\n]*\}|[\w@*#?$!\-]+))|(--?[A-Za-z0-9][\w-]*)|([&|;<>]+|[()=])|([^\s&|;<>()=$"'`]+)|(\n)"#
  )
  private static let shellWrappers: Set<String> = ["command", "sudo", "env", "time", "exec"]
  private static let shellStarters: Set<String> = ["if", "then", "else", "elif", "while", "until", "do", "!"]
  private static let wrapperOptionsWithValue: [String: Set<String>] = [
    "sudo": ["-u", "--user", "-g", "--group", "-h", "--host", "-p", "--prompt", "-C", "--close-from",
      "-R", "--chroot", "-D", "--chdir", "-r", "--role", "-t", "--type"],
    "env": ["-u", "--unset", "-C", "--chdir", "-S", "--split-string"],
    "exec": ["-a"],
  ]

  private func highlightShell(
    _ source: String, _ value: NSMutableAttributedString, _ range: NSRange, language: String,
    inline: Bool
  ) {
    let input = source as NSString
    var protected: [NSRange] = []
    func paint(_ role: String, _ token: NSRange) {
      if let color = code[role] {
        value.addAttribute(.foregroundColor, value: color, range: token)
      }
    }
    if let lexer = highlightLanguages[language == "fish" ? "fish" : "bash"] {
      Self.withLexedTokens(source, language: lexer, length: value.length) { token, role in
        // Retain the lexer’s quote, comment and here-document boundaries while
        // assigning distinct roles to words the lexer groups as arguments.
        switch role {
        case 4, 5, 44...48:
          if let color = Self.lexerRoles[role] { paint(color, token) }
          protected.append(token)
        case 58...60 where input.character(at: token.location) == 36:
          paint("variable", token)
          protected.append(token)
        default: break
        }
      }
    }

    var protectedIndex = 0
    var position = 0
    var wrapper: String?
    var optionValue = false
    var optionAssignment = false
    var pendingAssignment = false
    Self.shellTokens.enumerateMatches(in: source, range: range) { match, _, _ in
      guard let match else { return }
      let token = input.substring(with: match.range)
      while protectedIndex < protected.count,
        NSMaxRange(protected[protectedIndex]) <= match.range.location
      {
        protectedIndex += 1
      }
      let hasLexicalColor = protectedIndex < protected.count &&
        protected[protectedIndex].location < NSMaxRange(match.range)
      switch (1...7).first(where: { match.range(at: $0).location != NSNotFound }) {
      case 1:
        if !hasLexicalColor { paint("comment", match.range) }
      case 2, 3:
        if !hasLexicalColor { paint(token.hasPrefix("$") ? "variable" : "string", match.range) }
        if token.first?.asciiValue == 34,
          !hasLexicalColor || protected[protectedIndex].location == match.range.location {
          Self.quotedShellExpansion.enumerateMatches(in: source, range: match.range) { expansion, _, _ in
            if let span = expansion?.range(at: 1), span.location != NSNotFound { paint("variable", span) }
          }
        }
        optionValue = false
        optionAssignment = false
      case 4:
        if !hasLexicalColor {
          paint("attribute", match.range)
          optionValue = wrapper.flatMap { Self.wrapperOptionsWithValue[$0] }?.contains(token) == true
          optionAssignment = endCharacter(input, match.range) == 61
        }
      case 5:
        if !hasLexicalColor {
          paint("operator", match.range)
          if token.contains(where: { "&|;(".contains($0) }) {
            position = 0
            wrapper = nil
            optionValue = false
          }
        }
      case 6:
        if !hasLexicalColor {
          if optionValue || optionAssignment {
            paint("string", match.range)
            optionValue = false
            optionAssignment = false
          } else if position == 0, endCharacter(input, match.range) == 61 {
            paint("variable", match.range)
            pendingAssignment = true
          } else if pendingAssignment {
            paint("string", match.range)
          } else if position == 0 && Self.shellWrappers.contains(token) {
            paint("keyword", match.range)
            wrapper = token
          } else if position == 0 && Self.shellStarters.contains(token) {
            paint("keyword", match.range)
          } else if position == 0 {
            paint(inline ? "property" : "function", match.range)
            position = 1
            wrapper = nil
          } else if Double(token) != nil {
            paint("number", match.range)
            position = 2
          } else if token.contains("/") || token.hasPrefix("~") || token.contains(".") {
            paint("type", match.range)
            position = 2
          } else if position == 1 {
            paint("keyword", match.range)
            position = 2
          }
        }
      case 7:
        if match.range.location == 0 || input.character(at: match.range.location - 1) != 92 {
          position = 0
          wrapper = nil
          optionValue = false
          optionAssignment = false
        }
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

extension Style {
  // The C lexer reuses its instance and owns the record buffer until the next call.
  private static let lexerLock = NSLock()

  private static func withLexedTokens(
    _ source: String, language: UInt8, length: Int, visit: (NSRange, Int) -> Void
  ) {
    guard length > 0 else { return }
    lexerLock.withLock {
      let bytes = source.utf8
      bytes.withContiguousStorageIfAvailable { utf8 in
        readTokens(utf8, language: language, length: length, visit: visit)
      } ?? Array(bytes).withUnsafeBufferPointer { utf8 in
        readTokens(utf8, language: language, length: length, visit: visit)
      }
    }
  }

  private static func readTokens(
    _ utf8: UnsafeBufferPointer<UInt8>, language: UInt8, length: Int, visit: (NSRange, Int) -> Void
  ) {
    var records: UnsafePointer<UInt32>?
    let count = t3_highlights_tokenize(utf8.baseAddress, utf8.count, language, &records)
    guard let records, count > 0, count.isMultiple(of: 2) else { return }
    var start = 0
    for i in stride(from: 0, to: Int(count), by: 2) {
      let end = Int(records[i])
      guard end >= start, end <= length else { return }
      let role = records[i + 1]
      if role != UInt32.max, end > start {
        visit(NSRange(location: start, length: end - start), Int(role))
      }
      start = end
    }
  }

  // Token IDs are ordered as in @pierre/highlights 0.5.0 token-types.js.
  // Map them to the Fox theme roles, including themes with a small code palette.
  private static let lexerRoles: [String?] = [
    nil, "attribute", "attribute", "keyword", "comment", "comment", "variable.builtin", "variable.builtin",
    "type", nil, nil, nil, "keyword", "keyword", "function", "function",
    "function", "keyword", "keyword", "keyword", "keyword", "operator", "attribute", "type",
    "number", "operator", nil, "keyword", nil, "property", "property", "punctuation",
    "punctuation", "punctuation", "punctuation", "punctuation", "punctuation", "punctuation", "keyword", "punctuation",
    "operator", "type", "type", "type", "string", "string.escape", "string.escape", "string.escape",
    "string", "tag", "keyword", "tag", nil, "string", "keyword", "type",
    "type", "type", "variable", "variable", "variable.builtin", "type", "comment", "comment",
    "property", "string", "type", "tag", "type", "variable", "type",
  ]
}
