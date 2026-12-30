import AppKit
import Carbon.HIToolbox

struct AttentionShortcut: Codable, Equatable {
  let key: String
  let keyCode: UInt32
  let modifiers: UInt32

  private static let named: [UInt32: (key: String, title: String)] = [
    36: ("enter", "↩"), 48: ("tab", "⇥"), 49: (" ", "Space"), 51: ("backspace", "⌫"),
    53: ("escape", "Esc"), 76: ("enter", "↩"), 115: ("home", "Home"), 116: ("pageup", "Page Up"),
    117: ("delete", "⌦"), 119: ("end", "End"), 121: ("pagedown", "Page Down"),
    123: ("arrowleft", "←"), 124: ("arrowright", "→"), 125: ("arrowdown", "↓"), 126: ("arrowup", "↑"),
    122: ("f1", "F1"), 120: ("f2", "F2"), 99: ("f3", "F3"), 118: ("f4", "F4"),
    96: ("f5", "F5"), 97: ("f6", "F6"), 98: ("f7", "F7"), 100: ("f8", "F8"),
    101: ("f9", "F9"), 109: ("f10", "F10"), 103: ("f11", "F11"), 111: ("f12", "F12"),
    105: ("f13", "F13"), 107: ("f14", "F14"), 113: ("f15", "F15"), 106: ("f16", "F16"),
    64: ("f17", "F17"), 79: ("f18", "F18"), 80: ("f19", "F19"), 90: ("f20", "F20"),
  ]

  var title: String {
    let symbols = [(controlKey, "⌃"), (optionKey, "⌥"), (shiftKey, "⇧"), (cmdKey, "⌘")]
    let label = Self.named[keyCode]?.title ?? key.uppercased()
    return symbols.filter { modifiers & UInt32($0.0) != 0 }.map(\.1).joined() + label
  }

  init?(_ event: NSEvent) {
    let flags = event.modifierFlags
    guard !flags.intersection([.command, .control, .option, .shift]).isEmpty,
      ![54, 55, 56, 57, 58, 59, 60, 61, 62, 63].contains(event.keyCode),
      let character = event.charactersIgnoringModifiers, !character.isEmpty
    else { return nil }
    keyCode = UInt32(event.keyCode)
    key = Self.named[keyCode]?.key ?? character.lowercased()
    var modifiers: UInt32 = 0
    for (flag, carbon): (NSEvent.ModifierFlags, Int) in [
      (.command, cmdKey), (.option, optionKey), (.shift, shiftKey), (.control, controlKey),
    ] where flags.contains(flag) {
      modifiers |= UInt32(carbon)
    }
    self.modifiers = modifiers
  }

  private enum CodingKeys: String, CodingKey {
    case key, keyCode, modifiers, metaKey, ctrlKey, shiftKey, altKey, modKey
  }

  init(from decoder: Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    let saved = try values.decode(String.self, forKey: .key)
    if let code = try values.decodeIfPresent(UInt32.self, forKey: .keyCode),
      let flags = try values.decodeIfPresent(UInt32.self, forKey: .modifiers)
    {
      key = Self.named[code]?.key ?? saved.lowercased()
      keyCode = code
      modifiers = flags
      return
    }
    key = saved.lowercased()
    keyCode = Self.keyCode(for: key) ?? UInt32.max
    let meta = try values.decodeIfPresent(Bool.self, forKey: .metaKey) ?? false
    let mod = try values.decodeIfPresent(Bool.self, forKey: .modKey) ?? false
    let control = try values.decodeIfPresent(Bool.self, forKey: .ctrlKey) ?? false
    let shift = try values.decodeIfPresent(Bool.self, forKey: .shiftKey) ?? false
    let alt = try values.decodeIfPresent(Bool.self, forKey: .altKey) ?? false
    modifiers = UInt32((meta || mod ? cmdKey : 0) | (control ? controlKey : 0)
      | (shift ? shiftKey : 0) | (alt ? optionKey : 0))
  }

  func encode(to encoder: Encoder) throws {
    var values = encoder.container(keyedBy: CodingKeys.self)
    try values.encode(key, forKey: .key)
    try values.encode(modifiers & UInt32(cmdKey) != 0, forKey: .metaKey)
    try values.encode(modifiers & UInt32(controlKey) != 0, forKey: .ctrlKey)
    try values.encode(modifiers & UInt32(shiftKey) != 0, forKey: .shiftKey)
    try values.encode(modifiers & UInt32(optionKey) != 0, forKey: .altKey)
    try values.encode(false, forKey: .modKey)
  }

  private static func keyCode(for key: String) -> UInt32? {
    if let code = named.filter({ $0.value.key == key }).keys.min() { return code }
    guard let unmanaged = TISCopyCurrentKeyboardLayoutInputSource() else { return nil }
    let source = unmanaged.takeRetainedValue()
    guard let property = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData) else { return nil }
    let data = Unmanaged<CFData>.fromOpaque(property).takeUnretainedValue()
    guard let bytes = CFDataGetBytePtr(data) else { return nil }
    let layout = UnsafeRawPointer(bytes).assumingMemoryBound(to: UCKeyboardLayout.self)
    for code in UInt16(0)..<128 where named[UInt32(code)] == nil {
      var dead: UInt32 = 0
      var length = 0
      var buffer = [UniChar](repeating: 0, count: 8)
      let result = UCKeyTranslate(layout, code, UInt16(kUCKeyActionDown), 0, UInt32(LMGetKbdType()),
        OptionBits(kUCKeyTranslateNoDeadKeysMask), &dead, buffer.count, &length, &buffer)
      if result == noErr, String(decoding: buffer.prefix(length), as: UTF16.self).lowercased() == key {
        return UInt32(code)
      }
    }
    return nil
  }

}

@MainActor
final class AttentionHotKey {
  private static weak var active: AttentionHotKey?
  private weak var attention: Attention?
  private var registration: EventHotKeyRef?
  private var handler: EventHandlerRef?
  private var binding: AttentionShortcut?

  func set(_ next: AttentionShortcut?, attention: Attention) -> Bool {
    self.attention = attention
    guard next != binding else { return true }
    guard let next else {
      if let registration { UnregisterEventHotKey(registration) }
      registration = nil
      binding = nil
      return true
    }
    guard next.keyCode < 128, next.modifiers != 0, prepare() else { return false }
    let target = GetApplicationEventTarget()
    var replacement: EventHotKeyRef?
    guard RegisterEventHotKey(
      next.keyCode, next.modifiers, EventHotKeyID(signature: 0x464F_5841, id: 1),
      target, 0, &replacement) == noErr
    else { return false }
    if let registration { UnregisterEventHotKey(registration) }
    registration = replacement
    binding = next
    Self.active = self
    return true
  }

  func prepare() -> Bool {
    let target = GetApplicationEventTarget()
    if handler == nil {
      var type = EventTypeSpec(
        eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
      let status = InstallEventHandler(target, { _, event, _ in
        var id = EventHotKeyID()
        guard GetEventParameter(
          event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil,
          MemoryLayout<EventHotKeyID>.size, nil, &id) == noErr, id.signature == 0x464F_5841
        else { return OSStatus(eventNotHandledErr) }
        Task { @MainActor in AttentionHotKey.active?.attention?.revealPanel() }
        return noErr
      }, 1, &type, nil, &handler)
      guard status == noErr else { return false }
    }
    return true
  }

  isolated deinit {
    if let registration { UnregisterEventHotKey(registration) }
    if let handler { RemoveEventHandler(handler) }
  }
}
