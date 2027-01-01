import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor @Suite(.serialized) struct ScreenMaskTests {
  private let secret = "Write to demo@example.org at 192.0.2.1 with sk-ant-api03-fakeSecret"

  /// Counts the pixels of flat gray, which no letter has.
  private func covered(_ view: NSView) throws -> Int {
    view.layoutSubtreeIfNeeded()
    let bitmap = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(view.bounds.width), pixelsHigh: Int(view.bounds.height),
      bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
    view.cacheDisplay(in: view.bounds, to: bitmap)
    let data = try #require(bitmap.bitmapData)
    var count = 0
    for y in 0..<bitmap.pixelsHigh {
      var run = 0
      for x in 0..<bitmap.pixelsWide {
        let pixel = data + y * bitmap.bytesPerRow + x * 4
        let gray = pixel[3] == 255 && (108...136).contains(pixel[0]) && pixel[0] == pixel[1] && pixel[1] == pixel[2]
        run = gray ? run + 1 : 0
        if run > 12 { count += 1 }
      }
    }
    return count
  }

  private func all(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(all) }

  private func masked(_ on: Bool, _ body: () throws -> Void) rethrows {
    ScreenMask.on = on
    defer { ScreenMask.on = false }
    try body()
  }

  @Test func theSameDetailsAreFoundAsBefore() {
    func found(_ text: String) -> [String] { ScreenMask.ranges(in: text).map { (text as NSString).substring(with: $0) } }
    #expect(found(secret) == ["demo@example.org", "192.0.2.1", "sk-ant-api03-fakeSecret"])
    #expect(found("fe80::1 and 2001:db8:0:0:0:0:0:1") == ["fe80::1", "2001:db8:0:0:0:0:0:1"])
    #expect(found("API_KEY=abcdef123 Authorization: Bearer abc.def-ghi") == ["API_KEY=abcdef123", "Bearer abc.def-ghi"])
    #expect(found("It costs $12.50 or 8.00 USD") == ["$12.50", "8.00 USD"])
    #expect(found("Version 1.2.3 of Trail.swift:42 at 12:30") == [])
  }

  @Test(arguments: ["label", "soft", "text", "editor"]) func aViewCoversThemAndKeepsItsText(_ kind: String) throws {
    let style = Style(Preferences())
    let view: NSView
    switch kind {
    case "label": view = style.label(secret, 0, .black)
    case "soft": view = style.softLabel(secret, 13, wraps: true)
    case "text":
      let text = try #require(OverlayScroll.forText().documentView as? NSTextView)
      text.string = secret
      view = text
    default:
      let text = Editor(usingTextLayoutManager: false)
      text.string = secret
      view = text
    }
    view.frame = NSRect(x: 0, y: 0, width: 640, height: 40)
    try masked(false) { let found = try covered(view); #expect(found == 0, "\(found)") }
    try masked(true) { let found = try covered(view); #expect(found > 1500, "\(found)") }
    #expect((view as? NSTextField)?.stringValue ?? (view as? NSTextView)?.string == secret)
  }

  @Test func aMessageCoversItsProseAndItsCodeAndCopiesEverything() throws {
    let style = Style(Preferences())
    let item = ChatMessage(id: "a", role: .assistant, text: secret + "\n\n```\n" + secret + "\n```", createdAt: .now)
    let blocks = MessageRow().renderBlocks(item, style, 800)
    for view in all(blocks).compactMap({ $0 as? NSTextView }) {
      try masked(false) { let found = try covered(view); #expect(found == 0, "\(found)") }
      try masked(true) {
        let found = try covered(view); #expect(found > 1500, "\(found)")
        view.selectAll(nil)
        let board = NSPasteboard.withUniqueName()
        defer { board.releaseGlobally() }
        view.writeSelection(to: board, types: view.writablePasteboardTypes)
        #expect(board.string(forType: .string) == secret)
      }
    }
    masked(true) { #expect(style.messageClipboard(item).string(forType: .string) == item.text) }
  }

  @Test func selectedTextOfALabelStaysCovered() throws {
    let style = Style(Preferences())
    let label = style.label(secret, 0, .black)
    label.isSelectable = true
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 640, height: 60), styleMask: [.titled], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let host = Surface(frame: NSRect(x: 0, y: 0, width: 640, height: 60))
    window.contentView = host
    host.addSubview(label)
    label.frame = NSRect(x: 0, y: 0, width: 640, height: 30)
    try masked(true) {
      label.selectText(nil)
      #expect(label.currentEditor() is MaskingText)
      label.currentEditor()?.selectedRange = NSRange(location: 0, length: 0)
      let found = try covered(host); #expect(found > 1500, "\(found)")
      window.makeFirstResponder(nil)
    }
  }

  @Test func thePairingCodeIsHiddenAndTheSheetSaysWhy() async throws {
    let host = PhoneSheetHost()
    let suite = PhoneSheetTests()
    ScreenMask.on = true
    defer { ScreenMask.on = false }
    let sheet = suite.sheet(host, PhoneRoutes(local: { suite.network }))
    await sheet.step(0, now: PhoneSheetTests.start)
    #expect(!suite.views(sheet).contains { $0.accessibilityLabel() == "Pairing code for the phone" })
    #expect(suite.texts(sheet).contains(PhoneSheet.hiddenCode))
    #expect(!suite.texts(sheet).contains { $0.hasPrefix("Scan this") })
  }

  /// Draws a chat and the phone sheet into files. No window is shown.
  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_MASK_PICTURES"] != nil)) func pictures() async throws {
    let root = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_MASK_PICTURES"]))
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    defer { ScreenMask.on = false }
    func save(_ name: String, _ view: NSView, _ style: Style) throws {
      view.appearance = style.appearance
      view.layoutSubtreeIfNeeded()
      let bitmap = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
      view.cacheDisplay(in: view.bounds, to: bitmap)
      try #require(bitmap.representation(using: .png, properties: [:])).write(to: root.appending(path: name + ".png"))
    }
    for name in ["light", "dark", "terminal"] {
      var preferences = Preferences()
      preferences.mode = name == "light" ? .light : .dark
      if name == "terminal" { preferences.appLook = .terminal }
      let style = Style(preferences)
      for on in [false, true] {
        ScreenMask.on = on
        let text = "Write to **demo@example.org** or open `192.0.2.1`.\n\n- The plan costs $12.50 a month.\n- Nothing private here.\n\n```sh\nexport API_KEY=abcdef123456\ncurl https://example.org\n```\n\n| Who | Mail |\n| --- | --- |\n| Kim | kim@example.org |"
        let page = Surface(frame: NSRect(x: 0, y: 0, width: 760, height: 420))
        page.paint(style.canvas)
        let item = ChatMessage(id: "a", role: .assistant, text: text, createdAt: .now)
        let blocks = MessageRow().renderBlocks(item, style, 700)
        page.put(blocks, 30, 20, 700, 390)
        try save("mask-\(name)-chat-\(on ? "on" : "off")", page, style)
      }
      let sheet = PhoneSheet(style, language: nil, host: PhoneSheetHost(), routes: PhoneRoutes(local: { URL(string: "http://192.0.2.5:4010") }),
        permissions: ["access:write"])
      await sheet.step(0, now: PhoneSheetTests.start)
      try save("mask-\(name)-phone", try #require(sheet.dialog.panel.contentView), style)
      ScreenMask.on = false
      let fixture = try SettingsPagesFixture(preferences)
      fixture.settings.frame.size = NSSize(width: 900, height: 900)
      await fixture.open(.general)
      let rows = try fixture.rows
      fixture.settings.layoutSubtreeIfNeeded()
      if let row = all(rows).first(where: { ($0 as? NSTextField)?.stringValue == "Hide private details" }) {
        row.scrollToVisible(row.bounds.insetBy(dx: 0, dy: -260))
      }
      try save("mask-\(name)-settings", fixture.settings, style)
    }
  }
}
