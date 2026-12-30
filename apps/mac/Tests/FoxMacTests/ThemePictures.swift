import AppKit
import FoxTerm
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor private final class CaptureWindow: NSWindow {
  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }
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
    let window = CaptureWindow(
      contentRect: NSRect(x: 40, y: 40, width: 1440, height: 900),
      styleMask: [.titled, .closable, .resizable, .miniaturizable],
      backing: .buffered, defer: false)
    let settingsWindow = CaptureWindow(
      contentRect: NSRect(x: 40, y: 40, width: 720, height: 608),
      styleMask: [.titled, .closable], backing: .buffered, defer: false)
    settingsWindow.isReleasedWhenClosed = false
    let app = Application(server: fixture, live: false, window: window)
    app.preferences = settingsWindow
    defer { settingsWindow.close(); window.close() }
    let workspace = app.workspace
    workspace.providers = await fixture.providers()
    let timestamp = Date()
    workspace.update(ShellState(
      projects: [.init(id: "trail", name: "Trail Map", path: "/sample/trail-atlas")],
      chats: [
        .init(id: "chat-1", projectID: "trail", title: "Check the README",
              status: .done, updatedAt: timestamp),
        .init(id: "chat-0", projectID: "trail", title: "Fix the distance function",
              status: .idle, updatedAt: timestamp),
      ]))
    workspace.tabs.sideWidth = 256
    workspace.open("chat-0")
    workspace.status.stringValue = "This Mac  ·  Connected"
    let settings = Settings(workspace)
    settings.page = .appearance
    settings.render()
    settingsWindow.contentView = settings

    for look in Look.allCases where environment["FOX_THEME_ONLY"].map({ $0 == look.id }) ?? true {
      for (name, mode): (String, Mode) in [("light", .light), ("dark", .dark)] {
        let prefix = "\(look.label)-\(name)"
        var p = workspace.p
        p.look = look
        p.mode = mode
        workspace.apply(p)
        workspace.layoutSubtreeIfNeeded()
        let appearance: NSAppearance.Name = workspace.s.dark ? .darkAqua : .aqua
        #expect(window.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == appearance)
        #expect(settingsWindow.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == appearance)
        #expect(workspace.bar.contentInsets.top == 0)
        #expect(workspace.bar.contentView.bounds.minY == 0)
        for button in [workspace.toggle, workspace.search, workspace.newTab, workspace.shellButton,
                       workspace.split] {
          #expect(button.image != nil && button.contentTintColor == workspace.s.text)
          #expect(!button.frame.isEmpty)
        }
        let id = try #require(workspace.tabs.active)
        let index = try #require(workspace.tabs.ids.firstIndex(of: id))
        let active = workspace.strip.subviews[index]
        #expect(active.layer?.borderWidth == 1)
        #expect(active.layer?.backgroundColor == workspace.s.panel.cgColor)
        let transcript = try #require(workspace.primary?.transcript)
        transcript.accept(.snapshot(comparisonChat(at: timestamp)))
        transcript.flush()
        transcript.scrollToEnd()
        try await capture(window, prefix + "-chat", in: folder, bitmap: bitmap)
        try await capture(settingsWindow, prefix + "-settings", in: folder, bitmap: bitmap)

        let panel = try #require(workspace.inspector("Changes"))
        panel.render(await fixture.checkout("/sample/trail-atlas"))
        panel.diff("Sources/MapCamera.swift")
        await panel.previewTask?.value
        try await capture(window, prefix + "-changes", in: folder, bitmap: bitmap)
        panel.dismiss()

        let pane = Pane.terminal("chat-0", "sample-terminal")
        let original = try #require(workspace.tabs.layout)
        workspace.tabs.layouts["chat-0"] = original.adding(pane, beside: .chat("chat-0"), down: false)
        workspace.displayTab()
        let terminal = try #require(workspace.panes[pane]?.content as? TerminalView)
        await withCheckedContinuation { continuation in
          terminal.onTitle = { _ in continuation.resume() }
          terminal.connect(
            fixture.terminal(.init(chatID: "chat-0", terminalID: "sample-terminal"),
              size: terminal.terminalSize))
        }
        terminal.onTitle = nil
        try await capture(window, prefix + "-terminal", in: folder, bitmap: bitmap)
        terminal.disconnect()
        workspace.tabs.layouts["chat-0"] = original
        workspace.displayTab()
      }
    }
  }

  private func comparisonChat(at date: Date) -> [ChatMessage] {
    [
      .init(id: "prompt", role: .user, text: "Fix the distance function and check both argument orders.", createdAt: date),
      .init(id: "answer", role: .assistant, text: """
        # Distance fix

        - Updated `distance.ts` to use `Math.abs(a - b)`, so swapping the inputs gives the same non-negative distance.
        - Ran `git diff`. The whitespace check, TypeScript type check, and four runtime assertions passed.

        | Call | Result |
        | --- | --- |
        | distance(3, 8) | 5 |
        | distance(8, 3) | 5 |

        ```typescript
        export function distance(a: number, b: number) {
          return Math.abs(a - b);
        }
        ```

        ```sh
        git diff
        git diff --check
        tsc --noEmit distance.ts
        ```
        """, createdAt: date),
    ]
  }

  private func waitForIdle() async throws {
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

  private enum CaptureFailure: Error { case idleTimeout, windowImageUnavailable }

  private func capture(_ window: NSWindow, _ name: String, in folder: URL, bitmap: Bool)
    async throws
  {
    let view = try #require(window.contentView)
    view.layoutSubtreeIfNeeded()
    let rep: NSBitmapImageRep
    if bitmap {
      rep = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
      view.cacheDisplay(in: view.bounds, to: rep)
      if let workspace = view as? Workspace {
        for host in workspace.panes.values where !host.isHidden {
          guard let term = host.content as? TerminalView, let image = term.offscreenBitmap()
          else { continue }
          var rect = term.convert(term.bounds, to: view)
          rect.origin.y = view.bounds.height - rect.maxY
          NSGraphicsContext.saveGraphicsState()
          NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
          NSImage(cgImage: image, size: rect.size).draw(in: rect)
          NSGraphicsContext.restoreGraphicsState()
        }
      }
    } else {
      try await waitForIdle()
      window.hidesOnDeactivate = false
      window.orderBack(nil)
      defer { window.orderOut(nil) }
      window.displayIfNeeded()
      try await Task.sleep(for: .milliseconds(120))
      try #require(!NSApp.isActive && !window.isKeyWindow)
      // The current SDK marks the legacy API unavailable, but older systems export it.
      typealias CopyImage = @convention(c) (
        CGRect, UInt32, CGWindowID, UInt32
      ) -> Unmanaged<CGImage>?
      guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGWindowListCreateImage"),
        let image = unsafeBitCast(symbol, to: CopyImage.self)(
          .null, CGWindowListOption.optionIncludingWindow.rawValue, CGWindowID(window.windowNumber),
          CGWindowImageOption.boundsIgnoreFraming.rawValue)?.takeRetainedValue()
      else { throw CaptureFailure.windowImageUnavailable }
      rep = NSBitmapImageRep(cgImage: image)
    }
    let png = try #require(rep.representation(using: .png, properties: [:]))
    try png.write(to: folder.appending(path: "\(name).png"))
  }
}
