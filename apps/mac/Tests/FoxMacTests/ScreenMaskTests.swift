import AppKit
import Testing
import UserNotifications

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

  private func found(_ text: String) -> [String] { ScreenMask.ranges(in: text).map { (text as NSString).substring(with: $0) } }

  /// The web app has the same rules and examples in broadcastRules.ts and broadcastRules.test.ts.
  @Test(arguments: [
    "AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG+bPxRfiCY", "SECRET_KEY=abcdef123456", "SECRET_KEY_BASE=abcdef123456",
    "CLIENT_SECRET=abcdef123456", "PRIVATE_KEY=abcdef123456", "secretKey: abcdef123456", "PASSWD=longpassword", "DB_PASSWORD=p@ss&w0rd!",
    "password=p@ssw0rd99", "password: hunter!2long-tail", "password\": \"two words, really\"", "password = 'it is #1!'",
    "PASSWORD=CorrectHorse", "password: CorrectHorse", "password: correcthorse", "password: Stringent", "password: string!9",
    "token = correct.horse", "password: abc", "token := abcdef123456", "password = passwordField.stringValue", "token = getToken(1234567)",
    "TOKEN=$OTHER_TOKEN",
  ]) func aNamedSecretIsCoveredWhole(_ text: String) { #expect(found("before " + text + " after") == [text]) }

  @Test(arguments: [
    ("DATABASE_URL=postgres://u:longpassword@db/x", "://u:longpassword@"), ("redis://:p!ss:w0rd@cache:6379", "://:p!ss:w0rd@"),
    ("git clone https://kim:abc@code.example.org/a.git", "://kim:abc@"),
  ]) func aPasswordInsideAnAddressIsCovered(_ text: String, _ part: String) {
    #expect(found(text).first?.hasPrefix(part) == true && found(text).count == 1)
  }

  @Test(arguments: [
    "src/Foo.swift:10:5: error: bad", "12:34:56: started", "at 12:34:56 done", "echo \"$1\" $2", "echo 1 $2", "map { $0 + $1 }", "f($1, $2)",
    "func f(token: String) {}", "let token: String?", "let secret: Optional<String>", "token: [String], id: Int", "token: string;",
    "token: string | null", "token?: string|undefined", "password: any)", "token = null", "let passwd: Bool", "if password == other", "use crate::db;", "std::add(a)", "Version 1.2.3.4", "v1.2.3.4", "Chrome/120.0.0.0",
    "999.1.1.1", "maxTokens: 200000", "http://localhost:3000/a@b",
  ]) func ordinaryCodeStaysReadable(_ text: String) { #expect(found(text) == []) }

  @Test func theOtherFormsStillCount() {
    #expect(found("it costs $5 a month, $12, US$7 or $3.20") == ["$5", "$12", "US$7", "$3.20"])
    #expect(found("a4:83:e7:12:34:56") == ["a4:83:e7:12:34:56"])
    #expect(found("ping ::1 and host/192.0.2.1:80") == ["::1", "192.0.2.1"])
  }

  @Test func plainTextHidesTheSamePartsOnlyWhileTheSwitchIsOn() {
    masked(false) { #expect(ScreenMask.plain(secret) == secret) }
    masked(true) {
      #expect(ScreenMask.plain(secret) == "Write to ••• at ••• with •••")
      #expect(ScreenMask.plain("Nothing here") == "Nothing here")
    }
  }

  @Test func aNotificationFollowsTheSwitch() {
    let content = UNMutableNotificationContent()
    content.title = "Mail kim@example.org"
    content.subtitle = "host 192.0.2.1"
    content.body = secret
    masked(false) { #expect(Attention.masked(content).body == secret) }
    masked(true) {
      let out = Attention.masked(content)
      #expect([out.title, out.subtitle, out.body] == ["Mail •••", "host •••", "Write to ••• at ••• with •••"])
    }
  }

  @Test func aWindowTitleFollowsTheSwitch() {
    masked(false) { #expect(Application.windowTitle("Mail kim@example.org", status: "Working") == "Working · Mail kim@example.org") }
    masked(true) { #expect(Application.windowTitle("Mail kim@example.org", status: nil) == "Mail •••") }
  }

  @Test func aTooltipFollowsTheSwitchBothWays() {
    ScreenMask.on = false
    let before = NSView(), during = NSView(), clean = NSView()
    before.toolTip = secret
    clean.toolTip = "Close"
    ScreenMask.on = true
    defer { ScreenMask.on = false }
    during.toolTip = secret
    #expect(before.toolTip == "Write to ••• at ••• with •••" && during.toolTip == before.toolTip && clean.toolTip == "Close")
    during.toolTip = "Done"
    before.toolTip = "To lee@example.org"
    #expect(before.toolTip == "To •••")
    ScreenMask.on = false
    #expect(before.toolTip == "To lee@example.org" && during.toolTip == "Done")
  }

  @Test(arguments: ["label", "soft", "note", "answer", "text", "editor"]) func aViewCoversThemAndKeepsItsText(_ kind: String) throws {
    let style = Style(Preferences())
    let view: NSView
    switch kind {
    case "label": view = style.label(secret, 0, .black)
    case "soft": view = style.softLabel(secret, 13, wraps: true)
    case "note": view = PageNote.make(secret, style.font(), .black)
    case "answer": view = AnswerRow(Question.Choice(label: secret, value: "a", description: nil), badge: "1", style) {}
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
    guard kind != "answer" else { return }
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

  @Test func aWebhookAddressIsCoveredAndStillCopiesItsExactValue() throws {
    ScreenMask.on = false
    let address = "https://example.invalid/hooks/opaque-4jN2vM7k"
    let task: JSONValue = .object(["id": .string("sample"), "webhook": .object([
      "path": .string("/hooks/opaque-4jN2vM7k"), "url": .string(address),
    ])])
    let row = try #require(WebhookAddressRow(task, base: nil, host: nil, enabled: true, style: Style(Preferences())))
    let board = NSPasteboard.withUniqueName()
    defer { board.releaseGlobally() }
    row.pasteboard = board
    row.frame = NSRect(x: 0, y: 0, width: 620, height: 70)
    row.layoutSubtreeIfNeeded()
    let field = try #require(all(row).compactMap { $0 as? NSTextField }.first { $0.stringValue == address })
    let copy = try #require(all(row).compactMap { $0 as? NSButton }.first { $0.accessibilityLabel() == "Copy webhook URL" })
    let withoutMask = try covered(field)
    try masked(true) {
      let withMask = try covered(field)
      #expect(withMask > withoutMask + 500)
      #expect(field.toolTip == "•••")
      #expect(field.stringValue == address)
      copy.performClick(nil)
      #expect(board.string(forType: .string) == address)
    }
    #expect(field.toolTip == address)
  }

  @Test func recentBrowserTitlesAreCoveredWithoutChangingWhatOpens() throws {
    let title = "Report for help@example.org"
    let visit = BrowserVisit(url: "https://example.invalid/report", title: title, at: .now)
    var opened = false
    let row = BrowserRecents.Row(visit, Style(Preferences()), open: { opened = true }, remove: {})
    row.frame = NSRect(x: 0, y: 0, width: 450, height: 32)
    row.layoutSubtreeIfNeeded()
    ScreenMask.on = false
    let withoutMask = try covered(row.open)
    try masked(true) {
      let withMask = try covered(row.open)
      #expect(withMask > withoutMask + 500)
      #expect(row.open.accessibilityLabel() == title + ", example.invalid/report")
      row.open.performClick(nil)
      #expect(opened)
    }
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

  @Test func aSelectedWebhookAddressFollowsThePrivacySwitch() throws {
    ScreenMask.on = false
    let address = "https://example.invalid/hooks/opaque-4jN2vM7k"
    let task: JSONValue = .object(["id": .string("sample"), "webhook": .object([
      "path": .string("/hooks/opaque-4jN2vM7k"), "url": .string(address),
    ])])
    let row = try #require(WebhookAddressRow(task, base: nil, host: nil, enabled: true, style: Style(Preferences())))
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 620, height: 70),
      styleMask: [.titled], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    window.contentView = row
    row.layoutSubtreeIfNeeded()
    let field = try #require(all(row).compactMap { $0 as? NSTextField }.first { $0.stringValue == address })
    field.selectText(nil)
    let editor = try #require(field.currentEditor())
    editor.selectedRange = NSRange(location: 0, length: 0)
    let withoutMask = try covered(row)
    try masked(true) {
      #expect(field.currentEditor() === editor)
      let withMask = try covered(row)
      #expect(withMask > withoutMask + 500)
      #expect(editor.string == address)
    }
    let after = try covered(row)
    #expect(after == withoutMask)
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
      let closed = PhoneSheet(style, language: nil, host: PhoneSheetHost(), routes: PhoneRoutes(network: { .closed }), permissions: ["access:write"])
      await closed.step(0, now: PhoneSheetTests.start)
      try save("mask-\(name)-phone-closed", try #require(closed.dialog.panel.contentView), style)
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
      #if !FOX_STORE
        let home = FileManager.default.temporaryDirectory.appending(path: "fox-command-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: home) }
        let command = ShellCommand(node: home, entry: home, data: home, home: home, environment: ["SHELL": "/bin/zsh"], system: [])
        try command.install()
        fixture.settings.shellCommand = command
        await fixture.open(.about)
        try save("command-\(name)", fixture.settings, style)
      #endif
    }
  }
}

@Test @MainActor func chatMenuCoversPrivateWordsAndStillRunsTheAction() throws {
  let previous = ScreenMask.on
  defer { ScreenMask.on = previous }
  ScreenMask.on = true
  let menu = NSMenu()
  var ran = false
  menu.chatAction("Send to help@example.org") { ran = true }
  let item = try #require(menu.items.last as? ChatMenuItem)
  #expect(item.title == "Send to •••")
  item.invokeChatAction()
  #expect(ran)
}

@Test @MainActor func aPictureLabelFollowsThePrivacySwitchWhileItIsOpen() throws {
  let previous = ScreenMask.on
  defer { ScreenMask.on = previous }
  ScreenMask.on = false
  let viewer = PictureViewer([.init(name: "Draft for help@example.org", data: Data())],
    at: 0, style: Style(Preferences()))
  let picture = try #require(foxViews(viewer).compactMap { $0 as? NSImageView }
    .first { $0.accessibilityLabel() == "Draft for help@example.org" })
  ScreenMask.on = true
  #expect(picture.accessibilityLabel() == "Draft for •••")
  ScreenMask.on = false
  #expect(picture.accessibilityLabel() == "Draft for help@example.org")
}
