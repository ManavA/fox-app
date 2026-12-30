import AppKit
import UniformTypeIdentifiers

struct CustomTheme: Codable, Equatable, Identifiable {
  let id, name: String
  var light, dark: ThemeColors?

  var look: Look {
    Look(
      id: id, label: name, group: "Custom themes", defaultMode: light == nil ? .dark : .light,
      light: light, dark: dark)
  }

  static func importFoxFile(_ data: Data) throws -> Self {
    struct File: Decodable {
      let version: Int
      let name, appearance: String
      let colors: [String: String]
      let variants, states: [String: [String: String]]?
      struct Token: Decodable { let color: String? }
      let syntax: [String: [String: Token]]?
      let terminalPalette: [String: [String]]?
    }
    let file = try JSONDecoder().decode(File.self, from: data)
    let label = file.name.trimmingCharacters(in: .whitespacesAndNewlines)
    guard file.version == 1, (1...100).contains(label.count),
      ["light", "dark"].contains(file.appearance)
    else { throw CocoaError(.fileReadCorruptFile) }
    func rgb(_ raw: String) throws -> Int {
      if raw.first == "#", raw.count == 7, let value = Int(raw.dropFirst(), radix: 16) {
        return value
      }
      guard raw.hasPrefix("oklch("), raw.hasSuffix(")") else {
        throw CocoaError(.fileReadCorruptFile)
      }
      let terms = raw.dropFirst(6).dropLast().split(whereSeparator: \.isWhitespace)
      guard terms.count >= 3, let lightness = Double(terms[0]), let chroma = Double(terms[1]),
        let hue = Double(terms[2]), (0...1).contains(lightness), (0...1).contains(chroma),
        hue.isFinite
      else { throw CocoaError(.fileReadCorruptFile) }
      let angle = hue.truncatingRemainder(dividingBy: 360) * .pi / 180
      let a = chroma * cos(angle)
      let b = chroma * sin(angle)
      func cube(_ x: Double) -> Double { x * x * x }
      let l = cube(lightness + 0.3963377774 * a + 0.2158037573 * b)
      let m = cube(lightness - 0.1055613458 * a - 0.0638541728 * b)
      let s = cube(lightness - 0.0894841775 * a - 1.2914855480 * b)
      func channel(_ linear: Double) -> Int {
        let value = min(1, max(0, linear))
        let srgb = value <= 0.0031308 ? 12.92 * value : 1.055 * pow(value, 1 / 2.4) - 0.055
        return Int(round(srgb * 255))
      }
      let red = channel(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s)
      let green = channel(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s)
      let blue = channel(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s)
      return red << 16 | green << 8 | blue
    }
    let roles: [String: WritableKeyPath<ThemeColors, Int>] = [
      "canvas": \.canvas, "sidebar": \.sidebar, "surface": \.panel, "surfaceRaised": \.raised,
      "border": \.line, "text": \.text, "textMuted": \.muted, "sidebarForeground": \.sidebarText,
      "sidebarMutedForeground": \.sidebarMuted, "accent": \.accent, "accentForeground": \.onAccent,
      "messageSurface": \.message, "errorForeground": \.red, "warningForeground": \.amber,
      "codeBackground": \.codeBackground, "sidebarRowHover": \.hover,
      "sidebarRowActive": \.active, "sidebarRowSelected": \.selected,
      "terminalBackground": \.terminalBackground, "terminalForeground": \.terminalText,
      "terminalCursor": \.terminalCursor, "terminalSelection": \.terminalSelection,
    ]
    let states: [String: WritableKeyPath<ThemeColors, Int>] = [
      "success": \.success, "successForeground": \.successForeground,
      "info": \.info, "infoForeground": \.infoForeground,
      "added": \.added, "addedForeground": \.addedForeground,
      "removed": \.removed, "removedForeground": \.removedForeground,
    ]
    func palette(for mode: String, base: ThemeColors) throws -> ThemeColors? {
      guard let raw = mode == file.appearance ? file.colors : file.variants?[mode] else {
        return nil
      }
      var colors = base
      for (role, key) in roles {
        if let value = raw[role] { colors[keyPath: key] = try rgb(value) }
      }
      for (role, key) in states {
        if let value = file.states?[mode]?[role] { colors[keyPath: key] = try rgb(value) }
      }
      if let code = file.syntax?[mode] {
        for name in colors.code.keys {
          if let value = code[name]?.color { colors.code[name] = try rgb(value) }
        }
      }
      if let ansi = file.terminalPalette?[mode], ansi.count == 16 {
        colors.ansi = try ansi.map(rgb)
      }
      return colors
    }
    return CustomTheme(
      id: "native-" + UUID().uuidString.lowercased(), name: label,
      light: try palette(for: "light", base: Look.fox.light!),
      dark: try palette(for: "dark", base: Look.fox.dark!))
  }
}

extension Preferences {
  func theme(for mode: Mode) -> Look {
    let selected = mode == .light ? lightTheme : darkTheme
    let fallback =
      lightTheme != nil || darkTheme != nil
      ? ((mode == .light ? look.light : look.dark) != nil ? look : .fox)
      : look
    guard let selected else { return fallback }
    return Look(rawValue: selected) ?? customThemes?.first { $0.id == selected }?.look ?? fallback
  }

  mutating func chooseTheme(_ look: Look, for mode: Mode) {
    switch mode {
    case .system:
      self.look = look
      lightTheme = nil
      darkTheme = nil
      if !look.hasModes { self.mode = look.defaultMode }
    case .light:
      if look.light != nil { lightTheme = look.id }
    case .dark:
      if look.dark != nil { darkTheme = look.id }
    }
  }
}

extension Settings {
  func showAppearanceCards(_ rows: SettingsRows) {
    let preferences = workspace.p
    let style = workspace.s
    var modePreview = preferences
    if preferences.lightTheme != nil || preferences.darkTheme != nil { modePreview.look = .fox }
    rows.section("Light or dark")
    rows.block(
      AppearanceModeCards(modePreview) { [weak self] mode in self?.change { $0.mode = mode } })

    rows.section("Theme")
    let titles = ["Both", "Light theme", "Dark theme"]
    let slots = Mode.allCases
    let current = slots.firstIndex(of: themeGallerySlot) ?? 0
    let slot = Choice("Theme appearance", titles, titles[current]) { [weak self] selected in
      guard let self, let index = titles.firstIndex(of: selected) else { return }
      themeGallerySlot = slots[index]
      render()
    }
    let create = rows.action("Create theme", for: "Appearance") { [weak self] in
      self?.editNativeTheme()
    }
    let add = rows.action("Add theme", for: "Appearance") { [weak self] in self?.importNativeTheme()
    }
    rows.item("Theme", icon: "paintpalette", controls: [slot, create, add])
    if themeGallerySlot != .system {
      let isLight = themeGallerySlot == .light
      let applied = preferences.theme(for: themeGallerySlot)
      let reset = rows.action("Reset", for: isLight ? "light theme" : "dark theme") { [weak self] in
        self?.change { if isLight { $0.lightTheme = nil } else { $0.darkTheme = nil } }
      }
      reset.isEnabled = isLight ? preferences.lightTheme != nil : preferences.darkTheme != nil
      rows.item(
        isLight ? "Light theme" : "Dark theme", applied.label,
        icon: isLight ? "sun.max" : "moon", controls: [reset])
    }
    var gallery = preferences
    if themeGallerySlot != .system {
      gallery.look = preferences.theme(for: themeGallerySlot)
      gallery.mode = themeGallerySlot
    }
    gallery.lightTheme = nil
    gallery.darkTheme = nil
    rows.block(
      AppearanceThemeCards(gallery) { [weak self] look in
        self?.useGalleryTheme(look)
      })
    if let themes = preferences.customThemes, !themes.isEmpty {
      rows.section("Custom themes")
      for theme in themes {
        let use = rows.action("Use", for: theme.name) { [weak self] in
          self?.useGalleryTheme(theme.look)
        }
        let edit = rows.action("Edit", for: theme.name) { [weak self] in
          self?.editNativeTheme(theme)
        }
        let remove = rows.action("Remove", for: theme.name, destructive: true) { [weak self] in
          self?.removeNativeTheme(theme)
        }
        let color = (style.dark ? theme.dark : theme.light) ?? theme.light ?? theme.dark
        let swatch = NSImage(size: NSSize(width: 18, height: 18), flipped: true) { rect in
          NSColor(rgb: color?.accent ?? 0).setFill()
          NSBezierPath(ovalIn: rect.insetBy(dx: 1, dy: 1)).fill()
          return true
        }
        rows.item(theme.name, image: swatch, controls: [use, edit, remove])
      }
    }
  }

  private func useGalleryTheme(_ look: Look) {
    let slot = themeGallerySlot
    if (slot == .light && look.light == nil) || (slot == .dark && look.dark == nil) {
      showThemeMessage("“" + look.label + "” has no " + slot.rawValue.lowercased() + " appearance.")
      return
    }
    let offset = (subviews.first { $0 is SettingsRows } as? SettingsRows)?.contentView.bounds.origin
    let location = themeGallery()?.contentView.bounds.origin
    change { $0.chooseTheme(look, for: slot) }
    layoutSubtreeIfNeeded()
    if let offset, let rows = subviews.first(where: { $0 is SettingsRows }) as? SettingsRows {
      rows.contentView.scroll(to: offset)
      rows.reflectScrolledClipView(rows.contentView)
    }
    if let location, let gallery = themeGallery() {
      gallery.contentView.scroll(to: location)
      gallery.reflectScrolledClipView(gallery.contentView)
    }
  }

  private func themeGallery() -> AppearanceThemeCards? {
    func gallery(in view: NSView) -> AppearanceThemeCards? {
      (view as? AppearanceThemeCards) ?? view.subviews.lazy.compactMap { gallery(in: $0) }.first
    }
    return gallery(in: self)
  }

  private func showThemeMessage(_ text: String) {
    guard let window else { return }
    let alert = NSAlert()
    alert.messageText = text
    alert.addButton(withTitle: "OK")
    alert.beginSheetModal(for: window)
  }

  private func removeNativeTheme(_ theme: CustomTheme) {
    guard let window else { return }
    let alert = NSAlert()
    alert.messageText = "Remove “" + theme.name + "”?"
    alert.addButton(withTitle: "Remove")
    alert.addButton(withTitle: "Cancel")
    alert.beginSheetModal(for: window) { [weak self] response in
      guard response == .alertFirstButtonReturn else { return }
      self?.change {
        $0.customThemes?.removeAll { $0.id == theme.id }
        if $0.lightTheme == theme.id { $0.lightTheme = nil }
        if $0.darkTheme == theme.id { $0.darkTheme = nil }
      }
    }
  }

  func editNativeTheme(_ existing: CustomTheme? = nil) {
    guard let window else { return }
    let form = SettingsForm(title: existing == nil ? "Create theme" : "Edit theme")
    let name = form.field("Name", value: existing?.name ?? "")
    let light = existing?.light ?? workspace.p.theme(for: .light).light ?? Look.fox.light!
    let dark = existing?.dark ?? workspace.p.theme(for: .dark).dark ?? Look.fox.dark!
    let fields: [(String, WritableKeyPath<ThemeColors, Int>)] = [
      ("Background", \.canvas), ("Text", \.text), ("Accent", \.accent),
    ]
    func wells(_ mode: String, colors: ThemeColors) -> [NSColorWell] {
      fields.map { title, key in
        let well = NSColorWell()
        well.color = NSColor(rgb: colors[keyPath: key])
        well.setAccessibilityLabel(mode + " " + title)
        form.add(mode + " " + title, well, height: 22)
        return well
      }
    }
    let lightWells = wells("Light", colors: light)
    let darkWells = wells("Dark", colors: dark)
    func updated(_ base: ThemeColors, wells: [NSColorWell]) -> ThemeColors {
      var colors = base
      for (field, well) in zip(fields, wells) {
        guard let rgb = well.color.usingColorSpace(.sRGB) else { continue }
        colors[keyPath: field.1] =
          Int(round(rgb.redComponent * 255)) << 16
          | Int(round(rgb.greenComponent * 255)) << 8 | Int(round(rgb.blueComponent * 255))
      }
      return colors
    }
    form.present(on: window) { [weak self] in
      let title = name.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      guard (1...100).contains(title.count) else { return "Enter a name of up to 100 characters." }
      self?.installNativeTheme(
        CustomTheme(
          id: existing?.id ?? "native-" + UUID().uuidString.lowercased(),
          name: title, light: updated(light, wells: lightWells),
          dark: updated(dark, wells: darkWells)))
      return nil
    }
  }

  private func installNativeTheme(_ theme: CustomTheme) {
    change { preferences in
      var library = preferences.customThemes ?? []
      if let old = library.firstIndex(where: { $0.id == theme.id }) {
        library[old] = theme
      } else {
        library.append(theme)
      }
      preferences.customThemes = library
      if theme.light != nil { preferences.chooseTheme(theme.look, for: .light) }
      if theme.dark != nil { preferences.chooseTheme(theme.look, for: .dark) }
    }
  }

  private func importNativeTheme() {
    guard let window else { return }
    let panel = NSOpenPanel()
    panel.allowedContentTypes = [.json]
    panel.beginSheetModal(for: window) { [weak self] result in
      guard result == .OK, let url = panel.url else { return }
      do {
        let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
        guard (1...1_048_576).contains(size) else { throw CocoaError(.fileReadCorruptFile) }
        let theme = try CustomTheme.importFoxFile(Data(contentsOf: url))
        self?.installNativeTheme(theme)
      } catch { self?.showThemeMessage("Choose a valid Fox theme JSON file.") }
    }
  }
}
