import AppKit
import FoxKit

final class KeyboardShortcutDraft {
  var command: String
  var key: String
  var when: String
  var recording = false
  var error: String?
  /// Keys pressed that another command holds; the old keys stay until the person moves them.
  var clash: (key: String, rows: [KeyboardShortcutRows.Row])?
  let original: KeyboardShortcutRows.Row?

  init(_ row: KeyboardShortcutRows.Row? = nil, recording: Bool = false) {
    original = row
    command = row?.command ?? ""
    key = row?.isUnassigned == false ? row?.rule?.shortcut.source ?? "" : ""
    when = row?.isUnassigned == false ? row?.when ?? "" : ""
    self.recording = recording
  }

  var changedCondition: Bool { when != (original?.isUnassigned == false ? original?.when ?? "" : "") }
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
    if keyboardTargets.allSatisfy({ $0.server == nil }) { return "Connect a computer to change shortcuts." }
    if !keyboardEditable { return "This connection can show shortcuts but cannot change them." }
    return nil
  }

  func configureKeyboardSearch() {
    let field = shortcutSearch
    let style = workspace.s
    field.placeholderAttributedString = NSAttributedString(string: NativeStrings.text("Search shortcuts"), attributes: [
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
      choice.useSettingsStyle(s)
    }
    func textWidth(_ text: String) -> CGFloat {
      ceil((text as NSString).size(withAttributes: [.font: s.settingsRowFont]).width)
    }
    let projectWidth = project.titleWidth
    let hostWidth = host.titleWidth
    let join = NativeStrings.text(hostIndex == 0 ? "across" : "on")
    let joinWidth = textWidth(join) + 4
    let introWidth = textWidth(NativeStrings.text("Applying settings for")) + 4
    let stacked = width < introWidth + projectWidth + joinWidth + hostWidth + 50
    var x = SettingsMeasures.inset
    var y = SettingsMeasures.pageTop
    for (index, entry) in ([
      (s.label(NativeStrings.text("Applying settings for"), -2, s.muted), introWidth),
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
    y = keyboardHeading("Shortcuts", on: page, y: y, width: width)
    let controls = keyboardCard()
    let help = "Press the prefix in a terminal, then press a command key. Pause to see the keys."
    let selected = workspace.p.keyboardTerminalPrefix
    let prefix = Choice("Terminal prefix key", TerminalPrefixChoice.allCases.map(\.title), selected.title) { [weak self] value in
      guard let next = TerminalPrefixChoice.allCases.first(where: { $0.title == value }) else { return }
      self?.change { $0.keyboardTerminalPrefix = next }
    }
    prefix.shownTitle = selected.title
    prefix.useSettingsStyle(s)
    let prefixWidth = max(72, prefix.titleWidth)
    let name = s.label(NativeStrings.text("Terminal prefix key"), -2, s.text)
    let note = s.label(NativeStrings.text(help), -3, s.muted)
    let noteWidth = width - inset * 2 - prefixWidth - 16
    note.maximumNumberOfLines = 3
    note.lineBreakMode = .byWordWrapping
    note.cell?.wraps = true
    let nameHeight = ceil(name.intrinsicContentSize.height)
    let noteHeight = ceil(note.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: noteWidth, height: 400)).height ?? 16)
    let offersPrefix = workspace.owner?.offersTerminals != false
    let prefixHeight = offersPrefix ? max(SettingsMeasures.tallRow, nameHeight + noteHeight + 20) : 0
    let top = floor((prefixHeight - nameHeight - noteHeight - 2) / 2)
    if offersPrefix {
      controls.put(name, inset, top, noteWidth, nameHeight)
      controls.put(note, inset, top + nameHeight + 2, noteWidth, noteHeight)
      controls.put(prefix, width - inset - prefixWidth, floor((prefixHeight - SettingsMeasures.control) / 2), prefixWidth, SettingsMeasures.control)
      keyboardDivider(controls, y: prefixHeight, width: width)
    }
    let barY = prefixHeight + 11
    let buttonsY = barY + (compact ? 37 : 2)
    let add = SoftButton(NativeStrings.text("Add shortcut"), .second, style: s, height: 24) { [weak self] in self?.beginKeyboardEdit() }
    add.isEnabled = keyboardEditable && keyboardNewDraft == nil
    let addWidth = add.intrinsicContentSize.width
    let open = keyboardButton("", "doc.badge.gearshape") { [weak self] in
      self?.openSharedKeybindingsFile()
    }
    open.toolTip = NativeStrings.text("Open the shortcuts file")
    open.setAccessibilityLabel(NativeStrings.text("Open the shortcuts file"))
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
      let label = s.label(NativeStrings.text(message), -3, s.muted)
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
      search: shortcutSearch.stringValue, terminals: workspace.owner?.offersTerminals != false)
    let allRows = shortcutSearch.stringValue.isEmpty ? groups.flatMap(\.rows)
      : KeyboardShortcutRows.groups(config: keyboardConfig, send: workspace.p.effectiveSendShortcut, search: "",
        terminals: workspace.owner?.offersTerminals != false).flatMap(\.rows)
    var reveal: Surface?
    if keyboardLoading && keyboardConfig == nil {
      for height: CGFloat in [384, 288] {
        page.put(keyboardCard(), 0, y, width, height)
        y += height + SettingsMeasures.groupGap
      }
    } else {
      let bottom = window == nil || targetRow != nil ? CGFloat.infinity : scrollPosition.y + list.contentSize.height
      var waiting = groups[...]
      while let group = waiting.first, y < bottom {
        waiting.removeFirst()
        y = keyboardGroup(group, allRows: allRows, on: page, y: y, width: width, reveal: &reveal)
      }
      keyboardFill?.cancel()
      if !waiting.isEmpty {
        let start = y
        y += waiting.reduce(0) { $0 + 36 + SettingsMeasures.groupGap
          + CGFloat(KeyboardShortcutRows.byCommand($1.rows).count) * SettingsMeasures.row }
        keyboardFill = Task { [weak self, weak page, weak document] in
          var y = start
          for group in waiting {
            await Task.yield()
            guard let self, let page, !Task.isCancelled else { return }
            var reveal: Surface?
            y = keyboardGroup(group, allRows: allRows, on: page, y: y, width: width, reveal: &reveal)
          }
          page?.frame.size.height = y + 16
          document?.frame.size.height = y + 16
        }
      }
    }
    if groups.isEmpty && !keyboardLoading {
      let card = keyboardCard()
      let empty = s.label(NativeStrings.text("No shortcut matches your search."), -2, s.muted)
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

  private func keyboardGroup(
    _ group: KeyboardShortcutRows.Group, allRows: [KeyboardShortcutRows.Row], on page: Surface, y: CGFloat, width: CGFloat,
    reveal: inout Surface?
  ) -> CGFloat {
    let y = keyboardHeading(group.title, on: page, y: y, width: width)
    let card = keyboardCard()
    var offset: CGFloat = 0
    for rows in KeyboardShortcutRows.byCommand(group.rows) {
      let editing = rows.first { row in
        keyboardDraft.map { $0.original?.command == row.command && $0.original?.when == row.when
          && $0.original?.rule?.shortcut.source == row.rule?.shortcut.source } == true
      }
      if let draft = keyboardDraft, editing != nil {
        if offset > 0 { keyboardDivider(card, y: offset, width: width) }
        offset += keyboardEditor(draft, in: card, y: offset, width: width)
      }
      let others = rows.filter { row in
        editing == nil || row.when != editing?.when || row.rule?.shortcut.source != editing?.rule?.shortcut.source
      }
      guard !others.isEmpty else { continue }
      if offset > 0 { keyboardDivider(card, y: offset, width: width) }
      let item = keyboardRow(others, allRows: allRows, width: width)
      card.put(item, 0, offset, width, item.frame.height)
      if targetRow == rows[0].label, reveal == nil { reveal = item }
      offset += item.frame.height
    }
    page.put(card, 0, y, width, offset)
    return y + offset + SettingsMeasures.groupGap
  }

  private func keyboardRow(_ rows: [KeyboardShortcutRows.Row], allRows: [KeyboardShortcutRows.Row], width: CGFloat) -> Surface {
    let s = workspace.s
    let item = KeyboardRowSurface()
    let inset = SettingsMeasures.inset
    let row = rows[0]
    let title = NativeStrings.text(row.label)
    let keys = rows.map { row in
      let key = KeyboardKeyMarks(style: s, marks: row.keyMarks)
      key.run = { [weak self] in self?.beginKeyboardEdit(row, recording: true) }
      key.isEnabled = keyboardEditable
      key.setAccessibilityLabel(row.isUnassigned ? NativeStrings.text("Unassigned") : row.keyMarks.joined(separator: " "))
      key.toolTip = row.whenWords.map { NativeStrings.text("Works") + " " + $0 } ?? NativeStrings.text("Works everywhere")
      return key
    }
    let keysWidth = keys.reduce(-10) { $0 + $1.intrinsicContentSize.width + 10 }
    let label = s.label(title, -2, s.text)
    label.toolTip = row.command
    let changed = rows.filter { $0.source == .custom && !$0.isUnassigned }
    let words = changed.compactMap(\.whenWords).first
    let source = rows.first { $0.source != .standard }?.source
    let badge = source.map { s.label(NativeStrings.text($0.rawValue), -4, s.muted, .medium) }
    let badgeWidth = badge.map { ceil($0.intrinsicContentSize.width) + 14 } ?? 0
    let labelWidth = ceil(label.intrinsicContentSize.width) + 6
    let below = inset * 2 + labelWidth + badgeWidth + keysWidth + 78 > width
    let line = words == nil ? SettingsMeasures.row : SettingsMeasures.tallRow
    let height = below ? line + 28 : line
    item.frame.size.height = height
    item.identifier = NSUserInterfaceItemIdentifier(row.command)
    let titleLimit = width - inset * 2 - (below ? 60 : keysWidth + 70)
    let labelHeight = ceil(label.intrinsicContentSize.height)
    let labelY = words == nil ? floor((SettingsMeasures.row - labelHeight) / 2) : 8
    item.put(label, inset, labelY, min(titleLimit - badgeWidth, labelWidth), labelHeight)
    if let badge {
      badge.alignment = .center
      badge.paint(s.settingsControlFill, s.corner(8), s.settingsContrastEdge)
      item.put(badge, label.frame.maxX + 8, labelY + floor((labelHeight - 16) / 2), badgeWidth, 16)
    }
    if let words {
      let note = s.label(NativeStrings.text("Works") + " " + words, -3, s.muted)
      item.put(note, inset, labelY + labelHeight + 2, titleLimit, ceil(note.intrinsicContentSize.height))
    }
    let keyY = below ? line - 4 : floor((height - 24) / 2)
    var keyX = below ? inset : width - inset - keysWidth
    let keysStart = keyX
    for key in keys {
      item.put(key, keyX, keyY, key.intrinsicContentSize.width, 24)
      keyX += key.intrinsicContentSize.width + 10
    }
    if keyboardEditable {
      let actions = keyboardButton("", "ellipsis") {}
      actions.setAccessibilityLabel(NativeStrings.text("Actions for") + " " + title)
      let menu = NSMenu()
      menu.appearance = workspace.appearance
      for row in rows {
        let target = rows.count == 1 ? menu : NSMenu()
        if target !== menu {
          let entry = NSMenuItem(title: row.keyMarks.joined(), action: nil, keyEquivalent: "")
          menu.addItem(entry)
          menu.setSubmenu(target, for: entry)
        }
        target.chatAction(NativeStrings.text("Change keys")) { [weak self] in self?.beginKeyboardEdit(row, recording: true) }
        if !row.isUnassigned {
          target.chatAction(NativeStrings.text("Works when…")) { [weak self] in self?.beginKeyboardEdit(row) }
        }
        for action in row.actions {
          target.chatAction(NativeStrings.text(action)) { [weak self] in self?.performKeyboardAction(action, row: row) }
        }
      }
      actions.run = { [weak actions] in
        guard let actions else { return }
        menu.popUp(positioning: nil, at: .zero, in: actions)
      }
      item.menu = menu
      item.quiet.append(actions)
      item.put(actions, below ? width - 38 : keysStart - 30, below ? labelY - 3 : keyY, 24, 24)
    }
    let conflicts = Set(rows.filter { !$0.isUnassigned }.flatMap { row in
      row.rule.map { KeyboardShortcutRows.conflictLabels(for: $0.shortcut.source, when: row.when, excluding: row, rows: allRows) } ?? []
    }).subtracting([row.label]).sorted()
    if !conflicts.isEmpty {
      let warning = NSImageView(image: s.symbol("exclamationmark.triangle") ?? NSImage())
      warning.contentTintColor = s.amber
      warning.toolTip = NativeStrings.text("Same keys as") + " " + conflicts.map(NativeStrings.text).joined(separator: ", ")
      warning.setAccessibilityLabel(warning.toolTip)
      item.put(warning, below ? width - 60 : keysStart - 53, below ? labelY + 1 : keyY + 4, 15, 15)
    }
    item.hideQuiet()
    return item
  }

  private func keyboardHeading(_ title: String, on page: Surface, y: CGFloat, width: CGFloat) -> CGFloat {
    let label = workspace.s.label(NativeStrings.text(title), 0, workspace.s.text, .semibold)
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

final class KeyboardRowSurface: Surface {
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

final class KeyboardKeyMarks: ActionButton {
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
  private let empty = NativeStrings.text("Unassigned")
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
