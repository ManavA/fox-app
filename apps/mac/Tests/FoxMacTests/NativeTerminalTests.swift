#if !FOX_STORE
  import AppKit
  import FoxKit
  import Testing

  @testable import FoxMac
  @testable import FoxTerm

  @Suite(.serialized)
  @MainActor
  struct NativeTerminalTests {
    @Test func terminalPanelFitsWindow() {
      #expect(Workspace.terminalPanelWidth(window: 859, room: 859, proposed: 400) == 0)
      #expect(Workspace.terminalPanelWidth(window: 860, room: 860, proposed: 430) == 344)
      #expect(Workspace.terminalPanelWidth(window: 900, room: 900, proposed: 450) == 360)
      #expect(Workspace.terminalPanelWidth(window: 2560, room: 2310, proposed: 1155) == 480)
    }

    @Test func savedLayoutKeepsTheCurrentPanes() throws {
      let old = Layout.pane(.chat("old")).adding(
        .terminal("old", "one"), beside: .chat("old"), down: true)
      let next = Layout.pane(.chat("next")).adding(
        .terminal("next", "two"), beside: .chat("next"), down: false)
      let chosen = try #require(old.withPanes(from: next))
      guard case .split(_, let down, _, _, _) = chosen else {
        Issue.record("Expected a split")
        return
      }
      #expect(down)
      #expect(chosen.leaves == next.leaves)
      #expect(old.withPanes(from: .pane(.chat("next"))) == nil)
      var prefs = Preferences()
      prefs.terminalLayouts = ["Vertical": old]
      let decoded = try JSONDecoder().decode(Preferences.self, from: JSONEncoder().encode(prefs))
      #expect(decoded.terminalLayouts?["Vertical"] == old)
    }

    @Test func palettesAndOffscreenTerminal() throws {
      NSApplication.shared.setActivationPolicy(.prohibited)
      let screen = Screen(cols: 58, rows: 12)
      let text = """
        $ swift build\r
        \u{1b}[32mBuild complete\u{1b}[0m\r
        \u{1b}[33mwarning: sample warning\u{1b}[0m\r
        \u{1b}[31merror: sample error\u{1b}[0m\r
        \u{1b}[34mhttps://swift.org\u{1b}[0m\r
        \r
        $
        """
      for preset: TerminalColors in [.light, .dark, .phosphor] {
        let theme = preset.theme(Style(Preferences()))
        screen.apply(theme)
        screen.replace(Data(text.utf8))
        screen.update()
        #expect(screen.cells[1][0].fg == theme.ansi?[2])
        #expect(screen.cells[2][0].fg == theme.ansi?[3])
        #expect(screen.cells[3][0].fg == theme.ansi?[1])
        #expect(screen.link(58 * 4)?.host == "swift.org")
        if let path = ProcessInfo.processInfo.environment["FOX_TERMINAL_PICTURES"] {
          let folder = URL(filePath: path)
          try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
          let image = try #require(try Renderer().bitmap(screen, Viewport()))
          let data = try #require(
            NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
          try data.write(
            to: folder.appending(
              path: "terminal-"
                + preset.rawValue.lowercased().replacingOccurrences(of: " ", with: "-") + ".png"))
        }
      }
    }
  }
#endif
