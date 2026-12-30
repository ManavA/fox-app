#if !FOX_STORE
  import AppKit
  import FoxTerm

  struct GhosttyLook: Codable, Equatable {
    var background: UInt32?
    var foreground: UInt32?
    var cursor: UInt32?
    var selection: UInt32?
    var palette = [Int: UInt32]()

    init?(config: String) {
      func color(_ raw: Substring) -> UInt32? {
        let text = raw.trimmingCharacters(in: .whitespaces).trimmingPrefix("#")
        return text.count == 6 ? UInt32(text, radix: 16) : nil
      }
      for line in config.split(whereSeparator: \.isNewline) {
        let fields = line.split(separator: "=", maxSplits: 1)
        guard fields.count == 2 else { continue }
        switch fields[0].trimmingCharacters(in: .whitespaces) {
        case "background": background = color(fields[1])
        case "foreground": foreground = color(fields[1])
        case "cursor-color": cursor = color(fields[1])
        case "selection-background": selection = color(fields[1])
        case "palette":
          let parts = fields[1].split(separator: "=", maxSplits: 1)
          if parts.count == 2, let slot = Int(parts[0].trimmingCharacters(in: .whitespaces)),
            (0..<16).contains(slot), let rgb = color(parts[1]) { palette[slot] = rgb }
        default: break
        }
      }
      guard background != nil || foreground != nil || cursor != nil || selection != nil || !palette.isEmpty
      else { return nil }
    }

    static func local() -> GhosttyLook? {
      let home = FileManager.default.homeDirectoryForCurrentUser
      let xdg = ProcessInfo.processInfo.environment["XDG_CONFIG_HOME"].map { URL(filePath: $0) }
        ?? home.appending(path: ".config")
      let support = home.appending(path: "Library/Application Support/com.mitchellh.ghostty")
      let urls = [xdg.appending(path: "ghostty"), support].flatMap { folder in
        ["config", "config.ghostty"].map { folder.appending(path: $0) }
      }
      let config = urls.compactMap { url -> String? in
        guard let bytes = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize,
          bytes < 256 * 1024 else { return nil }
        return try? String(contentsOf: url, encoding: .utf8)
      }.joined(separator: "\n")
      return GhosttyLook(config: config)
    }

    @MainActor func apply(to theme: TerminalTheme) -> TerminalTheme {
      let base = background ?? theme.background
      let background = NSColor(rgb: Int(base))
      func readable(_ color: UInt32, minimum: CGFloat) -> UInt32 {
        NSColor(rgb: Int(color)).readable(on: [background], minimum: minimum).terminalRGB
      }
      var ansi = theme.ansi ?? Array(repeating: theme.foreground, count: 16)
      for (slot, color) in palette where ansi.indices.contains(slot) { ansi[slot] = color }
      return TerminalTheme(
        foreground: readable(foreground ?? theme.foreground, minimum: 4.5),
        background: base, cursor: readable(cursor ?? theme.cursor, minimum: 3),
        ansi: ansi.map { readable($0, minimum: 4.5) }, selection: selection ?? theme.selection)
    }
  }
#endif
