#if !FOX_STORE
  import AppKit
  import Testing

  @testable import FoxMac

  @MainActor
  struct NativePreviewTests {
    @Test func restrictsConsoleToThePageAndBoundsHistory() throws {
      let page = try #require(URL(string: "https://preview.example/build?example=1#section"))
      let other = try #require(URL(string: "https://other.example/build"))
      let explicitPort = try #require(URL(string: "https://preview.example:443/build"))
      var console = PreviewConsole()
      console.record("Different origin", frame: other, page: page)
      #expect(console.entries.isEmpty)
      console.record("Example\nerror", frame: explicitPort, page: page)
      #expect(console.entries == ["Example error"])
      let context = try #require(console.context(for: page))
      #expect(context.contains("Browser console errors"))
      #expect(context.contains("    Example error"))
      #expect(!context.contains("?example"))
      #expect(!context.contains("#section"))
      for _ in 0..<100 {
        console.record(String(repeating: "x", count: 800), frame: page, page: page)
      }
      #expect(console.entries.count == PreviewConsole.limit)
      #expect(console.entries.last?.count == 500)
      console.reset()
      #expect(console.entries.isEmpty)
    }

    @Test func previewControlsOffscreen() throws {
      NSApplication.shared.setActivationPolicy(.prohibited)
      let browser = Browser(Style(Preferences()))
      browser.address.stringValue = "https://preview.example/build"
      browser.consoleOpen = true
      let url = try #require(URL(string: browser.address.stringValue))
      browser.recordConsole("TypeError: preview data is unavailable", from: url, page: url)
      #expect(browser.consoleButton?.title == "Console (1)")
      #expect(browser.reload.isEnabled == false)
      func controls(_ view: NSView) -> [NSControl] {
        (view as? NSControl).map { [$0] } ?? view.subviews.flatMap(controls(_:))
      }

      let pane = PaneView(browser, "Preview", Style(Preferences()))
      pane.headerShown = true
      pane.frame = NSRect(x: 0, y: 0, width: 520, height: 570)
      pane.layoutSubtreeIfNeeded()
      let forward = try #require(controls(browser).first { $0.accessibilityLabel() == "Forward" })
      #expect(!forward.isEnabled)
      #expect(pane.header.frame.height == PaneView.headerHeight)
      #expect(!pane.label.isHidden)
      #expect(browser.frame.minY == pane.header.frame.maxY)
      #expect(browser.frame.maxY == pane.bounds.maxY)
      #expect(browser.sendButton?.frame.minY == browser.reload.frame.minY)
      #expect(browser.consoleView?.isHidden == false)
      if let location = ProcessInfo.processInfo.environment["FOX_PREVIEW_PICTURES"] {
        let folder = URL(filePath: location)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let window = NSWindow(
          contentRect: NSRect(x: 0, y: 0, width: 540, height: 570),
          styleMask: .borderless, backing: .buffered, defer: false)
        window.contentView = browser
        browser.previewError("Could not reach this address.")
        browser.layoutSubtreeIfNeeded()
        let image = try #require(browser.bitmapImageRepForCachingDisplay(in: browser.bounds))
        browser.cacheDisplay(in: browser.bounds, to: image)
        try #require(image.representation(using: .png, properties: [:]))
          .write(to: folder.appending(path: "preview-console.png"))
      }
    }
  }
#endif
