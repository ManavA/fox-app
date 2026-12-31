import AppKit
import FoxKit

final class KeyboardShortcutDraft {
  var command: String
  var key: String
  var when: String
  var recording = false
  var error: String?
  let original: KeyboardShortcutRows.Row?

  init(_ row: KeyboardShortcutRows.Row? = nil, recording: Bool = false) {
    original = row
    command = row?.command ?? ""
    key = row?.isUnassigned == false ? row?.rule?.shortcut.source ?? "" : ""
    when = row?.isUnassigned == false ? row?.when ?? "" : ""
    self.recording = recording
  }
}

protocol KeyboardSettingsHost: Sendable {
  func settingsKeybindings() async throws -> SettingsKeybindings
  func saveSettingsKeybinding(_ target: SettingsKeybindings.Target, replacing: SettingsKeybindings.Target?) async throws
  func removeSettingsKeybinding(_ target: SettingsKeybindings.Target) async throws
  func openSettingsKeybindings(_ path: String, editor: String) async throws
}

extension RemoteServer: KeyboardSettingsHost {}

struct KeyboardEnvironment {
  let id: String
  let name: String
  let server: (any KeyboardSettingsHost)?
  let permissions: Set<String>
}

extension Settings {
  var keyboardEnvironments: [KeyboardEnvironment] {
    if let keyboardHostFixtures { return keyboardHostFixtures }
    let owner = workspace.owner
    let current = owner?.destination
    let primary = KeyboardEnvironment(
      id: current?.environmentID ?? "", name: current?.base.host ?? "Connected computer",
      server: workspace.connected ? workspace.server as? RemoteServer : nil,
      permissions: workspace.permissions)
    guard let root = owner?.root else { return [primary] }
    return [primary] + root.pairedEnvironments.filter { $0.environmentID != current?.environmentID }.map {
      KeyboardEnvironment(id: $0.environmentID, name: $0.base.host ?? $0.environmentID,
        server: root.pairedPermissions[$0.environmentID] == nil ? nil : root.pairedServers[$0.environmentID],
        permissions: root.pairedPermissions[$0.environmentID] ?? [])
    }
  }

  var keyboardTargets: [KeyboardEnvironment] {
    let environments = keyboardEnvironments
    if let keyboardEnvironment { return environments.filter { $0.id == keyboardEnvironment } }
    return environments.filter { $0.server != nil }
  }

  var keyboardConfig: SettingsKeybindings? {
    let primary = keyboardEnvironments.first?.id
    guard let keyboardEnvironment, keyboardEnvironment != primary else { return workspace.sharedKeybindings }
    return keyboardConfigs[keyboardEnvironment]
  }

  var keyboardEditable: Bool {
    keyboardProject == nil && !keyboardLoading && !keyboardTargets.isEmpty
      && keyboardTargets.allSatisfy { $0.server != nil && $0.permissions.contains("settings:write") }
  }

  var keyboardAccessMessage: String? {
    if keyboardProject != nil { return "Applies to the whole computer. Select All projects to change it." }
    if keyboardLoading { return "Loading…" }
    if keyboardTargets.allSatisfy({ $0.server == nil }) { return "Connect a computer to change keybindings." }
    if !keyboardEditable { return "This connection can view keybindings but cannot change them." }
    return nil
  }

  func configureKeyboardSearch() {
    let field = shortcutSearch
    let style = workspace.s
    field.placeholderAttributedString = NSAttributedString(string: "Search keybindings", attributes: [
      .font: style.settingsRowFont, .foregroundColor: style.muted,
    ])
    field.font = style.settingsRowFont
    field.textColor = style.text
    field.isBezeled = false
    field.drawsBackground = false
    field.focusRingType = .none
    field.paint(style.settingsControlFill, style.corner(14), style.settingsContrastEdge)
  }

  private func scopeControls(_ card: Surface, width: CGFloat) -> CGFloat {
    let s = workspace.s
    let hosts = keyboardEnvironments
    let hostTitles = ["All computers"] + distinctDisplayNames(hosts.map(\.name))
    let hostIndex = hosts.firstIndex { $0.id == keyboardEnvironment }.map { $0 + 1 } ?? 0
    let owner = workspace.owner
    let projects = if let keyboardEnvironment, keyboardEnvironment != hosts.first?.id {
      owner?.root.workspace.pairedProjectShells[keyboardEnvironment]?.1.projects ?? []
    } else {
      workspace.ownShell.projects
    }
    let projectTitles = ["All projects"] + distinctDisplayNames(projects.map(\.name))
    let projectIndex = projects.firstIndex { $0.id == keyboardProject }.map { $0 + 1 } ?? 0
    let project = Choice("Project", projectTitles, projectTitles[projectIndex]) { [weak self] title in
      guard let self, let index = projectTitles.firstIndex(of: title) else { return }
      keyboardProject = index == 0 ? nil : projects[index - 1].id
      keyboardDraft = nil
      keyboardNewDraft = nil
      filterShortcuts()
    }
    let host = Choice("Computer", hostTitles, hostTitles[hostIndex]) { [weak self] title in
      guard let self, let index = hostTitles.firstIndex(of: title) else { return }
      keyboardEnvironment = index == 0 ? nil : hosts[index - 1].id
      keyboardProject = nil
      keyboardDraft = nil
      keyboardNewDraft = nil
      keybindingsError = nil
      loadSharedKeybindings()
      filterShortcuts()
    }
    for (choice, title) in [(project, projectTitles[projectIndex]), (host, hostTitles[hostIndex])] {
      choice.shownTitle = title
      choice.useSettingsStyle(s, general: true)
    }
    func textWidth(_ text: String) -> CGFloat {
      ceil((text as NSString).size(withAttributes: [.font: s.settingsRowFont]).width)
    }
    let projectWidth = textWidth(projectTitles[projectIndex]) + 42
    let hostWidth = textWidth(hostTitles[hostIndex]) + 42
    let join = hostIndex == 0 ? "across" : "on"
    let joinWidth = textWidth(join) + 4
    let introWidth = textWidth("Applying settings for") + 4
    let stacked = width < introWidth + projectWidth + joinWidth + hostWidth + 50
    var x = SettingsMeasures.inset
    var y = SettingsMeasures.pageTop
    for (index, entry) in ([
      (s.label("Applying settings for", -2, s.muted), introWidth),
      (project, projectWidth),
      (s.label(join, -2, s.muted), joinWidth),
      (host, hostWidth),
    ] as [(NSView, CGFloat)]).enumerated() {
      if stacked && index == 2 { x = SettingsMeasures.inset; y += 34 }
      let (view, length) = entry
      let text = view is NSTextField
      let tall = text ? ceil(view.intrinsicContentSize.height) : SettingsMeasures.control
      card.put(view, x, y + floor((SettingsMeasures.control - tall) / 2), min(length, max(1, width - x - 12)), tall)
      x += length + 6
    }
    return y + SettingsMeasures.control
  }

  func renderKeyboardPage(in list: NSScrollView, document: Surface) {
    let s = workspace.s
    let viewport = max(320, list.contentSize.width)
    let inset = SettingsMeasures.inset
    let width = min(SettingsMeasures.column, viewport - SettingsMeasures.pageSides * 2)
    let leading = floor((viewport - width) / 2)
    let scrollPosition = list.contentView.bounds.origin
    let page = Surface()
    for view in document.subviews where view !== shortcutSearch { view.removeFromSuperview() }
    var y = scopeControls(page, width: width) + 24
    let compact = width < 490
    y = keyboardHeading("Keybindings", on: page, y: y, width: width)
    let controls = keyboardCard()
    let help = "Press the prefix in a terminal, then press a command key. Pause to see the keys."
    let selected = workspace.p.keyboardTerminalPrefix
    let prefix = Choice("Terminal prefix key", TerminalPrefixChoice.allCases.map(\.title), selected.title) { [weak self] value in
      guard let next = TerminalPrefixChoice.allCases.first(where: { $0.title == value }) else { return }
      self?.change { $0.keyboardTerminalPrefix = next }
    }
    prefix.shownTitle = selected.title
    prefix.useSettingsStyle(s, general: true)
    let prefixWidth = max(72, prefix.titleWidth)
    let name = s.label("Terminal prefix key", -2, s.text)
    let note = s.label(help, -3, s.muted)
    let noteWidth = width - inset * 2 - prefixWidth - 16
    note.maximumNumberOfLines = 3
    note.lineBreakMode = .byWordWrapping
    note.cell?.wraps = true
    let nameHeight = ceil(name.intrinsicContentSize.height)
    let noteHeight = ceil(note.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: noteWidth, height: 400)).height ?? 16)
    let prefixHeight = max(SettingsMeasures.tallRow, nameHeight + noteHeight + 20)
    let top = floor((prefixHeight - nameHeight - noteHeight - 2) / 2)
    controls.put(name, inset, top, noteWidth, nameHeight)
    controls.put(note, inset, top + nameHeight + 2, noteWidth, noteHeight)
    controls.put(prefix, width - inset - prefixWidth, floor((prefixHeight - SettingsMeasures.control) / 2), prefixWidth, SettingsMeasures.control)
    keyboardDivider(controls, y: prefixHeight, width: width)
    let barY = prefixHeight + 11
    let buttonsY = barY + (compact ? 37 : 2)
    let add = SoftButton("Add keybinding", .second, style: s, height: 24) { [weak self] in self?.beginKeyboardEdit() }
    add.isEnabled = keyboardEditable && keyboardNewDraft == nil
    let addWidth = add.intrinsicContentSize.width
    let open = keyboardButton("", "doc.badge.gearshape") { [weak self] in
      self?.openSharedKeybindingsFile()
    }
    open.toolTip = "Open keybindings.json"
    open.setAccessibilityLabel("Open keybindings.json")
    open.isEnabled = keyboardTargetForFile != nil && keyboardConfig?.keybindingsConfigPath != nil
      && keyboardConfig?.availableEditors?.isEmpty == false
    controls.put(open, width - inset - 26, buttonsY - 1, 26, 26)
    controls.put(add, width - inset - 34 - addWidth, buttonsY, addWidth, 24)
    let controlsHeight = barY + (compact ? 72 : 39)
    page.put(controls, 0, y, width, controlsHeight)
    let searchY = y + barY
    y += controlsHeight + 24
    var messages = [String]()
    if let message = keyboardAccessMessage { messages.append(message) }
    messages += ([keybindingsError].compactMap { $0 } + (keyboardConfig?.issues ?? []).map(\.message)).prefix(5)
    for message in messages {
      let label = s.label(message, -3, s.muted)
      label.maximumNumberOfLines = 0
      label.lineBreakMode = .byWordWrapping
      let height = ceil(label.cell?.cellSize(
        forBounds: NSRect(x: 0, y: 0, width: width - inset * 2, height: 400)).height ?? 18)
      page.put(label, inset, y - 10, width - inset * 2, height)
      y += height + 8
    }
    if let draft = keyboardNewDraft {
      let card = keyboardCard()
      let height = keyboardEditor(draft, in: card, y: 0, width: width)
      page.put(card, 0, y, width, height)
      y += height + 24
    }

    let groups = KeyboardShortcutRows.groups(config: keyboardConfig, send: workspace.p.effectiveSendShortcut,
      search: shortcutSearch.stringValue)
    let allRows = shortcutSearch.stringValue.isEmpty ? groups.flatMap(\.rows)
      : KeyboardShortcutRows.groups(config: keyboardConfig, send: workspace.p.effectiveSendShortcut, search: "").flatMap(\.rows)
    var reveal: Surface?
    if keyboardLoading && keyboardConfig == nil {
      for height: CGFloat in [384, 288] {
        page.put(keyboardCard(), 0, y, width, height)
        y += height + SettingsMeasures.groupGap
      }
    } else {
      for group in groups {
        y = keyboardHeading(group.title, on: page, y: y, width: width)
        let card = keyboardCard()
        var offset: CGFloat = 0
        for row in group.rows {
          if offset > 0 { keyboardDivider(card, y: offset, width: width) }
          if let draft = keyboardDraft, draft.original?.command == row.command,
            draft.original?.rule?.shortcut.source == row.rule?.shortcut.source, draft.original?.when == row.when {
            offset += keyboardEditor(draft, in: card, y: offset, width: width)
          } else {
            let item = keyboardRow(row, allRows: allRows, width: width)
            card.put(item, 0, offset, width, item.frame.height)
            if targetRow == row.label, reveal == nil { reveal = item }
            offset += item.frame.height
          }
        }
        page.put(card, 0, y, width, offset)
        y += offset + SettingsMeasures.groupGap
      }
    }
    if groups.isEmpty && !keyboardLoading {
      let card = keyboardCard()
      let empty = s.label("No keybindings match your search.", -2, s.muted)
      empty.alignment = .center
      card.put(empty, 16, 40, width - 32, 32)
      page.put(card, 0, y, width, 112)
      y += 144
    }
    page.frame = NSRect(x: leading, y: 0, width: width, height: y + 16)
    document.addSubview(page, positioned: .below, relativeTo: shortcutSearch.superview == nil ? nil : shortcutSearch)
    if shortcutSearch.superview == nil { document.addSubview(shortcutSearch) }
    shortcutSearch.frame = NSRect(x: leading + inset, y: searchY,
      width: width - (compact ? inset * 2 : inset * 2 + 46 + addWidth), height: 28)
    document.setFrameSize(NSSize(width: viewport, height: y + 16))
    if let reveal {
      reveal.scrollToVisible(reveal.bounds.insetBy(dx: 0, dy: -60))
      reveal.lightOnce(s)
      targetRow = nil
    } else {
      list.contentView.scroll(to: list.contentView.constrainBoundsRect(
        NSRect(origin: scrollPosition, size: list.contentView.bounds.size)).origin)
      list.reflectScrolledClipView(list.contentView)
    }
  }

  private func keyboardRow(_ row: KeyboardShortcutRows.Row, allRows: [KeyboardShortcutRows.Row], width: CGFloat) -> Surface {
    let s = workspace.s
    let item = KeyboardRowSurface()
    let inset = SettingsMeasures.inset
    let compact = width < 420
    let always = row.when.isEmpty || row.isUnassigned || row.source == .standard
    let marks = row.keyMarks
    let key = KeyboardKeyMarks(style: s, marks: marks)
    let keySize = key.intrinsicContentSize
    let line = always ? SettingsMeasures.row : SettingsMeasures.tallRow
    let height = compact ? line + 28 : line
    let keyY = compact ? line - 4 : floor((height - keySize.height) / 2)
    item.frame.size.height = height
    item.identifier = NSUserInterfaceItemIdentifier(row.command)
    let label = s.label(row.label, -2, s.text)
    label.toolTip = row.command
    let titleLimit = compact ? width - inset * 2 : width - inset * 2 - keySize.width - 70
    let badge = row.source == .standard ? nil : s.label(row.source.rawValue, -4, s.muted, .medium)
    let badgeWidth = badge.map { ceil($0.intrinsicContentSize.width) + 14 } ?? 0
    let labelWidth = min(titleLimit - (badge == nil ? 0 : badgeWidth + 8), ceil(label.intrinsicContentSize.width) + 6)
    let labelHeight = ceil(label.intrinsicContentSize.height)
    let labelY = always ? floor((SettingsMeasures.row - labelHeight) / 2) : 8
    item.put(label, inset, labelY, labelWidth, labelHeight)
    let labelEnd = inset + labelWidth + 8
    if let badge {
      badge.alignment = .center
      badge.paint(s.settingsControlFill, s.corner(8), s.settingsContrastEdge)
      item.put(badge, labelEnd, labelY + floor((labelHeight - 16) / 2), badgeWidth, 16)
    }
    if row.isUnassigned {
      label.toolTip = "No keyboard shortcut assigned. Click Unassigned to set one."
    } else {
      let condition = row.when.isEmpty ? "Always" : row.when
      let when = keyboardButton(condition) { [weak self] in self?.beginKeyboardEdit(row) }
      when.alignment = .left
      let mono = NSFont.monospacedSystemFont(ofSize: 11, weight: .regular)
      when.font = mono
      when.attributedTitle = NSAttributedString(string: condition, attributes: [.font: mono, .foregroundColor: s.muted])
      let still = s.label(condition, -4, s.muted)
      still.font = mono
      still.toolTip = "When: " + condition
      when.toolTip = "When: " + condition
      when.isEnabled = keyboardEditable
      when.setAccessibilityLabel("Edit when clause for " + row.label)
      let size = min(when.intrinsicContentSize.width + 2, titleLimit)
      if always {
        item.quiet.append(when)
        let start = labelEnd + (badge == nil ? 0 : badgeWidth + 8)
        item.put(when, start, labelY + 1, max(0, min(size, titleLimit + inset - start)), labelHeight)
      } else {
        let word = s.label("When", -3, s.muted)
        let wide = ceil(word.intrinsicContentSize.width) + 5
        item.put(word, inset, labelY + labelHeight + 2, wide, ceil(word.intrinsicContentSize.height))
        item.put(keyboardEditable ? when : still, inset + wide + 3, labelY + labelHeight + 2, min(size + 6, titleLimit - wide), 16)
      }
    }

    key.run = { [weak self] in self?.beginKeyboardEdit(row, recording: true) }
    key.isEnabled = keyboardEditable
    key.setAccessibilityLabel(row.isUnassigned ? "Unassigned" : marks.joined(separator: " "))
    key.toolTip = "Edit keys for " + row.label
    let keyX = compact ? inset : width - inset - keySize.width
    item.put(key, keyX, keyY, keySize.width, keySize.height)
    if !row.actions.isEmpty && keyboardEditable {
      let actions = keyboardButton("", "ellipsis") {}
      actions.setAccessibilityLabel("Actions for " + row.label)
      let menu = NSMenu()
      menu.appearance = workspace.appearance
      for action in row.actions {
        menu.chatAction(action) { [weak self] in self?.performKeyboardAction(action, row: row) }
      }
      actions.run = { [weak actions] in
        guard let actions else { return }
        menu.popUp(positioning: nil, at: .zero, in: actions)
      }
      item.menu = menu
      item.quiet.append(actions)
      item.put(actions, compact ? width - 38 : keyX - 30, keyY, 24, 24)
    }
    if let rule = row.rule, !row.isUnassigned {
      let conflicts = KeyboardShortcutRows.conflictLabels(for: rule.shortcut.source,
        when: row.when, excluding: row, rows: allRows)
      if !conflicts.isEmpty {
        let warning = NSImageView(image: s.symbol("exclamationmark.triangle") ?? NSImage())
        warning.contentTintColor = s.amber
        warning.toolTip = "Conflicts with " + conflicts.joined(separator: ", ")
        warning.setAccessibilityLabel(warning.toolTip)
        item.put(warning, compact ? width - 60 : keyX - 53, keyY + 4, 15, 15)
      }
    }
    item.hideQuiet()
    return item
  }

  private func keyboardHeading(_ title: String, on page: Surface, y: CGFloat, width: CGFloat) -> CGFloat {
    let label = workspace.s.label(title, 0, workspace.s.text, .semibold)
    let height = ceil(label.intrinsicContentSize.height)
    page.put(label, SettingsMeasures.inset, y, width - SettingsMeasures.inset * 2, height)
    return y + height + SettingsMeasures.titleGap
  }

  func keyboardCard() -> Surface {
    let card = Surface()
    workspace.s.settingsCard(card)
    card.layer?.masksToBounds = true
    return card
  }

  func keyboardDivider(_ parent: Surface, y: CGFloat, width: CGFloat) {
    let divider = Surface()
    divider.paint(workspace.s.settingsContrastEdge ?? workspace.s.softLine)
    parent.put(divider, SettingsMeasures.inset, y, width - SettingsMeasures.inset * 2, 1)
  }

  func keyboardButton(_ title: String, _ symbol: String? = nil, bordered: Bool = false,
    trailing: Bool = false, _ run: @escaping () -> Void) -> ActionButton {
    let s = workspace.s
    let button = s.button(title, symbol, run)
    button.isBordered = false
    button.font = s.font(-2, .medium)
    if symbol != nil, !title.isEmpty {
      button.imagePosition = trailing ? .imageTrailing : .imageLeading
      let text = trailing ? title + "  " : "  " + title
      button.attributedTitle = NSAttributedString(string: text, attributes: [
        .font: button.font!, .foregroundColor: s.text,
      ])
    }
    button.setChromeFocus(s.accent)
    if bordered {
      button.paint(s.settingsControlFill, s.corner(13), s.settingsContrastEdge)
      if symbol != nil && !title.isEmpty { button.alignment = .center }
    }
    return button
  }
}

private final class KeyboardRowSurface: Surface {
  /// Controls that show while the pointer or the focus is on the row.
  var quiet: [ActionButton] = []
  private var inside = false

  func hideQuiet() {
    for control in quiet {
      control.alphaValue = 0
      control.responderChanged = { [weak self, weak control] focused in
        control?.alphaValue = focused || self?.inside == true ? 1 : 0
      }
    }
  }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    for area in trackingAreas where area.owner === self { removeTrackingArea(area) }
    if !quiet.isEmpty {
      addTrackingArea(NSTrackingArea(rect: .zero, options: [.activeInKeyWindow, .inVisibleRect, .mouseEnteredAndExited], owner: self))
    }
  }

  override func mouseEntered(with event: NSEvent) {
    inside = true
    quiet.forEach { $0.alphaValue = 1 }
  }
  override func mouseExited(with event: NSEvent) {
    inside = false
    for control in quiet where window?.firstResponder !== control { control.alphaValue = 0 }
  }
}

private final class KeyboardKeyMarks: ActionButton {
  private let style: Style
  private let marks: [String]

  init(style: Style, marks: [String]) {
    self.style = style
    self.marks = marks
    super.init(frame: .zero)
    title = ""
    isBordered = false
    target = self
    action = #selector(invoke)
    setChromeFocus(style.accent)
  }

  required init?(coder: NSCoder) { fatalError() }

  private var attrs: [NSAttributedString.Key: Any] {
    [.font: style.font(-3, .medium), .foregroundColor: marks.isEmpty ? style.muted : style.text]
  }
  private var widths: [CGFloat] { marks.map { max(24, ceil(($0 as NSString).size(withAttributes: attrs).width) + 13) } }
  private let empty = "Unassigned"
  override var intrinsicContentSize: NSSize {
    let width = marks.isEmpty ? ceil((empty as NSString).size(withAttributes: attrs).width) + 4
      : widths.reduce(0, +) + CGFloat(max(0, marks.count - 1) * 4)
    return NSSize(width: width, height: 24)
  }

  override func draw(_ dirtyRect: NSRect) {
    super.draw(dirtyRect)
    if marks.isEmpty {
      let size = (empty as NSString).size(withAttributes: attrs)
      (empty as NSString).draw(at: NSPoint(x: bounds.maxX - size.width, y: (bounds.height - size.height) / 2), withAttributes: attrs)
      return
    }
    var x: CGFloat = 0
    let radius = style.corner(6)
    for (mark, width) in zip(marks, widths) {
      style.canvas.mixed(toward: style.dark ? NSColor(rgb: 0) : style.text, amount: style.dark ? 0.5 : 0.24).setFill()
      NSBezierPath(roundedRect: NSRect(x: x, y: 1, width: width, height: 23), xRadius: radius, yRadius: radius).fill()
      style.canvas.mixed(toward: style.dark ? style.text : NSColor(rgb: 0xffffff), amount: style.dark ? 0.17 : 0.85).setFill()
      NSBezierPath(roundedRect: NSRect(x: x, y: 1, width: width, height: 21), xRadius: radius, yRadius: radius).fill()
      (style.settingsContrastEdge ?? style.text.withAlphaComponent(style.dark ? 0.12 : 0.16)).setStroke()
      NSBezierPath(roundedRect: NSRect(x: x + 0.5, y: 1.5, width: width - 1, height: 20),
        xRadius: max(0, radius - 0.5), yRadius: max(0, radius - 0.5)).stroke()
      let size = (mark as NSString).size(withAttributes: attrs)
      (mark as NSString).draw(at: NSPoint(x: x + (width - size.width) / 2, y: 1 + (21 - size.height) / 2), withAttributes: attrs)
      x += width + 4
    }
  }
}
