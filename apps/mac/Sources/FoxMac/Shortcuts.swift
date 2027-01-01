import AppKit
import Carbon.HIToolbox
import FoxKit

struct Binding: Codable {
  let key: String
  let flags: UInt

  static func moveTab(_ direction: Int) -> Binding {
    Binding(
      key: direction < 0 ? "[" : "]", flags: NSEvent.ModifierFlags([.control, .command]).rawValue)
  }
}

enum ProjectActionShortcut {
  static let specialKeys: [String: String] = [
    "enter": "\r", "escape": "\u{1b}", "space": " ", "backspace": "\u{7f}",
    "delete": String(UnicodeScalar(NSDeleteFunctionKey)!),
    "arrowup": String(UnicodeScalar(NSUpArrowFunctionKey)!),
    "arrowdown": String(UnicodeScalar(NSDownArrowFunctionKey)!),
    "arrowleft": String(UnicodeScalar(NSLeftArrowFunctionKey)!),
    "arrowright": String(UnicodeScalar(NSRightArrowFunctionKey)!),
    "home": String(UnicodeScalar(NSHomeFunctionKey)!),
    "end": String(UnicodeScalar(NSEndFunctionKey)!),
    "pageup": String(UnicodeScalar(NSPageUpFunctionKey)!),
    "pagedown": String(UnicodeScalar(NSPageDownFunctionKey)!),
    "insert": String(UnicodeScalar(NSInsertFunctionKey)!),
  ]

  static func capture(_ event: NSEvent) -> String? {
    guard let key = event.charactersIgnoringModifiers?.lowercased(), !key.isEmpty else { return nil }
    let modifiers: [(NSEvent.ModifierFlags, String)] = [
      (.command, "mod"), (.control, "ctrl"), (.option, "alt"), (.shift, "shift"),
    ]
    let names = modifiers.compactMap { event.modifierFlags.contains($0.0) ? $0.1 : nil }
    let token: String
    switch event.keyCode {
    case 36, 76: token = "enter"
    case 51: token = "backspace"
    case 53: token = "esc"
    case 117: token = "delete"
    default:
      if let special = specialKeys.first(where: { $0.value == key }) { token = special.key }
      else if let value = key.unicodeScalars.first?.value, (UInt32(NSF1FunctionKey)...UInt32(NSF20FunctionKey)).contains(value) {
        token = "f\(Int(value) - NSF1FunctionKey + 1)"
      } else {
        guard key.count == 1, key.unicodeScalars.allSatisfy({ !CharacterSet.controlCharacters.contains($0) }) else { return nil }
        token = key
      }
    }
    return (names + [token]).joined(separator: "+")
  }

  static func label(_ source: String) -> String {
    let labels = ["mod": "⌘", "cmd": "⌘", "ctrl": "⌃", "alt": "⌥", "shift": "⇧",
      "delete": "⌦", "backspace": "⌫", "enter": "↩", "esc": "⎋", "escape": "⎋",
      "arrowup": "↑", "arrowdown": "↓", "arrowleft": "←", "arrowright": "→", "space": "Space"]
    return source.split(separator: "+").map { labels[String($0)] ?? $0.uppercased() }.joined()
  }

  static func clears(_ event: NSEvent) -> Bool {
    [51, 117].contains(event.keyCode) &&
      event.modifierFlags.intersection([.control, .command, .option, .shift]).isEmpty
  }
}

final class ShortcutButton: NSButton {
  var record: ((Binding?) -> Bool)?
  var captureActionShortcut = false
  var recordEvent: ((NSEvent?) -> Bool)?
  var recordStatus: ((String?) -> Void)?
  var backspaceClears = true
  private(set) var isRecording = false
  override var acceptsFirstResponder: Bool { true }
  override func mouseDown(with event: NSEvent) {
    if recordEvent == nil {
      window?.makeFirstResponder(self)
    } else if window?.makeFirstResponder(self) == true {
      toggleRecording()
    }
  }
  override func becomeFirstResponder() -> Bool {
    if recordEvent == nil {
      isRecording = true
      title = "Press keys…"
    }
    return true
  }
  override func resignFirstResponder() -> Bool {
    stopRecording()
    return true
  }

  private func toggleRecording() {
    if isRecording {
      stopRecording()
    } else {
      isRecording = true
      title = NativeStrings.text("Press shortcut…")
      recordStatus?(nil)
    }
  }

  private func stopRecording() {
    isRecording = false
    title = toolTip ?? "Set…"
    recordStatus?(nil)
  }

  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    guard window?.firstResponder === self, isRecording, event.keyCode != 48 else { return false }
    keyDown(with: event)
    return true
  }

  override func flagsChanged(with event: NSEvent) {
    let flags = event.modifierFlags.intersection([.control, .command, .option, .shift])
    if isRecording && recordEvent != nil && !captureActionShortcut && flags.rawValue.nonzeroBitCount >= 2 {
      recordStatus?("Try a shortcut such as Ctrl+Shift+2.")
    }
    super.flagsChanged(with: event)
  }

  override func keyDown(with event: NSEvent) {
    if event.keyCode == 48 {
      super.keyDown(with: event)
      return
    }
    if !isRecording && recordEvent != nil {
      if event.keyCode == 49 || event.keyCode == 36 { toggleRecording() }
      else { super.keyDown(with: event) }
      return
    }
    let flags = event.modifierFlags.intersection([.control, .command, .option, .shift])
    if event.keyCode == 53 && (!captureActionShortcut || flags.isEmpty) {
      if recordEvent != nil { stopRecording() }
      else { window?.makeFirstResponder(nil) }
      return
    }
    if let recordEvent {
      if captureActionShortcut {
        if recordEvent(ProjectActionShortcut.clears(event) ? nil : event) { stopRecording() }
        return
      }
      let clear = backspaceClears && event.keyCode == 51
      if !backspaceClears && event.isARepeat { return }
      if !clear && AttentionShortcut(event) == nil {
        recordStatus?("Try a shortcut such as Ctrl+Shift+2.")
        return
      }
      if !recordEvent(clear ? nil : event) {
        stopRecording()
        recordStatus?("Could not set shortcut")
      } else {
        stopRecording()
      }
      return
    }
    if event.keyCode == 51 {
      if record?(nil) != true { title = "Conflict" }
      return
    }
    guard let key = event.charactersIgnoringModifiers?.lowercased(), key.count == 1,
      !flags.intersection([.control, .command]).isEmpty
    else {
      title = "Use ⌘ or ⌃"
      return
    }
    if record?(Binding(key: key, flags: flags.rawValue)) != true { title = "Conflict" }
  }
}

extension Settings {
  func assign(_ binding: Binding?, to command: Command) -> Bool {
    if let binding {
      let flags = NSEvent.ModifierFlags(rawValue: binding.flags)
      if workspace.commands.contains(where: {
        $0.title != command.title && $0.key == binding.key && $0.flags == flags
      }) {
        return false
      }
      if flags == .command && "qmhzxacv".contains(binding.key) { return false }
      if flags == [.option, .command] && "123456789".contains(binding.key) { return false }
    }
    var keys = workspace.p.shortcuts ?? [:]
    keys[command.title] = binding
    change { $0.shortcuts = keys }
    return true
  }
}

@MainActor final class QuickEntry: NSObject {
  weak var app: Application?
  var registration: EventHotKeyRef?
  var handler: EventHandlerRef?
  static weak var active: QuickEntry?
  let panel = NSPanel(
    contentRect: NSRect(x: 0, y: 0, width: 500, height: 120),
    styleMask: [.titled, .closable, .utilityWindow], backing: .buffered, defer: false)
  let field = LiteralTextField()
  let chat = NSPopUpButton()
  var ids = [String]()
  var sending = false
  override init() {
    super.init()
    panel.title = "Quick Entry"
    panel.isReleasedWhenClosed = false
    panel.isFloatingPanel = true
    panel.hidesOnDeactivate = true
    let view = Surface()
    panel.contentView = view
    view.put(chat, 14, 12, 470, 30)
    field.placeholderString = "Send a message or queue it if busy"
    field.target = self
    field.action = #selector(send)
    view.put(field, 16, 58, 372, 32)
    let button = NSButton(title: "Send", target: self, action: #selector(send))
    view.put(button, 395, 58, 92, 32)
  }
  func configure(_ app: Application?, enabled: Bool) {
    self.app = app
    if let registration {
      UnregisterEventHotKey(registration)
      self.registration = nil
    }
    if let handler {
      RemoveEventHandler(handler)
      self.handler = nil
    }
    guard enabled else { return }
    Self.active = self
    var type = EventTypeSpec(
      eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
    let target = GetApplicationEventTarget()
    let status = InstallEventHandler(
      target,
      { _, event, _ in
        var id = EventHotKeyID()
        guard
          GetEventParameter(
            event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil,
            MemoryLayout<EventHotKeyID>.size, nil, &id) == noErr, id.signature == 0x464f_584d
        else { return OSStatus(eventNotHandledErr) }
        Task { @MainActor in QuickEntry.active?.show() }
        return noErr
      }, 1, &type, nil, &handler)
    if status != noErr
      || RegisterEventHotKey(
        UInt32(kVK_Space), UInt32(cmdKey | optionKey | controlKey),
        EventHotKeyID(signature: 0x464f_584d, id: 1), target, 0, &registration) != noErr
    {
      app?.workspace.p.quick = false
      app?.workspace.report("Quick Entry shortcut is unavailable.")
    }
  }
  func show(_ selection: String? = nil) {
    guard let w = app?.workspace else { return }
    let previous =
      ids.indices.contains(chat.indexOfSelectedItem) ? ids[chat.indexOfSelectedItem] : nil
    ids = w.shell.chats.map(\.id)
    chat.removeAllItems()
    for row in w.shell.chats {
      chat.menu?.addItem(withTitle: row.title, action: nil, keyEquivalent: "").toolTip =
        w.shell.projects.first { $0.id == row.projectID }?.name
    }
    let target =
      field.stringValue.isEmpty
      ? (selection ?? app?.children.first { $0.main.isKeyWindow }?.workspace.selected?.chatID
        ?? w.selected?.chatID) : previous
    chat.selectItem(at: ids.firstIndex { $0 == target } ?? (field.stringValue.isEmpty ? 0 : -1))
    panel.center()
    NSApp.activate()
    panel.makeKeyAndOrderFront(nil)
    panel.makeFirstResponder(field)
  }
  @objc func send() {
    guard !sending, let w = app?.workspace,
      ids.indices.contains(chat.indexOfSelectedItem),
      let row = w.shell.chats.first(where: { $0.id == ids[chat.indexOfSelectedItem] }),
      w.mayOperate(row.id),
      !field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    else {
      NSSound.beep()
      return
    }
    sending = true
    let value = field.stringValue
    Task {
      defer { sending = false }
      do {
        try await w.server(for: row.id).send(
          .deliver(row.id, text: value, mode: row.status == .working ? .queue : .immediate))
        panel.title = "Quick Entry"
        if field.stringValue == value {
          field.stringValue = ""
          panel.orderOut(nil)
        }
      } catch { panel.title = "Send failed. Try again." }
    }
  }
}
