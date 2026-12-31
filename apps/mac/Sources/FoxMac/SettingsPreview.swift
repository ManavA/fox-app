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
        return style.terminalTheme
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
#endif
