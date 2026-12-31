import AppKit
import Darwin
import FoxKit
import Testing

@testable import FoxMac

@MainActor
struct SettingsParityPictures {
  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_SETTINGS_PARITY_PICTURES"] != nil))
  func capturePalette() async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let path = try #require(ProcessInfo.processInfo.environment["FOX_SETTINGS_PARITY_PICTURES"])
    let fixture = FixtureServer(sample: true)
    let application = Application(server: fixture, live: false)
    let workspace = application.workspace
    var shell = fixture.shell().makeAsyncIterator()
    workspace.update(try #require(try await shell.next()))
    workspace.providers = try JSONDecoder().decode([Provider].self, from: Data(
      #"[{"instanceId":"codex","displayName":"Codex","driver":"codex","status":"ready","models":[{"slug":"gpt-5.4","name":"GPT-5.4"}]},{"instanceId":"claude","displayName":"Claude","driver":"claudeAgent","status":"ready","models":[{"slug":"claude-sonnet","name":"Claude Sonnet"}]}]"#.utf8))
    workspace.permissions = ["settings:write", "providers:manage"]
    if let path = ProcessInfo.processInfo.environment["FOX_SETTINGS_KEYBINDINGS_FIXTURE"] {
      workspace.sharedKeybindings = try JSONDecoder().decode(
        SettingsKeybindings.self, from: Data(contentsOf: URL(filePath: path)))
    }
    let settings = Settings(workspace)
    let size = NSSize(width: 1440, height: 900)
    let window = NSWindow(
      contentRect: NSRect(origin: .zero, size: size),
      styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
    window.title = "Settings"
    window.isReleasedWhenClosed = false
    defer {
      window.close()
      application.main.close()
    }

    let root = URL(fileURLWithPath: path, isDirectory: true)
    let real = ProcessInfo.processInfo.environment["FOX_SETTINGS_PARITY_REAL"] == "1"
    func capture(_ view: NSView, _ name: String, _ folder: URL) throws {
      window.contentView = view
      window.appearance = workspace.appearance
      window.setContentSize(size)
      view.frame = NSRect(origin: .zero, size: size)
      view.needsLayout = true
      view.layoutSubtreeIfNeeded()
      #expect(
        window.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua])
          == (workspace.s.dark ? .darkAqua : .aqua))
      if real {
        window.orderBack(nil)
        window.displayIfNeeded()
      }
      let picture: NSBitmapImageRep
      if real, let image = windowImage(window),
        image.width == Int(size.width * 2), image.height == Int(size.height * 2)
      {
        picture = NSBitmapImageRep(cgImage: image)
      } else {
        picture = try #require(
          NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: Int(size.width * 2), pixelsHigh: Int(size.height * 2),
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 32))
        picture.size = size
        view.cacheDisplay(in: NSRect(origin: .zero, size: size), to: picture)
        if real { print("Window capture unavailable for \(name); using AppKit bitmap.") }
      }
      #expect(!window.isKeyWindow)
      try #require(picture.representation(using: .png, properties: [:]))
        .write(to: folder.appending(path: name + ".png"))
      if real { window.orderOut(nil) }
    }

    let scene = Surface(frame: NSRect(origin: .zero, size: size))
    let shadow = Surface()
    let chrome = Surface()
    let origin = NSPoint(x: (size.width - settings.idealSize.width) / 2, y: 96)
    let inset = settings.idealSize
    for (mode, folderName): (Mode, String) in [(.light, "light"), (.dark, "dark")] {
      let folder = root.appending(path: folderName, directoryHint: .isDirectory)
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      settings.change {
        $0.mode = mode
        $0.look = .classic
      }
      workspace.connected = false
      scene.put(workspace, 0, 0, size.width, size.height)
      scene.put(shadow, origin.x, origin.y, inset.width, inset.height)
      shadow.paint(workspace.s.canvas, 12)
      shadow.layer?.shadowColor = NSColor.black.cgColor
      shadow.layer?.shadowOpacity = mode == .dark ? 0.55 : 0.28
      shadow.layer?.shadowRadius = 18
      shadow.layer?.shadowOffset = CGSize(width: 0, height: -10)
      shadow.put(chrome, 0, 0, inset.width, inset.height)
      chrome.paint(workspace.s.canvas, 12, workspace.s.line)
      chrome.layer?.masksToBounds = true
      chrome.put(settings, 1, 1, inset.width - 2, inset.height - 2)
      settings.select(.general)
      let settingQuery = "theme"
      settings.search.stringValue = settingQuery
      settings.renderSelection()
      try capture(scene, "settings-search", folder)
      workspace.connected = true
      window.title = "Fox"
      shadow.isHidden = true
      workspace.showCommandPalette()
      let palette = try #require(workspace.palette)
      try capture(scene, "command-palette", folder)
      if let row = palette.choices.firstIndex(where: { $0.title == "New chat in..." }) {
        palette.select(row)
        palette.performSelection()
        try capture(scene, "command-palette-nested-projects", folder)
        palette.escape()
      }
      palette.field.stringValue = settingQuery
      palette.search?(settingQuery)
      try capture(scene, "command-palette-results-settings", folder)
      palette.field.stringValue = "no match in this fixture"
      palette.search?(palette.field.stringValue)
      try capture(scene, "command-palette-empty", folder)
      workspace.hidePalette()
      shadow.isHidden = false
    }
  }

  private func windowImage(_ window: NSWindow) -> CGImage? {
    typealias CopyImage = @convention(c) (CGRect, UInt32, CGWindowID, UInt32) -> Unmanaged<CGImage>?
    guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGWindowListCreateImage")
    else { return nil }
    return unsafeBitCast(symbol, to: CopyImage.self)(
      .null, CGWindowListOption.optionIncludingWindow.rawValue, CGWindowID(window.windowNumber),
      CGWindowImageOption.boundsIgnoreFraming.rawValue)?.takeRetainedValue()
  }
}
