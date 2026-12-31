import AppKit
import FoxKit

struct TranscriptRun {
  let id: String
  let started: Date
  let elapsed: TimeInterval
  let finished: Bool
  let expanded: Bool
  let ended: Date
  var stopped = false
  var waiting = false

  var title: String {
    if waiting && !finished { return "Waiting for you" }
    let seconds = Int(finished ? elapsed : max(elapsed, Date().timeIntervalSince(started)))
    let time = seconds < 60 ? "\(seconds)s" : "\(seconds / 60)m \(seconds % 60)s"
    return (stopped ? "You stopped after " : finished ? "Worked for " : "Working for ") + time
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
      || resolvedCommandApproval != nil
  }

  var resolvedCommandApproval: (command: String, state: String)? {
    guard case .approval(_, let input?, _, let decision?) = detail else { return nil }
    let state = switch decision {
    case .accept, .acceptForSession, .acceptAlways: "Approved"
    case .decline: "Declined"
    case .cancel: "Canceled"
    }
    return (Self.shellCommand(input), state)
  }

  var workFailed: Bool {
    if role == .tool, state == .failed { return true }
    if case .tool(_, _, let exit?) = detail { return exit != 0 }
    return false
  }

  var repeatsCommand: Bool {
    guard isCommand == true, case .tool(_, let output, _) = detail else { return false }
    return output?.isEmpty != false
  }

  var stepSymbol: ChromeGlyph.Name {
    if role == .diff { return .squarePen }
    if isCommand == true || resolvedCommandApproval != nil { return .terminal }
    if case .thinking = detail { return .brain }
    if text.hasPrefix("<think>") { return .brain }
    switch activityVerb {
    case "Read": return .eye
    case "Searched files": return .search
    case "Searched the web": return .globe
    case "Subagent": return .bot
    default: return .wrench
    }
  }

  static func workSymbol(_ steps: [Self]) -> ChromeGlyph.Name {
    let tools = steps.map(\.stepSymbol).filter { $0 != .brain }
    guard let first = tools.first else { return .brain }
    return tools.allSatisfy { $0 == first } ? first : .hammer
  }

  static func workSummary(_ steps: ArraySlice<Self>, declined ids: Set<String> = []) -> String {
    let count = steps.count
    let commands = steps.count { $0.isCommand == true && !$0.activityInProgress && !ids.contains($0.id) }
    let declined = steps.count { ids.contains($0.id) || $0.resolvedCommandApproval?.state == "Declined" }
    let pending = steps.count { $0.isCommand == true && $0.activityInProgress }
    let files = steps.filter { $0.role == .diff }.count
    let tools = steps.count {
      $0.isCommand != true && !$0.activityInProgress && $0.activityVerb != nil && $0.activityVerb != "Subagent"
    }
    let agents = steps.filter { $0.activityVerb == "Subagent" && $0.activityInProgress }.count
    let elapsed = Int(
      steps.last.map {
        max(
          0,
          $0.createdAt.timeIntervalSince(steps.first?.createdAt ?? $0.createdAt)
            + ($0.duration ?? 0))
      } ?? 0)
    let actions = [
      pending > 0 ? "Waiting on \(pending) command\(pending == 1 ? "" : "s")" : nil,
      commands > 0 ? "ran \(commands) command\(commands == 1 ? "" : "s")" : nil,
      declined > 0 ? "declined \(declined) command\(declined == 1 ? "" : "s")" : nil,
      files > 0 ? "changed \(files) file\(files == 1 ? "" : "s")" : nil,
      tools > 0 ? "used \(tools) tool\(tools == 1 ? "" : "s")" : nil,
    ].compactMap { $0 }
    let headline = "\(count) step\(count == 1 ? "" : "s")"
    let active = agents == 0 ? nil : "\(agents) active agent\(agents == 1 ? "" : "s")"
    let sentence = actions.count > 2
      ? actions.dropLast().joined(separator: ", ") + " and " + (actions.last ?? "") : actions.joined(separator: " and ")
    let summary = sentence.isEmpty ? nil : sentence.prefix(1).uppercased() + sentence.dropFirst()
    return [headline, summary, active, activityTime(Double(elapsed))]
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
    command: String?, output: String, style s: Style,
    width: CGFloat, state: TranscriptOutputState, resize: @escaping () -> Void,
    status: String? = nil
  ) -> Surface {
    let card = Surface()
    let surface = s.canvas.mixed(toward: s.text, amount: s.dark ? 0.055 : 0.045)
    card.paintChrome(surface, radius: s.corner(Measures.controlRadius), edge: s.windowLine)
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
    let shown = clipped
      ? (lines.prefix(10) + ["\u{2026} \(lines.count - 20) more lines"] + lines.suffix(10)).joined(separator: "\n") : output
    let scroll = OverlayScroll.forText()
    let text = scroll.documentView as! NSTextView
    text.isEditable = false
    text.backgroundColor = surface
    text.textContainerInset = NSSize(width: 7, height: 4)
    text.textContainer?.widthTracksTextView = true
    let attributes: [NSAttributedString.Key: Any] = [
      .font: s.font(-2, mono: true), .foregroundColor: s.text,
    ]
    text.textStorage?.setAttributedString(
      decorate(
        state.raw
          ? NSAttributedString(string: shown.monospacedTextPresentation, attributes: attributes)
          : s.highlight(shown, language: "text"), in: text, style: s))
    if clipped, let storage = text.textStorage,
      let gap = storage.string.components(separatedBy: "\n").dropFirst(10).first
    {
      let start = storage.string.components(separatedBy: "\n").prefix(10).reduce(0) { $0 + $1.utf16.count + 1 }
      storage.addAttributes([.foregroundColor: s.muted, .font: s.font(-2, mono: false)],
        range: NSRange(location: start, length: gap.utf16.count))
    }
    let face = s.font(-2, mono: true)
    let lineHeight = ceil(face.ascender - face.descender + face.leading)
    if let container = text.textContainer { text.layoutManager?.ensureLayout(for: container) }
    let renderedHeight = text.textContainer.map { text.layoutManager?.usedRect(for: $0).height ?? 0 } ?? 0
    let defaultHeight = min(380, max(40,
      max(renderedHeight, CGFloat(clipped ? 21 : lines.count) * lineHeight)
        + 2 * text.textContainerInset.height))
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
    y += Measures.outputBottomPadding
    let grip = TranscriptOutputGrip()
    grip.setAccessibilityLabel("Resize command output")
    let mark = Surface()
    mark.paint(s.muted.withAlphaComponent(0.5), s.corner(1))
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
      command.firstMatch(of: /(?:^|\s)(?:--test|tests?|pytest|vitest|jest|xcodebuild|ctest)(?:\s|$)/)
        != nil
    else {
      return nil
    }
    let plain = output.replacingOccurrences(
      of: #"\x1B\[[0-9;]*[A-Za-z]"#, with: "", options: .regularExpression).replacingOccurrences(of: "\u{FE0E}", with: "")
      .replacingOccurrences(of: "\u{FE0F}", with: "")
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
  var fileCounts = [String: (Int, Int)]()
  var checks = [String: Int]()
  var checkOrder = [String]()

  mutating func record(_ item: ChatMessage) {
    if case .diff(let path, _) = item.detail, item.state == .completed {
      files.insert(path)
      if let added = item.additions, let removed = item.deletions { fileCounts[path] = (added, removed) }
    }
    guard item.isCommand == true, case .tool(let input, _, let exit?) = item.detail else { return }
    let command = ChatMessage.shellCommand(input ?? item.text)
    guard command.firstMatch(
      of: /(?:^|\s)(?:--test|test|tests|pytest|vitest|jest|lint|typecheck)(?=[\s;|&]|$)|git\s+diff\s+--check/)
      != nil else { return }
    if checks[command] == nil { checkOrder.append(command) }
    checks[command] = exit
  }

  @MainActor
  func view(style s: Style, width: CGFloat, expanded: Bool, toggle: @escaping () -> Void) -> Surface
  {
    let card = Surface()
    card.paintChrome(s.canvas, radius: s.corner(Measures.controlRadius), edge: s.windowLine)
    let header = ProofSummary(frame: .zero)
    header.isBordered = false
    header.target = header
    header.action = #selector(ActionButton.invoke)
    header.run = toggle
    header.title = ""
    header.setAccessibilityRole(.disclosureTriangle)
    header.setAccessibilityExpanded(expanded)
    let passed = checks.values.filter { $0 == 0 }.count
    let failed = checks.count - passed
    let state = checks.isEmpty ? "Result not known" : failed == 0 ? "Tests passed" : "Tests failed"
    let count = "\(files.count) file\(files.count == 1 ? "" : "s")"
    let totals = fileCounts.count == files.count && !files.isEmpty
      ? " · +\(fileCounts.values.reduce(0) { $0 + $1.0 }) −\(fileCounts.values.reduce(0) { $0 + $1.1 })" : ""
    header.setAccessibilityLabel("Proof, " + state + ", " + count + totals)
    header.setInteraction(hover: s.hover, pressed: s.pressed)
    header.setChromeFocus(s.accent)
    let headerHeight = Measures.proofHeaderHeight
    card.put(header, 0, 0, width, headerHeight)
    let chevron = NSImageView(image: ChromeGlyph.shared(expanded ? .chevronDown : .chevronRight,
      size: Measures.disclosureSymbol))
    chevron.contentTintColor = s.text
    let label = s.label("Checks and files", -3, s.text, .bold)
    let summary = s.label(state, -3, checks.isEmpty || failed > 0 ? s.amber : s.muted)
    let changed = s.label(count + totals, -3, s.muted)
    changed.alignment = .right
    for view in [chevron, label, summary, changed] { view.setAccessibilityElement(false) }
    let inset = Measures.proofInset
    let icon = Measures.disclosureSymbol
    let gap = Measures.proofIconGap
    let labelHeight = Measures.proofLabelHeight
    let labelY = (headerHeight - labelHeight) / 2
    let labelX = inset + icon + gap - 2
    let labelWidth = ceil(label.fittingSize.width)
    let summaryX = labelX + labelWidth + gap - 4
    let countWidth = min(ceil(changed.fittingSize.width), max(0, (width - summaryX) / 2))
    let countX = width - inset - countWidth
    header.put(chevron, inset, (headerHeight - icon) / 2, icon, icon)
    header.put(label, labelX, labelY, labelWidth, labelHeight)
    header.put(summary, summaryX, labelY, countX - summaryX - gap, labelHeight)
    header.put(changed, countX, labelY, countWidth, labelHeight)
    var height = headerHeight
    if expanded {
      let edge = Measures.hairline(in: card.window)
      let line = Surface()
      line.paint(s.proofLine)
      let evidenceWidth = max(1, width - 2 * inset)
      card.put(line, inset, height, evidenceWidth, edge)
      height += inset
      func appendEvidence(_ text: String) {
        let entry = NSTextField(wrappingLabelWithString: text)
        entry.font = s.font(-2)
        entry.textColor = s.muted
        entry.isSelectable = true
        entry.lineBreakMode = .byCharWrapping
        let available = NSRect(x: 0, y: 0, width: evidenceWidth, height: .greatestFiniteMagnitude)
        let rowHeight = ceil(entry.cell?.cellSize(forBounds: available).height ?? labelHeight)
        card.put(entry, inset, height, evidenceWidth, rowHeight)
        height += rowHeight + Measures.proofEvidenceGap
      }
      for command in checkOrder {
        guard let exit = checks[command] else { continue }
        appendEvidence("Exit code \(exit)  " + command)
      }
      for path in files.sorted() {
        let changes = fileCounts[path].map { "  +\($0.0) −\($0.1)" } ?? ""
        appendEvidence(path + changes)
      }
      height += inset
    }
    card.frame.size = NSSize(width: width, height: height)
    return card
  }
}


private final class ProofSummary: ActionButton {
  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? { super.hitTest(point) == nil ? nil : self }
}
