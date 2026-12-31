import AppKit
import FoxKit

enum TerminalPrefixChoice: String, Codable, CaseIterable {
  case off, controlSpace = "ctrl-space", controlB = "ctrl-b"

  var title: String {
    switch self {
    case .off: "Off"
    case .controlSpace: "Ctrl+Space"
    case .controlB: "Ctrl+B"
    }
  }
}

extension Preferences {
  var keyboardTerminalPrefix: TerminalPrefixChoice {
    get { terminalPrefixKey ?? (terminalPrefix == true ? (terminalPrefixSpace == true ? .controlSpace : .controlB) : .off) }
    set {
      terminalPrefixKey = newValue
      terminalPrefix = newValue != .off
      terminalPrefixSpace = newValue == .controlSpace
    }
  }
}

enum KeyboardShortcutRows {
  enum Source: String { case standard = "Default", custom = "Custom", project = "Project" }

  struct Row {
    let command: String
    let rule: SettingsKeybindings.Rule?
    let defaultRule: SettingsKeybindings.Rule?
    let source: Source
    let send: SendShortcut

    var label: String { KeyboardShortcutRows.label(command) }
    var when: String { rule?.whenAst?.expression ?? "" }
    var isUnassigned: Bool { rule == nil || (when == "false" && rule?.shortcut.source == defaultRule?.shortcut.source) }
    var keyMarks: [String] {
      guard let shortcut = rule?.shortcut, !isUnassigned else { return [] }
      let flags = rule?.effectiveBinding(requiresModifier: send == .modifier)?.flags ?? 0
      return KeyboardShortcutRows.marks(shortcut.key, flags: flags)
    }

    func matches(_ query: String) -> Bool {
      if query == "+" { return !isUnassigned && rule?.shortcut.key == "+" }
      let names = [label, command, label.replacingOccurrences(of: "Chat", with: "Thread"), source.rawValue]
      if names.contains(where: { $0.localizedStandardContains(query) }) { return true }
      if isUnassigned { return "Unassigned".localizedStandardContains(query) }
      guard let shortcut = rule?.shortcut else { return false }
      let text = [shortcut.source, when.isEmpty ? "Always" : when, keyMarks.joined()]
      if text.contains(where: { $0.localizedStandardContains(query) }) { return true }
      let queryTokens = KeyboardShortcutRows.chordTokens(query)
      let rowTokens = KeyboardShortcutRows.chordTokens(shortcut.source).union(
        KeyboardShortcutRows.chordTokens(keyMarks.joined(separator: " ")))
      return !queryTokens.isEmpty && queryTokens.isSubset(of: rowTokens)
    }

    var actions: [String] {
      var choices: [String] = []
      if source == .custom, defaultRule != nil { choices.append("Reset to default") }
      if source == .standard, rule != nil { choices.append("Unassign") }
      if source != .standard, !isUnassigned { choices.append("Remove") }
      return choices
    }
  }

  struct Group {
    let title: String
    let rows: [Row]
  }

  private static let sections = [
    "Navigation", "Chats", "Composer", "Terminal", "Preview & diff", "Appearance", "Project scripts", "Other",
  ]

  static func group(_ command: String) -> String {
    switch command.split(separator: ".").first {
    case "navigation", "sidebar", "rightPanel", "commandPalette", "filePicker", "projectSearch", "editor": "Navigation"
    case "thread", "chat", "pullRequest": "Chats"
    case "composer", "modelPicker": "Composer"
    case "terminal": "Terminal"
    case "preview", "diff": "Preview & diff"
    case "theme", "appearance", "themeEditor": "Appearance"
    case "script": "Project scripts"
    default: "Other"
    }
  }

  static func label(_ command: String) -> String {
    if let title = KeyboardShortcutDefaults.labels[command] { return title }
    let words = command.split(separator: ".").map {
      $0.replacingOccurrences(of: "([a-z0-9])([A-Z])", with: "$1 $2", options: .regularExpression)
        .replacingOccurrences(of: "[-_]", with: " ", options: .regularExpression).capitalized
    }
    if command.hasPrefix("script."), command.hasSuffix(".run") {
      return "Run Script: " + words.dropFirst().dropLast().joined(separator: ": ")
    }
    return words.joined(separator: ": ")
  }

  static func marks(_ key: String, flags: UInt) -> [String] {
    let modifiers = NSEvent.ModifierFlags(rawValue: flags)
    let names = [" ": "Space", "space": "Space", "enter": "Enter", "escape": "Esc",
      "arrowup": "Up", "arrowdown": "Down", "arrowleft": "Left", "arrowright": "Right"]
    return [(.control, "⌃"), (.option, "⌥"), (.shift, "⇧"), (.command, "⌘")]
      .compactMap { (flag: NSEvent.ModifierFlags, mark: String) in modifiers.contains(flag) ? mark : nil }
      + [names[key] ?? key.prefix(1).uppercased() + key.dropFirst()]
  }

  static func resolved(_ config: SettingsKeybindings?) -> [SettingsKeybindings.Rule] {
    let rules = config?.keybindings ?? []
    let bound = Set(rules.map(\.command))
    return KeyboardShortcutDefaults.rules.filter { !bound.contains($0.command) } + rules
  }

  static func groups(config: SettingsKeybindings?, send: SendShortcut, search: String) -> [Group] {
    let rules = Dictionary(grouping: resolved(config), by: \.command)
    let defaults = Dictionary(grouping: KeyboardShortcutDefaults.rules, by: \.command)
    let catalog = KeyboardShortcutDefaults.catalog.map(\.command)
    let extras = Set(rules.keys).subtracting(catalog)
    let commands = catalog + extras.sorted()
    let query = search.trimmingCharacters(in: .whitespacesAndNewlines)
    var rows: [Row] = []
    for command in commands {
      let active = rules[command] ?? []
      let baseline = defaults[command] ?? []
      if active.isEmpty {
        rows.append(Row(command: command, rule: nil, defaultRule: nil, source: .standard, send: send))
      }
      var seen: Set<String> = []
      for rule in active.sorted(by: { $0.shortcut.source.localizedCompare($1.shortcut.source) == .orderedAscending }) {
        let key = rule.shortcut.source
        let condition = rule.whenAst?.expression ?? ""
        guard seen.insert(key + "\u{0}" + condition).inserted else { continue }
        let exact = baseline.first { $0.shortcut.source == key && ($0.whenAst?.expression ?? "") == condition }
        let missing = baseline.filter { candidate in
          !active.contains { $0.shortcut.source == candidate.shortcut.source &&
            ($0.whenAst?.expression == candidate.whenAst?.expression || $0.whenAst?.expression == "false") }
        }
        let original = exact ?? (condition == "false" ? baseline.first { $0.shortcut.source == key } : nil)
          ?? missing.first { ($0.whenAst?.expression ?? "") == condition } ?? missing.first
          ?? baseline.first { ($0.whenAst?.expression ?? "") == condition } ?? baseline.first
        let source: Source = command.hasPrefix("script.") ? .project : (exact == nil ? .custom : .standard)
        rows.append(Row(command: command, rule: rule, defaultRule: original, source: source, send: send))
      }
    }
    let matching = query.isEmpty ? rows : rows.filter { $0.matches(query) }
    let byGroup = Dictionary(grouping: matching) { group($0.command) }
    return sections.compactMap { name in byGroup[name].map { Group(title: name, rows: $0) } }
  }

  static func chordTokens(_ value: String) -> Set<String> {
    let aliases = ["cmd": "meta", "command": "meta", "mod": "meta", "⌘": "meta", "control": "ctrl",
      "⌃": "ctrl", "option": "alt", "⌥": "alt", "⇧": "shift", "escape": "esc"]
    let expanded = value.replacingOccurrences(of: "[⌘⌃⌥⇧]", with: " $0 ", options: .regularExpression)
    var tokens = Set(expanded.lowercased().split { $0 == "+" || $0.isWhitespace }
      .map { aliases[String($0)] ?? String($0) })
    if value.hasPrefix("+") || value.contains("++") || value.range(of: #"[⌘⌃⌥⇧]\s*\+$"#, options: .regularExpression) != nil {
      tokens.insert("+")
    }
    return tokens
  }

  static func conflictLabels(for key: String, when: String, excluding original: Row?, rows: [Row]) -> [String] {
    let chord = chordTokens(key)
    guard !chord.isEmpty else { return [] }
    return Set(rows.compactMap { row -> String? in
      guard let shortcut = row.rule?.shortcut, !row.isUnassigned,
        chordTokens(shortcut.source) == chord, overlaps(row.when, when),
        row.command != original?.command || row.when != original?.when || shortcut.source != original?.rule?.shortcut.source
      else { return nil }
      return row.label
    }).sorted()
  }

  static func overlaps(_ lhs: String, _ rhs: String) -> Bool {
    lhs != "false" && rhs != "false" && (lhs.isEmpty || rhs.isEmpty || lhs == "true" || rhs == "true" || lhs == rhs)
  }
}

extension SettingsKeybindings.Condition {
  var expression: String {
    switch self {
    case .identifier(let name): name
    case .not(let condition): "!" + condition.operand
    case .and(let left, let right): left.operand + " && " + right.operand
    case .or(let left, let right): left.operand + " || " + right.operand
    }
  }

  private var operand: String {
    switch self {
    case .identifier, .not: expression
    case .and, .or: "(" + expression + ")"
    }
  }
}
