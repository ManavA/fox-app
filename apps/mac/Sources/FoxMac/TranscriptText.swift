import AppKit
import FoxKit

struct TranscriptFileLink {
  let path: String
  let line: Int?

  init?(_ source: String) {
    guard !source.contains("://"), !source.isEmpty else { return nil }
    let suffix = source.firstMatch(of: /(?::([0-9]+)(?::[0-9]+)?|#L([0-9]+)(?:-L[0-9]+)?)$/)
    self.line = suffix.flatMap { ($0.1 ?? $0.2).flatMap { Int($0) } }
    self.path = suffix.map { String(source[..<$0.range.lowerBound]) } ?? source
  }

  var label: String {
    let ext = (path as NSString).pathExtension.lowercased()
    let mark: String
    switch ext {
    case "ts": mark = "TS"
    case "js": mark = "JS"
    case "swift": mark = "SW"
    case "md": mark = "MD"
    case "json": mark = "{}"
    default: mark = "▤"
    }
    return mark + " " + (path as NSString).lastPathComponent + (line.map { " · L\($0)" } ?? "")
  }

  var url: URL? {
    var encoded = URLComponents()
    encoded.scheme = "fox-transcript-file"
    encoded.queryItems = [
      URLQueryItem(name: "path", value: path),
      URLQueryItem(name: "line", value: line.map(String.init)),
    ]
    return encoded.url
  }

  init?(url: URL) {
    guard url.scheme == "fox-transcript-file",
      let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
      let path = query.first(where: { $0.name == "path" })?.value
    else { return nil }
    self.path = path
    line = query.first(where: { $0.name == "line" })?.value.flatMap(Int.init)
  }
}

@MainActor
final class TranscriptText: NSTextView, NSTextViewDelegate {
  var openFile: ((TranscriptFileLink) -> Void)?

  func bind(_ value: NSAttributedString, width: CGFloat) -> CGFloat {
    guard let container = textContainer, let manager = layoutManager else { return 0 }
    isEditable = false
    isSelectable = true
    drawsBackground = false
    textContainerInset = .zero
    container.lineFragmentPadding = 0
    container.widthTracksTextView = false
    container.containerSize = NSSize(width: max(1, width), height: .greatestFiniteMagnitude)
    linkTextAttributes = [.cursor: NSCursor.pointingHand]
    delegate = self
    textStorage?.setAttributedString(value)
    manager.ensureLayout(for: container)
    return ceil(manager.usedRect(for: container).height) + 2
  }

  func textView(_ textView: NSTextView, clickedOnLink link: Any, at charIndex: Int) -> Bool {
    guard let url = link as? URL else { return false }
    if let file = TranscriptFileLink(url: url) {
      openFile?(file)
      return true
    }
    guard let external = webAddress(url.absoluteString) else { return true }
    NSWorkspace.shared.open(external)
    return true
  }
}

extension Style {
  var readingMeasure: CGFloat {
    min(column, ceil(85 * ("0" as NSString).size(withAttributes: [.font: font()]).width))
  }
}

@MainActor final class TranscriptCodeWrap {
  var enabled = Set<String>()
}

extension Block {
  static func shellCommand(_ language: String, source: String) -> String? {
    guard
      ["sh", "bash", "zsh", "fish", "shell", "powershell", "pwsh"].contains(language.lowercased()),
      !source.unicodeScalars.contains(where: {
        $0.properties.generalCategory == .control || $0.properties.generalCategory == .format
      })
    else { return nil }
    let command = source.trimmingCharacters(in: .whitespaces)
    return command.isEmpty || command.hasSuffix("\\") ? nil : command
  }
}

extension Transcript {
  func runSnippet(_ command: String) {
    guard let chat = conversation, let workspace = chat.workspace,
      let remote = chat.server as? RemoteServer,
      chat.online
    else { return }
    let id = chat.id
    let ref = TerminalRef(chatID: id, terminalID: UUID().uuidString)
    let size = TerminalSize(cols: 90, rows: 28)
    Task { [weak workspace, weak chat] in
      do {
        guard let cwd = await remote.directory(id) else {
          throw FoxClientError.rejected("Checkout unavailable")
        }
        try await remote.send(.openTerminal(ref, cwd: cwd, size: size))
        workspace?.showPanel(.terminal(id, ref.terminalID))
        try await remote.terminal(ref, size: size).write(Data((command + "\r").utf8))
      } catch { chat?.report?(error.localizedDescription) }
    }
  }
}

extension Style {
  func transcriptPatch(_ source: String) -> NSAttributedString {
    let result = NSMutableAttributedString()
    var old = 1
    var new = 1
    for line in source.components(separatedBy: "\n").prefix(240) {
      if let hunk = line.firstMatch(of: /^@@ -([0-9]+)(?:,[0-9]+)? \+([0-9]+)(?:,[0-9]+)? @@/) {
        old = Int(hunk.1) ?? 1
        new = Int(hunk.2) ?? 1
        continue
      }
      if line.hasPrefix("--- ") || line.hasPrefix("+++ ") || line.hasPrefix("diff --git") {
        continue
      }
      let added = line.hasPrefix("+")
      let removed = line.hasPrefix("-")
      let number = added ? new : old
      if !added { old += 1 }
      if !removed { new += 1 }
      let tint = added ? codeAdded : removed ? codeRemoved : code["foreground"] ?? text
      let value = String(format: "%4d  ", number) + String(line.dropFirst()) + "\n"
      result.append(
        NSAttributedString(
          string: value,
          attributes: [
            .font: font(-2, mono: true),
            .foregroundColor: tint,
            .backgroundColor: added || removed
              ? panel.mixed(toward: tint, amount: dark ? 0.16 : 0.12) : panel,
          ]))
    }
    return result
  }
}
