import AppKit
import FoxKit

struct TranscriptRun {
  let id: String
  let started: Date
  let elapsed: TimeInterval
  let finished: Bool
  let expanded: Bool
  let ended: Date

  var title: String {
    let seconds = Int(finished ? elapsed : max(elapsed, Date().timeIntervalSince(started)))
    let time = seconds < 60 ? "\(seconds)s" : "\(seconds / 60)m \(seconds % 60)s"
    return (finished ? "Worked for " : "Working for ") + time
  }
}

extension ChatMessage {
  var isAnswer: Bool {
    role == .assistant && proposedPlan != true
      && assistantPhase != "commentary" && assistantPhase != "partial_answer"
      && !text.hasPrefix("<think>")
  }
  var isTranscriptWork: Bool {
    role == .tool || role == .diff || (role == .assistant && text.hasPrefix("<think>"))
  }

  var workFailed: Bool {
    if role == .tool, state == .failed { return true }
    if case .tool(_, _, let exit?) = detail { return exit != 0 }
    return false
  }

  static func workSummary(_ steps: ArraySlice<Self>) -> String {
    let count = steps.count
    let commands = steps.filter { $0.isCommand == true }.count
    let files = steps.filter { $0.role == .diff }.count
    let tools = steps.filter { $0.activityVerb != nil && $0.activityVerb != "Subagent" }.count
    let agents = steps.filter { $0.activityVerb == "Subagent" && $0.activityInProgress }.count
    let elapsed = Int(
      steps.last.map {
        max(
          0,
          $0.createdAt.timeIntervalSince(steps.first?.createdAt ?? $0.createdAt)
            + ($0.duration ?? 0))
      } ?? 0)
    let actions = [
      commands > 0 ? "Ran \(commands) command\(commands == 1 ? "" : "s")" : nil,
      files > 0 ? "Changed \(files) file\(files == 1 ? "" : "s")" : nil,
      tools > 0 ? "Used \(tools) tool\(tools == 1 ? "" : "s")" : nil,
    ].compactMap { $0 }
    let headline = "\(count) step\(count == 1 ? "" : "s")"
    let active = agents == 0 ? nil : "\(agents) active agent\(agents == 1 ? "" : "s")"
    let time = elapsed == 0 ? nil : "\(elapsed)s"
    return [headline, actions.isEmpty ? nil : actions.joined(separator: " and "), active, time]
      .compactMap { $0 }.joined(separator: " · ")
  }
}

@MainActor
final class TranscriptOutputState {
  var raw = false
  var showCommand = false
  var allLines = false
  var height: CGFloat?
}

@MainActor
final class TranscriptOutputGrip: NSView {
  var move: ((CGFloat) -> Void)?
  var finish: (() -> Void)?
  private var start: CGFloat = 0
  override func resetCursorRects() { addCursorRect(bounds, cursor: .resizeUpDown) }
  override func mouseDown(with event: NSEvent) { start = event.locationInWindow.y }
  override func mouseDragged(with event: NSEvent) {
    let end = event.locationInWindow.y
    move?(start - end)
    start = end
  }
  override func mouseUp(with event: NSEvent) { finish?() }
}

extension MessageRow {
  func outputCard(
    command: String?, output: String, exit: String?, style s: Style,
    width: CGFloat, state: TranscriptOutputState, resize: @escaping () -> Void,
    status: String? = nil
  ) -> Surface {
    let card = Surface()
    card.paint(s.panel, 8, s.line)
    let copy = s.button("Copy") {
      NSPasteboard.general.clearContents()
      NSPasteboard.general.setString(output, forType: .string)
    }
    let raw = s.button(state.raw ? "Formatted" : "Raw") {
      state.raw.toggle()
      resize()
    }
    let toggle = s.button(state.showCommand ? "Hide command" : "Show command") {
      state.showCommand.toggle()
      resize()
    }
    toggle.isHidden = command == nil
    card.put(toggle, 8, 4, 128, 24)
    card.put(raw, width - 109, 4, 60, 24)
    card.put(copy, width - 48, 4, 42, 24)
    if let exit {
      let status = s.label(exit, -2, exit == "exit 0" ? s.muted : s.red)
      card.put(status, 141, 8, 70, 16)
    }
    var y: CGFloat = 32
    if state.showCommand, let command {
      let label = NSTextField(wrappingLabelWithString: "")
      label.attributedStringValue = s.highlight(command, language: "shell", inlineShell: true)
      label.isSelectable = true
      let height = ceil(
        label.cell!.cellSize(
          forBounds: NSRect(
            x: 0, y: 0,
            width: max(1, width - 24), height: 1_000_000)
        ).height)
      card.put(label, 12, y, width - 24, height)
      y += height + 8
    }
    let lines = output.components(separatedBy: "\n")
    let clipped = !state.raw && !state.allLines && lines.count > 22
    let shown = clipped ? (lines.prefix(10) + lines.suffix(10)).joined(separator: "\n") : output
    let scroll = OverlayScroll.forText()
    let text = scroll.documentView as! NSTextView
    text.isEditable = false
    text.backgroundColor = s.panel
    text.textContainerInset = NSSize(width: 7, height: 4)
    text.textContainer?.widthTracksTextView = true
    let attributes: [NSAttributedString.Key: Any] = [
      .font: s.font(-2, mono: true), .foregroundColor: s.text,
    ]
    text.textStorage?.setAttributedString(
      decorate(
        state.raw
          ? NSAttributedString(string: shown, attributes: attributes)
          : s.highlight(shown, language: "text"), in: text, style: s))
    let face = s.font(-2, mono: true)
    let lineHeight = ceil(face.ascender - face.descender + face.leading)
    let defaultHeight = min(380, max(40, CGFloat(clipped ? 20 : lines.count) * lineHeight + 12))
    let height = state.height ?? defaultHeight
    card.put(scroll, 6, y, width - 12, height)
    scroll.contentView.drawsBackground = false
    scroll.drawsBackground = false
    y += height
    if clipped {
      let more = s.button("Show \(lines.count - 20) more lines", "chevron.down") {
        state.allLines = true
        resize()
      }
      more.imagePosition = .imageLeading
      card.put(more, 8, y, 160, 24)
      y += 24
    }
    if let status {
      let label = s.label(status, -2, s.muted)
      card.put(label, 10, y + 2, width - 20, 18)
      y += 22
    }
    let grip = TranscriptOutputGrip()
    grip.setAccessibilityLabel("Resize command output")
    let mark = Surface()
    mark.paint(s.muted.withAlphaComponent(0.5), 1)
    grip.put(mark, 7, 5, 28, 2)
    grip.move = { [weak scroll, weak grip, weak card] delta in
      guard let scroll, let grip, let card else { return }
      let old = scroll.frame.height
      let new = min(680, max(54, old + delta))
      state.height = new
      scroll.frame.size.height = new
      grip.frame.origin.y += new - old
      card.frame.size.height += new - old
    }
    grip.finish = resize
    card.put(grip, (width - 42) / 2, y, 42, 12)
    card.frame.size = NSSize(width: width, height: y + 13)
    return card
  }
}

struct TranscriptTestCounts {
  let passed: Int
  let failed: Int

  static func parse(command: String, output: String) -> Self? {
    guard
      command.firstMatch(of: /(?:^|\s)(?:tests?|pytest|vitest|jest|xcodebuild|ctest)(?:\s|$)/)
        != nil
    else {
      return nil
    }
    let plain = output.replacingOccurrences(
      of: #"\x1B\[[0-9;]*[A-Za-z]"#, with: "", options: .regularExpression)
    let lines = plain.components(separatedBy: .newlines)
    for line in lines.reversed() where line.trimmingCharacters(in: .whitespaces).hasPrefix("Tests")
    {
      let passed = line.firstMatch(of: /\b([0-9]+) passed\b/).flatMap { Int($0.1) }
      let failed = line.firstMatch(of: /\b([0-9]+) failed\b/).flatMap { Int($0.1) }
      if passed != nil || failed != nil { return Self(passed: passed ?? 0, failed: failed ?? 0) }
    }
    let node = plain.matches(
      of: /(?m)^(?:[#ℹ][ \t]+)?pass[ \t]+([0-9]+)[ \t]*\r?\n(?:[#ℹ][ \t]+)?fail[ \t]+([0-9]+)\b/
    ).last
    if let node, let passed = Int(node.1), let failed = Int(node.2) {
      return Self(passed: passed, failed: failed)
    }
    return nil
  }
}

enum TranscriptRecovery {
  static func verificationURL(_ value: String?) -> URL? {
    guard let value, value.utf8.count <= 4096,
      let parts = URLComponents(string: value), parts.scheme == "https",
      parts.host == "accounts.google.com",
      ["/signin/continue", "/v3/signin/continue"].contains(parts.path),
      parts.query?.isEmpty == false, parts.fragment == nil, parts.user == nil,
      parts.password == nil, parts.port == nil
    else { return nil }
    return parts.url
  }
}

extension Transcript {
  func retryActivity(_ item: ChatMessage, local: Bool) {
    guard let chat = conversation, let run = item.runID else { return }
    Task { [weak chat] in
      guard let chat else { return }
      do {
        if item.retryPreparation == true, let remote = chat.server as? RemoteServer {
          try await remote.retryTranscriptCheckout(chat: chat.id, run: run, local: local)
        } else {
          try await chat.server.send(.resume(chat.id, runID: run))
        }
      } catch { chat.report?(error.localizedDescription) }
    }
  }
}

struct TranscriptProof {
  var files = Set<String>()
  var checks = [String: Bool]()
  var checkOrder = [String]()

  mutating func record(_ item: ChatMessage) {
    if case .diff(let path, _) = item.detail, item.state == .completed {
      files.insert(path)
      checks.removeAll(keepingCapacity: true)
      checkOrder.removeAll(keepingCapacity: true)
    }
    guard item.isCommand == true, case .tool(let command?, _, let exit?) = item.detail,
      command.firstMatch(
        of: /(?:^|\s)(?:test|tests|pytest|vitest|jest|lint|typecheck)(?:\s|$)|git\s+diff\s+--check/)
        != nil
    else { return }
    if checks[command] == nil { checkOrder.append(command) }
    checks[command] = exit == 0
  }

  @MainActor
  func view(style s: Style, width: CGFloat, expanded: Bool, toggle: @escaping () -> Void) -> Surface
  {
    let card = Surface()
    card.paint(s.panel, 8, s.line)
    let header = s.button("Proof", expanded ? "chevron.down" : "chevron.right", toggle)
    header.imagePosition = .imageLeading
    header.alignment = .left
    header.setAccessibilityLabel(expanded ? "Collapse proof" : "Expand proof")
    card.put(header, 8, 3, 75, 24)
    let passed = checks.values.filter { $0 }.count
    let failed = checks.count - passed
    let state =
      checks.isEmpty
      ? "Result not known"
      : failed == 0
        ? "\(passed) passed" : "\(passed) passed · \(failed) failed"
    let summary = s.label(state, -2, checks.isEmpty ? s.amber : failed == 0 ? s.green : s.red)
    card.put(summary, 84, 7, width - 172, 19)
    let changed = s.label("\(files.count) file\(files.count == 1 ? "" : "s")", -2, s.muted)
    changed.alignment = .right
    card.put(changed, width - 82, 7, 70, 19)
    var height: CGFloat = 31
    if expanded {
      for path in files.sorted() {
        card.put(s.label(path, -2, s.muted), 14, height, width - 28, 20)
        height += 20
      }
      for command in checkOrder {
        let passed = checks[command] == true
        let entry = s.label(
          (passed ? "Passed" : "Failed") + " · " + command, -2, passed ? s.green : s.red)
        card.put(entry, 14, height, width - 28, 20)
        height += 20
      }
      height += 5
    }
    card.frame.size = NSSize(width: width, height: height)
    return card
  }
}
