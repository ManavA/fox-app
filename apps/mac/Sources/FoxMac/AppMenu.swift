import AppKit
import FoxTerm

extension NSEvent {
  var isKeyRepeat: Bool { type == .keyDown && isARepeat }
}

final class AppMenu: NSMenu {
  var allowsBareKeys: () -> Bool = { true }

  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    guard event.modifierFlags.contains(.command) || allowsBareKeys() else { return false }
    return super.performKeyEquivalent(with: event)
  }
}

extension Application: NSMenuDelegate {
  var allowsBareMenuKeys: Bool {
    let window = NSApp.keyWindow ?? main
    return window.contentView is Workspace && !(window.firstResponder is TerminalView)
  }

  func menuNeedsUpdate(_ menu: NSMenu) {
    let allowed = allowsBareMenuKeys
    for item in menu.items where item.action == #selector(command(_:)) && workspace.commands.indices.contains(item.tag) {
      let command = workspace.commands[item.tag]
      guard !command.flags.contains(.command) else { continue }
      item.keyEquivalent = allowed ? command.menuKey : ""
      item.keyEquivalentModifierMask = command.flags
    }
  }
}
