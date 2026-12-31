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
    case "workspace.split": "Split…"
    case "workspace.focusNext": "Next Pane"
    case "workspace.focusPrevious": "Previous Pane"
    case "chat.new": "New Chat…"
    case "chat.find": "Find…"
    case "chat.cycleDetail": "Change Chat Detail"
    case "thread.stop": "Stop Run"
    case "thread.editQueuedMessage": "Edit Queued Message…"
    case "thread.settle": "Settle"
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
    guard let config = sharedKeybindings, palette == nil, window?.attachedSheet == nil,
      let key = event.charactersIgnoringModifiers?.lowercased() else { return false }
    let flags = event.modifierFlags.intersection([.control, .option, .shift, .command])
    let context = keybindingContext
    for rule in config.keybindings.reversed() {
      guard rule.whenAst?.matches(context) != false, let binding = rule.shortcut.binding,
        binding.key == key, binding.flags == flags.rawValue,
        let title = keybindingCommand(rule.command),
        let command = commands.first(where: { $0.title == title })
      else { continue }
      command.run()
      return true
    }
    return false
  }
}

extension SettingsKeybindings.Rule {
  var target: SettingsKeybindings.Target {
    SettingsKeybindings.Target(command: command, key: shortcut.source, when: whenAst?.source)
  }

  var group: String {
    switch command.split(separator: ".").first {
    case "navigation", "sidebar", "rightPanel", "commandPalette", "filePicker", "projectSearch", "editor":
      "Navigation"
    case "thread", "chat", "pullRequest": "Chats"
    case "composer", "modelPicker": "Composer"
    case "terminal": "Terminal"
    case "preview", "diff": "Preview & diff"
    case "theme", "appearance", "themeEditor": "Appearance"
    case "script": "Project scripts"
    default: "Other"
    }
  }

  var label: String {
    let labels = [
      "commandPalette": "Command Palette", "filePicker": "File Picker", "rightPanel": "Right Panel",
      "projectSearch": "Project Search", "modelPicker": "Model Picker", "themeEditor": "Theme Editor",
    ]
    return command.split(separator: ".", maxSplits: 1).enumerated().map { _, part in
      let value = String(part)
      return labels[value] ?? value.replacingOccurrences(
        of: "([a-z])([A-Z])", with: "$1 $2", options: .regularExpression).capitalized
    }.joined(separator: ": ")
  }
}

extension SettingsKeybindings.Shortcut {
  var binding: Binding? {
    let specialKeys: [String: String] = [
      "enter": "\r", "escape": "\u{1b}", "space": " ", "tab": "\t", "backspace": "\u{7f}",
      "arrowup": String(UnicodeScalar(NSUpArrowFunctionKey)!),
      "arrowdown": String(UnicodeScalar(NSDownArrowFunctionKey)!),
      "arrowleft": String(UnicodeScalar(NSLeftArrowFunctionKey)!),
      "arrowright": String(UnicodeScalar(NSRightArrowFunctionKey)!),
    ]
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

extension Settings {
  func renderSharedKeybindings(
    _ config: SettingsKeybindings, in document: Surface, width: CGFloat, query: [Substring]
  ) {
    let style = workspace.s
    let groups = ["Navigation", "Chats", "Composer", "Terminal", "Preview & diff", "Appearance", "Project scripts", "Other"]
    let matches = config.keybindings.filter { rule in
      let text = [rule.label, rule.shortcut.source, rule.whenAst?.source].compactMap { $0 }.joined(separator: " ")
      return query.allSatisfy { text.localizedStandardContains(String($0)) }
    }
    var y: CGFloat = 4
    for message in ([keybindingsError].compactMap { $0 } + (config.issues ?? []).map(\.message)).prefix(5) {
      document.put(style.label(message, -2, style.red), 12, y, width - 24, 26)
      y += 30
    }
    let grouped = Dictionary(grouping: matches, by: \.group)
    for group in groups {
      guard let rules = grouped[group] else { continue }
      document.put(style.label(group, 0, style.text, .semibold), 16, y, width - 32, 28)
      y += 34
      let card = Surface()
      card.paint(style.panel, 8, style.line)
      document.put(card, 0, y, width, CGFloat(rules.count) * 64)
      for (index, rule) in rules.enumerated() {
        let row = Surface()
        row.identifier = NSUserInterfaceItemIdentifier(rawValue: rule.label)
        let label = style.label(rule.label, -1, style.text, .medium)
        let condition = rule.whenAst?.source ?? "Always"
        let when = style.button(condition) { [weak self] in self?.editSharedKeybinding(rule) }
        when.isBordered = false
        when.toolTip = "When " + condition
        when.setAccessibilityLabel(when.toolTip)
        let display = rule.shortcut.binding.map { binding in
          Command("", "", binding.key, NSEvent.ModifierFlags(rawValue: binding.flags)).shortcut
        } ?? rule.shortcut.source
        let key = style.button(display) { [weak self] in self?.editSharedKeybinding(rule) }
        key.setAccessibilityLabel("Edit keys for " + rule.label)
        key.isBordered = true
        let editable = workspace.permissions.contains("settings:write") && workspace.live
        when.isEnabled = editable
        key.isEnabled = editable
        row.put(label, 16, 10, width - 165, 21)
        row.put(style.label("When", -3, style.muted), 16, 35, 40, 20)
        row.put(when, 56, 34, min(width - 200, max(66, when.intrinsicContentSize.width)), 22)
        row.put(key, width - 136, 18, 120, 28)
        if index > 0 {
          let divider = Surface()
          divider.paint(style.line.withAlphaComponent(0.3))
          row.put(divider, 1, 0, width - 2, 0.5)
        }
        card.put(row, 0, CGFloat(index) * 64, width, 64)
      }
      y += CGFloat(rules.count) * 64 + 24
    }
    let fast = ModelPickerShortcut.fast
    let fastCommand = workspace.commands.first { $0.title == fast.title }
    let showFast = query.allSatisfy { (fast.title + " " + (fastCommand?.shortcut ?? fast.keys) + " Composer")
      .localizedStandardContains(String($0)) }
    if showFast {
      document.put(style.label(fast.title, -1, style.text, .medium), 16, y, width - 165, 24)
      document.put(style.label("Composer", -3, style.muted), 16, y + 24, width - 165, 20)
      document.put(style.label(fastCommand?.shortcut ?? fast.keys, -1, style.muted), width - 136, y, 120, 24)
      y += 56
    }
    if matches.isEmpty && !showFast {
      document.put(style.label("No keybindings match your search.", -2, style.muted), 12, y, width - 24, 24)
      y += 28
    }
    document.setFrameSize(NSSize(width: width, height: y))
  }

  func revealSharedKeybinding(_ title: String, in list: NSScrollView) -> Bool {
    guard let document = list.documentView,
      let row = document.subviews.lazy.flatMap(\.subviews).first(where: { $0.identifier?.rawValue == title })
    else { return false }
    row.scrollToVisible(row.bounds)
    row.paint(workspace.s.sidebarSelected, 5)
    return true
  }

  func openSharedKeybindingsFile() {
    guard let server = workspace.server as? RemoteServer,
      let config = workspace.sharedKeybindings,
      let path = config.keybindingsConfigPath, let editor = config.availableEditors?.first else { return }
    Task {
      do { try await server.openSettingsKeybindings(path, editor: editor) }
      catch { showKeybindingFailure(error) }
    }
  }

  func loadSharedKeybindings() {
    guard let server = workspace.server as? RemoteServer, workspace.live, workspace.connected else { return }
    hostTask = Task { [weak self] in
      do {
        let config = try await server.settingsKeybindings()
        guard let self, !Task.isCancelled, page == .keyboard else { return }
        applyKeybindings(config)
      } catch {
        guard let self, !Task.isCancelled else { return }
        keybindingsError = "Couldn’t load environment keybindings."
        filterShortcuts()
      }
    }
  }

  func applyKeybindings(_ config: SettingsKeybindings) {
    workspace.acceptKeybindings(config)
    keybindingsError = nil
    if let owner = workspace.owner {
      workspace.commands = owner.catalog()
      owner.installMenus()
    }
    filterShortcuts()
  }

  func editSharedKeybinding(_ rule: SettingsKeybindings.Rule? = nil) {
    guard let window, let server = workspace.server as? RemoteServer,
      workspace.permissions.contains("settings:write") else { return }
    let form = SettingsForm(title: rule == nil ? "Add keybinding" : "Edit keybinding")
    let command = form.field("Command", value: rule?.command ?? "")
    let key = form.field("Keys", value: rule?.shortcut.source ?? "")
    let condition = form.field("When", value: rule?.whenAst?.source ?? "")
    if let rule {
      let remove = workspace.s.button("Remove keybinding") { [weak self] in
        guard let self, let sheet = window.attachedSheet else { return }
        window.endSheet(sheet, returnCode: .cancel)
        Task {
          do {
            try await server.removeSettingsKeybinding(rule.target)
            try await refreshSharedKeybindings(server)
          } catch { showKeybindingFailure(error) }
        }
      }
      form.add("", remove, height: 26)
    }
    form.present(on: window) { [weak self] in
      guard let self else { return nil }
      let id = command.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      let shortcut = key.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      let when = condition.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !id.isEmpty, !shortcut.isEmpty else { return "Enter a command and its keys." }
      let proposed = SettingsKeybindings.Target(command: id, key: shortcut, when: when.isEmpty ? nil : when)
      if workspace.sharedKeybindings?.keybindings.contains(where: {
        $0.command != id && $0.shortcut.source == shortcut && $0.whenAst?.source == proposed.when
      }) == true { return "This shortcut conflicts with another command in the same context." }
      Task {
        do {
          try await server.saveSettingsKeybinding(proposed, replacing: rule?.target)
          try await refreshSharedKeybindings(server)
        } catch { showKeybindingFailure(error) }
      }
      return nil
    }
  }

  private func refreshSharedKeybindings(_ server: RemoteServer) async throws {
    let config = try await server.settingsKeybindings()
    guard (workspace.server as? RemoteServer) === server else { return }
    applyKeybindings(config)
  }

  private func showKeybindingFailure(_ error: Error) {
    keybindingsError = error.localizedDescription
    filterShortcuts()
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
