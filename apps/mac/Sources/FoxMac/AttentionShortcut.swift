import AppKit
import Carbon.HIToolbox

struct AttentionShortcut: Codable, Equatable {
  let key: String
  let keyCode: UInt32
  let modifiers: UInt32

  var title: String {
    let symbols = [(controlKey, "⌃"), (optionKey, "⌥"), (shiftKey, "⇧"), (cmdKey, "⌘")]
    return symbols.filter { modifiers & UInt32($0.0) != 0 }.map(\.1).joined() + key
  }

  init?(_ event: NSEvent) {
    let flags = event.modifierFlags
    guard flags.contains(.command) || flags.contains(.control) || flags.contains(.option),
      let character = event.charactersIgnoringModifiers, !character.isEmpty
    else { return nil }
    keyCode = UInt32(event.keyCode)
    key = switch event.keyCode {
    case 36, 76: "↩"
    case 48: "⇥"
    case 49: "Space"
    case 123: "←"
    case 124: "→"
    case 125: "↓"
    case 126: "↑"
    default: character.uppercased()
    }
    var modifiers: UInt32 = 0
    for (flag, carbon): (NSEvent.ModifierFlags, Int) in [
      (.command, cmdKey), (.option, optionKey), (.shift, shiftKey), (.control, controlKey),
    ] where flags.contains(flag) {
      modifiers |= UInt32(carbon)
    }
    self.modifiers = modifiers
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

  isolated deinit {
    if let registration { UnregisterEventHotKey(registration) }
    if let handler { RemoveEventHandler(handler) }
  }
}
