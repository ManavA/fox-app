import AppKit
import FoxKit

  final class SettingsScrollFade: NSView {
    enum Edge { case top, bottom }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    func show(_ color: NSColor, solid edge: Edge) {
      wantsLayer = true
      let gradient = CAGradientLayer()
      gradient.colors = [color.cgColor, color.withAlphaComponent(0).cgColor]
      gradient.startPoint = CGPoint(x: 0.5, y: edge == .top ? 1 : 0)
      gradient.endPoint = CGPoint(x: 0.5, y: edge == .top ? 0 : 1)
      layer = gradient
    }
  }

  @MainActor
  final class SettingsRows: OverlayScroll {
    private let body = Surface()
    private let style: Style
    private let general: Bool
    private let fade = SettingsScrollFade()
    private let embedded: Bool
    private let appearancePage: Bool
    private let chatPage: Bool
    private let projectsPage: Bool
    private let sourcePage: Bool
    private var sections: [Section] = []
    private var current: Section {
      if let section = sections.last { return section }
      self.section("")
      return sections[0]
    }

    private struct Section {
      let title: NSTextField
      let card: Surface
      let gapAfter: CGFloat?
      let subtitle: NSTextField?
      let headerAction: NSView?
      var items: [SettingsItem] = []
      var fold: SettingsFold?
    }

    init(
      _ style: Style, general: Bool = false, embedded: Bool = false,
      appearancePage: Bool = false, chatPage: Bool = false,
      projectsPage: Bool = false, sourcePage: Bool = false
    ) {
      self.sourcePage = sourcePage
      self.style = style
      self.general = general
      self.embedded = embedded
      self.appearancePage = appearancePage
      self.chatPage = chatPage
      self.projectsPage = projectsPage
      super.init(frame: .zero)
      drawsBackground = false
      hasVerticalScroller = true
      autohidesScrollers = true
      automaticallyAdjustsContentInsets = false
      documentView = body
      if general && !embedded {
        fade.show(style.canvas, solid: .top)
        fade.isHidden = true
        addSubview(fade, positioned: .above, relativeTo: contentView)
      }
    }
    required init?(coder: NSCoder) { fatalError() }

    override func layout() {
      super.layout()
      if general && !embedded { put(fade, 0, 0, contentSize.width, 18) }
      let margins: CGFloat = if embedded { 4 }
      else if chatPage { min(SettingsMeasures.pageSides * 2, max(8, contentSize.width - 300)) }
      else if general { SettingsMeasures.pageSides * 2 }
      else { 12 }
      let width = max(0, min(SettingsMeasures.column, contentSize.width - margins))
      let left = floor((contentSize.width - width) / 2)
      var y: CGFloat = embedded ? 1 : general ? SettingsMeasures.pageTop : 4
      for (sectionIndex, section) in sections.enumerated() {
        section.items.forEach { $0.updateVisibility() }
        let items = section.items.filter { !$0.isHidden }
        section.title.isHidden = items.isEmpty
        section.headerAction?.isHidden = items.isEmpty
        section.subtitle?.isHidden = items.isEmpty
        section.card.isHidden = items.isEmpty
        guard !items.isEmpty else { continue }
        let inset = SettingsMeasures.inset
        if !section.title.stringValue.isEmpty {
          let height = ceil(section.title.intrinsicContentSize.height)
          body.put(section.title, left + inset, y, max(0, width - inset * 2 - (section.headerAction.map { headerWidth($0) + 10 } ?? 0)), height)
          if let action = section.headerAction {
            let size = headerWidth(action)
            body.put(action, left + width - size - 2, y - 3, size, 26)
          }
          y += height + SettingsMeasures.titleGap
        }
        if let subtitle = section.subtitle {
          let lines = max(1, Int(ceil((subtitle.stringValue as NSString).boundingRect(
            with: NSSize(width: width - inset * 2 - 6, height: 200), options: .usesLineFragmentOrigin,
            attributes: [.font: subtitle.font ?? .systemFont(ofSize: 12)]).height / 17 - 0.1)))
          subtitle.maximumNumberOfLines = lines
          subtitle.lineBreakMode = lines == 1 ? .byTruncatingTail : .byWordWrapping
          subtitle.cell?.wraps = lines > 1
          body.put(subtitle, left + inset, y - 5, width - inset * 2, CGFloat(lines) * 17)
          y += CGFloat(lines) * 17 + 3
        }
        var rowY: CGFloat = 0
        for (index, item) in items.enumerated() {
          let height = item.place(width: width, separated: index > 0, appearancePage: appearancePage, chatPage: chatPage,
            projectsPage: projectsPage, sourcePage: sourcePage)
          section.card.put(item, 0, rowY, width, height)
          rowY += height
        }
        body.put(section.card, left, y, width, rowY)
        let gap: CGFloat
        if let override = section.gapAfter { gap = override }
        else if embedded { gap = 1 }
        else if !general { gap = 26 }
        else if sectionIndex == sections.count - 1 { gap = 36 }
        else { gap = sections[sectionIndex + 1].title.stringValue.isEmpty ? SettingsMeasures.groupGap / 2 : SettingsMeasures.groupGap }
        y += rowY + gap
      }
      body.setFrameSize(NSSize(width: contentSize.width, height: max(y, contentSize.height)))
    }

    override func reflectScrolledClipView(_ clip: NSClipView) {
      super.reflectScrolledClipView(clip)
      if general && !embedded { fade.isHidden = clip.bounds.minY <= 0.5 }
    }

    private func headerWidth(_ view: NSView) -> CGFloat {
      max(26, (view as? ActionButton)?.title.isEmpty == false ? view.intrinsicContentSize.width + 14 : view.intrinsicContentSize.width)
    }

    func filterSection(_ title: String, with terms: [Substring]) {
      guard let section = sections.first(where: { $0.title.stringValue == title }) else { return }
      for item in section.items {
        item.off = !terms.allSatisfy { (item.searchText ?? item.label).localizedStandardContains(String($0)) }
      }
      needsLayout = true
    }

    func setRow(_ title: String, visible: Bool) {
      guard let row = sections.lazy.flatMap(\.items).first(where: { $0.label == title }) else { return }
      row.off = !visible
      needsLayout = true
    }

    func scrollOffset(for title: String) -> CGFloat? {
      if let section = sections.first(where: { $0.title.stringValue == title }), !section.title.isHidden {
        return section.title.frame.minY
      }
      guard let row = sections.lazy.flatMap(\.items).first(where: { $0.shows(title) }) else { return nil }
      return body.convert(row.bounds, from: row).minY
    }

    var placement: [String] {
      sections.flatMap(\.items).map { "\($0.label) \(body.convert($0.bounds, from: $0))" }
    }

    /// Where a row or a heading lies in the document.
    func place(of title: String) -> NSRect? {
      if let row = sections.lazy.flatMap(\.items).first(where: { !$0.off && $0.names.contains(title) }) {
        if title == "Style", let card = row.block?.view as? AppearanceFront {
          return body.convert(card.styleBounds, from: card)
        }
        return body.convert(row.bounds, from: row)
      }
      let local = NativeStrings.text(title)
      if let button = sections.lazy.compactMap({ $0.headerAction as? ActionButton }).first(where: { [title, local].contains($0.title) }) {
        return body.convert(button.bounds, from: button)
      }
      return sections.lazy.map(\.title).first { !$0.isHidden && [title, local].contains($0.stringValue) }?.frame
    }

    func reveal(_ title: String) -> Bool {
      let all = sections.flatMap(\.items)
      guard let row = all.first(where: { !$0.off && $0.names.contains(title) }) else { return false }
      if let fold = row.fold, !fold.open { fold.performClick(nil) }
      needsLayout = true
      layoutSubtreeIfNeeded()
      body.scrollToVisible(body.convert(row.bounds, from: row).insetBy(dx: 0, dy: -40))
      row.lightOnce(style)
      if let focus = row.focusControl { window?.makeFirstResponder(focus) }
      return true
    }

    /// Everything added to this group from here on hides behind one row.
    func advanced(_ label: String, open: Bool, change: @escaping (Bool) -> Void) {
      let fold = SettingsFold("Advanced", label: label, open: open, style: style) {}
      fold.run = { [weak self, weak fold] in
        guard let self, let fold else { return }
        fold.show(!fold.open)
        change(fold.open)
        needsLayout = true
      }
      block(fold, height: SettingsFold.height, target: label)
      sections[sections.count - 1].fold = fold
    }

    /// These names say enough. Their description shows as help on the name.
    static let quietRows: Set<String> = [
      "Links in the side list", "Project order", "Ask before unpinning", "Ask before deleting", "Quit with ⌘Q",
      "Language", "Time format", "Usage bars show what is used",
      "Contrast", "Glass opacity", "Chat width", "Chat rows in the side list", "Show thinking as", "Animations",
      "Interface font", "Code and terminal font", "Code font", "Message font", "Terminal font", "Code colors", "Word wrap",
      "Font smoothing", "Terminal colors", "Terminal cursor", "Cursor trail", "Smooth scrolling",
      "Flash copied text", "Lines kept in a terminal", "Ask before closing several running terminals",
    ]

    func clear() {
      sections.removeAll()
      body.subviews = []
      contentView.scroll(to: .zero)
      reflectScrolledClipView(contentView)
      needsLayout = true
    }

    func section(_ title: String, framed: Bool = true, gapAfter: CGFloat? = nil, subtitle: String? = nil, headerAction: NSView? = nil) {
      let card = Surface()
      if framed {
        style.settingsCard(card)
        card.layer?.masksToBounds = true
      }
      let label = style.label(NativeStrings.text(title), 0, style.text, .semibold)
      if !title.isEmpty { body.addSubview(label) }
      body.addSubview(card)
      let caption = subtitle.map { style.label(NativeStrings.text($0), -3, style.muted) }
      if let caption { body.addSubview(caption) }
      if let headerAction { body.addSubview(headerAction) }
      sections.append(Section(title: label, card: card, gapAfter: gapAfter, subtitle: caption, headerAction: headerAction))
    }

    func item(
      _ title: String, _ state: String = "", icon: String = "gearshape", image: NSImage? = nil,
      details: [String] = [], controls: [NSView] = [], multilineTitle: Bool = false,
      status: String? = nil, link: (String, URL)? = nil, reset: NSView? = nil,
      below: NSView? = nil, stateColor: NSColor? = nil, liveStatus: NSTextField? = nil, searchText: String? = nil,
      headingDetail: String? = nil, badge: String? = nil, target: String? = nil
    ) {
      let section = current
      let item = SettingsItem(
        style, title, state,
        icon: general && !projectsPage ? "" : icon, image: image, details: details, controls: controls,
        multilineTitle: multilineTitle, general: general, link: link, status: status, reset: reset, below: below,
        stateColor: stateColor, liveStatus: liveStatus, headingDetail: headingDetail, badge: badge, chatPage: chatPage)
      item.searchText = searchText
      if let target { item.names.append(target) }
      item.fold = sections[sections.count - 1].fold
      section.card.addSubview(item)
      sections[sections.count - 1].items.append(item)
      needsLayout = true
    }

    /// Lets `reveal` find the newest row by a name that only it has.
    func mark(_ name: String) { sections.last?.items.last?.names.append(name) }

    func text(_ value: String, heading: Bool = false) {
      if heading { section(value) } else { item(value, icon: "info.circle", multilineTitle: true) }
    }

    func action(
      _ verb: String, for object: String, destructive: Bool = false,
      _ run: @escaping () -> Void
    ) -> ActionButton {
      let verb = NativeStrings.text(verb), object = NativeStrings.text(object)
      let button = SoftButton(verb, destructive ? .plain : .second, style: style, height: 24, action: run)
      button.font = style.font(-3, .medium)
      if destructive { button.contentTintColor = style.red }
      button.setAccessibilityLabel(verb + " " + object)
      button.toolTip = verb + " " + object
      return button
    }

    func picker(
      _ title: String, _ choice: Choice, state: String = "", icon: String = "slider.horizontal.3"
    ) {
      item(title, state, icon: icon, controls: [choice])
    }

    func toggle(
      _ title: String, state: String, icon: String = "externaldrive", on: Bool, enabled: Bool = true,
      change: @escaping (Bool) -> Void
    ) {
      let control = SettingsSwitch()
      control.setAccessibilityLabel(NativeStrings.text(title))
      control.state = on ? .on : .off
      control.isEnabled = enabled
      control.change = { [weak control] in
        guard let control else { return }
        change(control.state == .on)
        control.state = on ? .on : .off
      }
      item(title, state, icon: icon, controls: [control])
    }

    func block(_ view: NSView, height: CGFloat? = nil, target: String = "", also: [String] = []) {
      let section = current
      let row = SettingsItem(
        style, target, "", icon: "", image: nil, details: [], controls: [],
        multilineTitle: false)
      row.block = (view, height)
      row.setAccessibilityLabel(target.isEmpty ? nil : target)
      row.addSubview(view)
      row.names += also
      row.fold = sections[sections.count - 1].fold
      section.card.addSubview(row)
      sections[sections.count - 1].items.append(row)
      needsLayout = true
    }
  }

  @MainActor
  private final class SettingsItem: Surface {
    private let icon = NSImageView()
    private let title: NSTextField
    private let state: NSTextField
    private let details: [NSTextField]
    private let controls: [NSView]
    private let separator = Surface()
    private let general: Bool
    private let status: NSTextField?
    private let reset: NSView?
    private let below: NSView?
    private let name: String
    private let headingDetail: NSTextField?
    private let badge: NSTextField?
    private var helpLink: (button: ActionButton, x: CGFloat)?
    private let quiet: Bool
    var block: (view: NSView, height: CGFloat?)?
    var searchText: String?
    var label: String { name }
    lazy var names = [name]
    var off = false { didSet { updateVisibility() } }
    weak var fold: SettingsFold? { didSet { updateVisibility() } }

    func updateVisibility() { isHidden = off || fold?.open == false }
    func shows(_ title: String) -> Bool { !isHidden && names.contains(title) }
    var focusControl: NSControl? {
      controls.compactMap { $0 as? NSControl }.first { $0.isEnabled }
    }

    init(
      _ style: Style, _ name: String, _ subtitle: String, icon symbol: String, image: NSImage?,
      details: [String], controls: [NSView], multilineTitle: Bool, general: Bool = false,
      link: (String, URL)? = nil, status: String? = nil, reset: NSView? = nil,
      below: NSView? = nil, stateColor: NSColor? = nil, liveStatus: NSTextField? = nil, headingDetail: String? = nil, badge: String? = nil,
      chatPage: Bool = false
    ) {
      self.general = general
      self.headingDetail = headingDetail.map {
        let label = style.label($0, -2, style.muted)
        label.font = .monospacedSystemFont(ofSize: 11.5, weight: .regular)
        return label
      }
      self.badge = badge.map {
        let color = $0 == "Credential rejected" ? style.red : style.text
        let label = style.label(NativeStrings.parts($0), -3, color, .medium)
        label.paint(($0 == "Not signed in" ? style.muted : color).withAlphaComponent(0.10), style.corner(4))
        label.alignment = .center
        return label
      }
      self.name = name
      self.reset = reset
      self.below = below
      self.status = liveStatus ?? status.map {
        let field = TranscriptLabel(wrappingLabelWithString: NativeStrings.parts($0))
        field.font = style.font(-3)
        field.textColor = style.muted
        return field
      }
      let displayName = NativeStrings.text(name)
      title = multilineTitle || chatPage || general ? TranscriptLabel(wrappingLabelWithString: displayName) : style.label(displayName, -2)
      title.font = style.settingsRowFont
      title.textColor = style.text
      title.toolTip = displayName
      state = TranscriptLabel(wrappingLabelWithString: NativeStrings.parts(subtitle))
      state.font = style.font(-3)
      state.textColor = stateColor ?? style.muted
      state.toolTip = subtitle.isEmpty ? nil : NativeStrings.parts(subtitle)
      if general || chatPage, !controls.isEmpty, link == nil {
        state.isHidden = subtitle == name
      }
      quiet = general && link == nil && stateColor == nil && SettingsRows.quietRows.contains(name)
      if quiet {
        state.isHidden = true
        title.toolTip = NativeStrings.parts(subtitle)
        controls.first?.setAccessibilityHelp(NativeStrings.parts(subtitle))
      }
      if let (label, url) = link, let range = subtitle.range(of: label) {
        let font = style.font(-3)
        let displayLabel = NativeStrings.text(label)
        let button = style.button(displayLabel) { Outside.open(url) }
        button.attributedTitle = NSAttributedString(string: displayLabel, attributes: [
          .foregroundColor: style.muted, .font: font, .underlineStyle: NSUnderlineStyle.single.rawValue,
        ])
        let prefix = NativeStrings.text(String(subtitle[..<range.lowerBound]).trimmingCharacters(in: .whitespaces))
        let spaced = (prefix + "  ") as NSString
        helpLink = (button, ceil(spaced.size(withAttributes: [.font: font]).width))
        state.stringValue = prefix
      }
      self.details = details.map { value in
        let field = TranscriptLabel(wrappingLabelWithString: NativeStrings.parts(value))
        field.font = style.font(-3)
        field.textColor = style.muted
        field.isSelectable = true
        return field
      }
      self.controls = controls
      for control in controls {
        if control.accessibilityLabel() == name { control.setAccessibilityLabel(displayName) }
        (control as? SettingsSwitch)?.useTheme(style)
        (control as? Choice)?.useSettingsStyle(style)
        if general, control is ShortcutButton, let button = control as? NSButton {
          button.isBordered = false
          button.font = style.font(-3, .medium)
          button.contentTintColor = style.text
          button.paint(style.settingsControlFill, style.corner(12), style.settingsContrastEdge)
        }
      }
      let disabled = !controls.isEmpty && controls.allSatisfy { ($0 as? NSControl)?.isEnabled == false }
      if disabled && !general { title.textColor = style.muted }
      super.init(frame: .zero)
      icon.image = image
      icon.imageScaling = .scaleProportionallyDown
      icon.contentTintColor = style.muted
      icon.setAccessibilityElement(false)
      separator.paint(style.settingsContrastEdge ?? style.softLine)
      subviews = [separator, icon, title, state] + controls + self.details
      if let headingDetail = self.headingDetail { addSubview(headingDetail) }
      if let badge = self.badge { addSubview(badge) }
      if let helpLink { addSubview(helpLink.button) }
      if let reset { addSubview(reset) }
      if let status = self.status { addSubview(status) }
      if let below { addSubview(below) }
    }
    required init?(coder: NSCoder) { fatalError() }

    func place(
      width: CGFloat, separated: Bool, appearancePage: Bool = false, chatPage: Bool = false,
      projectsPage: Bool = false, sourcePage: Bool = false
    ) -> CGFloat {
      if let block {
        title.isHidden = true
        state.isHidden = true
        if block.view is SettingsFold {
          separator.isHidden = !separated
          put(separator, SettingsMeasures.inset, 0, width - SettingsMeasures.inset * 2, 1)
          let height = block.height ?? 40
          put(block.view, 0, separated ? 1 : 0, width, height)
          return height + (separated ? 1 : 0)
        }
        separator.isHidden = true
        let bare = projectsPage || sourcePage || name == "Terminal settings scope"
        let inset: CGFloat = bare ? 0 : block.view is AppearanceThemeCards ? SettingsMeasures.inset - AppearanceCard.edge
          : appearancePage ? SettingsMeasures.inset : 8
        let contentWidth = width - inset * 2
        let contentHeight = (block.view as? Fitted)?.height(for: contentWidth) ?? block.view.intrinsicContentSize.height
        let height = max(0, block.height ?? contentHeight)
        if sourcePage, (block.view as? ActionButton)?.settingsImageInsets == true {
          separator.isHidden = !separated
          put(separator, SettingsMeasures.inset, 0, width - SettingsMeasures.inset * 2, 1)
          put(block.view, 6, 0, contentWidth - 12, height)
          return height
        }
        let pad: CGFloat = bare ? 0 : appearancePage ? 12 : 6
        put(block.view, inset, pad, contentWidth, height)
        return height + pad * 2
      }
      let left: CGFloat = icon.image == nil ? 14 : projectsPage ? 38 : sourcePage ? 46 : general ? 52 : 42
      let hasState = !quiet && !state.stringValue.isEmpty
      let titleHeight = ceil(title.intrinsicContentSize.height)
      let stateHeight = ceil(state.font.map { $0.ascender - $0.descender + $0.leading } ?? 14) + 1
      let top: CGFloat = 9
      let fontPickers = appearancePage && controls.count == 2 &&
        controls.allSatisfy { ($0 as? Choice)?.accessibilityLabel()?.hasPrefix(name + " ") == true }
      var right = width - 14
      separator.isHidden = !separated
      put(separator, left, 0, width - left - 14, 1)
      let naturalTitle = ceil((title.stringValue as NSString).size(withAttributes: [.font: title.font ?? .systemFont(ofSize: 14)]).width)
      var positions: [(NSView, CGFloat, CGFloat, CGFloat, CGFloat)] = []
      for control in controls.reversed() {
        let intrinsic = control.intrinsicContentSize.width
        let preferredWidth: CGFloat
        if let sized = control as? SettingsSized { preferredWidth = sized.settingsWidth }
        else if sourcePage, (control as? ActionButton)?.title.isEmpty == true { preferredWidth = 22 }
        else if let mark = control as? ProjectSettingsMark { preferredWidth = mark.intrinsicContentSize.width }
        else if let sourceChoice = control as? SourceSettingsChoice { preferredWidth = max(sourceChoice.preferredWidth, sourceChoice.titleWidth) }
        else if let choice = control as? Choice { preferredWidth = max(72, choice.titleWidth) }
        else if sourcePage, control is SettingsSwitch { preferredWidth = 32 }
        else if control is SoftButton { preferredWidth = intrinsic }
        else if control is ShortcutButton { preferredWidth = intrinsic + 16 }
        else if let label = control as? NSTextField, !label.isEditable, label.stringValue == NativeStrings.text("Blink") { preferredWidth = ceil(label.cell?.cellSize.width ?? intrinsic) + 1 }
        else if sourcePage, control is NSTextField { preferredWidth = 224 }
        else if control is NSTextField { preferredWidth = projectsPage ? 256 : general ? 64 : 220 }
        else if general, control is GeneralClock { preferredWidth = max(70, intrinsic + 6) }
        else if general, (control as? ActionButton)?.toolTip == "Set up Phone" { preferredWidth = max(63, intrinsic + 6) }
        else if (control as? ActionButton)?.settingsImageInsets == true { preferredWidth = intrinsic }
        else { preferredWidth = intrinsic + (projectsPage ? 14 : 6) }
        let idealWidth = max(sourcePage ? (control is SettingsSwitch ? 32 : 24) : control is ProjectSettingsMark ? 24 : 30, preferredWidth)
        let controlLimit = max(floor(width * 0.44), controls.count > 1 ? 0 : width - left - naturalTitle - 40)
        let controlWidth = min(idealWidth, max(36, controlLimit))
        right -= controlWidth
        let height = control is ProjectSettingsMark ? 24 : control is SettingsSwitch ? control.intrinsicContentSize.height : control is SoftButton ? 24 : SettingsMeasures.control
        let controlContentWidth = control is SettingsSwitch ? intrinsic : controlWidth
        positions.append((control, right + controlWidth - controlContentWidth + (control is SettingsSwitch ? SettingsSwitch.outset : 0), controlContentWidth, height, control is SettingsSwitch ? controlContentWidth : idealWidth))
        if projectsPage || sourcePage && control is SettingsSwitch { right -= 8 }
        else { right -= control is SettingsSwitch && controls.contains(where: { $0 is NSTextField }) ? 6 : 12 }
      }
      let wrapControls = !positions.isEmpty
        && (projectsPage && right - left < 170 || sourcePage && right - left < 120)
      let stacked = wrapControls || !controls.isEmpty && ((general || chatPage) && width < 450
        || fontPickers && width < 585)
      let labelWidth = max(1, (stacked ? width - 14 : right) - left)
      let titleWidth = reset == nil ? labelWidth : max(1, labelWidth - 24)
      let lines = title.cell?.cellSize(
        forBounds: NSRect(x: 0, y: 0, width: titleWidth, height: 2000))
      let titleSize = max(titleHeight, ceil(lines?.height ?? 0))
      put(title, left, top, titleWidth, titleSize)
      var y = top + titleSize
      if hasState {
        let height = ceil(state.cell?.cellSize(
          forBounds: NSRect(x: 0, y: 0, width: labelWidth, height: 2_000)).height ?? stateHeight)
        let descriptionHeight = max(stateHeight, height)
        if let helpLink {
          let linkWidth = helpLink.button.intrinsicContentSize.width
          if helpLink.x + linkWidth <= labelWidth {
            put(helpLink.button, left + helpLink.x - 2, y + 2, linkWidth, stateHeight)
          } else {
            put(helpLink.button, left - 2, y + height + 2, linkWidth, stateHeight)
            y += stateHeight
          }
        }
        let stateLeft = left
        put(state, stateLeft, top + titleSize + 2, labelWidth, descriptionHeight)
        y += descriptionHeight + 2
      }
      if let status { status.isHidden = status.stringValue.isEmpty }
      if let status, !status.stringValue.isEmpty {
        let bounds = NSRect(x: 0, y: 0, width: labelWidth, height: 2000)
        let height = max(stateHeight, ceil(status.cell?.cellSize(forBounds: bounds).height ?? stateHeight))
        y += 4
        put(status, left, y, labelWidth, height)
        y += height
      }
      let minimum: CGFloat = hasState || status?.stringValue.isEmpty == false ? SettingsMeasures.tallRow : SettingsMeasures.row
      var wrappedControls: [(NSView, CGFloat, CGFloat, CGFloat, CGFloat)] = []
      var wrapHeight: CGFloat = 0
      if wrapControls {
        var x = left
        var lineHeight: CGFloat = 0
        for (control, _, _, height, idealWidth) in positions.reversed() {
          let controlWidth = min(idealWidth, labelWidth)
          if x > left, x + controlWidth > width - 16 {
            wrapHeight += lineHeight + 8
            x = left
            lineHeight = 0
          }
          wrappedControls.append((control, x, wrapHeight, controlWidth, height))
          x += controlWidth + 8
          lineHeight = max(lineHeight, height)
        }
        wrapHeight += lineHeight
      }
      let extra = wrapControls ? wrapHeight + 10
        : stacked ? (positions.map { $0.3 }.max() ?? 28) + 10 : 0
      let rowHeight = max(minimum, y + top + extra)
      let titleY = floor(top + max(0, rowHeight - extra - y - top) / 2)
      for view in [state, status, helpLink?.button] as [NSView?] { view?.frame.origin.y += titleY - top }
      put(title, left, titleY, titleWidth, titleSize)
      if let reset {
        let labelLength = (title.stringValue as NSString).size(withAttributes: [.font: title.font ?? NSFont.systemFont(ofSize: 13)]).width
        put(reset, left + min(titleWidth, ceil(labelLength)) + 4, titleY - 2, 20, 20)
      }
      if sourcePage {
        put(icon, 14, floor((rowHeight - extra - 22) / 2), 22, 22)
        var x = left + ceil((name as NSString).size(withAttributes: [.font: title.font ?? .systemFont(ofSize: 14)]).width) + 8
        let headingEnd = left + titleWidth
        let badgeWidth = badge.map {
          $0.font = .systemFont(ofSize: 10.5, weight: .medium)
          return ceil($0.intrinsicContentSize.width) + 8
        } ?? 0
        if let headingDetail {
          let measured = (headingDetail.stringValue as NSString).size(withAttributes: [.font: headingDetail.font ?? NSFont.monospacedSystemFont(ofSize: 11.5, weight: .regular)]).width
          // The version gives way, so that the state can be read in full.
          let room = headingEnd - x - (badge == nil ? 0 : badgeWidth + 8)
          let width = min(ceil(measured) + 8, max(0, room))
          put(headingDetail, x, titleY + 2, width, titleSize)
          x += width + 8
        }
        if let badge {
          put(badge, x, titleY + 3, min(badgeWidth, max(0, headingEnd - x)), 16)
        }
      } else if general && icon.image != nil { put(icon, 12, floor((rowHeight - extra - 28) / 2), 28, 28) }
      else { put(icon, 14, (rowHeight - 19) / 2, 19, 19) }
      for (control, x, offset, controlWidth, height) in wrappedControls {
        put(control, x, y + 10 + offset, controlWidth, height)
      }
      for (control, x, controlWidth, height, _) in positions where !wrapControls {
        if stacked, fontPickers {
          let gap: CGFloat = 8
          let sizeWidth = min(160, floor((labelWidth - gap) / 2))
          let familyWidth = labelWidth - sizeWidth - gap
          if control === controls.first {
            put(control, left, y + 10, familyWidth, height)
          } else {
            put(control, left + familyWidth + gap, y + 10, sizeWidth, height)
          }
        } else if stacked, controls.count == 1 {
          put(control, left, y + 10, control is Choice ? labelWidth : controlWidth, height)
        } else {
          let centeredHeight = (control as? NSTextField)?.isEditable == false
            ? min(height, max(1, control.intrinsicContentSize.height)) : height
          put(control, x, stacked ? y + 10 : round((rowHeight - centeredHeight) / 2), controlWidth, centeredHeight)
        }
      }
      y = rowHeight - top
      for detail in details {
        let detailWidth = max(1, width - left - 14)
        let size = detail.cell?.cellSize(
          forBounds: NSRect(x: 0, y: 0, width: detailWidth, height: 10_000))
        let detailHeight = max(stateHeight, ceil(size?.height ?? 0))
        y += 7
        put(detail, left, y, detailWidth, detailHeight)
        y += detailHeight
      }
      if let below {
        let height = below.fittingSize.height
        put(below, left, y + 8, max(0, width - left - 14), height)
        y += height + 8
      }
      return y + top
    }
  }

extension ProjectScopeBar: Fitted {}
extension ProjectDiagnosticEntry: Fitted {}
extension ProjectNotice: Fitted {}
extension ProviderTabs: Fitted {}
