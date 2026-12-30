import AppKit
import FoxTerm
import QuartzCore
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor private final class CaptureWindow: NSWindow {
  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }
}

@MainActor private final class MenuCapture: NSObject {
  let menu: NSMenu
  let read: () -> NSBitmapImageRep?
  private let deadline = Date().addingTimeInterval(2)
  var frame: NSBitmapImageRep?

  init(menu: NSMenu, read: @escaping () -> NSBitmapImageRep?) {
    self.menu = menu
    self.read = read
  }

  @objc func tick(_ timer: Timer) {
    frame = read()
    if frame != nil || Date() >= deadline || NSApp.isActive {
      timer.invalidate()
      menu.cancelTrackingWithoutAnimation()
    }
  }
}

@Suite(.serialized)
@MainActor
struct ThemePictures {
  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_THEME_PICTURES"] != nil))
  func captureThemes() async throws {
    let environment = ProcessInfo.processInfo.environment
    let folder = URL(filePath: try #require(environment["FOX_THEME_PICTURES"]))
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let bitmap = environment["FOX_THEME_BITMAP"] == "1"
    if !bitmap { try await waitForIdle() }
    let application = NSApplication.shared
    if !bitmap { try #require(application.setActivationPolicy(.accessory)) }

    let fixture = FixtureServer(sample: true)
    let fullSize = NSSize(width: 1440, height: 900)
    let window = CaptureWindow(
      contentRect: NSRect(x: 40, y: 40, width: fullSize.width, height: fullSize.height),
      styleMask: [.titled, .closable, .resizable, .miniaturizable],
      backing: .buffered, defer: false)
    let settingsWindow = CaptureWindow(
      contentRect: NSRect(x: 40, y: 40, width: 720, height: 608),
      styleMask: [.titled, .closable], backing: .buffered, defer: false)
    settingsWindow.isReleasedWhenClosed = false
    let app = Application(server: fixture, live: false, window: window)
    app.preferences = settingsWindow
    let menus = !bitmap && environment["FOX_THEME_MENUS"] == "1"
    if menus { app.installMenus() }
    defer {
      settingsWindow.close()
      window.close()
    }
    let workspace = app.workspace
    workspace.providers = await fixture.providers()
    let timestamp = Date()
    workspace.update(
      ShellState(
        projects: [.init(id: "trail", name: "Trail Map", path: "/sample/trail-atlas")],
        chats: [
          .init(
            id: "chat-1", projectID: "trail", title: "Check the README",
            status: .done, updatedAt: timestamp),
          .init(
            id: "chat-0", projectID: "trail", title: "Fix the distance function",
            status: .idle, updatedAt: timestamp),
        ]))
    workspace.tabs.sideWidth = 256
    workspace.open("chat-0")
    workspace.status.stringValue = "This Mac  ·  Connected"
    let settings = Settings(workspace)
    settings.page = .appearance
    settings.render()
    settingsWindow.contentView = settings

    var frameNumber = 0
    for look in Look.allCases where environment["FOX_THEME_ONLY"].map({ $0 == look.id }) ?? true {
      for (name, mode): (String, Mode) in [("light", .light), ("dark", .dark)]
      where environment["FOX_THEME_MODE"].map({ $0 == name }) ?? true {
        let prefix = "\(look.label)-\(name)"
        func shot(
          _ state: String, on target: NSWindow = window, menu: NSMenu? = nil, anchor: NSView? = nil,
          terminal: TerminalView? = nil
        )
          async throws
        {
          frameNumber += 1
          try await capture(
            target, prefix + "-" + state, style: workspace.s, frameNumber: frameNumber,
            in: folder, bitmap: bitmap, menu: menu, anchor: anchor, terminal: terminal)
        }
        var p = workspace.p
        p.look = look
        p.mode = mode
        workspace.apply(p)
        workspace.layoutSubtreeIfNeeded()
        let appearance: NSAppearance.Name = workspace.s.dark ? .darkAqua : .aqua
        #expect(window.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == appearance)
        #expect(
          settingsWindow.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == appearance)
        #expect(workspace.bar.contentInsets.top == 0)
        #expect(workspace.bar.contentView.bounds.minY == 0)
        for button in [
          workspace.toggle, workspace.newTab, workspace.shellButton,
          workspace.split,
        ] {
          #expect(button.image != nil && button.contentTintColor == workspace.s.text)
          #expect(!button.frame.isEmpty)
        }
        #expect(workspace.search.icon.image != nil)
        #expect(workspace.search.icon.contentTintColor == workspace.s.sidebarText)
        let id = try #require(workspace.tabs.active)
        let index = try #require(workspace.tabs.ids.firstIndex(of: id))
        let active = workspace.strip.subviews[index]
        #expect(active.layer?.borderWidth == 1)
        #expect(active.layer?.backgroundColor == workspace.s.activeTab.cgColor)
        let transcript = try #require(workspace.primary?.transcript)
        transcript.accept(.snapshot(comparisonChat(at: timestamp)))
        transcript.flush()
        transcript.scrollToEnd()
        try await shot("chat")
        try await shot("settings", on: settingsWindow)

        let panel = try #require(workspace.inspector("Changes"))
        panel.render(await fixture.checkout("/sample/trail-atlas"))
        panel.diff("Sources/MapCamera.swift")
        await panel.previewTask?.value
        try await shot("changes")
        panel.dismiss()

        let pane = Pane.terminal("chat-0", "sample-terminal")
        let original = try #require(workspace.tabs.layout)
        workspace.tabs.layouts["chat-0"] = original.adding(
          pane, beside: .chat("chat-0"), down: false)
        workspace.displayTab()
        let terminal = try #require(workspace.panes[pane]?.content as? TerminalView)
        await withCheckedContinuation { continuation in
          terminal.onTitle = { _ in continuation.resume() }
          terminal.connect(
            fixture.terminal(
              .init(chatID: "chat-0", terminalID: "sample-terminal"),
              size: terminal.terminalSize))
        }
        terminal.onTitle = nil
        try await shot("terminal", terminal: terminal)
        terminal.disconnect()
        workspace.tabs.layouts["chat-0"] = original
        workspace.displayTab()

        if environment["FOX_THEME_CORE_ONLY"] != "1" {
          let tab = try #require(workspace.strip.subviews.first?.subviews.first as? TabButton)
          let hover = try #require(
            NSEvent.enterExitEvent(
              with: .mouseEntered, location: .zero, modifierFlags: [], timestamp: 0,
              windowNumber: window.windowNumber, context: nil, eventNumber: 0,
              trackingNumber: 0, userData: nil))
          tab.mouseEntered(with: hover)
          try await shot("tab-hover")
          tab.mouseExited(with: hover)
          if menus {
            let menu = try #require(NSApp.mainMenu?.items.first { $0.title == "View" }?.submenu)
            func themePicker(_ view: NSView) -> ThemePicker? {
              (view as? ThemePicker) ?? view.subviews.lazy.compactMap(themePicker).first
            }
            let picker = try #require(themePicker(settings))
            let themeMenu = try #require(picker.menu)
            try await shot("menu", menu: menu, anchor: workspace.toggle)
            try await shot("theme-picker", on: settingsWindow, menu: themeMenu, anchor: picker)
          }
          workspace.showPalette()
          try await shot("command-palette")
          workspace.hidePalette()

          let liveTranscript = try #require(workspace.primary?.transcript)
          let conversation = try #require(workspace.primary)
          conversation.draft.text = "Run the tests when ready."
          conversation.editor.string = conversation.draft.text
          conversation.refresh()
          liveTranscript.accept(.snapshot(activityChat(at: timestamp)))
          liveTranscript.flush()
          liveTranscript.toggle("thinking")
          liveTranscript.scrollToEnd()
          try await shot("activity")
          conversation.draft.text = ""
          conversation.editor.string = ""
          conversation.refresh()

          let welcome = CaptureWindow(
            contentRect: NSRect(x: 40, y: 40, width: 760, height: 600),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
          welcome.isReleasedWhenClosed = false
          welcome.appearance = workspace.s.appearance
          welcome.contentView = Welcome(workspace.s, iconFile: environment["FOX_THEME_ICON"])
          do {
            defer { welcome.close() }
            try await shot("welcome", on: welcome)
          }
          liveTranscript.accept(.snapshot(comparisonChat(at: timestamp)))
          liveTranscript.flush()
          window.setContentSize(NSSize(width: 700, height: 860))
          window.contentView?.layoutSubtreeIfNeeded()
          #expect(workspace.bounds.width == 700)
          liveTranscript.scrollToEnd()
          try await shot("narrow")
          window.setContentSize(fullSize)
        }
      }
    }
  }

  @Test func terminalCaptureRejectsAFlatPane() throws {
    let size = NSSize(width: 48, height: 36)
    let rep = try #require(
      NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: 96, pixelsHigh: 72, bitsPerSample: 8,
        samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0))
    var background = [30, 27, 36, 255]
    var foreground = [220, 218, 235, 255]
    for y in 0..<rep.pixelsHigh {
      for x in 0..<rep.pixelsWide { rep.setPixel(&background, atX: x, y: y) }
    }
    let area = NSRect(x: 6, y: 6, width: 36, height: 24)
    rep.setPixel(&foreground, atX: 4, y: 4)
    #expect(!hasPixelVariation(rep, in: area, size: size))
    rep.setPixel(&foreground, atX: 28, y: 22)
    #expect(hasPixelVariation(rep, in: area, size: size))
  }

  private func comparisonChat(at date: Date) -> [ChatMessage] {
    [
      .init(
        id: "prompt", role: .user,
        text: "Fix the distance function and check both argument orders.", createdAt: date),
      .init(
        id: "answer", role: .assistant,
        text: """
          # Distance fix

          ## What changed

          - Updated [distance.ts](Sources/distance.ts) to use `Math.abs(a - b)`, so swapping the inputs gives the same non-negative distance.
          - Ran `git diff`. The whitespace check, TypeScript type check, and four runtime assertions passed.

          | Call | Result |
          | --- | --- |
          | `distance(3, 8)` | 5 |
          | `distance(8, 3)` | 5 |

          ```typescript
          export function distance(a: number, b: number) {
            return Math.abs(a - b);
          }
          ```

          ```sh
          git diff
          git diff --check
          tsc --noEmit ./Sources/distance.ts
          printf "%s\\n" "$PWD" | head -n 1 # working directory
          ```
          """, createdAt: date),
    ]
  }

  private func activityChat(at date: Date) -> [ChatMessage] {
    var thinking = ChatMessage(
      id: "thinking", role: .assistant,
      text: "<think>Check how the existing callers use the distance function.</think>",
      createdAt: date)
    thinking.detail = .thinking
    var command = ChatMessage(id: "command", role: .tool, text: "git diff --check", createdAt: date)
    command.isCommand = true
    command.detail = .tool(input: command.text, output: "No whitespace errors", exitCode: 0)
    var read = ChatMessage(
      id: "read", role: .tool, text: "Read Sources/distance.ts", createdAt: date)
    read.state = .running
    var approval = ChatMessage(id: "approval", role: .question, text: "Run tests", createdAt: date)
    approval.requestKind = "command"
    approval.requestID = "approval"
    approval.state = .waiting
    approval.detail = .approval(
      prompt: "npm test", command: "npm test",
      choices: [
        .init(decision: .accept, label: "Allow once", warning: nil, scope: nil),
        .init(decision: .decline, label: "Decline", warning: nil, scope: nil),
      ], decision: nil)
    let messages = comparisonChat(at: date)
    return [messages[0], thinking, command, read, approval]
  }

  private func waitForIdle() async throws {
    if ProcessInfo.processInfo.environment["FOX_THEME_NO_IDLE"] == "1" { return }
    for _ in 0..<120 {
      let task = Process()
      task.executableURL = URL(filePath: "/usr/sbin/ioreg")
      task.arguments = ["-c", "IOHIDSystem"]
      let pipe = Pipe()
      task.standardOutput = pipe
      try task.run()
      let data = pipe.fileHandleForReading.readDataToEndOfFile()
      task.waitUntilExit()
      let output = String(decoding: data, as: UTF8.self)
      let match = output.firstMatch(of: /"HIDIdleTime" = ([0-9]+)/)
      let idle = try #require(match.flatMap { UInt64($0.1) })
      if idle >= 60_000_000_000 { return }
      try await Task.sleep(for: .seconds(2))
    }
    throw CaptureFailure.idleTimeout
  }

  private enum CaptureFailure: Error {
    case idleTimeout, windowImageUnavailable
    case staleFrame(String, expected: String, actual: String)
    case menuUnavailable(String)
    case blankTerminal(String)
  }

  private func capture(
    _ window: NSWindow, _ name: String, style: Style, frameNumber: Int, in folder: URL,
    bitmap: Bool,
    menu: NSMenu?, anchor: NSView?, terminal: TerminalView?
  ) async throws {
    let view = try #require(window.contentView)
    view.layoutSubtreeIfNeeded()
    let workspace = view as? Workspace
    let sample = NSPoint(
      x: (workspace?.canvas.frame.minX ?? view.bounds.maxX - 19) + 6, y: view.bounds.maxY - 7)
    func hasTerminalText(_ rep: NSBitmapImageRep, real: Bool) -> Bool {
      guard let terminal else { return true }
      guard terminal.window === window, !terminal.isHiddenOrHasHiddenAncestor else { return false }
      let rect = terminal.convert(terminal.bounds, to: real ? nil : view)
      let size = real ? window.frame.size : view.bounds.size
      let area = NSRect(
        x: rect.minX, y: real ? size.height - rect.maxY : rect.minY,
        width: rect.width, height: rect.height
      ).insetBy(dx: 6, dy: 6)
      return hasPixelVariation(rep, in: area, size: size)
    }
    let rep: NSBitmapImageRep
    if bitmap {
      rep = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
      view.cacheDisplay(in: view.bounds, to: rep)
      if let terminal, let image = terminal.offscreenBitmap() {
        var rect = terminal.convert(terminal.bounds, to: view)
        rect.origin.y = view.bounds.height - rect.maxY
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        NSImage(cgImage: image, size: rect.size).draw(in: rect)
        NSGraphicsContext.restoreGraphicsState()
      }
      let pixel = view.isFlipped ? sample : NSPoint(x: sample.x, y: view.bounds.height - sample.y)
      let color = pixelColor(rep, at: pixel, size: view.bounds.size)
      guard matches(color, style.canvas) else {
        throw CaptureFailure.staleFrame(
          name, expected: "\(style.canvas)", actual: "\(String(describing: color))")
      }
    } else {
      try await waitForIdle()
      window.hidesOnDeactivate = false
      window.orderBack(nil)
      if let workspace {
        for case let term as TerminalView in workspace.panes.values.map(\.content)
        where !term.isHiddenOrHasHiddenAncestor { term.viewDidUnhide() }
      }
      defer { window.orderOut(nil) }

      // A unique color verifies the compositor has committed this state, even within the same theme.
      func channel(_ shift: Int) -> Int { 64 + ((frameNumber >> shift) & 7) * 16 }
      let nonce = NSColor(rgb: channel(0) << 16 | channel(3) << 8 | channel(6))
      let marker = Surface()
      marker.paint(nonce)
      view.put(marker, sample.x + 4, sample.y - 2, 4, 4)
      defer { marker.removeFromSuperview() }
      view.needsDisplay = true
      window.display()
      CATransaction.flush()
      let point = view.convert(sample, to: nil)
      let canvas = NSPoint(x: point.x, y: window.frame.height - point.y)
      let center = marker.convert(NSPoint(x: 2, y: 2), to: nil)
      let stamp = NSPoint(x: center.x, y: window.frame.height - center.y)

      if let menu, let anchor {
        rep = try captureOpenMenu(menu, anchor: anchor, window: window, name: name) {
          matches(pixelColor($0, at: stamp, size: window.frame.size), nonce, within: 7)
        }
      } else {
        var frame: NSBitmapImageRep?
        var lastColor: NSColor?
        var blankTerminal = false
        for _ in 0..<40 {
          try #require(!NSApp.isActive && !window.isKeyWindow)
          if let candidate = windowImage(window) {
            lastColor = pixelColor(candidate, at: canvas, size: window.frame.size)
            if matches(lastColor, style.canvas),
              matches(pixelColor(candidate, at: stamp, size: window.frame.size), nonce, within: 7)
            {
              blankTerminal = !hasTerminalText(candidate, real: true)
              if !blankTerminal {
                frame = candidate
                break
              }
            }
          }
          try await Task.sleep(for: .milliseconds(50))
        }
        guard let frame else {
          if blankTerminal {
            throw CaptureFailure.blankTerminal(name)
          }
          if lastColor == nil { throw CaptureFailure.windowImageUnavailable }
          throw CaptureFailure.staleFrame(
            name, expected: "\(style.canvas)", actual: "\(String(describing: lastColor))")
        }
        rep = frame
      }
      let sampled = pixelColor(rep, at: canvas, size: window.frame.size)
      guard matches(sampled, style.canvas) else {
        throw CaptureFailure.staleFrame(
          name, expected: "\(style.canvas)", actual: "\(String(describing: sampled))")
      }
      let sx = CGFloat(rep.pixelsWide) / window.frame.width
      let sy = CGFloat(rep.pixelsHigh) / window.frame.height
      var pixel = [Int](repeating: 0, count: rep.samplesPerPixel)
      rep.getPixel(&pixel, atX: Int(canvas.x * sx), y: Int(canvas.y * sy))
      for y in Int((stamp.y - 2) * sy)..<Int(ceil((stamp.y + 2) * sy)) {
        for x in Int((stamp.x - 2) * sx)..<Int(ceil((stamp.x + 2) * sx)) {
          rep.setPixel(&pixel, atX: x, y: y)
        }
      }
    }
    if bitmap && !hasTerminalText(rep, real: false) { throw CaptureFailure.blankTerminal(name) }
    let png = try #require(rep.representation(using: .png, properties: [:]))
    try png.write(to: folder.appending(path: "\(name).png"))
  }

  private func hasPixelVariation(_ rep: NSBitmapImageRep, in rect: NSRect, size: NSSize) -> Bool {
    let sx = CGFloat(rep.pixelsWide) / size.width
    let sy = CGFloat(rep.pixelsHigh) / size.height
    let x = max(0, Int(ceil(rect.minX * sx)))
    let y = max(0, Int(ceil(rect.minY * sy)))
    let right = min(rep.pixelsWide, Int(floor(rect.maxX * sx)))
    let bottom = min(rep.pixelsHigh, Int(floor(rect.maxY * sy)))
    guard x < right, y < bottom else { return false }
    var background = [Int](repeating: 0, count: rep.samplesPerPixel)
    var pixel = background
    rep.getPixel(&background, atX: x, y: y)
    for row in y..<bottom {
      for column in x..<right {
        rep.getPixel(&pixel, atX: column, y: row)
        if abs(pixel[0] - background[0]) > 8 || abs(pixel[1] - background[1]) > 8
          || abs(pixel[2] - background[2]) > 8
        {
          return true
        }
      }
    }
    return false
  }

  private func pixelColor(_ rep: NSBitmapImageRep, at point: NSPoint, size: NSSize) -> NSColor? {
    let x = Int(point.x * CGFloat(rep.pixelsWide) / size.width)
    let y = Int(point.y * CGFloat(rep.pixelsHigh) / size.height)
    guard (0..<rep.pixelsWide).contains(x), (0..<rep.pixelsHigh).contains(y) else { return nil }
    guard let color = rep.colorAt(x: x, y: y) else { return nil }
    // colorAt returns calibrated RGB components even when the bitmap has a different ICC profile.
    let components = [
      color.redComponent, color.greenComponent, color.blueComponent, color.alphaComponent,
    ]
    return NSColor(colorSpace: rep.colorSpace, components: components, count: components.count)
      .usingColorSpace(.sRGB)
  }

  private func matches(_ color: NSColor?, _ expected: NSColor, within steps: Double = 3) -> Bool {
    let tolerance = steps / 255.0
    guard let color, color.alphaComponent >= 0.99, let expected = expected.usingColorSpace(.sRGB)
    else { return false }
    return abs(color.redComponent - expected.redComponent) <= tolerance
      && abs(color.greenComponent - expected.greenComponent) <= tolerance
      && abs(color.blueComponent - expected.blueComponent) <= tolerance
  }

  private func windowImage(_ window: NSWindow) -> NSBitmapImageRep? {
    // New SDKs no longer expose this declaration.
    typealias CopyImage = @convention(c) (CGRect, UInt32, CGWindowID, UInt32) -> Unmanaged<CGImage>?
    guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGWindowListCreateImage"),
      let image = unsafeBitCast(symbol, to: CopyImage.self)(
        .null, CGWindowListOption.optionIncludingWindow.rawValue, CGWindowID(window.windowNumber),
        CGWindowImageOption.boundsIgnoreFraming.rawValue)?.takeRetainedValue()
    else { return nil }
    return NSBitmapImageRep(cgImage: image)
  }

  private func ownedWindows() -> [[String: Any]] {
    let entries =
      CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] ?? []
    return entries.filter {
      $0[kCGWindowOwnerPID as String] as? Int32 == ProcessInfo.processInfo.processIdentifier
    }
  }

  private func captureOpenMenu(
    _ menu: NSMenu, anchor: NSView, window: NSWindow, name: String,
    valid: @escaping (NSBitmapImageRep) -> Bool
  ) throws -> NSBitmapImageRep {
    let baseline = Set(ownedWindows().compactMap { $0[kCGWindowNumber as String] as? Int })
    let capture = MenuCapture(menu: menu) {
      guard !NSApp.isActive && !window.isKeyWindow,
        let candidate = menuImage(window, baseline: baseline), valid(candidate)
      else { return nil }
      return candidate
    }
    let timer = Timer(
      timeInterval: 0.05, target: capture, selector: #selector(MenuCapture.tick),
      userInfo: nil, repeats: true)
    RunLoop.current.add(timer, forMode: .eventTracking)
    defer { timer.invalidate() }
    menu.popUp(positioning: nil, at: NSPoint(x: 0, y: anchor.bounds.maxY), in: anchor)
    guard let frame = capture.frame else { throw CaptureFailure.menuUnavailable(name) }
    return frame
  }

  private func menuImage(_ window: NSWindow, baseline: Set<Int>) -> NSBitmapImageRep? {
    let windows = ownedWindows()
    let menus = windows.compactMap { entry -> Int? in
      guard let id = entry[kCGWindowNumber as String] as? Int, !baseline.contains(id),
        let layer = entry[kCGWindowLayer as String] as? Int,
        layer >= CGWindowLevelForKey(.popUpMenuWindow)
      else { return nil }
      return id
    }
    guard !menus.isEmpty,
      let own = windows.first(where: {
        $0[kCGWindowNumber as String] as? Int == window.windowNumber
      }),
      let bounds = own[kCGWindowBounds as String] as? NSDictionary,
      let rect = CGRect(dictionaryRepresentation: bounds),
      let symbol = dlsym(
        UnsafeMutableRawPointer(bitPattern: -2), "CGWindowListCreateImageFromArray")
    else { return nil }
    typealias CopyImage = @convention(c) (CGRect, CFArray, UInt32) -> Unmanaged<CGImage>?
    let ids = (menus + [window.windowNumber]).map { NSNumber(value: $0) } as CFArray
    guard
      let image = unsafeBitCast(symbol, to: CopyImage.self)(
        rect, ids, CGWindowImageOption.boundsIgnoreFraming.rawValue)?.takeRetainedValue()
    else { return nil }
    return NSBitmapImageRep(cgImage: image)
  }
}
