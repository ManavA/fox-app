import Foundation

/// Specific formats precede general log levels. Each line takes the first matching rule.
struct CapturedOutputScan {
  enum Kind: String, CaseIterable {
    case rust, swift, python, go, java, pytest, cargoTest, jest, compiler, gitStatus, table, status, stack
  }

  enum Tone {
    case error, warning, pass, info

    init(_ word: String) {
      switch word.lowercased() {
      case "error", "fatal", "fail", "failed", "failure", "not ok", "panic", "✗", "✘", "×", "d": self = .error
      case "warn", "warning", "pending", "modified", "m", "r", "u": self = .warning
      case "pass", "passed", "success", "succeeded", "ok", "✓", "✔", "a", "c": self = .pass
      default: self = .info
      }
    }
  }

  struct Match {
    let kind: Kind
    let tone: Tone
    let token: NSRange?
    let timestamp: NSRange?
    let location: TranscriptFileLink?
    let locationRange: NSRange?
    let marksSource: Bool
  }

  private struct Rule {
    let kind: Kind
    let expression: NSRegularExpression
    let tone: Tone?
    let marksSource: Bool

    init(_ kind: Kind, _ pattern: String, tone: Tone? = nil, marksSource: Bool = false) {
      self.kind = kind
      self.expression = try! NSRegularExpression(pattern: pattern)
      self.tone = tone
      self.marksSource = marksSource
    }
  }

  private static let rustLocation = Rule(.rust,
    #"^[ \t]*-->[ \t]+(?<path>[^\r\n]+\.rs:\d+(?::\d+)?)[ \t]*$"#, marksSource: true)

  private static let rules: [Rule] = [
    Rule(.rust, #"^(?<token>error\[E\d{4}\]|error|warning)(?=:)"#),
    rustLocation,
    Rule(.swift, #"^[ \t]*(?<path>[^:\r\n]+\.swift:\d+(?::\d+)?):[ \t]+(?<token>(?i:error|warning))\b"#, marksSource: true),
    Rule(.python, #"^(?<token>Traceback) \(most recent call last\):$"#, tone: .error),
    Rule(.python, #"^[ \t]+File "(?<file>[^"\r\n]+\.py)", line (?<line>\d+)(?:, in .*)?$"#, tone: .error),
    Rule(.python, #"^(?<token>(?:[A-Za-z_]\w*\.)*(?:[A-Za-z_]\w*)?(?:Error|Exception)|KeyboardInterrupt|SystemExit):"#, tone: .error),
    Rule(.go, #"^[ \t]*(?<path>(?:[^:\s]+|(?:\.{1,2}/|/)[^:\r\n]+)\.go:\d+:\d+):[ \t]+\S"#, tone: .error, marksSource: true),
    Rule(.go, #"^(?<token>panic): "#, tone: .error),
    Rule(.java, #"^[ \t]*(?<path>[^:\r\n]+\.java:\d+):[ \t]+(?<token>(?i:error|warning))\b"#, marksSource: true),
    Rule(.java, #"^(?<token>Exception in thread) "[^"\r\n]+" [\w.$]+"#, tone: .error),
    Rule(.java, #"^[ \t]+at [\w.$/]+\((?<path>[\w$]+\.java:\d+)\)"#, tone: .error),
    Rule(.pytest, #"^=+[ \t]+(?<token>FAILURES|ERRORS|short test summary info)[ \t]+=+$"#, tone: .info),
    Rule(.pytest, #"^(?<token>FAILED|ERROR) \S+\.py::\S+"#),
    Rule(.pytest, #"^[ \t]*(?<path>[^:\r\n]+\.py:\d+):[ \t]+(?<token>[A-Za-z_]+(?:Error|Exception))\b"#,
      tone: .error, marksSource: true),
    Rule(.cargoTest, #"^test [\w:]+ \.\.\. (?<token>ok|FAILED|ignored)(?=,|$)"#),
    Rule(.cargoTest, #"^test result: (?<token>ok|FAILED)\. \d+ passed;"#),
    Rule(.jest, #"^[ \t]*(?<token>PASS|FAIL)[ \t]+\S*\.(?:test|spec)\.[cm]?[jt]sx?(?=\s|$)"#),
    Rule(.jest, #"^[ \t]*(?<token>●)[ \t]+\S"#, tone: .error),
    Rule(.compiler, #"^[ \t]*(?<path>(?:[A-Za-z]:)?[^:\r\n]+\.[A-Za-z0-9_]+:\d+(?::\d+)?):?[ \t]+(?:fatal[ \t]+)?(?<token>(?i:error|warning))\b"#,
      marksSource: true),
    Rule(.compiler, #"^[ \t]*(?<file>[^()\r\n]+\.[A-Za-z0-9_]+)\((?<line>\d+),[ \t]*\d+\):[ \t]+(?<token>(?i:error|warning))\b"#,
      marksSource: true),
    Rule(.gitStatus, #"^(?<token>[ MADRCU?!]{2})(?<=\?\?|!!|[MADRCU][ MADRCU]| [MADRCU]) \S"#),
    Rule(.table, #"^(?<token>[A-Z][A-Za-z_0-9]*(?:[ \t]{2,}[A-Z][A-Za-z_0-9]*)+|\|[^|\r\n]+(?:\|[^|\r\n]+)+\|)[ \t]*$"#,
      tone: .info),
    Rule(.status, #"^(?:(?<timestamp>\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?)[ \t]+)?\[?(?<token>TRACE|DEBUG|INFO|WARN(?:ING)?|ERROR|FATAL|FAIL(?:ED|URE)?|PASS(?:ED)?|SUCCESS|SUCCEEDED|PENDING|SKIPPED|ok|not ok|[✓✔✗✘×])[\uFE0E\uFE0F]?(?=\]|\s|:|$)"#),
    Rule(.stack, #"^[ \t]*at[ \t]+[^\r\n]*?(?<path>(?:[A-Za-z]:)?[^\s():]+\.[A-Za-z0-9_]+:\d+(?::\d+)?)(?=[)\s]|$)"#),
  ]

  static let lineLimit = 2_048
  static let checkLimit = 250_000

  static func line(after range: NSRange, in text: NSString) -> String? {
    let start = NSMaxRange(range)
    guard start < text.length else { return nil }
    let next = text.lineRange(for: NSRange(location: start, length: 0))
    guard next.length <= lineLimit else { return nil }
    return text.substring(with: next).trimmingCharacters(in: .newlines)
  }

  private var rust: Tone?
  private var python = false
  private var jest = false
  private var tableBody = false

  mutating func match(_ line: String, followedBy nextLine: @autoclosure () -> String? = nil) -> Match? {
    let previousRust = rust
    rust = nil
    guard line.utf16.count <= Self.lineLimit else {
      python = false
      tableBody = false
      jest = false
      return nil
    }
    if tableBody, !line.hasPrefix("|"), !line.contains("  "), !line.contains("\t") { tableBody = false }
    if line.first?.isWhitespace == false { jest = false }
    let text = line as NSString
    let range = NSRange(location: 0, length: text.length)
    for rule in Self.rules {
      guard let found = rule.expression.firstMatch(in: line, range: range) else { continue }
      func capture(_ name: String) -> NSRange? {
        let span = found.range(withName: name)
        return span.location == NSNotFound ? nil : span
      }
      if rule.kind == .table {
        guard !tableBody, let next = nextLine(), next.utf16.count <= Self.lineLimit,
          line.hasPrefix("|") ? next.hasPrefix("|") && next.contains("---")
            : next.contains("  ") || next.contains("\t") else { continue }
        tableBody = true
      }
      let token = capture("token")
      let word = token.map(text.substring(with:)) ?? ""
      let path = capture("path")
      if rule.kind == .rust {
        if path != nil {
          guard previousRust != nil else { continue }
        } else {
          if !word.hasPrefix("error[") {
            guard let next = nextLine(), next.utf16.count <= Self.lineLimit,
              Self.rustLocation.expression.firstMatch(in: next,
                range: NSRange(location: 0, length: next.utf16.count)) != nil else { continue }
          }
          rust = word.hasPrefix("error") ? .error : .warning
        }
      }
      if rule.kind == .jest {
        if word == "●" { guard jest else { continue } }
        else { jest = word == "FAIL" }
      }
      if rule.kind == .python {
        if word == "Traceback" { python = true }
        else { guard python else { continue } }
        if token != nil, word != "Traceback" { python = false }
      } else if rule.kind != .gitStatus, !word.isEmpty {
        python = false
      }
      let file = capture("file")
      let number = capture("line")
      let locationText = path.map(text.substring(with:)) ?? file.flatMap { file in
        number.map { text.substring(with: file) + ":" + text.substring(with: $0) }
      }
      let location = locationText.flatMap { TranscriptFileLink($0) }
      let locationRange = path ?? file.flatMap { file in number.map { NSUnionRange(file, $0) } }
      let code = rule.kind == .gitStatus ? word.trimmingCharacters(in: .whitespaces).first.map(String.init) ?? "" : word
      return Match(kind: rule.kind, tone: previousRust.flatMap { rule.kind == .rust && path != nil ? $0 : nil }
        ?? rule.tone ?? Tone(code), token: token, timestamp: capture("timestamp"), location: location, locationRange: locationRange,
        marksSource: rule.marksSource)
    }
    if !line.hasPrefix(" ") && !line.hasPrefix("\t") { python = false }
    return nil
  }
}
