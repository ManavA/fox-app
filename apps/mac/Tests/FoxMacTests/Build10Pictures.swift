import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) struct Build10Pictures {
  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_BUILD10_PICTURES"] != nil))
  @MainActor func capture() async throws {
    let root = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_BUILD10_PICTURES"]))
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    defer { NativeStrings.choice = nil }
    for style in ["dark", "light", "terminal"] {
      for (size, width) in [("wide", CGFloat(1440)), ("narrow", 900)] {
        for language in size == "narrow" ? ["en", "de"] : ["en"] {
          NativeStrings.choice = language
          var preferences = Preferences()
          preferences.language = language
          preferences.boringSidebarEnabled = false
          preferences.mode = style == "light" ? .light : .dark
          if style == "terminal" { preferences.appLook = .terminal }
          let window = LookFixture.Window(contentRect: NSRect(x: 0, y: 0, width: width, height: 760),
            styleMask: [.titled, .fullSizeContentView, .closable, .resizable], backing: .buffered, defer: false)
          window.isReleasedWhenClosed = false
          defer { window.close() }
          let w = try LookFixture.workspace(window, preferences)
          func shot(_ name: String, _ view: NSView? = nil) throws {
            let view = view ?? w
            view.layoutSubtreeIfNeeded()
            view.layoutSubtreeIfNeeded()
            let rep = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(view.bounds.width * 2),
              pixelsHigh: Int(view.bounds.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
              isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
            rep.size = view.bounds.size
            view.cacheDisplay(in: view.bounds, to: rep)
            try #require(rep.representation(using: .png, properties: [:]))
              .write(to: root.appending(path: "\(style)-\(size)-\(language)-\(name).png"))
          }
          w.open("look-0")
          let chat = try #require(w.tabs.active)
          w.inspectDatabase()
          let panel = try #require(w.inspector)
          await panel.loadTask?.value
          try shot("memory")
          panel.show("Scale the offset from the fingers to the map center. Scaling from the origin moves the trail marker away.")
          try shot("memory-text")
          panel.offerIndex("trail", folderCopy: false)
          try shot("not-indexed")
          panel.explain("Indexing…", "This can take a few minutes. You can go on working.", symbol: "tray")
          (panel.problem as? PageEmpty)?.work(w.s)
          try shot("indexing")
          panel.explain("FoxDB could not answer", "The fox CLI took too long to answer.", button: "Try again")
          try shot("other-error")
          panel.dismiss()
          w.inspectFiles()
          w.layoutSubtreeIfNeeded()
          try await Task.sleep(for: .milliseconds(300))
          w.inspector?.needsLayout = true
          try shot("files")
          w.showPalette()
          try shot("search")
          w.hidePalette()
          w.inspector?.dismiss()
          w.tabs.replace(chat, with: .split(UUID(), false, 0.5, .pane(.chat("look-0")), .pane(.chat("look-1"))))
          w.displayTab()
          w.newChat(w.shell.projects.first?.id)
          let draft = try #require(w.focused?.id)
          if let tab = w.tabs.active {
            w.tabs.replace(tab, with: .split(UUID(), false, 0.5, .pane(.chat(draft)), .pane(.chat("look-3"))))
            w.displayTab()
          }
          w.scratchRoot = "/sample/no-project"
          w.focused?.refresh()
          try shot("new-chat")
          #if !FOX_STORE
            let page = Welcome(w.s)
            page.frame = NSRect(x: 0, y: 0, width: size == "narrow" ? 500 : 620, height: 510)
            page.starting = true
            page.showProgress = true
            page.note.stringValue = Launcher.keychainWords
          #else
            let page = StoreWelcome(w.s)
            page.frame = NSRect(x: 0, y: 0, width: size == "narrow" ? 500 : 680, height: 640)
            let desk = Destination(base: URL(string: "https://desk.example")!, environmentID: "desk", local: false)
            page.showReconnecting(desk)
            page.showKeychainWait(true, desk)
          #endif
          try shot("keychain", page)
        }
      }
    }
  }
}
