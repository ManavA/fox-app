import AppKit
import FoxKit

extension Settings {
  func beginKeyboardEdit(_ row: KeyboardShortcutRows.Row? = nil, recording: Bool = false) {
    guard keyboardEditable, !keyboardWriting else { return }
    let draft = KeyboardShortcutDraft(row, recording: recording)
    if row?.isUnassigned == true, let condition = row?.defaultRule?.whenAst {
      draft.when = condition.expression
    }
    if row == nil {
      keyboardNewDraft = draft
      shortcutsScroll?.contentView.scroll(to: .zero)
    } else { keyboardDraft = draft }
    filterShortcuts()
  }

  func keyboardEditor(_ draft: KeyboardShortcutDraft, in parent: Surface, y: CGFloat, width: CGFloat) -> CGFloat {
    let s = workspace.s
    let editor = Surface()
    let new = draft.original == nil
    let compact = width < 510
    let commandWidth = compact ? width - 32 : max(140, width - 350)
    let controlsY: CGFloat = compact ? 50 : 12
    let conditionY = controlsY + 36
    let active = !keyboardWriting && keyboardEditable
    let dismiss = keyboardButton("", "xmark") { [weak self] in
      if new { self?.keyboardNewDraft = nil } else { self?.keyboardDraft = nil }
      self?.filterShortcuts()
    }
    dismiss.setAccessibilityLabel(new ? "Cancel new shortcut" : "Cancel")
    let save = keyboardButton(NativeStrings.text(keyboardWriting ? "Saving" : "Save"), bordered: true) { [weak self, weak draft] in
      guard let draft else { return }
      self?.saveKeyboardDraft(draft)
    }
    func validate() {
      save.isHidden = !draft.changedCondition && draft.error == nil
      save.isEnabled = active && !draft.command.isEmpty && !draft.key.isEmpty
        && KeyboardWhenExpression.isValid(draft.when)
    }
    if new {
      let groups = KeyboardShortcutRows.groups(config: keyboardConfig, send: workspace.p.effectiveSendShortcut, search: "")
      let commands = Dictionary(groups.flatMap(\.rows).map { ($0.command, $0.label) }, uniquingKeysWith: { first, _ in first })
      let ids = commands.keys.sorted { (commands[$0] ?? $0).localizedStandardCompare(commands[$1] ?? $1) == .orderedAscending }
      let titles = distinctDisplayNames(ids.map { commands[$0] ?? $0 })
      let selected = ids.firstIndex(of: draft.command).map { titles[$0] } ?? "Select command"
      let command = Choice("Command", ["Select command"] + titles, selected) { [weak self] value in
        if let index = titles.firstIndex(of: value) { draft.command = ids[index] }
        else { draft.command = "" }
        if draft.command.isEmpty || draft.key.isEmpty { self?.filterShortcuts() } else { self?.saveKeyboardDraft(draft) }
      }
      command.isEnabled = active
      command.shownTitle = selected
      command.useSettingsStyle(s)
      editor.put(command, 16, 12, commandWidth, 30)
    } else {
      editor.put(s.label(NativeStrings.text(draft.original?.label ?? ""), -2, s.text, .medium), 16, 12, commandWidth, 26)
    }

    let recorder = KeyboardRecorder(style: s, draft: draft) { [weak self] key in self?.recordedKeyboard(key, for: draft) }
    recorder.setAccessibilityLabel(new ? "Shortcut" : NativeStrings.format("Shortcut for %@", NativeStrings.text(draft.original?.label ?? "")))
    recorder.isEnabled = active
    let recorderX: CGFloat = compact ? 16 : width - 321
    editor.put(recorder, recorderX, controlsY, min(176, width - 145 - recorderX), 30)
    editor.put(save, width - 133, controlsY, 74, 30)
    dismiss.isEnabled = !keyboardWriting
    editor.put(dismiss, width - 45, controlsY, 28, 30)

    let condition = keyboardButton(keyboardWhenTitle(draft), "chevron.down", trailing: true) {}
    condition.setAccessibilityLabel("Edit when clause")
    condition.isEnabled = active
    condition.run = { [weak self, weak condition] in
      guard let self, let condition else { return }
      showKeyboardWhen(draft, anchor: condition) {
        condition.title = self.keyboardWhenTitle(draft)
        validate()
      }
    }
    let word = s.label(NativeStrings.text("Works"), -2, s.muted)
    let wordWidth = ceil(word.intrinsicContentSize.width) + 6
    editor.put(word, 16, conditionY + 3, wordWidth, 18)
    editor.put(condition, 18 + wordWidth, conditionY, min(width - 70, max(90, condition.intrinsicContentSize.width + 20)), 23)
    let warning = draft.clash.map { clash in
      NativeStrings.format("%1$@ is used by %2$@.", KeyboardShortcutRows.chord(clash.key),
        Set(clash.rows.map(\.label)).sorted().map(NativeStrings.text).joined(separator: ", "))
    }
    let status = draft.error ?? warning
    let errorHeight: CGFloat = status == nil ? 0 : 32
    if let status {
      let label = s.label(status, -2, draft.error == nil ? s.text : s.red)
      let move = draft.error == nil ? SoftButton(NativeStrings.text("Use here instead"), .second, style: s, height: 24) { [weak self] in
        self?.takeKeyboardKeys(draft)
      } : nil
      let moveWidth = move?.intrinsicContentSize.width ?? 0
      let labelWidth = min(ceil(label.intrinsicContentSize.width) + 4, width - 42 - moveWidth)
      label.toolTip = status
      editor.put(label, 16, conditionY + 32, labelWidth, 18)
      if let move {
        move.isEnabled = active
        editor.put(move, 26 + labelWidth, conditionY + 29, moveWidth, 24)
      }
    }
    validate()
    let height = conditionY + 35 + errorHeight
    parent.put(editor, 0, y, width, height)
    if draft.recording {
      Task { @MainActor [weak recorder] in
        guard let recorder else { return }
        recorder.window?.makeFirstResponder(recorder)
        recorder.scrollToVisible(recorder.bounds)
      }
    }
    return height
  }

  private func keyboardWhenTitle(_ draft: KeyboardShortcutDraft) -> String {
    draft.when.isEmpty ? NativeStrings.text("everywhere") : KeyboardWhenExpression.parse(draft.when)?.words ?? draft.when
  }

  private func showKeyboardWhen(_ draft: KeyboardShortcutDraft, anchor: NSView, changed: @escaping () -> Void) {
    let editor = KeyboardWhenEditor(style: workspace.s, expression: draft.when)
    editor.changed = { expression in draft.when = expression; changed() }
    let popover = NSPopover()
    popover.animates = Motion.enabled
    popover.appearance = workspace.appearance
    popover.behavior = .transient
    let controller = NSViewController()
    controller.view = editor
    editor.resized = { [weak popover] size in popover?.contentSize = size }
    popover.contentViewController = controller
    popover.contentSize = editor.frame.size
    keyboardWhenPopover = popover
    popover.show(relativeTo: anchor.bounds, of: anchor, preferredEdge: .maxY)
  }

  func recordedKeyboard(_ key: String?, for draft: KeyboardShortcutDraft) {
    draft.clash = nil
    guard let key else {
      if draft.original == nil { draft.key = "" } else if !draft.changedCondition { keyboardDraft = nil }
      return filterShortcuts()
    }
    if key == draft.original?.rule?.shortcut.source, draft.original?.isUnassigned == false, !draft.changedCondition {
      keyboardDraft = nil
      return filterShortcuts()
    }
    let old = draft.key
    draft.key = key
    saveKeyboardDraft(draft)
    if draft.clash != nil { draft.key = old }
    filterShortcuts()
  }

  /// Saves at once, or names the command that already holds the keys and changes nothing.
  func saveKeyboardDraft(_ draft: KeyboardShortcutDraft) {
    guard !draft.command.isEmpty, !draft.key.isEmpty, KeyboardWhenExpression.isValid(draft.when) else { return }
    let rows = KeyboardShortcutRows.groups(config: keyboardConfig, send: workspace.p.effectiveSendShortcut, search: "").flatMap(\.rows)
    let taken = KeyboardShortcutRows.conflicts(for: draft.key,
      when: KeyboardWhenExpression.parse(draft.when)?.expression ?? "", excluding: draft.original, rows: rows)
      .filter { $0.command != draft.command }
    draft.clash = taken.isEmpty ? nil : (draft.key, taken)
    guard taken.isEmpty else { return filterShortcuts() }
    storeKeyboardDraft(draft, moving: [])
  }

  func takeKeyboardKeys(_ draft: KeyboardShortcutDraft) {
    guard let clash = draft.clash else { return }
    draft.clash = nil
    draft.key = clash.key
    storeKeyboardDraft(draft, moving: clash.rows)
  }

  private func storeKeyboardDraft(_ draft: KeyboardShortcutDraft, moving taken: [KeyboardShortcutRows.Row]) {
    let target = SettingsKeybindings.Target(command: draft.command, key: draft.key, when: KeyboardWhenExpression.parse(draft.when)?.expression)
    let steps = taken.compactMap { row in
      row.rule.map { KeyboardStep(new: row.source == .standard ? $0.target.unassigned : nil, old: $0.target) }
    } + [KeyboardStep(new: target, old: draft.original?.rule?.target)]
    writeKeyboardChanges("Unable to save the shortcut", closing: draft, steps)
  }

  func performKeyboardAction(_ action: String, row: KeyboardShortcutRows.Row) {
    guard let old = row.rule?.target, row.actions.contains(action) else { return }
    switch action {
    case "Reset to default":
      guard let baseline = row.defaultRule?.target else { return }
      writeKeyboardChanges("Unable to save the shortcut", [KeyboardStep(new: baseline, old: old)])
    case "Unassign":
      writeKeyboardChanges("Unable to save the shortcut", [KeyboardStep(new: old.unassigned, old: old)])
    default:
      writeKeyboardChanges("Unable to remove the shortcut", [KeyboardStep(new: nil, old: old)])
    }
  }

  private func writeKeyboardChanges(_ title: String, closing draft: KeyboardShortcutDraft? = nil, on chosen: [KeyboardEnvironment]? = nil,
    _ steps: [KeyboardStep]
  ) {
    guard keyboardEditable, !keyboardWriting else { return }
    let targets = chosen ?? keyboardTargets
    keyboardWriting = true
    keybindingsError = nil
    draft?.error = nil
    filterShortcuts()
    keyboardMutation = Task { [weak self] in
      let results = await withTaskGroup(of: (String, SettingsKeybindings?, String?).self) { group in
        for target in targets {
          guard let server = target.server else { continue }
          group.addTask {
            do {
              for step in steps { try await step.run(server) }
              return (target.id, try await server.settingsKeybindings(), nil)
            } catch {
              return (target.id, try? await server.settingsKeybindings(), error.localizedDescription)
            }
          }
        }
        var results: [(String, SettingsKeybindings?, String?)] = []
        for await result in group { results.append(result) }
        return results
      }
      guard let self else { return }
      for (id, config, _) in results {
        if let config { acceptKeyboardConfig(config, id: id) }
      }
      keyboardWriting = false
      if let failure = results.compactMap({ $0.2 }).first {
        let message = title + ". " + failure
        if let draft { draft.error = message } else { keybindingsError = message }
      } else {
        undoManager?.registerUndo(withTarget: self) { settings in
          settings.writeKeyboardChanges(title, on: targets, steps.reversed().map(\.inverse))
        }
      }
      if let draft, draft.error == nil {
        if keyboardDraft === draft { keyboardDraft = nil }
        if keyboardNewDraft === draft { keyboardNewDraft = nil }
      }
      if page == .keyboard { filterShortcuts() }
    }
  }

  var keyboardTargetForFile: (any KeyboardSettingsHost)? {
    let targets = keyboardEnvironments
    let target = keyboardEnvironment.flatMap { id in targets.first { $0.id == id } } ?? targets.first
    return target?.permissions.contains("orchestration:operate") == true ? target?.server : nil
  }

  func openSharedKeybindingsFile() {
    guard let server = keyboardTargetForFile, let config = keyboardConfig,
      let path = config.keybindingsConfigPath, let editors = config.availableEditors,
      let editor = workspace.p.favoriteDraftEditor.flatMap({ editors.contains($0) ? $0 : nil }) ?? editors.first
    else { return }
    keyboardMutation = Task { [weak self] in
      do { try await server.openSettingsKeybindings(path, editor: editor) }
      catch {
        self?.keybindingsError = NativeStrings.text("Unable to open the shortcuts file.") + " " + NativeStrings.text(error.localizedDescription)
        self?.filterShortcuts()
      }
    }
  }

  func loadSharedKeybindings() {
    hostTask?.cancel()
    let targets = keyboardTargets
    guard (workspace.live || keyboardHostFixtures != nil), targets.contains(where: { $0.server != nil }) else { keyboardLoading = false; return }
    keyboardLoading = true
    hostTask = Task { [weak self] in
      await withTaskGroup(of: (String, SettingsKeybindings?).self) { group in
        for target in targets {
          if let server = target.server {
            group.addTask { (target.id, try? await server.settingsKeybindings()) }
          }
        }
        for await (id, config) in group {
          guard let self, !Task.isCancelled, self.page == .keyboard else { return }
          if let config { self.acceptKeyboardConfig(config, id: id) }
          else { self.keybindingsError = "Couldn’t load the shortcuts of this computer." }
        }
      }
      guard let self, !Task.isCancelled, page == .keyboard else { return }
      keyboardLoading = false
      filterShortcuts()
    }
  }

  private func acceptKeyboardConfig(_ config: SettingsKeybindings, id: String) {
    if id == keyboardEnvironments.first?.id {
      workspace.acceptKeybindings(config.fillingMetadata(from: workspace.sharedKeybindings))
      workspace.owner?.installMenus()
    } else {
      keyboardConfigs[id] = config.fillingMetadata(from: keyboardConfigs[id])
    }
  }

  func applyKeybindings(_ config: SettingsKeybindings) {
    acceptKeyboardConfig(config, id: keyboardEnvironments.first?.id ?? "")
    if page == .keyboard && !keyboardWriting { filterShortcuts() }
  }
}

private struct KeyboardStep: Sendable {
  let new, old: SettingsKeybindings.Target?
  var inverse: Self { Self(new: old, old: new) }

  func run(_ server: any KeyboardSettingsHost) async throws {
    if let new { try await server.saveSettingsKeybinding(new, replacing: old) }
    else if let old { try await server.removeSettingsKeybinding(old) }
  }
}

private extension SettingsKeybindings.Target {
  var unassigned: Self { Self(command: command, key: key, when: "false") }
}

final class KeyboardRecorder: ActionButton {
  let draft: KeyboardShortcutDraft
  private let recorded: (String?) -> Void

  init(style: Style, draft: KeyboardShortcutDraft, recorded: @escaping (String?) -> Void) {
    self.draft = draft
    self.recorded = recorded
    super.init(frame: .zero)
    isBordered = false
    paint(style.settingsControlFill, style.corner(8), style.settingsContrastEdge)
    setChromeFocus(style.accent)
    font = style.font(-2, .regular, mono: true)
    title = draft.recording ? NativeStrings.text("Press shortcut") : draft.key.isEmpty ? NativeStrings.text("Unassigned") : draft.key
    target = self
    action = #selector(invoke)
    run = { [weak self] in
      guard let self else { return }
      draft.recording = true
      title = NativeStrings.text("Press shortcut")
      window?.makeFirstResponder(self)
    }
  }

  required init?(coder: NSCoder) { fatalError() }
  override var acceptsFirstResponder: Bool { isEnabled }
  override func resignFirstResponder() -> Bool {
    if draft.recording {
      draft.recording = false
      title = draft.key.isEmpty ? NativeStrings.text("Unassigned") : draft.key
    }
    return super.resignFirstResponder()
  }

  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    guard window?.firstResponder === self, draft.recording else { return false }
    keyDown(with: event)
    return true
  }

  override func keyDown(with event: NSEvent) {
    guard draft.recording else { super.keyDown(with: event); return }
    let flags = event.modifierFlags.intersection([.command, .control, .option, .shift])
    if event.keyCode == 53 && flags.isEmpty {
      draft.recording = false
      recorded(nil)
      return
    }
    if let key = Self.recorded(event) {
      draft.recording = false
      recorded(key)
    }
  }

  static func recorded(_ event: NSEvent) -> String? {
    let specials: [UInt16: String] = [
      36: "enter", 48: "tab", 49: "space", 51: "backspace", 53: "esc", 76: "enter",
      115: "home", 116: "pageup", 117: "delete", 119: "end", 121: "pagedown",
      123: "arrowleft", 124: "arrowright", 125: "arrowdown", 126: "arrowup",
    ]
    let char = event.charactersIgnoringModifiers?.lowercased() ?? ""
    let shifted = [")": "0", "!": "1", "@": "2", "#": "3", "$": "4", "%": "5", "^": "6",
      "&": "7", "*": "8", "(": "9", "_": "-", "+": "=", "{": "[", "}": "]", "|": "\\",
      ":": ";", "\"": "'", "<": ",", ">": ".", "?": "/", "~": "`"]
    let key: String
    if let special = specials[event.keyCode] { key = special }
    else if let scalar = char.unicodeScalars.first, (NSF1FunctionKey...NSF20FunctionKey).contains(Int(scalar.value)) {
      key = "f" + String(Int(scalar.value) - NSF1FunctionKey + 1)
    } else if char.count == 1, char.unicodeScalars.allSatisfy({ $0.value >= 32 && $0.value < 0xf700 }) {
      key = event.modifierFlags.contains(.shift) ? shifted[char] ?? char : char
    } else { return nil }
    let tokens: [(NSEvent.ModifierFlags, String)] = [(.command, "mod"), (.control, "ctrl"), (.option, "alt"), (.shift, "shift")]
    return (tokens.compactMap { event.modifierFlags.contains($0.0) ? $0.1 : nil } + [key]).joined(separator: "+")
  }
}
