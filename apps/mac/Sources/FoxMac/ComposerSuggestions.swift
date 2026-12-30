import AppKit
import FoxKit

final class ComposerSuggestions: Surface {
  private let rows = NSStackView()
  private var buttons = [ActionButton]()
  private(set) var values = [String]()
  private(set) var index = 0
  var choose: ((String) -> Void)?
  private let style: Style

  init(_ style: Style) {
    self.style = style
    super.init(frame: .zero)
    paint(style.panel, 9, style.line)
    rows.orientation = .vertical
    rows.alignment = .leading
    rows.spacing = 0
    setAccessibilityRole(.group)
    setAccessibilityLabel("Composer suggestions")
    isHidden = true
  }

  required init?(coder: NSCoder) { fatalError() }

  func show(_ values: [String]) {
    let visible = Array(values.prefix(7))
    guard self.values != visible else { return }
    self.values = visible
    for button in buttons {
      rows.removeArrangedSubview(button)
      button.removeFromSuperview()
    }
    buttons = self.values.map { value in
      let button = style.button(value) { [weak self] in self?.choose?(value) }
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
      button.paint(i == index ? style.hover : .clear, 6)
    }
  }

  override func layout() {
    super.layout()
    put(rows, 5, 5, bounds.width - 10, bounds.height - 10)
  }
}

extension Conversation {
  static func suggestionToken(_ text: String, at cursor: Int) -> (String, NSRange)? {
    let input = text as NSString
    guard cursor <= input.length else { return nil }
    let prefix = input.substring(to: cursor)
    guard let word = prefix.split(whereSeparator: \.isWhitespace).last.map(String.init),
      prefix.hasSuffix(word), word.hasPrefix("@") || word.hasPrefix("/")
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
    suggestions.show([])
    let selection = editor.selectedRange()
    let snapshot = editor.string
    guard !editor.hasMarkedText(), selection.length == 0,
      let (token, range) = Self.suggestionToken(snapshot, at: selection.location)
    else {
      if force { report?("Type / for commands or @ for files.") }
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
        let replacement =
          value.hasPrefix("@")
          ? Self.fileReference(String(value.dropFirst())) : value
        replaceSuggestion(replacement + " ", range: range)
      }
      dismissSuggestions()
      window?.makeFirstResponder(editor)
    }
    if token.hasPrefix("/") {
      let commands = (provider?.slashCommands ?? []).map { "/" + $0.name }
      let skills = (provider?.skills ?? []).map { "/" + $0.name }
      var appCommands = working ? [] : ["/clear"]
      if !modelControl.isHidden && modelControl.isEnabled { appCommands.append("/model") }
      suggestions.show(
        Array(Set(appCommands + commands + skills)).sorted().filter {
          $0.localizedStandardContains(token)
        })
    } else if draft.newChat == nil, let remote = server as? RemoteServer {
      let id = self.id
      suggestionTask = Task { [weak self] in
        do {
          try await Task.sleep(for: .milliseconds(120))
          let paths = try await remote.chatFileNames(String(token.dropFirst()), chat: id)
          guard let self, !Task.isCancelled, editor.string == snapshot,
            editor.selectedRange() == selection
          else { return }
          suggestions.show(paths.map { "@" + $0 })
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

  func dismissSuggestions() {
    suggestionTask?.cancel()
    suggestions.show([])
  }

  func handleEditorKey(_ event: NSEvent) -> Bool {
    let modifiers = event.modifierFlags.intersection([.command, .shift, .option, .control])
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
    guard modifiers.isEmpty, [125, 126].contains(event.keyCode) else { return false }
    return navigateHistory(event.keyCode == 126 ? -1 : 1)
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
      historyDraft = editor.string
    }
    guard !historyEntries.isEmpty else { return false }
    let index = (historyPosition ?? -1) - direction
    guard index < historyEntries.count else { return true }
    historyPosition = index < 0 ? nil : index
    applyingHistory = true
    editor.string = historyPosition.map { historyEntries[$0] } ?? historyDraft
    let string = editor.string as NSString
    let cursor = direction < 0 ? 0 : string.length
    editor.setSelectedRange(NSRange(location: cursor, length: 0))
    draft.text = editor.string
    applyingHistory = false
    refresh()
    return true
  }
}
