import AppKit
import FoxKit

final class ComposerSuggestions: Surface {
  private let rows = Surface()
  private let scroll = NSScrollView()
  private var buttons = [SuggestionRow]()
  private var query = ""
  private(set) var values = [String]()
  private(set) var index = 0
  private lazy var note: NSTextField = {
    let label = style.label("", -1, style.overlayMuted)
    label.lineBreakMode = .byTruncatingMiddle
    label.isHidden = true
    return label
  }()
  var choose: ((String) -> Void)?
  private let style: Style

  init(_ style: Style) {
    self.style = style
    super.init(frame: .zero)
    Overlay.paint(self, style)
    scroll.documentView = rows
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    scroll.autohidesScrollers = true
    scroll.scrollerStyle = .overlay
    setAccessibilityRole(.group)
    setAccessibilityLabel("Composer suggestions")
    isHidden = true
  }

  required init?(coder: NSCoder) { fatalError() }

  func show(_ values: [String], query: String = "", descriptions: [String: String] = [:], labels: [String: String] = [:]) {
    let visible = Array(values.prefix(Self.most))
    guard self.values != visible || self.query != query || !note.isHidden else { return }
    note.isHidden = true
    self.values = visible
    self.query = query
    for button in buttons {
      button.removeFromSuperview()
    }
    buttons = self.values.map { value in
      let entry = Self.entry(value, description: descriptions[value], label: labels[value])
      let button = SuggestionRow(entry, query: query, style: style)
      button.run = { [weak self] in self?.choose?(value) }
      rows.addSubview(button)
      return button
    }
    isHidden = buttons.isEmpty
    index = 0
    paintSelection()
    superview?.needsLayout = true
  }

  static let rowHeight: CGFloat = 28
  static let visibleRows = 7
  private static let most = 100
  static func selection(_ s: Style) -> NSColor { s.overlayChosen }
  static let teamPrefix = "team:"
  struct Entry { let symbol, name, detail: String }

  static func entry(_ value: String, description: String?, label: String?) -> Entry {
    if value.hasPrefix(teamPrefix) {
      return Entry(symbol: "person.2", name: label ?? String(value.dropFirst(teamPrefix.count)), detail: description ?? "")
    }
    if value.hasPrefix("@") {
      let path = value.dropFirst() as Substring
      let folder = (String(path) as NSString).deletingLastPathComponent
      return Entry(symbol: "doc", name: (String(path) as NSString).lastPathComponent, detail: folder)
    }
    if value.hasPrefix(Conversation.promptPrefix) {
      return Entry(symbol: "text.bubble", name: label ?? value, detail: description ?? "")
    }
    let skill = value.hasPrefix("$") || value.hasPrefix("/skill:")
    return Entry(symbol: skill ? "sparkles" : "terminal", name: label ?? value, detail: description ?? "")
  }

  /// Exact names first, then names that begin with the words, then the rest, each in the order it came.
  static func ranked(_ values: [String], query: String, names: (String) -> [String]) -> [String] {
    guard !query.isEmpty else { return values }
    let options: String.CompareOptions = [.caseInsensitive, .diacriticInsensitive]
    let places = values.map { value in
      names(value).map { name in
        name.compare(query, options: options) == .orderedSame ? 0
          : name.range(of: query, options: options.union(.anchored)) != nil ? 1
          : name.range(of: query, options: options) != nil ? 2 : 3
      }.min() ?? 3
    }
    return zip(values, places).enumerated().sorted { ($0.element.1, $0.offset) < ($1.element.1, $1.offset) }.map(\.element.0)
  }

  /// One quiet line instead of a list.
  func explain(_ text: String) {
    note.stringValue = text
    note.isHidden = false
    if note.superview == nil { addSubview(note) }
    note.setAccessibilityLabel(text)
    isHidden = false
    superview?.needsLayout = true
  }
  var lineCount: Int { note.isHidden ? min(values.count, Self.visibleRows) : 1 }

  func move(_ delta: Int) {
    guard !values.isEmpty else { return }
    index = (index + delta + values.count) % values.count
    paintSelection()
    superview?.layoutSubtreeIfNeeded()
    buttons[index].scrollToVisible(buttons[index].bounds)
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
      button.paint(i == index ? Self.selection(style) : .clear, style.corner(7))
      button.show(chosen: i == index, style)
    }
  }

  override func layout() {
    super.layout()
    put(scroll, 5, 5, bounds.width - 10, bounds.height - 10)
    rows.frame.size = NSSize(width: scroll.contentSize.width, height: CGFloat(buttons.count) * Self.rowHeight)
    for (row, button) in buttons.enumerated() {
      rows.put(button, 0, CGFloat(row) * Self.rowHeight, rows.bounds.width, Self.rowHeight)
    }
    if !note.isHidden { put(note, 13, 10, bounds.width - 26, 18) }
  }
}

final class SuggestionRow: ActionButton {
  let name: NSTextField
  let detail: NSTextField
  private let icon: NSImageView

  init(_ entry: ComposerSuggestions.Entry, query: String, style: Style) {
    name = style.label(entry.name, -2)
    detail = style.label(entry.detail, -3, style.muted)
    icon = NSImageView(image: style.symbol(entry.symbol, size: 12) ?? NSImage())
    super.init(frame: .zero)
    let title = NSMutableAttributedString(string: entry.name,
      attributes: [.font: style.font(-2), .foregroundColor: style.text])
    let match = (entry.name as NSString).range(of: query, options: [.caseInsensitive, .diacriticInsensitive])
    if match.length > 0 { title.addAttribute(.font, value: style.font(-2, .semibold), range: match) }
    name.attributedStringValue = title
    name.lineBreakMode = .byTruncatingMiddle
    detail.lineBreakMode = entry.symbol == "doc" ? .byTruncatingHead : .byTruncatingTail
    detail.alignment = .right
    icon.contentTintColor = style.muted
    self.title = ""
    isBordered = false
    for view in [icon, name, detail] as [NSView] {
      view.setAccessibilityElement(false)
      addSubview(view)
    }
    setAccessibilityLabel(entry.detail.isEmpty ? entry.name : entry.name + ", " + entry.detail)
  }
  required init?(coder: NSCoder) { fatalError() }

  func show(chosen: Bool, _ style: Style) {
    let title = NSMutableAttributedString(attributedString: name.attributedStringValue)
    title.addAttribute(.foregroundColor, value: chosen ? style.overlayChosenInk : style.text, range: NSRange(location: 0, length: title.length))
    name.attributedStringValue = title
    let quiet = chosen ? style.overlayChosenInk : style.overlayMuted
    detail.textColor = quiet
    icon.contentTintColor = quiet
  }

  override func hitTest(_ point: NSPoint) -> NSView? { super.hitTest(point) == nil ? nil : self }

  override func layout() {
    super.layout()
    let height = ceil(name.fittingSize.height), low = ceil(detail.fittingSize.height)
    let space = max(0, bounds.width - 38)
    let wide = min(ceil(name.fittingSize.width), space)
    icon.frame = NSRect(x: 8, y: floor((bounds.height - 14) / 2), width: 14, height: 14)
    name.frame = NSRect(x: 30, y: floor((bounds.height - height) / 2), width: wide, height: height)
    let rest = max(0, space - wide - 14)
    detail.isHidden = rest < 40
    detail.frame = NSRect(x: bounds.width - 8 - rest, y: floor((bounds.height - low) / 2), width: rest, height: low)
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
    let repeats = editor.hasMarkedText() || !mayRepeat ? nil : Self.repeatWords(draft.text)
    guard !editor.hasMarkedText(), selection.length == 0,
      let (token, range) = Self.suggestionToken(snapshot, at: selection.location)
    else {
      promptsFresh = false
      if let repeats { explainRepeat(repeats) }
      if force { report?("Type / for commands, $ for skills or @ for files.") }
      return
    }
    suggestions.choose = { [weak self] value in
      guard let self, editor.string == snapshot else { return }
      if value.hasPrefix(ComposerSuggestions.teamPrefix) {
        guard let address = teamAddresses.first(where: { ComposerSuggestions.teamPrefix + $0.title == value }) else { return }
        editor.insertTeam(address, in: range, style: s)
      } else if value == "/fork" {
        replaceSuggestion("", range: range)
        dismissSuggestions()
        continueInCopy()
        return
      } else if value == "/side" {
        replaceSuggestion("", range: range)
        dismissSuggestions()
        workspace?.startSideChat(from: id)
        return
      } else if value == "/clear" {
        replaceSuggestion("", range: range)
        draft.freshContext = true
        refresh()
      } else if value == "/save-prompt" {
        replaceSuggestion("", range: range)
        dismissSuggestions()
        savePrompt(draft.text)
        return
      } else if value.hasPrefix(Self.promptPrefix) {
        guard let prompt = knownPrompts.first(where: { Self.promptValue($0) == value }) else { return }
        dismissSuggestions()
        use(prompt) { [weak self] text in
          guard let self, editor.string == snapshot else { return }
          replaceSuggestion(text, range: range)
          window?.makeFirstResponder(editor)
        }
        return
      } else if value == "/model" {
        replaceSuggestion("", range: range)
        dismissSuggestions()
        showModelMenu()
        return
      } else {
        if value.hasPrefix("@") {
          editor.insertFileMention(String(value.dropFirst()), in: range, style: s)
        } else {
          let skill = value.hasPrefix("/skill:") ? String(value.dropFirst(7)) : value.hasPrefix("$") ? String(value.dropFirst()) : nil
          if let skill { editor.insertMention("$" + skill, in: range, style: s) }
          else { replaceSuggestion(value + " ", range: range) }
        }
      }
      dismissSuggestions()
      window?.makeFirstResponder(editor)
    }
    if token.hasPrefix("/") || token.hasPrefix("$") {
      let skillOnly = token.hasPrefix("$")
      if !skillOnly { loadPrompts() }
      let skills = (skillOnly || showSkillsInSlashMenu)
        ? (provider?.skills ?? []).filter { $0.enabled != false && $0.userInvocable != false } : []
      let skillPrefix = skillOnly ? "$" : "/skill:"
      let commands = skillOnly ? [] : provider?.slashCommands ?? []
      var entries = commands.map { ("/" + $0.name, $0.description ?? "Agent command") }
      if !skillOnly {
        if !working { entries.insert(("/clear", NativeStrings.text("Start with fresh context")), at: 0) }
        if mayRepeat { entries.insert(("/schedule", NativeStrings.text("Repeat a task, for example every weekday 9:00")), at: 0) }
        if online, draft.newChat == nil, maySideChat { entries.insert(("/side", NativeStrings.text("Ask beside this chat")), at: 0) }
        if lastAnswer != nil, online, draft.newChat == nil { entries.insert(("/fork", NativeStrings.text("Continue in a copy of this chat")), at: 0) }
        if savedPrompts != nil { entries.append(("/save-prompt", NativeStrings.text("Save this message as a prompt"))) }
        if !modelControl.isHidden && modelControl.isEnabled { entries.insert(("/model", NativeStrings.text("Choose a model")), at: 0) }
      }
      entries += skills.map { (skillPrefix + $0.name, $0.shortDescription ?? $0.description ?? "Run provider skill") }
      let prompts = skillOnly || savedPrompts == nil ? [] : SavedPrompt.matching(knownPrompts, String(token.dropFirst()))
      let labels = Dictionary(skills.map { (skillPrefix + $0.name, $0.displayName ?? $0.name) }
        + prompts.map { (Self.promptValue($0), "/" + $0.name) }, uniquingKeysWith: { first, _ in first })
      let descriptions = Dictionary(entries + prompts.map {
        (Self.promptValue($0), $0.place.title + " · " + String($0.text.prefix(200)).split(whereSeparator: \.isNewline).joined(separator: " "))
      }, uniquingKeysWith: { first, _ in first })
      let query = String(token.dropFirst())
      var known = Set<String>()
      let found = entries.map(\.0).filter {
        known.insert($0).inserted && (query.isEmpty || String($0.dropFirst()).localizedStandardContains(query)
          || labels[$0]?.localizedStandardContains(query) == true)
      }
      let ranked = ComposerSuggestions.ranked(found, query: query) { value in
        [String(value.dropFirst(value.hasPrefix("/skill:") ? 7 : 1)), labels[value]].compactMap { $0 }
      }
      // An empty search leaves room for a few prompts below the commands.
      let room = query.isEmpty ? max(4, 7 - prompts.count) : ranked.count
      let shown = ranked.prefix(room) + prompts.map(Self.promptValue) + ranked.dropFirst(room)
      suggestions.show(Array(shown), query: query, descriptions: descriptions,
        labels: skillOnly ? labels : labels.filter { $0.key.hasPrefix(Self.promptPrefix) })
      if shown.isEmpty, provider != nil {
        suggestions.explain(said(skillOnly ? "No skill matches “%1$@”" : "No command matches “%1$@”", query))
      }
    } else if fileNames != nil || server is any ComposerServer {
      let names = fileNames
      suggestionTask = Task { [weak self] in
        do {
          try await Task.sleep(for: .milliseconds(120))
          let query = String(token.dropFirst())
          let slow = Task { [weak self] in
            try await Task.sleep(for: .milliseconds(200))
            guard let self, !Task.isCancelled, editor.string == snapshot,
              editor.selectedRange() == selection else { return }
            suggestions.explain(NativeStrings.text("Searching files…"))
          }
          defer { slow.cancel() }
          let (paths, choices) = try await withTaskCancellationHandler {
            async let crew = self?.loadTeam() ?? []
            let paths = try await names?(query) ?? []
            return (paths, Self.teamChoices(await crew, query: query))
          } onCancel: {
            slow.cancel()
          }
          guard let self, !Task.isCancelled, editor.string == snapshot,
            editor.selectedRange() == selection
          else { return }
          slow.cancel()
          teamAddresses = choices
          let ranked = ComposerSuggestions.ranked(paths, query: query) { path in
            let name = (path as NSString).lastPathComponent
            return [name, (name as NSString).deletingPathExtension, path]
          }
          suggestions.show(choices.map { ComposerSuggestions.teamPrefix + $0.title } + ranked.map { "@" + $0 }, query: query)
          if paths.isEmpty, choices.isEmpty, token.count > 1 {
            suggestions.explain(said("No file named “%1$@”", String(token.dropFirst())))
          }
        } catch {
          guard !Task.isCancelled, let self else { return }
          suggestions.show([])
          if force { report?(error.localizedDescription) }
        }
      }
    }
  }

  /// Reads the prompts once for each word that begins with "/".
  private func loadPrompts() {
    guard let savedPrompts else { knownPrompts = []; return }
    guard !promptsFresh else { return }
    promptsFresh = true
    Task { [weak self] in
      let prompts = try? await savedPrompts.list()
      guard let self else { return }
      guard let prompts else { promptsFresh = false; return }
      guard prompts != knownPrompts else { return }
      knownPrompts = prompts
      if Self.suggestionToken(editor.string, at: editor.selectedRange().location)?.0.hasPrefix("/") == true { updateSuggestions() }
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
    updateStopHint()
  }

  func handleEditorKey(_ event: NSEvent) -> Bool {
    let modifiers = event.modifierFlags.intersection([.command, .shift, .option, .control])
    if modifiers.isEmpty, event.keyCode == 53, !suggestions.isHidden {
      dismissSuggestions()
      return true
    }
    if modifiers.isEmpty, suggestions.values.isEmpty, takeNextPrompt(event) { return true }
    if modifiers.isEmpty, !suggestions.values.isEmpty {
      switch event.keyCode {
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

/// Puts the words of a chip on the line of the text around it.
private final class ChipCell: NSTextAttachmentCell {
  private let drop: CGFloat

  init(_ icon: NSImage, font: NSFont) {
    drop = 2 + abs(font.descender)
    super.init(imageCell: icon)
  }
  required init(coder: NSCoder) { fatalError() }

  override func cellBaselineOffset() -> NSPoint { NSPoint(x: 0, y: -ceil(drop)) }
}

@MainActor
private final class FileMention: NSTextAttachment {
  let reference: String

  init(path: String, reference: String, style: Style) {
    self.reference = reference
    let icon = Self.chip((path as NSString).lastPathComponent, style: style)
    super.init(data: nil, ofType: nil)
    attachmentCell = ChipCell(icon, font: style.font(-2, .medium))
    bounds = NSRect(origin: NSPoint(x: 0, y: -2), size: icon.size)
  }

  static func chip(_ name: String, style: Style) -> NSImage {
    let font = style.font(-2, .medium)
    let title = NSAttributedString(string: name,
      attributes: [.font: font, .foregroundColor: style.text])
    let size = NSSize(width: ceil(title.size().width) + 16, height: ceil(title.size().height) + 4)
    let icon = NSImage(size: size, flipped: false) { bounds in
      style.raised.setFill()
      let chip = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: style.corner(5), yRadius: style.corner(5))
      chip.fill()
      style.line.setStroke()
      chip.stroke()
      title.draw(at: NSPoint(x: 8, y: 2))
      return true
    }
    icon.accessibilityDescription = name
    return icon
  }

  required init?(coder: NSCoder) { return nil }
}

@MainActor
private final class TeamMention: NSTextAttachment {
  let address: TeamAddress

  init(_ address: TeamAddress, style: Style) {
    self.address = address
    super.init(data: nil, ofType: nil)
    let icon = FileMention.chip(address.title, style: style)
    attachmentCell = ChipCell(icon, font: style.font(-2, .medium))
    bounds = NSRect(origin: NSPoint(x: 0, y: -2), size: icon.size)
  }
  required init?(coder: NSCoder) { return nil }
}

extension Editor {
  func insertTeam(_ address: TeamAddress, in range: NSRange, style: Style) {
    let value = NSMutableAttributedString(attachment: TeamMention(address, style: style))
    value.append(NSAttributedString(string: " ", attributes: typingAttributes))
    insertText(value, replacementRange: range)
  }

  private var teamMentions: [(TeamMention, NSRange)] {
    var found = [(TeamMention, NSRange)]()
    let value = attributedString()
    value.enumerateAttribute(.attachment, in: NSRange(location: 0, length: value.length)) { item, range, _ in
      if let mention = item as? TeamMention { found.append((mention, range)) }
    }
    return found
  }
  var teamAddresses: [TeamAddress] { teamMentions.map(\.0.address) }

  var textWithoutTeam: String {
    let value = NSMutableAttributedString(attributedString: attributedString())
    for (_, range) in teamMentions.reversed() { value.deleteCharacters(in: range) }
    return Self.wireText(value)
  }

  private static let fileReferencePattern = try! NSRegularExpression(
    pattern: #"\[(?:\\.|[^\]\\\n])*\]\(\./([^()\n]+)\)"#)

  private static let secretPattern = try! NSRegularExpression(
    pattern: #"\b([A-Za-z_][A-Za-z0-9_]{0,63}) \(saved in `[^`\n]+`; read it inside commands and never print it\)"#)
  static func hasSecretReference(_ text: String) -> Bool {
    secretPattern.firstMatch(in: text, range: NSRange(location: 0, length: text.utf16.count)) != nil
  }

  private static let skillPattern = try! NSRegularExpression(pattern: #"(?<!\S)\$([^\s$]+)(?!\S)"#)

  /// A skill as a chip. The agent still gets `$name`.
  func insertMention(_ reference: String, in range: NSRange, style: Style) {
    let attachment = FileMention(path: String(reference.dropFirst()), reference: reference, style: style)
    let value = NSMutableAttributedString(attributedString: NSAttributedString(attachment: attachment))
    value.append(NSAttributedString(string: " ", attributes: typingAttributes))
    insertText(value, replacementRange: range)
  }

  var promptText: String { Self.wireText(attributedString()) }

  private static func wireText(_ value: NSAttributedString) -> String {
    let text = NSMutableString(string: value.string)
    value.enumerateAttribute(.attachment, in: NSRange(location: 0, length: value.length),
      options: .reverse) { attachment, range, _ in
      if let team = attachment as? TeamMention { text.replaceCharacters(in: range, with: "@" + team.address.title) }
      if let file = attachment as? FileMention { text.replaceCharacters(in: range, with: file.reference) }
    }
    return text as String
  }

  func setPrompt(_ text: String, style: Style) {
    let value = NSMutableAttributedString(string: text, attributes: typingAttributes)
    let plain = text as NSString
    let all = NSRange(location: 0, length: plain.length)
    let matches = [Self.fileReferencePattern, Self.secretPattern, Self.skillPattern].flatMap { $0.matches(in: text, range: all) }
      .sorted {
        if $0.range.location == $1.range.location { return $0.range.length > $1.range.length }
        return $0.range.location < $1.range.location
      }
    var chips = [(NSRange, NSAttributedString)]()
    var end = 0
    for match in matches {
      guard match.range.location >= end else { continue }
      let reference = plain.substring(with: match.range)
      let path: String
      if match.regularExpression === Self.fileReferencePattern {
        guard let file = plain.substring(with: match.range(at: 1)).removingPercentEncoding,
          Conversation.fileReference(file) == reference else { continue }
        path = file
      } else {
        path = plain.substring(with: match.range(at: 1))
        guard match.regularExpression === Self.secretPattern || skillNames.contains(path) else { continue }
      }
      let attachment = NSAttributedString(attachment: FileMention(
        path: path, reference: reference, style: style))
      chips.append((match.range, attachment))
      end = NSMaxRange(match.range)
    }
    for (range, attachment) in chips.reversed() { value.replaceCharacters(in: range, with: attachment) }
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
