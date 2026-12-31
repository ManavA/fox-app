import AppKit
import FoxKit
import FoxTerm
import UniformTypeIdentifiers

struct CustomTheme: Codable, Equatable, Identifiable {
  let id, name: String
  var light, dark: ThemeColors?
  var css: String? = nil
  var collectionName: String? = nil

  var look: Look {
    Look(
      id: id, label: name, group: "Custom themes", defaultMode: light == nil ? .dark : .light,
      light: light, dark: dark)
  }

  static var roles: [String: WritableKeyPath<ThemeColors, Int>] { [
    "canvas": \.canvas, "sidebar": \.sidebar, "surface": \.panel, "surfaceRaised": \.raised,
    "border": \.line, "text": \.text, "textMuted": \.muted, "sidebarForeground": \.sidebarText,
    "sidebarMutedForeground": \.sidebarMuted, "accent": \.accent, "accentForeground": \.onAccent,
    "messageSurface": \.message, "errorForeground": \.red, "warningForeground": \.amber,
    "codeBackground": \.codeBackground, "sidebarRowHover": \.hover,
    "sidebarRowActive": \.active, "sidebarRowSelected": \.selected,
    "terminalBackground": \.terminalBackground, "terminalForeground": \.terminalText,
    "terminalCursor": \.terminalCursor, "terminalSelection": \.terminalSelection,
  ] }
  static var states: [String: WritableKeyPath<ThemeColors, Int>] { [
    "success": \.success, "successForeground": \.successForeground,
    "info": \.info, "infoForeground": \.infoForeground,
    "added": \.added, "addedForeground": \.addedForeground,
    "removed": \.removed, "removedForeground": \.removedForeground,
  ] }

  static func importTheme(_ data: Data, filename: String) throws -> Self {
    if let fox = try? importFoxFile(data) { return fox }
    if let iTerm = GhosttyLook(iTerm: data) { return terminalTheme(iTerm, name: filename) }
    if let source = String(data: data, encoding: .utf8), let ghostty = GhosttyLook(config: source) {
      return terminalTheme(ghostty, name: filename)
    }
    struct VSCode: Decodable {
      let name, type: String?
      let colors: [String: String]
    }
    let file = try JSONDecoder().decode(VSCode.self, from: data)
    func rgb(_ value: String?) -> Int? {
      guard let value, value.first == "#", value.count == 7 else { return nil }
      return Int(value.dropFirst(), radix: 16)
    }
    guard let background = rgb(file.colors["editor.background"]),
      let foreground = rgb(file.colors["editor.foreground"])
    else { throw CocoaError(.fileReadCorruptFile) }
    let dark = file.type.map { $0 != "light" } ?? (NSColor(rgb: background).relativeDark)
    var appearance = (dark ? Look.fox.dark : Look.fox.light)!
    appearance.canvas = background
    appearance.codeBackground = background
    appearance.text = foreground
    appearance.code["foreground"] = foreground
    appearance.sidebar = rgb(file.colors["sideBar.background"]) ?? background
    appearance.panel = rgb(file.colors["editorWidget.background"]) ?? appearance.panel
    appearance.accent = rgb(file.colors["focusBorder"]) ?? appearance.accent
    return Self(id: "native-" + UUID().uuidString.lowercased(), name: normalizedName(file.name ?? filename),
      light: dark ? nil : appearance, dark: dark ? appearance : nil)
  }

  static func terminalTheme(_ terminal: GhosttyLook, name: String) -> Self {
    let background = Int(terminal.background ?? 0x14171d)
    let dark = NSColor(rgb: background).relativeDark
    var colors = (dark ? Look.fox.dark : Look.fox.light)!
    let text = Int(terminal.foreground ?? UInt32(colors.text))
    colors.canvas = background
    colors.sidebar = background
    colors.text = text
    colors.sidebarText = text
    colors.terminalBackground = background
    colors.terminalText = text
    colors.terminalCursor = Int(terminal.cursor ?? UInt32(colors.terminalCursor))
    colors.terminalSelection = Int(terminal.selection ?? UInt32(colors.terminalSelection))
    for (slot, rgb) in terminal.palette where colors.ansi.indices.contains(slot) { colors.ansi[slot] = Int(rgb) }
    return Self(id: "native-" + UUID().uuidString.lowercased(), name: normalizedName(name),
      light: dark ? nil : colors, dark: dark ? colors : nil)
  }

  private static func normalizedName(_ name: String) -> String {
    let name = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(100))
    return name.isEmpty ? "Imported theme" : name
  }

  private static func fileRGB(_ raw: String) throws -> Int {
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

  static func importFoxFile(_ data: Data) throws -> Self {
    struct File: Decodable {
      let version: Int
      let name, appearance: String
      let colors: [String: String]
      let variants, states: [String: [String: String]]?
      struct Token: Decodable { let color: String? }
      let syntax: [String: [String: Token]]?
      let terminalPalette: [String: [String]]?
      let css: String?
    }
    let file = try JSONDecoder().decode(File.self, from: data)
    let label = file.name.trimmingCharacters(in: .whitespacesAndNewlines)
    guard file.version == 1, (1...100).contains(label.count),
      ["light", "dark"].contains(file.appearance), (file.css?.utf16.count ?? 0) <= 100_000
    else { throw CocoaError(.fileReadCorruptFile) }
    func palette(for mode: String, base: ThemeColors) throws -> ThemeColors? {
      guard let raw = mode == file.appearance ? file.colors : file.variants?[mode] else {
        return nil
      }
      var colors = base
      for (role, key) in roles {
        if let value = raw[role] { colors[keyPath: key] = try fileRGB(value) }
      }
      for (role, key) in states {
        if let value = file.states?[mode]?[role] { colors[keyPath: key] = try fileRGB(value) }
      }
      if let code = file.syntax?[mode] {
        for name in colors.code.keys {
          if let value = code[name]?.color { colors.code[name] = try fileRGB(value) }
        }
      }
      if let ansi = file.terminalPalette?[mode], ansi.count == 16 {
        colors.ansi = try ansi.map(fileRGB)
      }
      return colors
    }
    return CustomTheme(
      id: "native-" + UUID().uuidString.lowercased(), name: label,
      light: try palette(for: "light", base: Look.fox.light!),
      dark: try palette(for: "dark", base: Look.fox.dark!), css: file.css)
  }
}

extension CustomTheme {
  init?(published theme: PublishedAppearanceTheme) {
    guard ["light", "dark"].contains(theme.appearance),
      theme.id.range(of: "^[a-z0-9][a-z0-9-]{0,47}$", options: .regularExpression) != nil,
      !["system", "light", "dark"].contains(theme.id), Look(rawValue: theme.id) == nil
    else { return nil }
    let seeds = theme.canvas.flatMap(Self.rgb).flatMap { canvas in
      theme.accent.flatMap(Self.rgb).map { (canvas, $0) }
    }
    func palette(_ mode: String, base: ThemeColors) -> ThemeColors? {
      var colors = base
      var found = false
      if mode == theme.appearance, let (canvas, accent) = seeds {
        colors.canvas = canvas
        colors.accent = accent
        let background = NSColor(rgb: canvas)
        let tint = NSColor(rgb: accent)
        let ink = NSColor(rgb: base.text).readable(on: [background])
        colors.text = Int(ink.terminalRGB)
        colors.sidebarText = colors.text
        colors.muted = Int(ink.mixed(toward: background, amount: 0.27).terminalRGB)
        colors.sidebarMuted = colors.muted
        colors.sidebar = Int(background.mixed(toward: tint, amount: 0.07).terminalRGB)
        colors.panel = Int(background.mixed(toward: tint, amount: 0.04).terminalRGB)
        colors.raised = Int(background.mixed(toward: tint, amount: 0.10).terminalRGB)
        colors.line = Int(background.mixed(toward: ink, amount: 0.16).terminalRGB)
        colors.message = Int(background.mixed(toward: tint, amount: 0.15).terminalRGB)
        colors.codeBackground = colors.panel
        colors.terminalBackground = canvas
        colors.terminalText = colors.text
        found = true
      }
      let roles = Self.roles.merging(Self.states) { role, _ in role }
      let overrides = (mode == theme.appearance ? theme.colors : theme.variants?[mode]) ?? [:]
      for (name, value) in overrides {
        guard let key = roles[name], let color = Self.rgb(value) ?? (try? Self.fileRGB(value)) else { continue }
        colors[keyPath: key] = color
        found = true
      }
      return found || mode == theme.appearance ? colors : nil
    }
    let light = palette("light", base: Look.fox.light!)
    let dark = palette("dark", base: Look.fox.dark!)
    let roles = Set(Self.roles.keys).union(Self.states.keys)
    let hasOverrides = [theme.colors, theme.variants?[theme.appearance == "light" ? "dark" : "light"]].contains { colors in
      colors?.contains { roles.contains($0.key) && (Self.rgb($0.value) != nil || (try? Self.fileRGB($0.value)) != nil) } == true
    }
    guard seeds != nil || hasOverrides else { return nil }
    self.init(id: theme.id, name: theme.name, light: light, dark: dark, css: theme.css)
  }

  private static func rgb(_ value: String) -> Int? {
    guard value.first == "#", let color = Int(value.dropFirst(), radix: 16) else { return nil }
    switch value.count {
    case 4: return (color >> 8) * 0x110000 + ((color >> 4) & 0xf) * 0x1100 + (color & 0xf) * 0x11
    case 7: return color
    default: return nil
    }
  }
}

extension Preferences {
  mutating func saveAppearanceTheme(_ theme: CustomTheme, activate: Bool) {
    var library = customThemes ?? []
    if let index = library.firstIndex(where: { $0.id == theme.id }) {
      library[index] = theme
    } else {
      library.append(theme)
    }
    customThemes = library
    if activate { chooseTheme(theme.look, for: .system) }
  }

  mutating func replaceAppearanceThemeCollection(prefix: String, themes: [CustomTheme]) {
    let library = (customThemes ?? []).filter { !$0.id.hasPrefix(prefix) }
    customThemes = library + themes
    let ids = Set(themes.map(\.id))
    if let lightTheme, lightTheme.hasPrefix(prefix), !ids.contains(lightTheme) { self.lightTheme = nil }
    if let darkTheme, darkTheme.hasPrefix(prefix), !ids.contains(darkTheme) { self.darkTheme = nil }
  }

  func theme(for mode: Mode) -> Look {
    let selected = mode == .light ? lightTheme : darkTheme
    let fallback =
      lightTheme != nil || darkTheme != nil
      ? ((mode == .light ? look.light : look.dark) != nil ? look : .fox)
      : look
    guard let selected else { return fallback }
    return Look(rawValue: selected)
      ?? customThemes?.first { $0.id == selected }?.look
      ?? environmentAppearanceThemes?.first { $0.id == selected }?.look
      ?? fallback
  }

  mutating func chooseTheme(_ look: Look, for mode: Mode) {
    switch mode {
    case .system:
      if look.group == "Custom themes" {
        if look.light != nil { lightTheme = look.id }
        if look.dark != nil { darkTheme = look.id }
      } else {
        self.look = look
        lightTheme = nil
        darkTheme = nil
        switch look.id {
        case "fox-amber", "fox-green-phosphor", "fox-hacker", "fox-paper": appLook = .terminal
        case Look.fox.id, Look.oled.id: appLook = .standard
        default: break
        }
      }
    case .light:
      if look.light != nil { lightTheme = look.id }
    case .dark:
      if look.dark != nil { darkTheme = look.id }
    }
  }
}

extension Settings {
  func showAppearancePreview(_ preferences: Preferences) {
    appearancePreviewActive = true
    workspace.apply(workspace.p, refreshSettings: false, appearancePreview: preferences)
  }

  func updateAppearanceContrast(from old: Style, to next: Style) {
    func recolor(_ value: NSColor?) -> NSColor? {
      guard let value, let rgb = value.usingColorSpace(.sRGB) else { return nil }
      let opaque = rgb.withAlphaComponent(1).terminalRGB
      if opaque == old.line.terminalRGB { return next.line.withAlphaComponent(rgb.alphaComponent) }
      if opaque == old.muted.terminalRGB { return next.muted.withAlphaComponent(rgb.alphaComponent) }
      return nil
    }
    func recoloredTitle(_ original: NSAttributedString) -> NSAttributedString? {
      let updated = NSMutableAttributedString(attributedString: original)
      var changed = false
      original.enumerateAttribute(.foregroundColor, in: NSRange(location: 0, length: original.length)) { color, range, _ in
        guard let color = recolor(color as? NSColor) else { return }
        updated.addAttribute(.foregroundColor, value: color, range: range)
        changed = true
      }
      return changed ? updated : nil
    }
    func refresh(_ view: NSView) {
      if let field = view as? NSTextField {
        let title = recoloredTitle(field.attributedStringValue)
        if let color = recolor(field.textColor) { field.textColor = color }
        if let title { field.attributedStringValue = title }
      } else if let button = view as? NSButton {
        if let color = recolor(button.contentTintColor) { button.contentTintColor = color }
        if let title = recoloredTitle(button.attributedTitle) { button.attributedTitle = title }
      } else if let icon = view as? NSImageView, let color = recolor(icon.contentTintColor) {
        icon.contentTintColor = color
      }
      if let layer = view.layer {
        if let color = layer.borderColor.flatMap(NSColor.init(cgColor:)), let updated = recolor(color) {
          layer.borderColor = updated.cgColor
        }
        if let color = layer.backgroundColor.flatMap(NSColor.init(cgColor:)), let updated = recolor(color) {
          layer.backgroundColor = updated.cgColor
        }
      }
      for child in view.subviews { refresh(child) }
    }
    refresh(self)
  }

  @discardableResult
  func endAppearancePreview() -> Bool {
    guard appearancePreviewActive else { return false }
    appearancePreviewActive = false
    workspace.apply(workspace.p, refreshSettings: false)
    return true
  }

  func showAppearanceCards(_ rows: SettingsRows) {
    let preferences = workspace.p
    let style = workspace.s
    rows.section("")
    rows.block(AppearanceFront(style,
      looks: SettingsLookCards(style: style, selection: preferences.appLook ?? (style.terminal ? .terminal : .standard)) {
        [weak self] look in self?.change { $0.appLook = look }
      },
      modes: AppearanceModeCards(preferences) { [weak self] mode in self?.change { $0.mode = mode } }),
      target: "Light or dark", also: ["Color scheme", "Look", "Style"])

    let open = appearanceGalleryOpen
    let all = SoftButton(NativeStrings.text(open ? "Fewer themes" : "All themes"), .plain, style: style, height: 24) { [weak self] in
      guard let self else { return }
      appearanceGalleryOpen.toggle()
      themeGallerySlot = .system
      themeQuery = ""
      redrawAppearance()
    }
    all.setAccessibilityValue(open ? "Expanded" : "Collapsed")
    rows.section("Theme", headerAction: all)
    guard open else {
      var shown = preferences
      shown.look = preferences.theme(for: style.dark ? .dark : .light)
      let strip = FirstRunThemeStrip(shown, style: style, offset: appearanceStrip?.offset) { [weak self] look in
        self?.useGalleryTheme(look)
      }
      appearanceStrip = strip
      rows.block(strip, height: FirstRunLookArt.theme.height + FirstRunChoice.ring * 2 + 20, target: "Theme", also: ["Themes"])
      showAppearanceLibrary(in: rows, preferences: preferences)
      return
    }
    let titles = ["Both", "Light", "Dark"]
    let slots = Mode.allCases
    let current = slots.firstIndex(of: themeGallerySlot) ?? 0
    let slot = SettingsThemeSlot(style: style, labels: titles.map(NativeStrings.text), selected: current) { [weak self] index in
      guard let self, slots.indices.contains(index) else { return }
      themeGallerySlot = slots[index]
      redrawAppearance()
    }
    let create = rows.action("Create theme", for: "Appearance") { [weak self] in
      self?.editNativeTheme()
    }
    let add = rows.action("Add theme", for: "Appearance") { [weak self] in self?.importNativeTheme()
    }
    themeSearch.placeholderString = NativeStrings.text("Search themes")
    themeSearch.setAccessibilityLabel(NativeStrings.text("Search themes"))
    themeSearch.stringValue = themeQuery
    themeSearch.delegate = self
    themeSearch.controlSize = .regular
    themeSearch.font = style.settingsRowFont
    (themeSearch.cell as? NSSearchFieldCell)?.searchButtonCell = nil
    themeSearch.isBordered = false
    themeSearch.paint(style.settingsControlFill, style.corner(13), style.settingsContrastEdge)
    themeSearch.focusRingType = .none
    rows.block(AppearanceThemeToolbar(style: style, search: themeSearch, segment: slot,
      actions: [create, add]), target: "Search themes")
    var gallery = preferences
    if themeGallerySlot != .system {
      gallery.look = preferences.theme(for: themeGallerySlot)
      gallery.mode = themeGallerySlot
    }
    gallery.lightTheme = nil
    gallery.darkTheme = nil
    let ghostty = appearanceGhosttyLook
    let owners: [Mode: String] = themeGallerySlot == .system
      ? [.light: preferences.theme(for: .light).id, .dark: preferences.theme(for: .dark).id]
      : [themeGallerySlot: preferences.theme(for: themeGallerySlot).id]
    let cards = AppearanceThemeCards(gallery, columns: 5, terminalNote: ghostty == nil, owners: owners,
      previewTheme: { [weak self] look in self?.previewGalleryTheme(look) }) {
      [weak self] look in self?.useGalleryTheme(look)
    }
    if let ghostty {
      rows.item("Your terminal", "Ghostty", controls: [
        rows.action("Use my terminal’s look", for: "Your terminal") { [weak self] in
          self?.installNativeTheme(.terminalTheme(ghostty, name: "Your terminal"))
        },
      ])
    }
    rows.block(cards, target: "Theme", also: ["Themes"])
    showAppearanceLibrary(in: rows, preferences: preferences)
    filterAppearanceThemes(in: rows, gallery: cards)
  }

  private func showAppearanceLibrary(in rows: SettingsRows, preferences: Preferences) {
    let library = AppearanceLibraryGroup.groups(in: preferences)
    guard !library.isEmpty else { return }
    rows.section("Your themes")
    let style = workspace.s
    let activeLight = preferences.theme(for: .light).id
    let activeDark = preferences.theme(for: .dark).id
    for group in library {
      let light = group.variants.first { $0.id == activeLight }
      let dark = group.variants.first { $0.id == activeDark }
      let activity: String
      switch (light != nil, dark != nil) {
      case (true, true): activity = "Active for light and dark"
      case (true, false): activity = "Active for light"
      case (false, true): activity = "Active for dark"
      default: activity = ""
      }
      let use = rows.action("Use", for: group.name) { [weak self] in
        guard let self else { return }
        if group.variants.count == 1, let theme = group.variants.first { useGalleryTheme(theme.look) }
        else { change { group.apply(to: &$0, slot: self.themeGallerySlot) } }
      }
      let more = rows.action("More", for: group.name) {}
      more.run = { [weak self, weak more] in
        guard let self, let more else { return }
        let menu = NSMenu()
        menu.appearance = style.appearance
        for variant in group.variants {
          let actions = group.variants.count == 1 ? menu : NSMenu()
          if actions !== menu {
            let item = NSMenuItem(title: variant.name, action: nil, keyEquivalent: "")
            menu.addItem(item)
            menu.setSubmenu(actions, for: item)
          }
          for (mode, label) in [(Mode.light, "Use for light"), (.dark, "Use for dark")] {
            actions.chatAction(label, enabled: mode == .light ? variant.light != nil : variant.dark != nil) {
              [weak self] in self?.change { $0.chooseTheme(variant.look, for: mode) }
            }
          }
          actions.addItem(.separator())
          if !group.published {
            actions.chatAction("Edit") { [weak self] in self?.editNativeTheme(variant) }
            actions.chatAction("Download") { [weak self] in self?.downloadNativeTheme(variant) }
          }
          actions.chatAction("Duplicate") { [weak self] in
            self?.editNativeTheme(CustomTheme(id: "native-" + UUID().uuidString.lowercased(),
              name: variant.name + " copy", light: variant.light, dark: variant.dark, css: variant.css), creating: true)
          }
        }
        if !group.published {
          menu.addItem(.separator())
          menu.chatAction("Remove") { [weak self] in self?.removeNativeThemes(group) }
        }
        menu.popUp(positioning: nil, at: .zero, in: more)
      }
      let swatch = group.swatch(style: style, activeLight: light, activeDark: dark)
      rows.item(group.name, activity, image: swatch, controls: [use, more], multilineTitle: true,
        searchText: group.searchText)
    }
  }

  func filterAppearanceThemes(in rows: SettingsRows, gallery: AppearanceThemeCards) {
    let terms = themeQuery.split(whereSeparator: \.isWhitespace)
    let customMatches = AppearanceLibraryGroup.groups(in: workspace.p).contains { group in
      terms.allSatisfy { group.searchText.localizedStandardContains(String($0)) }
    }
    endAppearancePreview()
    gallery.filter(themeQuery, hasCustomMatch: customMatches)
    rows.filterSection("Your themes", with: terms)
    rows.needsLayout = true
  }

  private func previewGalleryTheme(_ look: Look?) {
    guard let look else { endAppearancePreview(); return }
    var preferences = workspace.p
    let slot = themeGallerySlot
    if slot == .system {
      preferences.chooseTheme(look, for: .system)
    } else {
      guard (slot == .light ? look.light : look.dark) != nil else { endAppearancePreview(); return }
      preferences.chooseTheme(look, for: slot)
      preferences.mode = slot
    }
    if look.group == "Custom themes", !look.hasModes, slot == .system {
      preferences.mode = look.defaultMode
    }
    let active = Style(workspace.p)
    preferences.appLook = workspace.p.appLook ?? (active.terminal ? .terminal : .standard)
    showAppearancePreview(preferences)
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

  func themeGallery() -> AppearanceThemeCards? {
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

  private func removeNativeThemes(_ group: AppearanceLibraryGroup) {
    guard let window else { return }
    let multiple = group.variants.count > 1
    let alert = NSAlert()
    alert.messageText = multiple ? "Remove themes from “\(group.name)”?" : "Remove “\(group.name)”?"
    alert.informativeText = multiple
      ? "Select the variants you want to remove. You can restore them by importing the extension again."
      : "You can bring it back anytime by importing its JSON file."
    let remove = alert.addButton(withTitle: "Remove")
    alert.addButton(withTitle: "Cancel")
    let choices = group.variants.map { variant in
      SettingsSwitch(variant.name, on: !multiple) { _ in }
    }
    if multiple {
      remove.isEnabled = false
      let height = CGFloat(choices.count) * 31
      let content = Surface(frame: NSRect(x: 0, y: 0, width: 350, height: height))
      let scroll = OverlayScroll(frame: NSRect(x: 0, y: 0, width: 360, height: min(height, 275)))
      scroll.drawsBackground = false
      scroll.hasVerticalScroller = height > 275
      scroll.documentView = content
      let style = workspace.s
      for (index, toggle) in choices.enumerated() {
        let y = CGFloat(index) * 31
        toggle.useTheme(style)
        toggle.change = { [weak content, weak remove] in
          remove?.isEnabled = content?.subviews.contains { ($0 as? SettingsSwitch)?.state == .on } == true
        }
        content.put(style.label(group.variants[index].name, -1, style.text), 4, y + 3, 298, 24)
        content.put(toggle, 306, y + 2, 34, 24)
      }
      alert.accessoryView = scroll
    }
    alert.beginSheetModal(for: window) { [weak self] response in
      guard response == .alertFirstButtonReturn else { return }
      let ids = Set(zip(group.variants, choices).compactMap { $1.state == .on ? $0.id : nil })
      self?.change {
        $0.customThemes?.removeAll { ids.contains($0.id) }
        if let light = $0.lightTheme, ids.contains(light) { $0.lightTheme = nil }
        if let dark = $0.darkTheme, ids.contains(dark) { $0.darkTheme = nil }
      }
    }
  }

  func editNativeTheme(_ existing: CustomTheme? = nil, creating: Bool = false) {
    guard let window else { return }
    let isNew = creating || existing == nil
    let form = SettingsForm(workspace.s, title: isNew ? "Create theme" : "Edit theme", verb: isNew ? "Create theme" : "Save changes")
    let name = form.field("Theme name", value: existing?.name ?? "")
    let light = existing?.light ?? workspace.p.theme(for: .light).light ?? Look.fox.light!
    let dark = existing?.dark ?? workspace.p.theme(for: .dark).dark ?? Look.fox.dark!
    let lightWells = ThemeColorEditor("Light", colors: light)
    let darkWells = ThemeColorEditor("Dark", colors: dark)
    let editor = AppearanceThemeEditorTabs()
    for (label, view) in [("Light", lightWells), ("Dark", darkWells)] {
      let item = NSTabViewItem(identifier: label)
      item.label = label
      item.view = view
      editor.addTabViewItem(item)
    }
    editor.selectTabViewItem(at: existing?.light == nil && (existing?.dark != nil || workspace.s.dark) ? 1 : 0)
    form.add("Appearance", editor, height: 342)
    let samples = Surface()
    let background = NSTextField(labelWithString: "Background")
    let accent = NSTextField(labelWithString: "Accent")
    background.alignment = .center
    accent.alignment = .center
    let updateSample = { [weak editor, weak lightWells, weak darkWells, weak background, weak accent] in
      guard let background, let accent else { return }
      let selected = editor?.selectedTabViewItem?.identifier as? String == "Dark" ? darkWells : lightWells
      guard let colors = selected?.updatedColors() else { return }
      let surface = NSColor(rgb: colors.canvas)
      let color = NSColor(rgb: colors.accent)
      background.textColor = NSColor(rgb: colors.text).readable(on: [surface])
      background.paint(surface, 8, NSColor(rgb: colors.line))
      accent.textColor = NSColor(rgb: colors.onAccent).readable(on: [color])
      accent.paint(color, 8)
    }
    samples.put(background, 0, 0, 189, 31)
    samples.put(accent, 200, 0, 189, 31)
    let id = existing?.id ?? "native-" + UUID().uuidString.lowercased()
    let preview = { [weak self, weak editor, weak lightWells, weak darkWells] in
      updateSample()
      guard let self, let editor, let lightWells, let darkWells else { return }
      var candidate = workspace.p
      let theme = CustomTheme(id: id, name: existing?.name ?? "Theme",
        light: lightWells.updatedColors(), dark: darkWells.updatedColors())
      candidate.customThemes = (candidate.customThemes ?? []).filter { $0.id != id } + [theme]
      candidate.mode = editor.selectedTabViewItem?.identifier as? String == "Dark" ? .dark : .light
      candidate.chooseTheme(theme.look, for: candidate.mode)
      showAppearancePreview(candidate)
    }
    lightWells.changed = preview
    darkWells.changed = preview
    editor.changed = preview
    form.add("Colors", samples, height: 32)
    let css = AppearanceThemeCSS(style: workspace.s, source: existing?.css ?? "")
    form.block(css, height: 28)
    updateSample()
    form.present(on: window, onClose: { [weak self] in self?.endAppearancePreview() }) { [weak self] in
      let title = name.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      guard (1...100).contains(title.count) else { return "Enter a name of up to 100 characters." }
      let customCSS = css.source.trimmingCharacters(in: .whitespacesAndNewlines)
      guard customCSS.utf16.count <= 100_000 else { return "Theme CSS must be text of 100,000 characters or fewer." }
      let both = existing?.light != nil && existing?.dark != nil
      let lightSelected = editor.selectedTabViewItem?.identifier as? String != "Dark"
      self?.installNativeTheme(CustomTheme(id: id, name: title,
        light: lightSelected || both ? lightWells.updatedColors() : existing?.light,
        dark: !lightSelected || both ? darkWells.updatedColors() : existing?.dark,
        css: customCSS.isEmpty ? nil : customCSS, collectionName: existing?.collectionName), activate: existing == nil || creating)
      return nil
    }
  }

  private func installNativeTheme(_ theme: CustomTheme, activate: Bool = true) {
    change { preferences in
      preferences.saveAppearanceTheme(theme, activate: activate)
    }
  }

  private func downloadNativeTheme(_ theme: CustomTheme) {
    guard let window else { return }
    let panel = NSSavePanel()
    panel.allowedContentTypes = [.json]
    panel.nameFieldStringValue = theme.name + ".json"
    panel.beginSheetModal(for: window) { [weak self] result in
      guard result == .OK, let url = panel.url else { return }
      do { try theme.exportedFile().write(to: url, options: .atomic) }
      catch { self?.showThemeMessage("Couldn’t save theme.") }
    }
  }

  private func importNativeTheme() {
    guard let window else { return }
    let form = SettingsForm(workspace.s, title: "Add theme", verb: "Add theme")
    let catalog = AppearanceThemeSearch(style: workspace.s)
    catalog.isInstalled = { [weak self] entry in
      self?.workspace.p.customThemes?.contains { $0.id.hasPrefix(entry.prefix) } == true
    }
    catalog.didInstall = { [weak self, weak form] entry, themes in
      self?.change { $0.replaceAppearanceThemeCollection(prefix: entry.prefix, themes: themes) }
      form?.dismiss()
    }
    form.block(catalog, height: 259)
    form.block(workspace.s.label("or import a file", -3, workspace.s.muted), height: 18)
    let review = AppearanceThemeImportReview()
    let dropZone = AppearanceThemeDropZone(style: workspace.s)
    let json = NSTextView.scrollableTextView()
    let editor = json.documentView as! NSTextView
    editor.isRichText = false
    editor.font = .monospacedSystemFont(ofSize: 12, weight: .regular)
    editor.setAccessibilityLabel("Theme JSON")
    let style = workspace.s
    let fileLabel = style.label("Drop a T3 Code, VS Code, Ghostty or iTerm2 file", -3, style.muted)
    fileLabel.lineBreakMode = .byTruncatingMiddle
    let status = NSTextField(wrappingLabelWithString: "")
    status.font = style.font(-3)
    status.textColor = style.red
    status.isSelectable = true
    let read: ([URL]) -> Void = { [weak self, weak form, weak dropZone] urls in
      guard let self else { return }
      fileLabel.stringValue = urls.map(\.lastPathComponent).joined(separator: ", ")
      do {
        try review.stage(urls)
        editor.string = review.source
        if urls.count > 1 {
          let themes = try review.themes(for: review.source)
          self.applyImports(themes, batch: true, parent: dropZone?.window) {
            if review.failures.isEmpty { form?.dismiss() }
          }
          review.clear()
          editor.string = ""
        }
      } catch {
        editor.string = ""
      }
      status.stringValue = review.failures.isEmpty && editor.string.isEmpty
        ? "Choose up to 24 theme files."
        : review.failures.joined(separator: "; ")
      status.toolTip = status.stringValue
    }
    dropZone.receive = read
    let choose = style.button("Choose files", "folder") { [weak dropZone] in
      guard let sheet = dropZone?.window else { return }
      let panel = NSOpenPanel()
      panel.allowsMultipleSelection = true
      panel.canChooseDirectories = false
      panel.beginSheetModal(for: sheet) { result in
        if result == .OK { read(panel.urls) }
      }
    }
    choose.paint(style.panel, style.corner(8), style.line)
    dropZone.put(fileLabel, 10, 4, 370, 20)
    dropZone.put(choose, 10, 28, 122, 28)
    form.add("Theme file", dropZone, height: 63)
    form.add("Theme JSON", json, height: 180)
    form.block(status, height: 42)
    form.present(on: window, onClose: { catalog.cancel() }) { [weak self] in
      guard let themes = try? review.themes(for: editor.string), !themes.isEmpty else {
        return "That theme file is invalid."
      }
      self?.applyImports(themes)
      return nil
    }
  }

  private func applyImports(_ themes: [CustomTheme], batch: Bool = false, parent: NSWindow? = nil,
    done: @escaping () -> Void = {}
  ) {
    guard !themes.isEmpty else { done(); return }
    if !batch, themes.count == 1 {
      confirmNativeThemeImport(themes[0], activate: true, parent: parent, done: done)
      return
    }
    var names = Set((workspace.p.customThemes ?? []).map { $0.name.lowercased() })
    var additions: [CustomTheme] = []
    var conflicts: [CustomTheme] = []
    for theme in themes {
      if names.insert(theme.name.lowercased()).inserted { additions.append(theme) }
      else { conflicts.append(theme) }
    }
    if !additions.isEmpty {
      change { preferences in
        for theme in additions { preferences.saveAppearanceTheme(theme, activate: false) }
      }
    }
    importThemeBatch(conflicts[...], parent: parent, done: done)
  }

  private func importThemeBatch(_ themes: ArraySlice<CustomTheme>, parent: NSWindow?,
    done: @escaping () -> Void
  ) {
    guard let first = themes.first else { done(); return }
    confirmNativeThemeImport(first, activate: false, parent: parent) { [weak self] in
      self?.importThemeBatch(themes.dropFirst(), parent: parent, done: done)
    }
  }

  private func confirmNativeThemeImport(_ theme: CustomTheme, activate: Bool, parent: NSWindow?,
    done: @escaping () -> Void
  ) {
    guard let old = workspace.p.customThemes?.first(where: { $0.name.caseInsensitiveCompare(theme.name) == .orderedSame }),
      let window = parent ?? window else { installNativeTheme(theme, activate: activate); done(); return }
    let alert = NSAlert()
    alert.messageText = "Already installed"
    alert.informativeText = theme.name
    alert.addButton(withTitle: "Update existing")
    alert.addButton(withTitle: "Keep both")
    alert.addButton(withTitle: "Cancel")
    alert.beginSheetModal(for: window) { [weak self] result in
      defer { done() }
      if result == .alertFirstButtonReturn {
        self?.installNativeTheme(CustomTheme(id: old.id, name: theme.name,
          light: theme.light ?? old.light, dark: theme.dark ?? old.dark, css: theme.css ?? old.css, collectionName: old.collectionName), activate: activate)
      } else if result == .alertSecondButtonReturn {
        self?.installNativeTheme(CustomTheme(id: theme.id, name: theme.name + " copy", light: theme.light, dark: theme.dark, css: theme.css), activate: activate)
      }
    }
  }

}

@MainActor
final class AppearanceThemeImportReview {
  private(set) var source = ""
  private(set) var failures: [String] = []
  private var imports: [CustomTheme] = []
  private var name = "Imported theme"
  private static let maxBytes = 1_048_576

  func clear() {
    imports = []
    source = ""
    name = "Imported theme"
  }

  func stage(_ urls: [URL]) throws {
    clear()
    failures = []
    guard (1...24).contains(urls.count) else { throw CocoaError(.fileReadCorruptFile) }
    let parsed: [(CustomTheme, Data, String)] = urls.compactMap { url in
      do {
        let metadata = try url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
        guard metadata.isRegularFile == true, let size = metadata.fileSize,
          (1...Self.maxBytes).contains(size) else { throw CocoaError(.fileReadCorruptFile) }
        let file = try FileHandle(forReadingFrom: url)
        defer { try? file.close() }
        let data = try file.read(upToCount: Self.maxBytes + 1) ?? Data()
        guard (1...Self.maxBytes).contains(data.count) else { throw CocoaError(.fileReadCorruptFile) }
        let filename = url.deletingPathExtension().lastPathComponent
        return (try CustomTheme.importTheme(data, filename: filename), data, filename)
      } catch {
        failures.append("\(url.lastPathComponent): Not a theme file.")
        return nil
      }
    }
    guard !parsed.isEmpty else { throw CocoaError(.fileReadCorruptFile) }
    if parsed.count == 1, let first = parsed.first {
      let data = first.1
      if (try? JSONSerialization.jsonObject(with: data)) != nil,
        let text = String(data: data, encoding: .utf8) {
        source = text
      } else {
        source = String(decoding: try first.0.exportedFile(), as: UTF8.self)
      }
      name = first.2
    } else {
      source = parsed.map { $0.0.name }.joined(separator: "\n")
    }
    imports = parsed.map(\.0)
  }

  func themes(for editedSource: String) throws -> [CustomTheme] {
    if !imports.isEmpty, editedSource == source { return imports }
    let data = Data(editedSource.utf8)
    guard (1...Self.maxBytes).contains(data.count) else { throw CocoaError(.fileReadCorruptFile) }
    return [try CustomTheme.importTheme(data, filename: name)]
  }
}

@MainActor
private final class AppearanceThemeDropZone: Surface {
  var receive: (([URL]) -> Void)?
  let style: Style
  init(style: Style) {
    self.style = style
    super.init(frame: .zero)
    paint(style.panel, style.corner(8), style.line)
    registerForDraggedTypes([.fileURL])
  }
  required init?(coder: NSCoder) { fatalError() }

  override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
    guard sender.draggingPasteboard.canReadObject(forClasses: [NSURL.self],
      options: [.urlReadingFileURLsOnly: true]) else { return [] }
    paint(style.hover, style.corner(8), style.accent)
    return .copy
  }

  override func draggingExited(_ sender: NSDraggingInfo?) {
    paint(style.panel, style.corner(8), style.line)
  }

  override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
    paint(style.panel, style.corner(8), style.line)
    guard let urls = sender.draggingPasteboard.readObjects(forClasses: [NSURL.self],
      options: [.urlReadingFileURLsOnly: true]) as? [URL], !urls.isEmpty else { return false }
    receive?(urls)
    return true
  }
}

private final class AppearanceThemeEditorTabs: NSTabView, NSTabViewDelegate {
  var changed: (() -> Void)?

  override init(frame: NSRect) {
    super.init(frame: frame)
    delegate = self
  }

  required init?(coder: NSCoder) { fatalError() }

  func tabView(_ tabView: NSTabView, didSelect tabViewItem: NSTabViewItem?) { changed?() }
}

private final class AppearanceThemeCSS: Surface {
  private let editor: NSTextView
  private let popover = NSPopover()
  var source: String { editor.string }

  init(style: Style, source: String) {
    let scroll = NSTextView.scrollableTextView()
    editor = scroll.documentView as! NSTextView
    editor.string = source
    editor.isRichText = false
    editor.font = .monospacedSystemFont(ofSize: 12, weight: .regular)
    editor.setAccessibilityLabel("Custom CSS")
    super.init(frame: .zero)
    let view = Surface(frame: CGRect(x: 0, y: 0, width: 384, height: 208))
    view.put(NSTextField(wrappingLabelWithString:
      "Saved with this theme and included when you export it. Web and desktop only. Rules that load remote files are ignored."),
      12, 10, 360, 50)
    view.put(scroll, 12, 62, 360, 134)
    let controller = NSViewController()
    controller.view = view
    popover.contentViewController = controller
    popover.contentSize = view.frame.size
    popover.behavior = .transient
    let toggle = style.button("Custom CSS", "chevron.right") { [weak self] in
      guard let self else { return }
      if popover.isShown { popover.close() }
      else { popover.show(relativeTo: bounds, of: self, preferredEdge: .maxY) }
    }
    toggle.imagePosition = .imageLeading
    put(toggle, 0, 0, 121, 28)
  }

  required init?(coder: NSCoder) { fatalError() }
}

private final class ThemeColorEditor: OverlayScroll {
  var changed: (() -> Void)?
  private let base: ThemeColors
  private var fields: [(NSColorWell, (inout ThemeColors, Int) -> Void)] = []

  init(_ appearance: String, colors: ThemeColors) {
    base = colors
    super.init(frame: .zero)
    hasVerticalScroller = true
    autohidesScrollers = true
    let document = Surface()
    var y: CGFloat = 8
    func heading(_ title: String) {
      let label = NSTextField(labelWithString: title)
      label.font = .systemFont(ofSize: 13, weight: .semibold)
      document.put(label, 10, y, 275, 22)
      y += 27
    }
    func add(_ name: String, value: Int, set: @escaping (inout ThemeColors, Int) -> Void) {
      let label = name.replacingOccurrences(
        of: "([a-z])([A-Z])", with: "$1 $2", options: .regularExpression).capitalized
      let well = NSColorWell()
      well.color = NSColor(rgb: value)
      well.target = self
      well.action = #selector(refreshSample)
      well.setAccessibilityLabel(appearance + " " + label)
      document.put(NSTextField(labelWithString: label), 10, y + 4, 274, 20)
      document.put(well, 292, y, 38, 24)
      fields.append((well, set))
      y += 28
    }
    for (title, roles) in [("Interface", CustomTheme.roles), ("States", CustomTheme.states)] {
      heading(title)
      for (name, key) in roles.sorted(by: { $0.key < $1.key }) {
        add(name, value: colors[keyPath: key]) { $0[keyPath: key] = $1 }
      }
    }
    heading("Code")
    for (name, value) in colors.code.sorted(by: { $0.key < $1.key }) {
      add(name, value: value) { $0.code[name] = $1 }
    }
    heading("Terminal palette")
    for (index, value) in colors.ansi.enumerated() {
      add("ANSI \(index)", value: value) { $0.ansi[index] = $1 }
    }
    document.setFrameSize(NSSize(width: 342, height: y + 8))
    documentView = document
  }

  required init?(coder: NSCoder) { fatalError() }

  @objc private func refreshSample() { changed?() }

  func updatedColors() -> ThemeColors {
    var colors = base
    for (well, set) in fields {
      guard let rgb = well.color.usingColorSpace(.sRGB) else { continue }
      let value = Int(round(rgb.redComponent * 255)) << 16
        | Int(round(rgb.greenComponent * 255)) << 8 | Int(round(rgb.blueComponent * 255))
      set(&colors, value)
    }
    return colors
  }
}

final class AppearanceThemeToolbar: Surface, Fitted {
  private let useFor: NSTextField
  private let search: NSSearchField
  private let segment: SettingsThemeSlot
  private let actions: [ActionButton]

  private var actionsWidth: CGFloat { actions.reduce(-8) { $0 + $1.intrinsicContentSize.width + 8 } }
  private var slotWidth: CGFloat { useFor.fittingSize.width + 6 + segment.idealWidth }

  private func rows(for width: CGFloat) -> Int {
    if width >= 180 + 24 + slotWidth + 16 + actionsWidth { return 1 }
    return width >= slotWidth + 16 + actionsWidth ? 2 : 3
  }

  func height(for width: CGFloat) -> CGFloat { CGFloat(rows(for: width)) * 36 - 10 }

  init(style: Style, search: NSSearchField, segment: SettingsThemeSlot, actions: [ActionButton]) {
    useFor = style.label(NativeStrings.text("Use for"), -3, style.muted)
    self.search = search
    self.segment = segment
    self.actions = actions
    super.init(frame: .zero)
    subviews = [useFor, search, segment] + actions
  }

  override func layout() {
    super.layout()
    let rows = rows(for: bounds.width)
    var trailing = rows == 3 ? min(bounds.width, actionsWidth) : bounds.width
    for button in actions.reversed() {
      let width = button.intrinsicContentSize.width
      trailing -= width
      put(button, trailing, CGFloat(rows - 1) * 36 + 1, width, 24)
      trailing -= 8
    }
    let slotY: CGFloat = rows == 1 ? 0 : 36
    let words = useFor.fittingSize
    let slotX = rows == 1 ? trailing - segment.idealWidth - 8 : words.width + 6
    put(segment, slotX, slotY, min(segment.idealWidth, bounds.width - slotX), 26)
    put(useFor, slotX - words.width - 6, slotY + 13 - words.height / 2, words.width, words.height)
    put(search, 0, 0, rows == 1 ? min(210, slotX - words.width - 24) : bounds.width, 26)
  }

  required init?(coder: NSCoder) { fatalError() }
}

extension NSColor {
  fileprivate var relativeDark: Bool { contrast(with: NSColor(rgb: 0xffffff)) > contrast(with: NSColor(rgb: 0)) }
}

extension CustomTheme {
  func exportedFile() throws -> Data {
    guard let main = light ?? dark else { throw CocoaError(.fileWriteUnknown) }
    func hex(_ color: Int) -> String { String(format: "#%06X", color) }
    func palette(_ colors: ThemeColors) -> [String: String] {
      Self.roles.mapValues { hex(colors[keyPath: $0]) }
    }
    let modes = [("light", light), ("dark", dark)].compactMap { mode, colors in colors.map { (mode, $0) } }
    var value: [String: Any] = [
      "version": 1, "name": name, "appearance": light == nil ? "dark" : "light",
      "colors": palette(main), "variants": Dictionary(uniqueKeysWithValues: modes.map { ($0, palette($1)) }),
      "states": Dictionary(uniqueKeysWithValues: modes.map { mode, colors in
        (mode, Self.states.mapValues { hex(colors[keyPath: $0]) })
      }),
      "syntax": Dictionary(uniqueKeysWithValues: modes.map { mode, colors in
        (mode, colors.code.mapValues { ["color": hex($0)] })
      }),
      "terminalPalette": Dictionary(uniqueKeysWithValues: modes.map { ($0, $1.ansi.map(hex)) }),
    ]
    value["css"] = css
    return try JSONSerialization.data(withJSONObject: value, options: [.prettyPrinted, .sortedKeys])
  }
}
