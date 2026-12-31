import AppKit
import FoxKit

final class ComposerSuggestions: Surface {
  private let rows = NSStackView()
  private var buttons = [ActionButton]()
  private(set) var values = [String]()
  private(set) var index = 0
  private lazy var note: NSTextField = {
    let label = style.label("", -2, style.muted)
    label.lineBreakMode = .byTruncatingMiddle
    label.isHidden = true
    return label
  }()
  var choose: ((String) -> Void)?
  private let style: Style

  init(_ style: Style) {
    self.style = style
    super.init(frame: .zero)
    paintChrome(style.panel, radius: style.corner(Measures.controlRadius), edge: style.windowLine)
    rows.orientation = .vertical
    rows.alignment = .leading
    rows.spacing = 0
    setAccessibilityRole(.group)
    setAccessibilityLabel("Composer suggestions")
    isHidden = true
  }

  required init?(coder: NSCoder) { fatalError() }

  func show(_ values: [String], descriptions: [String: String] = [:], labels: [String: String] = [:]) {
    let visible = Array(values.prefix(7))
    guard self.values != visible || !note.isHidden else { return }
    note.isHidden = true
    self.values = visible
    for button in buttons {
      rows.removeArrangedSubview(button)
      button.removeFromSuperview()
    }
    buttons = self.values.map { value in
      let path = value.hasPrefix("@") ? String(value.dropFirst()) : nil
      let name = path.map { ($0 as NSString).lastPathComponent } ?? labels[value] ?? value
      let detail = path ?? descriptions[value] ?? ""
      let button = style.button(name) { [weak self] in self?.choose?(value) }
      let title = NSMutableAttributedString(string: (path == nil ? "›  " : "◇  ") + name,
        attributes: [.font: style.font(-2, .medium), .foregroundColor: style.text])
      if !detail.isEmpty && detail != name {
        title.append(NSAttributedString(string: "   " + detail,
          attributes: [.font: style.font(-3), .foregroundColor: style.muted]))
      }
      button.attributedTitle = title
      button.setAccessibilityLabel(detail.isEmpty || detail == name ? name : name + ", " + detail)
      button.alignment = .left
      button.lineBreakMode = .byTruncatingMiddle
      rows.addArrangedSubview(button)
      button.heightAnchor.constraint(equalToConstant: 25).isActive = true
      button.widthAnchor.constraint(equalTo: rows.widthAnchor).isActive = true
      return button
    }
    isHidden = buttons.isEmpty
    index = 0
    paintSelection()
    superview?.needsLayout = true
  }

  /// One quiet line instead of a list.
  func explain(_ text: String) {
    note.stringValue = text
    note.isHidden = false
    if note.superview == nil { addSubview(note) }
    isHidden = false
    superview?.needsLayout = true
  }
  var lineCount: Int { note.isHidden ? values.count : 1 }

  func move(_ delta: Int) {
    guard !values.isEmpty else { return }
    index = (index + delta + values.count) % values.count
    paintSelection()
    if window?.isKeyWindow == true {
      NSAccessibility.post(
        element: self, notification: .announcementRequested,
        userInfo: [
          .announcement: values[index], .priority: NSAccessibilityPriorityLevel.low.rawValue,
        ])
    }
  }

  private func paintSelection() {
    for (i, button) in buttons.enumerated() {
      button.paint(i == index ? style.hover : .clear, style.corner(6))
    }
  }

  override func layout() {
    super.layout()
    put(rows, 5, 5, bounds.width - 10, bounds.height - 10)
    if !note.isHidden { put(note, 13, 9, bounds.width - 26, 18) }
  }
}

extension Conversation {
  static func suggestionToken(_ text: String, at cursor: Int) -> (String, NSRange)? {
    let input = text as NSString
    guard cursor >= 0, cursor <= input.length else { return nil }
    let prefix = input.substring(to: cursor)
    guard let word = prefix.split(whereSeparator: \.isWhitespace).last.map(String.init),
      prefix.hasSuffix(word), word.first.map({ "@/$".contains($0) }) == true
    else { return nil }
    let length = (word as NSString).length
    let start = cursor - length
    if word.hasPrefix("/"),
      !input.substring(to: start).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    {
      return nil
    }
    let end = input.rangeOfCharacter(
      from: .whitespacesAndNewlines,
      range: NSRange(location: cursor, length: input.length - cursor))
    let upper = end.location == NSNotFound ? input.length : end.location
    return (word, NSRange(location: start, length: upper - start))
  }

  static func fileReference(_ path: String) -> String {
    let label = (path as NSString).lastPathComponent
      .replacingOccurrences(of: "\\", with: "\\\\")
      .replacingOccurrences(of: "[", with: "\\[")
      .replacingOccurrences(of: "]", with: "\\]")
    let allowed = CharacterSet.urlPathAllowed.subtracting(CharacterSet(charactersIn: "()#?%"))
    let encoded = path.addingPercentEncoding(withAllowedCharacters: allowed) ?? path
    return "[\(label)](./\(encoded))"
  }

  func updateSuggestions(force: Bool = false) {
    suggestionTask?.cancel()
    if suggestions.superview == nil { addSubview(suggestions) }
    suggestions.show([])
    let selection = editor.selectedRange()
    let snapshot = editor.string
    guard !editor.hasMarkedText(), selection.length == 0,
      let (token, range) = Self.suggestionToken(snapshot, at: selection.location)
    else {
      if force { report?("Type / for commands, $ for skills or @ for files.") }
      return
    }
    suggestions.choose = { [weak self] value in
      guard let self, editor.string == snapshot else { return }
      if value == "/clear" {
        replaceSuggestion("", range: range)
        draft.freshContext = true
        refresh()
      } else if value == "/model" {
        replaceSuggestion("", range: range)
        dismissSuggestions()
        showModelMenu()
        return
      } else {
        if value.hasPrefix("@") {
          editor.insertFileMention(String(value.dropFirst()), in: range, style: s)
        } else {
          let promptValue = value.hasPrefix("/skill:") ? "$" + value.dropFirst(7) : value
          replaceSuggestion(promptValue + " ", range: range)
        }
      }
      dismissSuggestions()
      window?.makeFirstResponder(editor)
    }
    if token.hasPrefix("/") || token.hasPrefix("$") {
      let skillOnly = token.hasPrefix("$")
      let skills = (skillOnly || showSkillsInSlashMenu)
        ? (provider?.skills ?? []).filter { $0.enabled != false && $0.userInvocable != false } : []
      let skillPrefix = skillOnly ? "$" : "/skill:"
      let commands = skillOnly ? [] : provider?.slashCommands ?? []
      var entries = commands.map { ("/" + $0.name, $0.description ?? "Agent command") }
      if !skillOnly {
        if !working { entries.insert(("/clear", "Start with fresh context"), at: 0) }
        if !modelControl.isHidden && modelControl.isEnabled { entries.insert(("/model", "Choose a model"), at: 0) }
      }
      entries += skills.map { (skillPrefix + $0.name, $0.shortDescription ?? $0.description ?? "Run provider skill") }
      let labels = Dictionary(skills.map { (skillPrefix + $0.name, $0.displayName ?? $0.name) },
        uniquingKeysWith: { first, _ in first })
      let descriptions = Dictionary(entries, uniquingKeysWith: { first, _ in first })
      let query = String(token.dropFirst())
      suggestions.show(descriptions.keys.sorted().filter {
        query.isEmpty || String($0.dropFirst()).localizedStandardContains(query)
          || labels[$0]?.localizedStandardContains(query) == true
      }, descriptions: descriptions, labels: skillOnly ? labels : [:])
    } else if let names = fileNames {
      suggestionTask = Task { [weak self] in
        do {
          try await Task.sleep(for: .milliseconds(120))
          let paths = try await names(String(token.dropFirst()))
          guard let self, !Task.isCancelled, editor.string == snapshot,
            editor.selectedRange() == selection
          else { return }
          suggestions.show(paths.map { "@" + $0 })
          if paths.isEmpty, token.count > 1 {
            suggestions.explain(said("No file named “%1$@”", String(token.dropFirst())))
          }
        } catch {
          if force, !Task.isCancelled { self?.report?("Files are unavailable.") }
        }
      }
    }
  }

  private func replaceSuggestion(_ text: String, range: NSRange) {
    guard editor.shouldChangeText(in: range, replacementString: text) else { return }
    editor.replaceCharacters(in: range, with: text)
    editor.setSelectedRange(
      NSRange(location: range.location + (text as NSString).length, length: 0))
    editor.didChangeText()
  }

  private var fileNames: ((String) async throws -> [String])? {
    guard let remote = server as? any FileNameSource else { return nil }
    guard let choices = draft.newChat else { return { [id] in try await remote.chatFileNames($0, chat: id) } }
    guard let folder = choices.worktreePath ?? choices.folder ?? draftProject?.path, choices.scratch != true else { return nil }
    return { try await remote.folderFileNames($0, folder: folder) }
  }

  func dismissSuggestions() {
    suggestionTask?.cancel()
    suggestions.show([])
  }

  func handleEditorKey(_ event: NSEvent) -> Bool {
    let modifiers = event.modifierFlags.intersection([.command, .shift, .option, .control])
    if modifiers == .command, [36, 76].contains(event.keyCode), planWaits, composerRequest.enabled, !event.isARepeat,
      draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, let plan = composerRequest.message {
      composerRequest.onImplement?(plan)
      return true
    }
    if modifiers.isEmpty, !suggestions.values.isEmpty {
      switch event.keyCode {
      case 53:
        dismissSuggestions()
        return true
      case 126:
        suggestions.move(-1)
        return true
      case 125:
        suggestions.move(1)
        return true
      case 36, 48, 76:
        suggestions.choose?(suggestions.values[suggestions.index])
        return true
      case 123, 124: dismissSuggestions()
      default: break
      }
    }
    if modifiers.isEmpty, event.keyCode == 53 {
      if finding {
        hideFind()
        return true
      }
      if draft.freshContext {
        draft.freshContext = false
        refresh()
        return true
      }

    }
    if modifiers.isEmpty, let key = TranscriptKey(rawValue: event.keyCode) { return scrollTranscript(key) }
    guard modifiers.isEmpty, [125, 126].contains(event.keyCode) else { return false }
    return navigateHistory(event.keyCode == 126 ? -1 : 1)
  }

  private func scrollTranscript(_ key: TranscriptKey) -> Bool {
    if key == .home || key == .end, !editor.string.isEmpty { return false }
    let view = scroll.contentView.bounds
    let bottom = max(0, (scroll.documentView?.frame.height ?? 0) - view.height)
    guard key == .pageUp || key == .home ? view.minY <= 1 : view.minY >= bottom - 1 else { return false }
    transcript.scroll(key)
    return true
  }

  func navigateHistory(_ direction: Int) -> Bool {
    let selection = editor.selectedRange()
    guard selection.length == 0 else { return false }
    let value = editor.string as NSString
    if direction < 0 {
      guard value.substring(to: selection.location).rangeOfCharacter(from: .newlines) == nil else {
        return false
      }
    } else {
      guard historyPosition != nil,
        value.substring(from: selection.location).rangeOfCharacter(from: .newlines) == nil
      else { return false }
    }
    if historyPosition == nil {
      transcript.flush()
      historyEntries = transcript.items.reversed().filter {
        $0.role == .user && $0.state != .queued && !$0.text.isEmpty
      }.map(\.text)
      historyDraft = editor.promptText
    }
    guard !historyEntries.isEmpty else { return false }
    let index = (historyPosition ?? -1) - direction
    guard index < historyEntries.count else { return true }
    historyPosition = index < 0 ? nil : index
    applyingHistory = true
    editor.setPrompt(historyPosition.map { historyEntries[$0] } ?? historyDraft, style: s)
    let string = editor.string as NSString
    let cursor = direction < 0 ? 0 : string.length
    editor.setSelectedRange(NSRange(location: cursor, length: 0))
    draft.text = editor.promptText
    applyingHistory = false
    refresh()
    return true
  }
}

@MainActor
private final class FileMention: NSTextAttachment {
  let reference: String

  init(path: String, reference: String, style: Style) {
    self.reference = reference
    let name = (path as NSString).lastPathComponent
    let font = style.font(-2, .medium)
    let title = NSAttributedString(string: name,
      attributes: [.font: font, .foregroundColor: style.text])
    let size = NSSize(width: ceil(title.size().width) + 16, height: ceil(title.size().height) + 4)
    let icon = NSImage(size: size, flipped: false) { bounds in
      style.raised.setFill()
      let chip = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: 5, yRadius: 5)
      chip.fill()
      style.line.setStroke()
      chip.stroke()
      title.draw(at: NSPoint(x: 8, y: 2))
      return true
    }
    icon.accessibilityDescription = name
    super.init(data: nil, ofType: nil)
    attachmentCell = NSTextAttachmentCell(imageCell: icon)
    bounds = NSRect(origin: NSPoint(x: 0, y: -2), size: size)
  }

  required init?(coder: NSCoder) { return nil }
}

extension Editor {
  private static let fileReferencePattern = try! NSRegularExpression(
    pattern: #"\[(?:\\.|[^\]\\\n])*\]\(\./([^()\n]+)\)"#)

  var promptText: String { Self.wireText(attributedString()) }

  private static func wireText(_ value: NSAttributedString) -> String {
    let text = NSMutableString(string: value.string)
    value.enumerateAttribute(.attachment, in: NSRange(location: 0, length: value.length),
      options: .reverse) { attachment, range, _ in
      if let file = attachment as? FileMention { text.replaceCharacters(in: range, with: file.reference) }
    }
    return text as String
  }

  func setPrompt(_ text: String, style: Style) {
    let value = NSMutableAttributedString(string: text, attributes: typingAttributes)
    let plain = text as NSString
    let matches = Self.fileReferencePattern.matches(in: text, range: NSRange(location: 0, length: plain.length))
    for match in matches.reversed() {
      guard let path = plain.substring(with: match.range(at: 1)).removingPercentEncoding,
        Conversation.fileReference(path) == plain.substring(with: match.range)
      else { continue }
      let attachment = NSAttributedString(attachment: FileMention(
        path: path, reference: plain.substring(with: match.range), style: style))
      value.replaceCharacters(in: match.range, with: attachment)
    }
    textStorage?.setAttributedString(value)
    styleMarkdown(style)
  }

  func insertFileMention(_ path: String, in range: NSRange, style: Style) {
    let attachment = FileMention(path: path, reference: Conversation.fileReference(path), style: style)
    let value = NSMutableAttributedString(attributedString: NSAttributedString(attachment: attachment))
    value.append(NSAttributedString(string: " ", attributes: typingAttributes))
    insertText(value, replacementRange: range)
  }

  func copyPromptSelection() -> Bool {
    let selected = selectedRange()
    guard selected.length > 0, NSMaxRange(selected) <= attributedString().length else { return false }
    let board = NSPasteboard.general
    board.clearContents()
    board.setString(Self.wireText(attributedString().attributedSubstring(from: selected)), forType: .string)
    return true
  }
}
