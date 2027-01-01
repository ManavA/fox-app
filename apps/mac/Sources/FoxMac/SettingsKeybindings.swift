import AppKit
import FoxKit
import FoxTerm

extension Workspace {
  func keybindingCommand(_ id: String) -> String? {
    switch id {
    case "commandPalette.toggle": "Command Palette…"
    case "filePicker.toggle": "Find File…"
    case "projectSearch.toggle": "Search Project…"
    case "sidebar.toggle": "Toggle Sidebar"
    case "editor.openFavorite": "Open in Favorite Editor"
    case "chat.checkAndSearch": "FoxDB"
    case "diff.toggle": "Changes"
    case "thread.steerQueuedMessage": "Steer Queued Message"
    case "agent.nextNeedsYou": "Next Chat Needing Attention"
    case "terminal.new": "New Terminal Tab"
    case "workspace.split": "Split…"
    case "workspace.focusNext": "Next Pane"
    case "workspace.focusPrevious": "Previous Pane"
    case "chat.new": "New Chat…"
    case "chat.find": "Find…"
    case "chat.cycleDetail": "Change Chat Detail"
    case "thread.stop": "Stop Run"
    case "thread.editQueuedMessage": "Edit Queued Message…"
    case "thread.settle": "Mark done"
    case "thread.nextTurn": "Next message"
    case "thread.previousTurn": "Previous message"
    case "view.reopenClosed": "Reopen Closed Tab"
    case "modelPicker.toggle": "Choose Model"
    case "composer.effort": "Choose Thinking"
    case "composer.increaseEffort": ModelPickerShortcut.next.title
    case "composer.decreaseEffort": ModelPickerShortcut.previous.title
    case "terminal.toggle": "Toggle Terminal"
    case "terminal.split": "Split with Terminal"
    case "terminal.splitVertical": "Split Down"
    case "terminal.zoom": "Zoom Pane"
    case "preview.toggle": "Split with Browser"
    case "preview.refresh": "Reload Preview"
    case "preview.focusUrl": "Focus Web Address"
    default: nil
    }
  }

  var keybindingContext: [String: Bool] {
    let responder = window?.firstResponder as? NSView
    let composer = focused?.editor
    let panel = inspector?.classicPane?.content
    let terminalOpen = leaves.contains { if case .terminal = $0 { return true }; return false }
    let previewOpen = leaves.contains(where: \.isBrowser)
    return [
      "isMac": true,
      "isDesktop": true,
      "terminalOpen": terminalOpen || panel is TerminalView,
      "previewOpen": previewOpen || panel is Browser,
      "draftThreadRoute": focused?.draft.newChat != nil,
      "modelPickerOpen": focused?.modelPopover?.isShown == true,
      "usagePageOpen": usageSheet != nil,
      "terminalFocus": terminal != nil,
      "previewFocus": focusedBrowser != nil,
      "editableFocus": (responder as? NSTextView)?.isEditable == true,
      "composerFocus": composer != nil && responder === composer,
      "composerEmpty": focused?.draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true,
      "turnRunning": focused?.working ?? false,
      "rightPanelOpen": inspector != nil || leaves.count > 1,
    ]
  }

  func runSharedKeybinding(_ event: NSEvent) -> Bool {
    if palette == nil, inspector?.opensPointedFile(event) == true { return true }
    for rule in matchingKeyboardRules(event) where palette == nil || rule.command == "commandPalette.toggle" {
      if let palette, rule.command == "commandPalette.toggle" {
        if !palette.returnToStart() { hidePalette() }
        return true
      }
      if runKeyboardCommand(rule.command) { return true }
    }
    return false
  }

  func matchingKeyboardRules(_ event: NSEvent) -> [SettingsKeybindings.Rule] {
    guard let config = sharedKeybindings, window?.attachedSheet == nil,
      let key = event.charactersIgnoringModifiers?.lowercased() else { return [] }
    let flags = event.modifierFlags.intersection([.control, .option, .shift, .command])
    let context = keybindingContext
    let requiresModifier = focused.map { p.effectiveSendShortcut.requiresModifier($0.draft.text) } ?? false
    let canonicalKey = KeyboardRecorder.recorded(event)?.split(separator: "+").last.map(String.init)
    return KeyboardShortcutRows.resolved(config).reversed().filter { rule in
      guard rule.whenAst?.matches(context) != false, let binding = rule.effectiveBinding(requiresModifier: requiresModifier) else { return false }
      let eventKey = rule.command.hasPrefix("script.") && event.keyCode == 117
        ? ProjectActionShortcut.specialKeys["delete"] : key
      return (binding.key == eventKey || canonicalKey == rule.shortcut.key) && binding.flags == flags.rawValue
    }
  }

}

extension SettingsKeybindings.Rule {
  var target: SettingsKeybindings.Target {
    SettingsKeybindings.Target(command: command, key: shortcut.source, when: whenAst?.expression)
  }

  var label: String { KeyboardShortcutRows.label(command) }

  func effectiveBinding(requiresModifier: Bool) -> Binding? {
    guard let binding = shortcut.binding else { return nil }
    if requiresModifier, shortcut.source == "mod+enter",
      ["composer.sendAlternate", "composer.sendBackground", "composer.sendAndNextThread"].contains(command)
    {
      return Binding(key: binding.key, flags: binding.flags | NSEvent.ModifierFlags.shift.rawValue)
    }
    return binding
  }

}

extension SettingsKeybindings.Shortcut {
  var binding: Binding? {
    let specialKeys = ProjectActionShortcut.specialKeys.merging(["tab": "\t", "esc": "\u{1b}"]) { existing, _ in existing }
    let value: String
    if let special = specialKeys[key] {
      value = special
    } else if key.count == 1 {
      value = key
    } else if key.hasPrefix("f"), let number = Int(key.dropFirst()), (1...20).contains(number),
      let scalar = UnicodeScalar(NSF1FunctionKey + number - 1)
    {
      value = String(scalar)
    } else { return nil }
    var modifiers: NSEvent.ModifierFlags = []
    if modKey || metaKey { modifiers.insert(.command) }
    if ctrlKey { modifiers.insert(.control) }
    if shiftKey { modifiers.insert(.shift) }
    if altKey { modifiers.insert(.option) }
    return Binding(key: value, flags: modifiers.rawValue)
  }
}

extension Workspace {
  func acceptKeybindings(_ config: SettingsKeybindings) {
    sharedKeybindings = config
    guard let owner else { return }
    guard let remote = server as? RemoteServer else { return }
    for app in [owner.root] + owner.root.children
      where (app.workspace.server as? RemoteServer) === remote
    {
      app.workspace.sharedKeybindings = config
      app.workspace.commands = app.catalog()
    }
  }
}
