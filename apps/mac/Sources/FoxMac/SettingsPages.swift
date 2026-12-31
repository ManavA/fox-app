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
      let margins: CGFloat = embedded ? 4 : chatPage ? 48 : general ? 60 : 12
      let width = max(0, min(778, contentSize.width - margins))
      let left = floor((contentSize.width - width) / 2)
      var y: CGFloat = embedded ? 1 : projectsPage || sourcePage ? 24 : appearancePage ? 34 : general ? 29 : 4
      for (sectionIndex, section) in sections.enumerated() {
        let items = section.items.filter { !$0.isHidden }
        section.title.isHidden = items.isEmpty
        section.headerAction?.isHidden = items.isEmpty
        section.subtitle?.isHidden = items.isEmpty
        section.card.isHidden = items.isEmpty
        guard !items.isEmpty else { continue }
        if !section.title.stringValue.isEmpty {
          let inset: CGFloat = appearancePage && section.title.stringValue == "Look" ? 0 : 16
          let titleY = appearancePage && section.title.stringValue == "Look" ? y - 5 : y
          body.put(section.title, left + inset, titleY, max(0, width - inset * 2 - (section.headerAction.map { headerWidth($0) + 10 } ?? 0)), 23)
          if let action = section.headerAction {
            let size = headerWidth(action)
            body.put(action, left + width - 15 - size, y - 1, size, 26)
          }
          switch (appearancePage, section.title.stringValue) {
          case (true, "Look"): y += 22
          case (true, "Terminal"): y += 26
          default: y += projectsPage ? 35 : 33
          }
        }
        if let subtitle = section.subtitle {
          let lines = ceil((subtitle.stringValue as NSString).size(
            withAttributes: [.font: subtitle.font ?? .systemFont(ofSize: 12)]).width + 6) > width - 32 ? 2 : 1
          subtitle.maximumNumberOfLines = lines
          subtitle.lineBreakMode = lines == 1 ? .byTruncatingTail : .byWordWrapping
          subtitle.cell?.wraps = lines == 2
          body.put(subtitle, left + 16, y - 7, width - 32, CGFloat(lines) * 17)
          y += CGFloat(lines) * 17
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
        else if appearancePage && section.title.stringValue == "Color scheme" { gap = 26 }
        else if !general { gap = 32 }
        else if sectionIndex == sections.count - 1 { gap = 48 }
        else { gap = sections[sectionIndex + 1].title.stringValue.isEmpty ? 30 : chatPage ? 38 : 36 }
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
        item.isHidden = !terms.allSatisfy { (item.searchText ?? item.label).localizedStandardContains(String($0)) }
      }
      needsLayout = true
    }

    func setRow(_ title: String, visible: Bool) {
      guard let row = sections.lazy.flatMap(\.items).first(where: { $0.label == title }) else { return }
      row.isHidden = !visible
      needsLayout = true
    }

    func scrollOffset(for title: String) -> CGFloat? {
      if let section = sections.first(where: { $0.title.stringValue == title }), !section.title.isHidden {
        return section.title.frame.minY
      }
      guard let row = sections.lazy.flatMap(\.items).first(where: { !$0.isHidden && $0.label == title }) else { return nil }
      return body.convert(row.bounds, from: row).minY
    }

    var placement: [String] {
      sections.flatMap(\.items).map { "\($0.label) \(body.convert($0.bounds, from: $0))" }
    }

    func reveal(_ title: String) -> Bool {
      guard let row = sections.lazy.flatMap(\.items).first(where: { !$0.isHidden && $0.label == title }) else {
        return false
      }
      layoutSubtreeIfNeeded()
      body.scrollToVisible(body.convert(row.bounds, from: row))
      row.paint(style.sidebarSelected, 5)
      if let focus = row.focusControl { window?.makeFirstResponder(focus) }
      return true
    }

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
        card.paint(style.panel, 8, style.line.withAlphaComponent(general ? 0.75 : chatPage ? 0.55 : 0.4))
        if general { card.layer?.masksToBounds = true }
      }
      let label = style.label(general || chatPage ? NativeStrings.text(title) : title, general ? 1 : 0, style.text, chatPage ? .medium : .semibold)
      if !title.isEmpty { body.addSubview(label) }
      body.addSubview(card)
      let caption = subtitle.map { style.label($0, -2.5, style.muted) }
      if let caption { body.addSubview(caption) }
      if let headerAction { body.addSubview(headerAction) }
      sections.append(Section(title: label, card: card, gapAfter: gapAfter, subtitle: caption, headerAction: headerAction))
    }

    func item(
      _ title: String, _ state: String = "", icon: String = "gearshape", image: NSImage? = nil,
      details: [String] = [], controls: [NSView] = [], multilineTitle: Bool = false,
      status: String? = nil, link: (String, URL)? = nil, reset: NSView? = nil,
      below: NSView? = nil, stateColor: NSColor? = nil, liveStatus: NSTextField? = nil, searchText: String? = nil,
      headingDetail: String? = nil, badge: String? = nil
    ) {
      let section = current
      let item = SettingsItem(
        style, title, state,
        icon: general && !projectsPage ? "" : icon, image: image, details: details, controls: controls,
        multilineTitle: multilineTitle, general: general, link: link, status: status, reset: reset, below: below,
        stateColor: stateColor, liveStatus: liveStatus, headingDetail: headingDetail, badge: badge, chatPage: chatPage)
      item.searchText = searchText
      section.card.addSubview(item)
      sections[sections.count - 1].items.append(item)
      needsLayout = true
    }

    func text(_ value: String, heading: Bool = false) {
      if heading { section(value) } else { item(value, icon: "info.circle", multilineTitle: true) }
    }

    func action(
      _ verb: String, for object: String, destructive: Bool = false, symbol: String? = nil,
      _ run: @escaping () -> Void
    ) -> ActionButton {
      let button: ActionButton
      if let symbol {
        let control = SidebarAction(verb, symbol, style, run)
        control.leadingIconX = 8
        control.leadingLabelX = 26
        control.iconSize = 14
        control.trailingInset = 8
        control.icon.contentTintColor = style.text
        control.label.font = style.font(-2, .medium)
        control.label.textColor = style.text
        control.interaction = { [weak control, style] hovering, pressing in
          control?.paint(pressing ? style.pressed : hovering ? style.hover : style.panel, 8, style.line)
        }
        control.refreshInteraction()
        button = control
      } else {
        button = style.button(verb, nil, run)
      }
      button.setAccessibilityLabel(verb + " " + object)
      button.toolTip = verb + " " + object
      button.isBordered = symbol == nil && !general && !destructive
      if general && !destructive && symbol == nil {
        button.paint(style.panel, 8, style.muted.withAlphaComponent(0.75))
      }
      if destructive {
        button.attributedTitle = NSAttributedString(
          string: verb, attributes: [.foregroundColor: style.red, .font: style.font(-2, .medium)])
      }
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
      control.setAccessibilityLabel(title)
      control.state = on ? .on : .off
      control.isEnabled = enabled
      control.change = { [weak control] in
        guard let control else { return }
        change(control.state == .on)
        control.state = on ? .on : .off
      }
      item(title, state, icon: icon, controls: [control])
    }

    func block(_ view: NSView, height: CGFloat? = nil, target: String = "") {
      let section = current
      let row = SettingsItem(
        style, target, "", icon: "", image: nil, details: [], controls: [],
        multilineTitle: false)
      row.block = (view, height)
      row.setAccessibilityLabel(target.isEmpty ? nil : target)
      row.addSubview(view)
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
    var block: (view: NSView, height: CGFloat?)?
    var searchText: String?
    var label: String { name }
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
        let color = $0 == "Coming Soon" ? style.amber : $0 == "Credential rejected" ? style.red : style.text
        let label = style.label($0, -3, color, .medium)
        label.paint(($0 == "Not authenticated" ? style.muted : color).withAlphaComponent(0.10), 4)
        label.alignment = .center
        return label
      }
      self.name = name
      self.reset = reset
      self.below = below
      self.status = liveStatus ?? status.map {
        let field = NSTextField(wrappingLabelWithString: general ? NativeStrings.text($0) : $0)
        field.font = style.font(-2.5)
        field.textColor = style.muted
        return field
      }
      let displayName = general || chatPage ? NativeStrings.text(name) : name
      title = (multilineTitle || chatPage) ? (general && !chatPage ? TranscriptLabel(wrappingLabelWithString: displayName) : NSTextField(wrappingLabelWithString: displayName)) : style.label(displayName, -1)
      title.font = style.font(-1)
      title.textColor = style.text
      title.toolTip = name
      state = NSTextField(wrappingLabelWithString: general || chatPage ? NativeStrings.text(subtitle) : subtitle)
      state.font = style.font(general ? -2.5 : -2)
      state.textColor = stateColor ?? style.muted
      state.toolTip = subtitle.isEmpty ? nil : subtitle
      if chatPage, !subtitle.isEmpty {
        let paragraph = NSMutableParagraphStyle()
        paragraph.minimumLineHeight = 18
        paragraph.lineBreakMode = controls.isEmpty || link != nil ? .byWordWrapping : .byTruncatingTail
        let font = style.font(-2.75)
        state.attributedStringValue = NSAttributedString(string: NativeStrings.text(subtitle), attributes: [
          .font: font, .foregroundColor: style.muted, .paragraphStyle: paragraph,
        ])
      }
      if general || chatPage, !controls.isEmpty, link == nil {
        state.maximumNumberOfLines = 1
        state.lineBreakMode = .byTruncatingTail
        state.cell?.usesSingleLineMode = true
        state.isHidden = subtitle == name
      }
      if let (label, url) = link, let range = subtitle.range(of: label) {
        let font = style.font(-2.5)
        let displayLabel = NativeStrings.text(label)
        let button = style.button(displayLabel) { NSWorkspace.shared.open(url) }
        button.attributedTitle = NSAttributedString(string: displayLabel, attributes: [
          .foregroundColor: style.muted, .font: font, .underlineStyle: NSUnderlineStyle.single.rawValue,
        ])
        let prefix = NativeStrings.text(String(subtitle[..<range.lowerBound]).trimmingCharacters(in: .whitespaces))
        let spaced = (prefix + "  ") as NSString
        helpLink = (button, ceil(spaced.size(withAttributes: [.font: font]).width))
        state.stringValue = prefix
      }
      self.details = details.map { value in
        let field = NSTextField(wrappingLabelWithString: value)
        field.font = style.font(-2)
        field.textColor = style.muted
        field.isSelectable = true
        return field
      }
      self.controls = controls
      for control in controls {
        (control as? SettingsSwitch)?.useTheme(style)
        (control as? Choice)?.useSettingsStyle(style, general: general)
        if general, control is ShortcutButton, let button = control as? NSButton {
          button.isBordered = false
          button.font = style.font(-2, .medium)
          button.contentTintColor = style.text
          button.paint(style.panel, 8, style.line)
        }
      }
      let disabled = !controls.isEmpty && controls.allSatisfy { ($0 as? NSControl)?.isEnabled == false }
      if disabled && !general { title.textColor = style.muted }
      super.init(frame: .zero)
      icon.image = image
      icon.imageScaling = .scaleProportionallyDown
      icon.contentTintColor = style.muted
      icon.setAccessibilityElement(false)
      separator.paint(style.line.withAlphaComponent(chatPage ? 0.53 : general ? 0.58 : 0.23))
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
        let disclosure = chatPage && name == "Advanced"
        separator.isHidden = !disclosure || !separated
        if disclosure {
          put(separator, 1, 0, width - 2, 1)
          let height = block.height ?? 42
          put(block.view, 0, 0, width, height)
          return height
        }
        let compact = appearancePage && ["Look", "Color scheme", "Terminal settings scope"].contains(name)
        let inset: CGFloat = projectsPage || sourcePage || appearancePage && ["Look", "Color scheme"].contains(name) ? 0 : 8
        let contentWidth = width - inset * 2
        let contentHeight = (block.view as? AppearanceThemeCards)?.height(for: contentWidth)
          ?? (block.view as? AppearanceTerminalScopeBar)?.height(for: contentWidth)
          ?? (block.view as? ProjectScopeBar)?.height(for: contentWidth)
          ?? (block.view as? AppearanceThemeToolbar)?.height(for: contentWidth)
          ?? (block.view as? ProjectDiagnosticEntry)?.height(for: contentWidth)
          ?? (block.view as? ProjectNotice)?.height(for: contentWidth)
          ?? (block.view as? ProviderTabs)?.height(for: contentWidth)
          ?? block.view.intrinsicContentSize.height
        let height = max(0, block.height ?? contentHeight)
        if sourcePage, (block.view as? ActionButton)?.settingsImageInsets == true {
          separator.isHidden = !separated
          put(separator, 1, 0, width - 2, 0.5)
          put(block.view, 8, 0, contentWidth - 16, height)
          return height
        }
        put(block.view, inset, compact || projectsPage || sourcePage ? 0 : 6, contentWidth, height)
        return height + (compact || projectsPage || sourcePage ? 0 : 12)
      }
      let left: CGFloat = icon.image == nil ? (chatPage ? 15 : 16) : projectsPage ? 39 : sourcePage ? 44 : 43
      let hasState = !state.stringValue.isEmpty
      let titleHeight = sourcePage ? 22 : ceil(title.font?.boundingRectForFont.height ?? 16) + 2
      let stateHeight = ceil(state.font?.boundingRectForFont.height ?? 15) + 2
      let top: CGFloat = sourcePage ? 13 : 12
      let fontPickers = appearancePage && controls.count == 2 &&
        controls.allSatisfy { ($0 as? Choice)?.accessibilityLabel()?.hasPrefix(name + " ") == true }
      var right = width - 16
      separator.isHidden = !separated
      put(separator, 1, 0, width - 2, chatPage ? 1 : 0.5)
      var positions: [(NSView, CGFloat, CGFloat, CGFloat, CGFloat)] = []
      for control in controls.reversed() {
        let intrinsic = control.intrinsicContentSize.width
        let choiceWidth: CGFloat
        switch (control as? Choice)?.accessibilityLabel() {
        case let label? where label.hasPrefix("Grouping rule for "): choiceWidth = 224
        case "Navigation entries": choiceWidth = 229
        case "Project order": choiceWidth = 176
        case "Terminal colors", "Screen reader announcements": choiceWidth = 192
        case _ where fontPickers && control === controls.first: choiceWidth = 176
        default: choiceWidth = 160
        }
        let preferredWidth: CGFloat
        if let sized = control as? SettingsSized { preferredWidth = sized.settingsWidth }
        else if sourcePage, (control as? ActionButton)?.title.isEmpty == true { preferredWidth = 22 }
        else if let mark = control as? ProjectSettingsMark { preferredWidth = mark.intrinsicContentSize.width }
        else if let sourceChoice = control as? SourceSettingsChoice { preferredWidth = sourceChoice.preferredWidth }
        else if let choice = control as? Choice, (name == NativeStrings.text("Send shortcut") || choice.accessibilityLabel() == "Send shortcut"),
          let title = choice.shownTitle {
          preferredWidth = max(choiceWidth, ceil((title as NSString).size(withAttributes: [.font: choice.font ?? NSFont.systemFont(ofSize: 14)]).width) + 34)
        }
        else if control is Choice { preferredWidth = choiceWidth }
        else if sourcePage, control is SettingsSwitch { preferredWidth = 32 }
        else if (control as? ActionButton)?.toolTip == "Customize Sidebar chat rows" { preferredWidth = 160 }
        else if (control as? NSTextField)?.stringValue == "Blink" { preferredWidth = 30 }
        else if sourcePage, control is NSTextField { preferredWidth = 224 }
        else if control is NSTextField { preferredWidth = projectsPage ? 256 : general ? 64 : 220 }
        else if general, control is GeneralClock { preferredWidth = max(70, intrinsic + 6) }
        else if general, (control as? ActionButton)?.toolTip == "Set up Phone" { preferredWidth = max(63, intrinsic + 6) }
        else if (control as? ActionButton)?.settingsImageInsets == true { preferredWidth = intrinsic }
        else { preferredWidth = intrinsic + (projectsPage ? 14 : 6) }
        let idealWidth = max(sourcePage ? (control is SettingsSwitch ? 32 : 24) : control is ProjectSettingsMark ? 24 : 36, preferredWidth)
        let controlLimit = chatPage && name == NativeStrings.text("Send shortcut")
          ? width - left - 16 : floor(width * 0.40)
        let controlWidth = min(idealWidth, max(36, controlLimit))
        right -= controlWidth
        let height = control is ProjectSettingsMark ? 24 : control is SettingsSwitch ? (general ? 22 : control.intrinsicContentSize.height) : 28
        let controlContentWidth = control is SettingsSwitch ? (general ? 34 : intrinsic) : controlWidth
        positions.append((control, right + controlWidth - controlContentWidth + (general && !sourcePage && control is SettingsSwitch ? 2 : 0), controlContentWidth, height, control is SettingsSwitch ? controlContentWidth : idealWidth))
        if chatPage && width >= 544 && control is Choice { right -= 32 }
        else if projectsPage || sourcePage && control is SettingsSwitch { right -= 8 }
        else { right -= control is SettingsSwitch && controls.contains(where: { $0 is NSTextField }) ? 6 : 12 }
      }
      let wrapControls = !positions.isEmpty
        && (projectsPage && right - left < 170 || sourcePage && right - left < 120)
      let stacked = wrapControls || !controls.isEmpty && (general && width < 450
        || fontPickers && width < 585 || chatPage && width < 544 && controls.contains { $0 is Choice })
      let labelWidth = max(1, (stacked ? width - 16 : right) - left)
      let titleWidth = reset == nil ? labelWidth : max(1, labelWidth - 24)
      let lines = title.cell?.cellSize(
        forBounds: NSRect(x: 0, y: 0, width: titleWidth, height: 2000))
      let titleSize = max(titleHeight, ceil(lines?.height ?? 0))
      put(title, left, top, titleWidth, titleSize)
      var y = top + titleSize
      var multiline = false
      var helpHeight: CGFloat = 0
      if hasState {
        let height = ceil(state.cell?.cellSize(
          forBounds: NSRect(x: 0, y: 0, width: labelWidth, height: 2_000)).height ?? stateHeight)
        multiline = height > stateHeight + 3
        helpHeight = height
        let sourceLines = max(1, Int((CGFloat(height) / 15).rounded()))
        let descriptionHeight = sourcePage ? max(height, CGFloat(sourceLines * 18)) : max(stateHeight, height)
        if let helpLink {
          let linkWidth = helpLink.button.intrinsicContentSize.width
          if helpLink.x + linkWidth <= labelWidth {
            put(helpLink.button, left + helpLink.x - 2, y + (general ? 4 : 1), linkWidth, stateHeight)
          } else {
            put(helpLink.button, left - 2, y + height + 2, linkWidth, stateHeight)
            y += stateHeight
          }
        }
        let stateLeft: CGFloat = projectsPage || sourcePage ? 16 : left
        put(state, stateLeft, top + titleSize + (sourcePage ? 4 : general ? 5 : 2), labelWidth + left - stateLeft, descriptionHeight + (sourcePage ? 2 : 0))
        y += descriptionHeight + (sourcePage && multiline && icon.image == nil ? 3 : 2)
      }
      if let status { status.isHidden = status.stringValue.isEmpty }
      if let status, !status.stringValue.isEmpty {
        let bounds = NSRect(x: 0, y: 0, width: labelWidth, height: 2000)
        let height = max(stateHeight, ceil(status.cell?.cellSize(forBounds: bounds).height ?? stateHeight))
        y += 6
        put(status, left, y, labelWidth, height)
        y += height
      }
      let minimum: CGFloat
      if hasState {
        if chatPage { minimum = 49 + max(1, (helpHeight / 18).rounded()) * 18 }
        else if sourcePage && ["Linear", "Jira"].contains(name) { minimum = 68 }
        else if general && name == "Telemetry" { minimum = 60 }
        else if general && status?.stringValue.isEmpty == false { minimum = 90 }
        else if general && multiline { minimum = name == "Working section" ? 87 : 85 }
        else { minimum = general ? 67 : 68 }
      }
      else { minimum = general ? (controls.contains { $0 is Choice } ? 53 : 45) : 44 }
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
      let rowHeight = sourcePage
        ? max(minimum, y + top + extra - (hasState ? 1 : 0))
        : max(minimum, y + top + extra + (general && hasState && name != "Telemetry" ? 2 : 0))
      let titleY = (hasState || stacked ? top : (rowHeight - titleSize) / 2) + (general ? 1 : 0)
      put(title, left, titleY, titleWidth, titleSize)
      if let reset {
        let labelLength = (title.stringValue as NSString).size(withAttributes: [.font: title.font ?? NSFont.systemFont(ofSize: 13)]).width
        put(reset, left + min(titleWidth, ceil(labelLength)) + 4, titleY - 1, 20, 20)
      }
      if sourcePage {
        put(icon, 14, titleY, 22, 22)
        var x = left + ceil((name as NSString).size(withAttributes: [.font: title.font ?? .systemFont(ofSize: 14)]).width) + 8
        let headingEnd = left + titleWidth
        if let headingDetail {
          let measured = (headingDetail.stringValue as NSString).size(withAttributes: [.font: headingDetail.font ?? NSFont.monospacedSystemFont(ofSize: 11.5, weight: .regular)]).width
          let width = min(ceil(measured) + 8, max(0, headingEnd - x))
          put(headingDetail, x, titleY + 2, width, titleSize)
          x += width + 8
        }
        if let badge {
          badge.font = .systemFont(ofSize: 10.5, weight: .medium)
          let measured = (badge.stringValue as NSString).size(withAttributes: [.font: badge.font ?? NSFont.systemFont(ofSize: 10.5)]).width
          put(badge, x, titleY + 3, min(ceil(measured) + 8, max(0, headingEnd - x)), 16)
        }
      } else if general && icon.image != nil { put(icon, projectsPage ? 16 : 15, titleY + 3, projectsPage ? 12 : 10, projectsPage ? 12 : 10) }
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
        let detailWidth = max(1, width - left - 16)
        let size = detail.cell?.cellSize(
          forBounds: NSRect(x: 0, y: 0, width: detailWidth, height: 10_000))
        let detailHeight = max(stateHeight, ceil(size?.height ?? 0))
        y += 7
        put(detail, left, y, detailWidth, detailHeight)
        y += detailHeight
      }
      if let below {
        let height = below.fittingSize.height
        put(below, left, y + 8, max(0, width - left - 16), height)
        y += height + 8
      }
      return y + top
    }
  }
