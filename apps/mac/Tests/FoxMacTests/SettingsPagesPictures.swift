import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor
struct SettingsPagesPictures {
  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_SETTINGS_OVER"] != nil))
  func captureOverWindow() async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let root = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_SETTINGS_OVER"]), directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let size = NSSize(width: 1230, height: 820)
    func picture(_ view: NSView) throws -> NSImage {
      view.layoutSubtreeIfNeeded()
      let bitmap = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
      view.cacheDisplay(in: view.bounds, to: bitmap)
      let image = NSImage(size: view.bounds.size)
      image.addRepresentation(bitmap)
      return image
    }
    for name in ["light", "dark", "terminal", "oled"] {
      var preferences = Preferences()
      preferences.mode = name == "light" ? .light : .dark
      if name == "oled" { preferences.look = .oled }
      if name == "terminal" { preferences.appLook = .terminal }
      let window = NSWindow(contentRect: NSRect(origin: .zero, size: size),
        styleMask: [.titled, .closable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      let app = Application(server: FixtureServer(), live: false, window: window)
      app.workspace.connected = true
      app.workspace.update(ShellState(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")],
        chats: [Chat(id: "distance", projectID: "trail", title: "Fix the distance function", status: .idle,
          updatedAt: .now, model: FoxModel(instanceId: "studio", model: "sol"))]))
      app.workspace.apply(preferences)
      window.appearance = app.workspace.s.appearance
      let settings = SettingsWindow(app.workspace)
      settings.appearance = window.appearance
      defer { settings.close(); window.close() }
      settings.setContentSize(NSSize(width: 1080, height: 760))
      settings.settings.render()
      settings.makeFirstResponder(settings.settings.search)
      let content = try #require(window.contentView)
      let behind = try picture(content), front = try picture(settings.settings)
      let image = NSImage(size: size, flipped: false) { area in
        behind.draw(in: area)
        app.workspace.s.settingsShade.setFill()
        area.fill(using: .sourceOver)
        front.draw(in: NSRect(x: 75, y: 30, width: 1080, height: 760))
        return true
      }
      let data = try #require(image.tiffRepresentation)
      let bitmap = try #require(NSBitmapImageRep(data: data))
      try #require(bitmap.representation(using: .png, properties: [:])).write(to: root.appending(path: name + ".png"))
    }
  }

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_SETTINGS_PAGES"] != nil))
  func capturePages() async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let environment = ProcessInfo.processInfo.environment
    let root = URL(filePath: try #require(environment["FOX_SETTINGS_PAGES"]), directoryHint: .isDirectory)
    let wanted = environment["FOX_SETTINGS_PAGE"]?.split(separator: ",").map(String.init)
    let widths = environment["FOX_SETTINGS_WIDTHS"]?.split(separator: ",").compactMap { Double($0) } ?? [1080, 760]
    let themes = environment["FOX_SETTINGS_THEMES"]?.split(separator: ",").map(String.init) ?? ["dark", "light"]
    for theme in themes {
      var preferences = Preferences()
      preferences.mode = ["light", "paper", "contrast-light"].contains(theme) ? .light : .dark
      preferences.look = theme == "hacker" ? Look(rawValue: "fox-hacker")! : theme == "paper" ? .paper : .fox
      if theme == "terminal" { preferences.appLook = .terminal }
      if theme.hasPrefix("contrast") { preferences.appearanceContrast = 200 }
      if NativeStrings.languages.contains(theme) { preferences.language = theme }
      let fixture = try SettingsPagesFixture(preferences)
      let settings = fixture.settings
      let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1080, height: 760), styleMask: .borderless,
        backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      window.contentView = settings
      window.appearance = fixture.workspace.appearance
      defer { window.close() }
      if environment["FOX_SETTINGS_DIALOGS"] == "1" {
        let folder = root.appending(path: theme, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        func shoot(_ dialog: GeneralDialog, _ name: String) throws {
          dialog.layout()
          let view = try #require(dialog.panel.contentView)
          view.layoutSubtreeIfNeeded()
          let bitmap = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(view.bounds.width * 2),
            pixelsHigh: Int(view.bounds.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 32))
          bitmap.size = view.bounds.size
          view.cacheDisplay(in: view.bounds, to: bitmap)
          try #require(bitmap.representation(using: .png, properties: [:])).write(to: folder.appending(path: "dialog-\(name).png"))
        }
        let form = SettingsForm(fixture.workspace.s, title: "New task", verb: "Create task")
        form.field("Name", value: "Nightly dependency check")
        _ = form.multiline("Prompt", value: "Update outdated dependencies and open a PR if tests pass.")
        form.add("Schedule", Choice("Schedule", ["At a time", "Once"], "At a time") { _ in }, height: 28)
        form.field("Key", value: "sample", secure: true)
        form.note("Use 09:30 for a time.")
        form.finish { "Add a title, prompt, project, and model." }
        form.submit()
        try shoot(form.dialog, "form")
        let pairing = PairingForm(fixture.workspace.s, language: nil) { _, _ in }
        pairing.render()
        try shoot(pairing.dialog, "pair-start")
        for (name, step) in [
          ("pair-code", #"{"step":"code","code":"ABCDEFGH","addresses":["192.168.1.20"]}"#),
          ("pair-confirm", #"{"step":"confirm","other":{"label":"Field laptop"},"digits":"482913","showedCode":true,"asked":"workers"}"#),
        ] {
          pairing.update(try JSONDecoder().decode(JSONValue.self, from: Data(step.utf8)))
          try shoot(pairing.dialog, name)
        }
      }
      for width in widths {
        window.setContentSize(NSSize(width: width, height: 760))
        for page in Settings.pages where wanted?.contains(page.route) != false {
          await fixture.open(page)
          if environment["FOX_SETTINGS_OPEN"] == "1" {
            for title in ["Advanced", "larger", "Recent decisions"] { settings.hostState.open.insert(page.rawValue + "|" + title) }
            settings.redrawHostPage()
          }
          let scroll = settings.shortcutsScroll ?? settings.subviews.compactMap { $0 as? SettingsRows }.first
          var part = 0
          while true {
            settings.needsLayout = true
            settings.layoutSubtreeIfNeeded()
            let view = scroll?.contentView
            let end = max(0, (scroll?.documentView?.frame.height ?? 0) - (view?.bounds.height ?? 0))
            let offset = min(end, CGFloat(part) * 660)
            view?.scroll(to: NSPoint(x: 0, y: offset))
            if let scroll, let view { scroll.reflectScrolledClipView(view) }
            let bitmap = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(width * 2), pixelsHigh: 1520,
              bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
              bytesPerRow: 0, bitsPerPixel: 32))
            bitmap.size = settings.bounds.size
            settings.cacheDisplay(in: settings.bounds, to: bitmap)
            let folder = root.appending(path: theme, directoryHint: .isDirectory)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try #require(bitmap.representation(using: .png, properties: [:]))
              .write(to: folder.appending(path: "\(page.route)-\(Int(width))" + (part == 0 ? "" : "-\(part + 1)") + ".png"))
            if offset >= end || part > 6 { break }
            part += 1
          }
        }
      }
    }
  }
}
