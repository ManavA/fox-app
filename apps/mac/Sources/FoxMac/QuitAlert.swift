import AppKit

enum QuitChoice { case keep, stop, cancel }

@MainActor func quitDialog(_ style: Style, answer: @escaping (QuitChoice) -> Void) -> GeneralDialog {
  let dialog = GeneralDialog(style, width: 460)
  dialog.icon("power", .blue)
  dialog.note("Quit Fox?", heading: true)
  dialog.note("Keep agents and terminals running in the background, or end local work and shut down the local server.")
  for (title, choice) in [("Cancel", QuitChoice.cancel), ("Stop everything", .stop), ("Keep working", .keep)] {
    dialog.button(title, primary: choice == .keep, destructive: choice == .stop, footer: true) { [weak dialog] in
      dialog?.close()
      answer(choice)
    }
  }
  dialog.layout()
  return dialog
}
