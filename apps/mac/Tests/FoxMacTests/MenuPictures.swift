import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["FOX_MENU_PICTURES"] != nil)) @MainActor struct MenuPictures {
  @Test func pictures() throws {
    let folder = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_MENU_PICTURES"]))
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { NativeStrings.choice = nil }
    for (name, mode, look, size, language) in [
      ("light", Mode.light, AppLook.standard, NSSize(width: 1000, height: 660), String?.none),
      ("dark", .dark, .standard, NSSize(width: 1000, height: 660), nil),
      ("terminal", .dark, .terminal, NSSize(width: 1000, height: 660), nil),
      ("small", .light, .standard, NSSize(width: 400, height: 360), "de"),
    ] {
      NativeStrings.choice = language
      let window = LookFixture.Window(contentRect: NSRect(origin: .zero, size: size),
        styleMask: [.titled, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
      var p = Preferences()
      p.mode = mode
      p.appLook = look
      p.language = language
      let w = try LookFixture.workspace(window, p)
      defer { window.close() }
      w.frame.size = size
      w.open(w.shell.chats[0].id)
      w.layoutSubtreeIfNeeded()
      try shot(w, folder, "window-\(name)")

      if name == "small" {
        w.toggleSidebar()
        w.layoutSubtreeIfNeeded()
        try shot(w, folder, "sidebar-small")
        w.handleEscape()
        w.layoutSubtreeIfNeeded()
      }

      let chats = Array(w.shell.chats.prefix(2))
      let first = try #require(chats.first), last = try #require(chats.last)
      w.showAlert(.init(id: "1", chat: first.id, title: first.title, text: "Wants to run: make check"))
      w.layoutSubtreeIfNeeded()
      try shot(w, folder, "alert-\(name)")
      w.showAlert(.init(id: "2", chat: last.id, title: last.title, text: "The run finished."))
      w.layoutSubtreeIfNeeded()
      try shot(w, folder, "alerts-\(name)")
      w.alertActions.first?.run()
      w.layoutSubtreeIfNeeded()
      try shot(w, folder, "alert-picker-\(name)")
      w.hidePalette()

      w.showPalette()
      let view = try #require(w.palette)
      for phrase in [language == nil ? "side" : "Seiten", language == nil ? "pull" : "Hilfe"] {
        view.field.stringValue = phrase
        view.search?(phrase)
        w.layoutSubtreeIfNeeded()
        view.layoutSubtreeIfNeeded()
        try shot(w, folder, "search-\(phrase)-\(name)")
      }
      view.field.stringValue = "Change theme"
      view.search?(view.field.stringValue)
      let themes = try #require(view.choices.firstIndex { $0.title == "Change theme" })
      view.select(themes)
      view.performSelection()
      w.layoutSubtreeIfNeeded()
      try shot(w, folder, "themes-\(name)")
      w.hidePalette()

      let help = HelpView(w.s, guide: .shared)
      help.appearance = w.s.appearance
      let holder = LookFixture.Window(contentRect: NSRect(origin: .zero, size: size), styleMask: [.titled], backing: .buffered, defer: false)
      holder.appearance = w.s.appearance
      holder.contentView = help
      help.layoutSubtreeIfNeeded()
      try shot(help, folder, "help-\(name)")
      help.open("diffs")
      help.field.stringValue = "side panel"
      help.find("side panel")
      help.layoutSubtreeIfNeeded()
      try shot(help, folder, "help-search-\(name)")

      let dialog = GeneralDialog.ask(w.s, title: NativeStrings.text("Delete this chat?"), message: "", symbol: "trash", hue: .red,
        buttons: [("Cancel", .cancel), ("Delete", .danger)]) { _ in }
      dialog.panel.makeFirstResponder(dialog.panel.initialFirstResponder)
      let content = try #require(dialog.panel.contentView)
      content.appearance = w.s.appearance
      content.layoutSubtreeIfNeeded()
      try shot(content, folder, "question-\(name)")
      let copy = w.folderCopyQuestion(.init(path: "/copy/trail", project: "/sample/trail", branch: "ridge",
        unsaved: 2, automatic: false)) { _ in }
      let copyContent = try #require(copy.panel.contentView)
      copyContent.appearance = w.s.appearance
      copyContent.layoutSubtreeIfNeeded()
      try shot(copyContent, folder, "folder-question-\(name)")
    }
  }

  private func shot(_ view: NSView, _ folder: URL, _ name: String) throws {
    let size = view.bounds.size
    let image = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width), pixelsHigh: Int(size.height),
      bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 32))
    image.size = size
    view.cacheDisplay(in: view.bounds, to: image)
    try #require(image.representation(using: .png, properties: [:])).write(to: folder.appending(path: name + ".png"))
  }
}
