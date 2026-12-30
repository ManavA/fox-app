#if !FOX_STORE
  import AppKit
  import FoxTerm

  enum TerminalColors: String, Codable, CaseIterable {
    case matchTheme = "Match theme"
    case light = "Light"
    case dark = "Dark"
    case phosphor = "Green phosphor"

    @MainActor func theme(_ style: Style) -> TerminalTheme {
      let light: [UInt32] = [
        0x22262b, 0xa61b20, 0x14642f, 0x784e00, 0x164b91, 0x722a90, 0x00616d, 0x4c545e,
        0x525964, 0xbe2929, 0x176835, 0x795200, 0x1d57a0, 0x84329a, 0x006876, 0x1a1c21,
      ]
      let dark: [UInt32] = [
        0x959eac, 0xff8989, 0x9de5ad, 0xffce80, 0x9bc6ff, 0xdba6f6, 0x8de0ee, 0xe4e9f0,
        0xa4aebc, 0xff9b99, 0xb5edbc, 0xffdfa8, 0xb2d3ff, 0xedbaff, 0xacf4f8, 0xfffefe,
      ]
      switch self {
      case .matchTheme:
        return TerminalTheme(
          foreground: style.text.terminalRGB, background: style.canvas.terminalRGB,
          cursor: style.accent.terminalRGB, ansi: style.dark ? dark : light)
      case .light:
        return TerminalTheme(
          foreground: 0x22262b, background: 0xf7f8fa, cursor: 0x184f95, ansi: light)
      case .dark:
        return TerminalTheme(
          foreground: 0xe5ecf5, background: 0x15181d, cursor: 0x9bc6ff, ansi: dark)
      case .phosphor:
        return TerminalTheme(
          foreground: 0x86ffa6, background: 0x030d07, cursor: 0x35ff6e, ansi: dark)
      }
    }
  }

  final class SettingsPreview: Surface {
    private let card = Surface(), terminal = Surface()
    private let title: NSTextField, agent: NSTextField, code: NSTextField
    private let prompt: NSTextField, output: NSTextField

    init(style: Style, colors: TerminalColors) {
      let theme = colors.theme(style)
      let text = NSColor(rgb: Int(theme.foreground))
      let cursor = NSColor(rgb: Int(theme.cursor))
      title = style.label("Live preview", -1, nil, .semibold)
      agent = style.label("The build passed.", -1)
      code = style.label("swift build", -2, style.keyword)
      code.font = style.font(-2, mono: true)
      prompt = style.label("$ swift build  ▋", -2, cursor)
      prompt.font = style.font(-2, mono: true)
      output = style.label(
        "Build complete.", -2, theme.ansi.map { NSColor(rgb: Int($0[2])) } ?? text)
      output.font = style.font(-2, mono: true)
      super.init(frame: .zero)
      card.paint(style.panel, 8, style.line)
      terminal.paint(NSColor(rgb: Int(theme.background)), 6)
      setAccessibilityLabel("Appearance and terminal preview")
    }
    required init?(coder: NSCoder) { fatalError() }

    override func layout() {
      super.layout()
      let width = bounds.width
      put(title, 0, 0, width, 24)
      put(card, 0, 32, width, 128)
      card.put(agent, 13, 8, width - 26, 23)
      card.put(code, 13, 32, width - 26, 19)
      card.put(terminal, 10, 59, width - 20, 58)
      terminal.put(prompt, 10, 7, width - 40, 20)
      terminal.put(output, 10, 29, width - 40, 20)
    }
  }
#endif
