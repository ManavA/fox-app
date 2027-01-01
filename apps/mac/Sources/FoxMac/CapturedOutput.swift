import AppKit
import FoxKit

struct CapturedDiagnostic {
  enum Severity: String { case error, warning }
}

extension Style {
  private static let gitStatusPath = try! NSRegularExpression(
    pattern: #"^[ \t]+(?:(modified|new file|deleted|renamed|copied|typechange):[ \t]+)?([^\s].*?)(?=[\r\n]|$)"#)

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
    var scan = CapturedOutputScan()
    let clock = ContinuousClock()
    let deadline = clock.now + .milliseconds(20)
    while start < min(text.length, CapturedOutputScan.checkLimit), clock.now < deadline {
      let range = text.lineRange(for: NSRange(location: start, length: 0))
      guard range.length <= CapturedOutputScan.lineLimit else {
        scan = CapturedOutputScan()
        start = NSMaxRange(range)
        continue
      }
      let line = text.substring(with: range).trimmingCharacters(in: .newlines)
      func absolute(_ local: NSRange) -> NSRange {
        NSRange(location: start + local.location, length: local.length)
      }
      if let match = scan.match(line, followedBy: CapturedOutputScan.line(after: range, in: text)) {
        if let timestamp = match.timestamp {
          value.addAttribute(.foregroundColor, value: inks.info, range: absolute(timestamp))
        }
        if let location = match.location, let span = match.locationRange {
          link(location, at: absolute(span))
        }
        if let token = match.token {
          let quiet = match.kind == .gitStatus || match.kind == .table
          let ink = switch match.tone {
          case .error: inks.error
          case .warning: inks.warning
          case .pass: inks.pass
          case .info: inks.info
          }
          let tint = quiet ? (ink.blended(withFraction: 0.3, of: inks.info) ?? ink).readable(on: [surface]) : ink
          value.addAttributes([.foregroundColor: tint,
            .font: font(-2, match.kind == .gitStatus ? .regular : .semibold, mono: true)], range: absolute(token))
        }
      } else if gitStatus {
        if line.first?.isWhitespace != true {
          untracked = line.hasPrefix("Untracked files:")
        }
        if let item = Self.gitStatusPath.firstMatch(in: line, range: NSRange(location: 0, length: line.utf16.count)) {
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
    let clock = ContinuousClock()
    let deadline = clock.now + .milliseconds(100)
    for row in rows.suffix(1_000).reversed() {
      if clock.now >= deadline { break }
      guard row.isCommand == true, run == nil || row.runID == run,
        case .tool(let input?, let output, _?) = row.detail else { continue }
      let directory = row.directory ?? project
      guard checked.insert([directory, input]).inserted, let output, !output.isEmpty else { continue }
      let bytes = output.utf8.suffix(min(remaining, CapturedOutputScan.checkLimit))
      remaining -= bytes.count
      let tail = String(decoding: bytes, as: UTF8.self)
      let checkDeadline = min(deadline, clock.now + .milliseconds(20))
      var scan = CapturedOutputScan()
      let text = Style.plainOutput(tail) as NSString
      var start = 0
      while start < text.length, clock.now < checkDeadline {
        let range = text.lineRange(for: NSRange(location: start, length: 0))
        start = NSMaxRange(range)
        guard range.length <= CapturedOutputScan.lineLimit else {
          scan = CapturedOutputScan()
          continue
        }
        let line = text.substring(with: range).trimmingCharacters(in: .newlines)
        guard let value = scan.match(line, followedBy: CapturedOutputScan.line(after: range, in: text)),
          value.marksSource, let location = value.location,
          let number = location.line, number > 0 else { continue }
        let severity: Severity = value.tone == .warning ? .warning : .error
        let path = location.path
        let working = directory.hasPrefix("/") ? directory : (project as NSString).appendingPathComponent(directory)
        let full = (path.hasPrefix("/") ? path : (working as NSString).appendingPathComponent(path)) as NSString
        let normalized = full.standardizingPath
        guard normalized.hasPrefix(prefix) else { continue }
        let relative = String(normalized.dropFirst(prefix.count))
        if result[relative]?[number] != .error {
          result[relative, default: [:]][number] = severity
        }
      }
      if remaining == 0 { break }
    }
    return result
  }
}
