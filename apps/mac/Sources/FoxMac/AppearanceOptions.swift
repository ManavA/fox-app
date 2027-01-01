import AppKit
import FoxKit

extension Settings {
  func appearanceSettings(_ rows: SettingsRows) {
    let p = workspace.p
    rows.section("Interface")
    let accent = Choice("Accent color", ["From the theme"] + AccentColor.allCases.map(\.title),
      p.accentColor?.title ?? "From the theme") { [weak self] title in
      self?.change { $0.accentColor = AccentColor.allCases.first { $0.title == title } }
    }
    accent.settingsSwatches = [workspace.s.settingsControlAccent]
    rows.item("Accent color", "For buttons, switches and links.", controls: [accent],
      reset: appearanceReset("Accent color", p.accentColor != nil) { $0.accentColor = nil })
    appearanceSlider(rows, "Contrast", "Adjust the contrast of colors and borders across the interface.",
      \.appearanceContrast, default: 100, values: 50...200, step: 5, unit: "%")
    appearanceSlider(rows, "Glass opacity", "Higher values make the message field more solid.",
      \.glassOpacity, default: 80, values: 40...100, step: 5, unit: "%")
    appearanceToggle(rows, "Same side panel width in every chat", "When off, each chat keeps its own width.",
      \.sharedPanelWidth, default: false)
    let width = p.effectiveChatWidth
    rows.item("Chat width", "How wide messages can grow on large screens.", controls: [
      Choice("Chat width", ChatWidth.allCases.map(\.title), width.title) { [weak self] title in
        self?.change { $0.chatWidth = ChatWidth.allCases.first { $0.title == title } }
      },
    ], reset: appearanceReset("Chat width", p.chatWidth != nil || p.wide != nil) {
      $0.chatWidth = nil
      $0.wide = nil
    })
    let density = p.density ?? .comfortable
    rows.item("Side list spacing", "Compact shows more rows.", controls: [
      Choice("Side list spacing", Density.allCases.map(\.title), density.title) { [weak self] title in
        self?.change { $0.density = Density.allCases.first { $0.title == title } }
      },
    ], reset: appearanceReset("Side list spacing", density != .comfortable) { $0.density = nil })
    let hover = p.paneHeadersOnHover == true
    rows.item("Pane headers", controls: [
      Choice("Pane headers", ["Always", "On hover"], hover ? "On hover" : "Always") { [weak self] title in
        self?.change { $0.paneHeadersOnHover = title == "On hover" }
      },
    ], reset: appearanceReset("Pane headers", hover) { $0.paneHeadersOnHover = nil })
    appearanceChoice(rows, "Width of web previews", "Previews can be wider than the messages.",
      \.htmlPreviewWidth, default: "chat", options: [("chat", "Match chat (default)"), ("wide", "Wide"), ("full", "Full")])
    rows.item("Chat rows in the side list", "Choose what each chat shows in the side list.",
      controls: [rows.action("Customize", for: "Chat rows in the side list") { [weak self] in self?.editSidebarAppearance() }],
      reset: appearanceReset("Chat rows in the side list", p.sidebarRowLayout != nil) { $0.sidebarRowLayout = nil })
    appearanceChoice(rows, "Show thinking as", "As a word, such as High, or as bars.",
      \.effortDisplay, default: "label", options: [("label", "Word (default)"), ("bars", "Bars")])
    appearanceToggle(rows, "Show formulas", #"Draws LaTeX formulas in messages and previews."#,
      \.mathRenderingEnabled, default: true)
    appearanceChoice(rows, "Animations", "How panels, tabs, lists and menus move. Reduce Motion in System Settings turns them all off.",
      \.motion, default: "snappy", options: MotionStyle.allCases.map { ($0.rawValue, $0.title) })
    appearanceFold(rows, title: "Interface Advanced", open: appearanceInterfaceAdvanced) { [weak self] in
      self?.appearanceInterfaceAdvanced.toggle()
    }
    if appearanceInterfaceAdvanced {
      let stage = workspace.appearanceStage
      let isCustom = p.theme(for: workspace.s.dark ? .dark : .light).group == "Custom themes"
      let art = stage.isEmpty ? "None" : stage + " artwork"
      let options: [(String, String)] = [("artwork", art)]
        + (stage == "Nightly" ? [] : [("nightly-artwork", "Nightly artwork")])
        + (stage == "Dev" ? [] : [("dev-artwork", "Dev artwork")])
        + (stage.isEmpty ? [] : [("pill", "Version pill"), ("none", "None")])
      let description = isCustom ? "Only built-in themes show artwork."
        : stage.isEmpty ? "Shows a picture on test versions of Fox."
        : "Shows which computers run a test version of Fox."
      appearanceChoice(rows, "Mark each computer", description,
        \.environmentIdentificationMode, default: "artwork", options: options)
    }

    rows.section("Text")
    let separate = p.separateFonts == true
    let codeOnly = separate || workspace.owner?.offersTerminals == false
    appearanceFont(rows, "Interface font", "Everything outside code blocks and the terminal.",
      \.fontFamilySans, \.fontSizeInterface, legacyFamily: p.interfaceFont,
      installedDefault: "SF Pro", defaultSize: p.size == 15 ? 16 : p.size, range: 12...20,
      sample: separate ? nil : appearancePromptPreview())
    if separate {
      appearanceFont(rows, "Message font", "Only the box you write prompts in. Mono works well here.",
        \.fontFamilyComposer, \.fontSizePrompt, installedDefault: p.fontFamilySans ?? p.interfaceFont ?? "SF Pro",
        defaultSize: 14, range: 12...20, sample: appearancePromptPreview())
    }
    appearanceFont(rows, codeOnly ? "Code font" : "Code and terminal font",
      codeOnly ? "Code blocks, diffs, and file previews." : "Code blocks, diffs, file previews, and the terminal.",
      \.fontFamilyCode, \.fontSizeCode, legacyFamily: p.terminalFont, installedDefault: "Menlo",
      defaultSize: p.terminalFontSize ?? 13, range: 10...18, fixed: true,
      sample: AppearanceSample(style: workspace.s, kind: codeOnly ? .diff : .diffAndTerminal, terminalTheme: p.appearanceTerminalTheme(workspace.s), terminalInput: appearanceTerminalSample))
    appearanceChoice(rows, "Code colors", "Colors for code in chat, files and changes. Each has a light and a dark version.",
      \.codeTheme, default: "fox", options: AppearanceCodeColors.choices)
    appearanceToggle(rows, "Word wrap", "Wrap long lines in code blocks, diffs, and file previews by default.",
      \.wordWrap, default: true)
    appearanceFold(rows, title: "Text Advanced", open: appearanceTypographyAdvanced) { [weak self] in
      self?.appearanceTypographyAdvanced.toggle()
    }
    if appearanceTypographyAdvanced {
      appearanceToggle(rows, "Separate fonts", "One font each for messages, code and the terminal.",
        \.separateFonts, default: false, resettable: false)
      appearanceToggle(rows, "Font smoothing", "Use thinner grayscale text smoothing instead of the macOS default.",
        \.fontSmoothing, default: true)
    }

    let steps = { [self] in
      appearanceToggle(rows, "Short agent steps", "Steps look as in a terminal. Finished commands fold into one line.",
        \.terminalLook, default: true, resettable: false)
    }
    if workspace.owner?.offersTerminals == false {
      rows.section("")
      steps()
      return
    }
    rows.section("Terminal", framed: false, gapAfter: 9)
    showAppearanceTerminalScope(rows)
    rows.section("")
    if separate {
      appearanceFont(rows, "Terminal font", "Terminal output, independent from code blocks and diffs.",
        \.fontFamilyTerminal, \.fontSizeTerminal, legacyFamily: p.terminalFont,
        installedDefault: workspace.s.monospaceFont ?? "Menlo", defaultSize: p.terminalFontSize ?? 12,
        range: 8...20, fixed: true, sample: AppearanceSample(style: workspace.s, kind: .terminal, terminalTheme: p.appearanceTerminalTheme(workspace.s), terminalInput: appearanceTerminalSample))
    }
    let ghosttyID = "native-ghostty-terminal"
    let ghostty = appearanceGhosttyLook
    let savedGhostty = p.customThemes?.first { $0.id == ghosttyID }
    let ghosttyOptions = ghostty != nil || savedGhostty != nil ? [(ghosttyID, "Your Ghostty: Your terminal")] : []
    appearanceChoice(rows, "Terminal colors", "The terminal can keep the colors of one theme while the app has another.",
      \.terminalThemeID, default: "match",
      options: [("match", "Match the theme")] + ghosttyOptions + Look.settingsChoices.map { ($0.id, $0.label) }
        + (p.environmentAppearanceThemes ?? []).map { ($0.id, $0.name) }
        + (p.customThemes ?? []).filter { $0.id != ghosttyID }.map { ($0.id, $0.name) }) { preferences, value in
      if value == ghosttyID, let ghostty {
        let detected = CustomTheme.terminalTheme(ghostty, name: "Your terminal")
        var themes = (preferences.customThemes ?? []).filter { $0.id != ghosttyID }
        themes.append(CustomTheme(id: ghosttyID, name: detected.name, light: detected.light, dark: detected.dark))
        preferences.customThemes = themes
      }
    }
    appearanceTerminalCursor(rows, p)
    steps()
    showAppearanceTerminalHostRows(rows)
    showQuickTerminalSetting(rows)
    rows.advanced("Terminal Advanced", open: appearanceTerminalAdvanced) { [weak self] in self?.appearanceTerminalAdvanced = $0 }
    appearanceToggle(rows, "Readable terminal colors", "Corrects colors of imported themes that are hard to read.",
      \.terminalReadableColors, default: false, resettable: false)
    appearanceToggle(rows, "Cursor trail", "The terminal cursor leaves a short trail when it jumps.",
      \.terminalCursorTrail, default: false)
    appearanceSlider(rows, "Terminal line height", "Space between the lines.", \.terminalLineHeight, default: 100,
      values: 100...160, step: 10, unit: "%")
    appearanceSlider(rows, "Terminal scroll speed", "How far one turn of the wheel or swipe goes.", \.terminalScrollSpeed,
      default: 100, values: 50...300, step: 25, unit: "%")
    appearanceToggle(rows, "Smooth scrolling", "Scroll terminal history in small steps with a mouse wheel.",
      \.terminalSmoothScroll, default: false)
    appearanceToggle(rows, "Flash copied text", "A band of light passes once over terminal text you copy.",
      \.terminalCopyFlash, default: true)
    appearanceToggle(rows, "Ask before a risky paste", "For text with line breaks or control characters.",
      \.confirmTerminalPaste, default: true)
    appearanceToggle(rows, "Ask before closing several running terminals", "One terminal closes at once. You can undo it.",
      \.confirmTerminalClose, default: true)
    appearanceChoice(rows, "Option key as Alt", "For Alt shortcuts in terminal programs. That key then types no characters such as å.",
      \.terminalOptionAsAlt, default: p.optionMeta == true ? "both" : "off",
      options: [("off", "Neither"), ("left", "Left Option"), ("right", "Right Option"), ("both", "Both")])
  }

  private func appearanceTerminalCursor(_ rows: SettingsRows, _ p: Preferences) {
    let shape = p.terminalCursorStyle ?? "block"
    let blink = p.terminalCursorBlink != false
    rows.item("Terminal cursor", "Its shape until a program picks its own.", controls: [
      workspace.s.label(NativeStrings.text("Blink"), -3, workspace.s.muted),
      SettingsSwitch("Blink", on: blink) { [weak self] value in self?.change { $0.terminalCursorBlink = value } },
      Choice("Terminal cursor shape", ["Block", "Bar", "Underline"], shape.capitalized) {
        [weak self] value in self?.change { $0.terminalCursorStyle = value.lowercased() }
      },
    ], reset: appearanceReset("Terminal cursor", shape != "block" || !blink) {
      $0.terminalCursorStyle = "block"
      $0.terminalCursorBlink = true
    })
  }

  private func appearancePromptPreview() -> AppearanceSample {
    AppearanceSample(style: workspace.s, kind: .prompt, promptText: appearancePromptSample) { [weak self] text in
      self?.appearancePromptSample = text
    }
  }

  func redrawAppearance() {
    let previous = subviews.compactMap { $0 as? SettingsRows }.first?.contentView.bounds.origin
    render()
    guard let previous, let rows = subviews.compactMap({ $0 as? SettingsRows }).first else { return }
    layoutSubtreeIfNeeded()
    rows.contentView.scroll(to: previous)
    rows.reflectScrolledClipView(rows.contentView)
  }

  private func appearanceReset(_ title: String, _ changed: Bool,
    _ reset: @escaping (inout Preferences) -> Void
  ) -> ActionButton? {
    guard changed else { return nil }
    return workspace.s.resetButton(title) { [weak self] in self?.change(reset) }
  }

  private func appearanceToggle(
    _ rows: SettingsRows, _ title: String, _ description: String, _ key: WritableKeyPath<Preferences, Bool?>,
    default initial: Bool, resettable: Bool = true
  ) {
    let value = workspace.p[keyPath: key] ?? initial
    rows.item(title, description, controls: [
      SettingsSwitch(title, on: value) { [weak self] next in self?.change { $0[keyPath: key] = next } },
    ], reset: appearanceReset(title, resettable && value != initial) { $0[keyPath: key] = initial })
  }

  private func appearanceChoice(
    _ rows: SettingsRows, _ title: String, _ description: String, _ key: WritableKeyPath<Preferences, String?>,
    default initial: String, options: [(String, String)],
    prepare: ((inout Preferences, String) -> Void)? = nil
  ) {
    let value = workspace.p[keyPath: key] ?? initial
    let selected = options.first { $0.0 == value }?.1 ?? [
      "pill": "Version pill", "none": "None",
    ][value] ?? options[0].1
    let control = Choice(title, [], "") { _ in }
    if !options.contains(where: { $0.0 == value }) {
      control.menu?.addItem(NSMenuItem(title: selected, action: nil, keyEquivalent: ""))
    }
    for (id, label) in options {
      let item = NSMenuItem(title: label, action: nil, keyEquivalent: "")
      item.representedObject = id
      control.menu?.addItem(item)
    }
    control.select(control.itemArray.first { ($0.representedObject as? String) == value } ?? control.itemArray.first)
    control.chooseItem = { [weak self] item in
      guard let value = item.representedObject as? String else { return }
      self?.change {
        prepare?(&$0, value)
        $0[keyPath: key] = value
      }
    }
    if selected.hasSuffix(" (default)") {
      control.shownTitle = String(selected.dropLast(" (default)".count))
    }
    rows.item(title, description, controls: [control],
      reset: appearanceReset(title, value != initial) { $0[keyPath: key] = initial })
  }

  private func appearanceSlider(
    _ rows: SettingsRows, _ title: String, _ description: String,
    _ key: WritableKeyPath<Preferences, Int?>,
    default initial: Int, values: ClosedRange<Int>, step: Int, unit: String
  ) {
    let value = workspace.p[keyPath: key] ?? initial
    let control = AppearanceSlider(title, value: value, range: values, step: step, unit: unit, style: workspace.s,
      preview: { [weak self] value in
        guard let self, unit == "%" else { return }
        var candidate = workspace.p
        candidate[keyPath: key] = value
        let before = workspace.s
        showAppearancePreview(candidate)
        if key == \.appearanceContrast { updateAppearanceContrast(from: before, to: workspace.s) }
      }) { [weak self] value in
      self?.change { $0[keyPath: key] = value }
    }
    rows.item(title, description, controls: [control],
      reset: appearanceReset(title, value != initial) { $0[keyPath: key] = initial })
  }

  private func appearanceFold(_ rows: SettingsRows, title: String, open: Bool, toggle: @escaping () -> Void) {
    let fold = SettingsFold("Advanced", label: title, open: open, style: workspace.s) { [weak self] in
      toggle()
      self?.redrawAppearance()
    }
    rows.block(fold, height: SettingsFold.height, target: title)
  }

  private func appearanceFont(
    _ rows: SettingsRows, _ title: String, _ description: String,
    _ family: WritableKeyPath<Preferences, String?>, _ size: WritableKeyPath<Preferences, Int?>,
    legacyFamily: String? = nil, installedDefault: String, defaultSize: Int, range: ClosedRange<Int>,
    fixed: Bool = false, sample: AppearanceSample?
  ) {
    let p = workspace.p
    let selectedFamily = p[keyPath: family] ?? legacyFamily ?? ""
    let selectedSize = p[keyPath: size] ?? defaultSize
    let display = selectedFamily.isEmpty ? installedDefault : selectedFamily
    let installed = NSFontManager.shared.availableFontFamilies.filter {
      !fixed || NSFontManager.shared.font(withFamily: $0, traits: [], weight: 5, size: 13)?.isFixedPitch == true
    }
    let families = [installedDefault] + Set(installed + [display]).subtracting([installedDefault]).sorted()
    let face = Choice(title + " family", families, display) { [weak self] value in
      self?.change { $0[keyPath: family] = value == installedDefault ? "" : value }
    }
    let sizes = Set(Array(range) + [selectedSize]).sorted().map { "\($0) px" }
    let points = Choice(title + " size", sizes, "\(selectedSize) px") { [weak self] value in
      self?.change { $0[keyPath: size] = Int(value.dropLast(3)) }
    }
    rows.item(title, description, controls: [face, points],
      reset: appearanceReset(title, !selectedFamily.isEmpty || selectedSize != defaultSize) {
        $0[keyPath: family] = ""
        $0[keyPath: size] = defaultSize
      }, below: sample)
  }
}

@MainActor
final class AppearanceTrackingSlider: NSSlider {
  private(set) var tracking = false
  var finished: (() -> Void)?

  override func mouseDown(with event: NSEvent) {
    track { super.mouseDown(with: event) }
  }

  func track(_ interaction: () -> Void) {
    tracking = true
    interaction()
    tracking = false
    finished?()
  }
}

@MainActor
final class AppearanceSlider: Surface {
  private let slider: AppearanceTrackingSlider
  private let output: NSTextField
  private let step: Int
  private let unit: String
  private let save: (Int) -> Void
  private let preview: (Int) -> Void
  private var shownValue: Int

  init(_ name: String, value: Int, range: ClosedRange<Int>, step: Int, unit: String,
    style: Style, preview: @escaping (Int) -> Void = { _ in }, save: @escaping (Int) -> Void
  ) {
    slider = AppearanceTrackingSlider(value: Double(value), minValue: Double(range.lowerBound),
      maxValue: Double(range.upperBound), target: nil, action: nil)
    let track = AppearanceSliderCell()
    track.ink = style.settingsControlAccent
    track.background = .white
    track.rail = style.canvas.mixed(toward: style.text, amount: 0.2)
    slider.cell = track
    slider.minValue = Double(range.lowerBound)
    slider.maxValue = Double(range.upperBound)
    slider.doubleValue = Double(value)
    slider.controlSize = .small
    slider.isContinuous = true
    slider.setAccessibilityLabel(name)
    output = style.label("\(value)\(unit)", -3, style.muted)
    output.alignment = .right
    output.paint(.clear)
    self.step = step
    self.unit = unit
    self.save = save
    self.preview = preview
    shownValue = value
    super.init(frame: .zero)
    slider.target = self
    slider.action = #selector(update)
    slider.finished = { [weak self] in self?.commit() }
    addSubview(output)
    addSubview(slider)
  }

  override var intrinsicContentSize: NSSize { NSSize(width: 190, height: 26) }

  override func layout() {
    super.layout()
    let height = ceil(output.intrinsicContentSize.height)
    put(output, 0, floor((bounds.height - height) / 2), 44, height)
    put(slider, 54, 0, max(0, bounds.width - 54), bounds.height)
  }

  private var steppedValue: Int {
    Int((slider.doubleValue / Double(step)).rounded()) * step
  }

  private func commit() {
    save(steppedValue)
  }

  @objc private func update() {
    let value = steppedValue
    if shownValue != value {
      shownValue = value
      output.stringValue = "\(value)\(unit)"
      if slider.tracking { preview(value) }
    }
    if !slider.tracking { commit() }
  }

  required init?(coder: NSCoder) { fatalError() }
}

enum AppearanceCodeColors {
  static let choices = [("fox", "Fox"), ("github", "GitHub"), ("one", "One"),
    ("catppuccin", "Catppuccin"), ("pierre", "Pierre")]

  static func palette(_ name: String?, dark: Bool) -> [String: Int]? {
    let values: [Int]
    switch (name, dark) {
    case ("github", false): values = [0x24292f, 0xcf222e, 0x0a3069, 0x6e7781, 0x8250df, 0x0550ae]
    case ("github", true): values = [0xc9d1d9, 0xff7b72, 0xa5d6ff, 0x8b949e, 0xd2a8ff, 0x79c0ff]
    case ("one", false): values = [0x383a42, 0xa626a4, 0x50a14f, 0x696c77, 0x4078f2, 0x986801]
    case ("one", true): values = [0xabb2bf, 0xc678dd, 0x98c379, 0x878d99, 0x61afef, 0xd19a66]
    case ("catppuccin", false): values = [0x4c4f69, 0x8839ef, 0x40a02b, 0x6c6f85, 0x1e66f5, 0xfe640b]
    case ("catppuccin", true): values = [0xcdd6f4, 0xcba6f7, 0xa6e3a1, 0x9399b2, 0x89b4fa, 0xfab387]
    case ("pierre", false): values = [0x0a0a0a, 0xbb165e, 0x217641, 0x666666, 0x753fc5, 0x117191]
    case ("pierre", true): values = [0xfafafa, 0xff678d, 0x5ecc71, 0x909090, 0x9d6afb, 0x68cdf2]
    default: return nil
    }
    return Dictionary(uniqueKeysWithValues: zip(["foreground", "keyword", "string", "comment", "function", "number"], values))
  }
}

private final class AppearanceSliderCell: NSSliderCell {
  var ink = NSColor.controlAccentColor
  var rail = NSColor.tertiaryLabelColor
  var background = NSColor.controlBackgroundColor

  override func drawBar(inside rect: NSRect, flipped: Bool) {
    let bounds = NSRect(x: rect.minX, y: rect.midY - 2, width: rect.width, height: 4)
    rail.setFill()
    NSBezierPath(roundedRect: bounds, xRadius: 2, yRadius: 2).fill()
    let ratio = max(0, min(1, (doubleValue - minValue) / max(1, maxValue - minValue)))
    ink.setFill()
    NSBezierPath(roundedRect: NSRect(x: bounds.minX, y: bounds.minY,
      width: bounds.width * ratio, height: bounds.height), xRadius: 2, yRadius: 2).fill()
  }

  override func drawKnob(_ knobRect: NSRect) {
    let ring = NSBezierPath(ovalIn: NSRect(x: knobRect.midX - 7.5, y: knobRect.midY - 7.5,
      width: 15, height: 15))
    background.setFill()
    ring.fill()
    NSColor.black.withAlphaComponent(0.28).setStroke()
    ring.lineWidth = 0.5
    ring.stroke()
  }
}
