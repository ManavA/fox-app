import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor
struct SettingsPagesPictures {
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
      if theme.hasPrefix("contrast") { preferences.appearanceContrast = 200 }
      let fixture = try SettingsPagesFixture(preferences)
      let settings = fixture.settings
      let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1080, height: 760), styleMask: .borderless,
        backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      window.contentView = settings
      window.appearance = fixture.workspace.appearance
      defer { window.close() }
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
