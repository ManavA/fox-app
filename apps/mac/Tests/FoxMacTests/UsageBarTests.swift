import AppKit
import Testing

@testable import FoxMac

@MainActor struct UsageBarTests {
  private func pixel(_ view: NSView, _ style: Style, x: CGFloat, y: CGFloat) throws -> NSColor {
    let ground = Surface(frame: view.bounds)
    ground.paint(style.canvas)
    ground.addSubview(view)
    ground.layoutSubtreeIfNeeded()
    let image = try #require(ground.bitmapImageRepForCachingDisplay(in: ground.bounds))
    ground.cacheDisplay(in: ground.bounds, to: image)
    let scale = CGFloat(image.pixelsWide) / ground.bounds.width
    return try #require(image.colorAt(x: Int(x * scale), y: Int(y * scale))?.usingColorSpace(.sRGB))
  }

  @Test func theEmptyPartOfALimitIsVisibleInEveryTheme() throws {
    for look in Look.settingsChoices {
      for mode in [Mode.dark, .light] {
        var preferences = Preferences()
        preferences.look = look
        preferences.mode = mode
        let style = Style(preferences, offscreen: true)
        let row = UsageLimitRow(style, UsageBarReading(label: "Codex", used: 80, resetsAt: nil), showUsed: false)
        row.frame = NSRect(x: 0, y: 0, width: 300, height: 58)
        let track = try pixel(row, style, x: 250, y: 28), beside = try pixel(row, style, x: 250, y: 48)
        #expect(track.contrast(with: beside) > 1.1, "\(look.label) \(mode)")
      }
    }
  }

  @Test func bothPlacesColorALimitAlike() {
    let style = Style(Preferences(), offscreen: true)
    func reading(_ used: Double) -> UsageBarReading { .init(label: "Codex", used: used, resetsAt: nil) }
    #expect(reading(74).color(style) == style.accent)
    #expect(reading(75).color(style) == style.amber)
    #expect(reading(90).color(style) == style.red)
  }
}
