import AppKit

@MainActor func quitAlert(_ style: Style) -> NSAlert {
  let alert = NSAlert()
  alert.window.appearance = style.appearance
  alert.messageText = "Quit Fox?"
  alert.informativeText = "Keep agents and terminals running in the background, or end local work and shut down the local server."
  for title in ["Keep working", "Stop everything", "Cancel"] { alert.addButton(withTitle: title) }
  let keep = alert.buttons[0], stop = alert.buttons[1], cancel = alert.buttons[2]
  keep.keyEquivalent = "\r"
  keep.isBordered = false
  keep.contentTintColor = style.onAccent
  stop.keyEquivalent = ""
  stop.hasDestructiveAction = true
  stop.contentTintColor = style.red
  cancel.keyEquivalent = "\u{1b}"
  cancel.isBordered = false
  cancel.contentTintColor = style.muted
  for button in alert.buttons { button.controlSize = .large }
  alert.layout()
  let height = stop.bounds.height
  for button in [keep, cancel] { button.heightAnchor.constraint(equalToConstant: height).isActive = true }
  alert.layout()
  keep.wantsLayer = true
  keep.layer?.backgroundColor = style.accent.cgColor
  keep.layer?.cornerRadius = height / 2
  return alert
}
