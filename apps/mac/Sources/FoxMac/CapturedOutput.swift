import AppKit
import FoxKit

struct CapturedDiagnostic {
  enum Severity: String { case error, warning }
  let location: TranscriptFileLink
  let locationRange: NSRange
  let severity: Severity
  let severityRange: NSRange

  private static let compiler = try! NSRegularExpression(
    pattern: #"^\s*(?:-->\s+)?((?:[A-Za-z]:)?[^:\r\n]+?\.[A-Za-z0-9_]+:\d+(?::\d+)?):?\s+(?:(?:fatal|fatal\s+error)\s+)?(error|warning)\b"#,
    options: .caseInsensitive)
  private static let typescript = try! NSRegularExpression(
    pattern: #"^\s*([^()\r\n]+?\.[A-Za-z0-9_]+)\((\d+),\s*\d+\):\s+(error|warning)\b"#,
    options: .caseInsensitive)

  init?(_ line: String) {
    let text = line as NSString
    let whole = NSRange(location: 0, length: text.length)
    let source: String
    if let match = Self.compiler.firstMatch(in: line, range: whole) {
      locationRange = match.range(at: 1)
      source = text.substring(with: locationRange)
      severityRange = match.range(at: 2)
    } else if let match = Self.typescript.firstMatch(in: line, range: whole) {
      locationRange = NSUnionRange(match.range(at: 1), match.range(at: 2))
      source = text.substring(with: match.range(at: 1)) + ":" + text.substring(with: match.range(at: 2))
      severityRange = match.range(at: 3)
    } else { return nil }
    guard let location = TranscriptFileLink(source), let number = location.line, number > 0,
      let severity = Severity(rawValue: text.substring(with: severityRange).lowercased()) else { return nil }
    self.location = location
    self.severity = severity
  }
}

extension Style {
  private static let outputLevel = try! NSRegularExpression(
    pattern: #"^(?:(\d\d\d\d-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?)\s+)?(?:\[)?(TRACE|DEBUG|INFO|WARN(?:ING)?|ERROR|FATAL|FAIL(?:ED)?|PASS(?:ED)?|ok|not ok|[✓✔✗✘×])(?=\]|\s|:|$)"#)
  private static let gitStatusPath = try! NSRegularExpression(
    pattern: #"^\s+(?:(modified|new file|deleted|renamed|copied|typechange):[ \t]+)?([^\s].*?)(?=[\r\n]|$)"#)
  private static let stackLocation = try! NSRegularExpression(
    pattern: #"^\s*at\s+[^\n]*?((?:[A-Za-z]:)?[^\s():]+\.[A-Za-z0-9_]+:\d+(?::\d+)?)(?=[)\s]|$)"#)

  static func isCapturedJSON(_ source: String) -> Bool {
    let trimmed = source.drop(while: \.isWhitespace)
    return (trimmed.first == "{" || trimmed.first == "[") && source.utf8.count <= 100_000
      && (try? JSONSerialization.jsonObject(with: Data(source.utf8))) != nil
  }

  func capturedOutput(_ source: String, on surface: NSColor, directory: String? = nil,
    clippedJSON: Bool = false) -> NSAttributedString {
    let output = source.contains("\r") ? source.replacingOccurrences(of: "\r\n", with: "\n") : source
    let hasTerminalControls = output.contains("\u{1B}") || output.contains("\r")
    let value: NSMutableAttributedString
    if hasTerminalControls {
      value = NSMutableAttributedString(attributedString: terminalOutput(output, on: surface))
    } else {
      let trimmed = output.drop(while: \.isWhitespace)
      if trimmed.hasPrefix("diff --git ") || trimmed.hasPrefix("@@ ")
        || (trimmed.hasPrefix("--- ") && trimmed.contains("\n+++ ")) {
        return highlight(output, language: "diff")
      }
      if clippedJSON || Self.isCapturedJSON(output) {
        return highlight(output, language: "json")
      }
      value = NSMutableAttributedString(string: output.monospacedTextPresentation, attributes: [
        .font: font(-2, mono: true), .foregroundColor: self.text.readable(on: [surface]),
      ])
    }
    let text = value.string as NSString
    let gitStatus = value.string.hasPrefix("On branch ") || value.string.hasPrefix("HEAD detached ")
    let pathInk = (code["type"] ?? inlineLink).readable(on: [surface])
    let linkInk = inlineLink.readable(on: [surface])
    let inks = (error: red.readable(on: [surface]), warning: amber.readable(on: [surface]),
      pass: codeAdded.readable(on: [surface]), info: muted.readable(on: [surface]))
    func link(_ file: TranscriptFileLink, at range: NSRange) {
      let target: TranscriptFileLink
      if let directory, !file.path.hasPrefix("/"), !file.path.hasPrefix("~"),
        let line = file.line,
        let resolved = TranscriptFileLink((directory as NSString).appendingPathComponent(file.path) + ":" + String(line)) {
        target = resolved
      } else {
        target = file
      }
      if let url = target.url {
        value.addAttributes([.link: url, .foregroundColor: linkInk,
          .underlineStyle: NSUnderlineStyle.single.rawValue], range: range)
      }
    }
    var start = 0
    var untracked = false
    while start < text.length {
      let range = text.lineRange(for: NSRange(location: start, length: 0))
      let line = text.substring(with: range)
      func absolute(_ local: NSRange) -> NSRange {
        NSRange(location: start + local.location, length: local.length)
      }
      if let diagnostic = CapturedDiagnostic(line) {
        link(diagnostic.location, at: absolute(diagnostic.locationRange))
        value.addAttributes([
          .foregroundColor: diagnostic.severity == .error ? inks.error : inks.warning,
          .font: font(-2, .semibold, mono: true),
        ], range: absolute(diagnostic.severityRange))
      } else if let match = Self.outputLevel.firstMatch(in: line, range: NSRange(location: 0, length: range.length)) {
        if match.range(at: 1).location != NSNotFound {
          value.addAttribute(.foregroundColor, value: inks.info, range: absolute(match.range(at: 1)))
        }
        let level = match.range(at: 2)
        let ink = switch (line as NSString).substring(with: level) {
        case "ERROR", "FATAL", "FAIL", "FAILED", "not ok", "✗", "✘", "×": inks.error
        case "WARN", "WARNING": inks.warning
        case "PASS", "PASSED", "ok", "✓", "✔": inks.pass
        default: inks.info
        }
        value.addAttributes([.foregroundColor: ink, .font: font(-2, .semibold, mono: true)], range: absolute(level))
      } else if let match = Self.stackLocation.firstMatch(in: line, range: NSRange(location: 0, length: range.length)) {
        let location = match.range(at: 1)
        if let file = TranscriptFileLink((line as NSString).substring(with: location)) {
          link(file, at: absolute(location))
        }
      }
      if gitStatus {
        if line.first?.isWhitespace != true {
          untracked = line.hasPrefix("Untracked files:")
        }
        if let item = Self.gitStatusPath.firstMatch(in: line, range: NSRange(location: 0, length: range.length)) {
          let status = item.range(at: 1)
          if status.location != NSNotFound {
            let ink = switch (line as NSString).substring(with: status) {
            case "new file", "copied": inks.pass
            case "deleted": inks.error
            default: inks.warning
            }
            value.addAttribute(.foregroundColor, value: ink, range: absolute(status))
            value.addAttribute(.foregroundColor, value: pathInk, range: absolute(item.range(at: 2)))
          } else if untracked, !line.trimmingCharacters(in: .whitespaces).hasPrefix("(") {
            value.addAttribute(.foregroundColor, value: pathInk, range: absolute(item.range(at: 2)))
          }
        }
      }
      start = NSMaxRange(range)
    }
    return value
  }
}

extension CapturedDiagnostic.Severity {
  var symbolText: String { self == .error ? "×" : "!" }

  @MainActor func symbol(_ style: Style) -> NSAttributedString {
    let ink = self == .error ? style.red : style.amber
    return NSAttributedString(string: symbolText,
      attributes: [.font: style.font(-2, .bold, mono: true), .foregroundColor: ink.readable(on: [style.canvas])])
  }
}

extension CapturedDiagnostic {
  @MainActor static func inChecks(_ rows: [ChatMessage], root: String, run: String? = nil) -> [String: [Int: Severity]] {
    let project = (root as NSString).standardizingPath
    let prefix = project.hasSuffix("/") ? project : project + "/"
    var result = [String: [Int: Severity]]()
    var checked = Set<[String]>()
    var remaining = 500_000
    for row in rows.suffix(1_000).reversed() {
      guard row.isCommand == true, run == nil || row.runID == run,
        case .tool(let input?, let output, _?) = row.detail else { continue }
      let directory = row.directory ?? project
      guard checked.insert([directory, input]).inserted, let output, !output.isEmpty else { continue }
      let bytes = output.utf8.suffix(min(remaining, 250_000))
      remaining -= bytes.count
      let tail = String(decoding: bytes, as: UTF8.self)
      for line in Style.plainOutput(tail).split(separator: "\n") {
        guard let value = CapturedDiagnostic(String(line)), let number = value.location.line else { continue }
        let path = value.location.path
        let working = directory.hasPrefix("/") ? directory : (project as NSString).appendingPathComponent(directory)
        let full = (path.hasPrefix("/") ? path : (working as NSString).appendingPathComponent(path)) as NSString
        let normalized = full.standardizingPath
        guard normalized.hasPrefix(prefix) else { continue }
        let relative = String(normalized.dropFirst(prefix.count))
        if result[relative]?[number] != .error {
          result[relative, default: [:]][number] = value.severity
        }
      }
      if remaining == 0 { break }
    }
    return result
  }
}
