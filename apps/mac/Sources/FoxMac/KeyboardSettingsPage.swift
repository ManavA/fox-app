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
      .font: style.font(-1), .foregroundColor: style.muted,
    ])
    field.font = style.font(-1)
    field.textColor = style.text
    field.isBezeled = false
    field.drawsBackground = false
    field.focusRingType = .none
    let fill = style.dark ? style.panel.mixed(toward: style.text, amount: 0.13) : style.canvas
    field.paint(fill, style.corner(8), style.muted.withAlphaComponent(0.72))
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
      ceil((text as NSString).size(withAttributes: [.font: s.font(-1)]).width)
    }
    let projectWidth = max(113, textWidth(projectTitles[projectIndex]) + 46)
    let hostWidth = max(148, textWidth(hostTitles[hostIndex]) + 46)
    let join = hostIndex == 0 ? "across" : "on"
    let joinWidth = max(hostIndex == 0 ? 42 : 19, textWidth(join) + 2)
    let introWidth = max(136, textWidth("Applying settings for") + 4)
    let stacked = width < introWidth + projectWidth + joinWidth + hostWidth + 50
    var x: CGFloat = 16
    var y: CGFloat = 24
    for (index, entry) in ([
      (s.label("Applying settings for", -1, s.muted), introWidth),
      (project, projectWidth),
      (s.label(join, -1, s.muted), joinWidth),
      (host, hostWidth),
    ] as [(NSView, CGFloat)]).enumerated() {
      if stacked && index == 2 { x = 16; y += 36 }
      let (view, length) = entry
      let text = view is NSTextField
      card.put(view, x - (text ? 2 : 0), y + (text ? 3 : 0),
        min(length + (text ? 12 : 0), max(1, width - x - 16)), 28)
      x += length + 6
    }
    return y - 24
  }

  func renderKeyboardPage(in list: NSScrollView, document: Surface) {
    let s = workspace.s
    let viewport = max(320, list.contentSize.width)
    let width = min(778, viewport - 60)
    let leading = floor((viewport - width) / 2)
    let scrollPosition = list.contentView.bounds.origin
    let page = Surface()
    for view in document.subviews where view !== shortcutSearch { view.removeFromSuperview() }
    let scopeOffset = scopeControls(page, width: width)
    let compact = width < 490
    let controlsTop = 122 + scopeOffset
    let searchOffset: CGFloat = compact ? 80 : 0
    page.put(s.label("Keybindings", 1, s.text, .semibold), 15, 89 + scopeOffset, width - 32, 25)
    let controls = keyboardCard()
    page.put(controls, 0, controlsTop, width, 127 + searchOffset)
    controls.put(s.label("Terminal prefix key", -1, s.text, .regular), 15, 13, compact ? width - 32 : width - 220, 21)
    let help = s.label("Press the prefix in a terminal, then press a command key. Pause to see the keys.", -3, s.muted)
    let helpWidth = compact ? width - 32 : width - 200
    let helpWraps = compact || help.intrinsicContentSize.width > helpWidth
    if helpWraps {
      help.maximumNumberOfLines = 2
      help.lineBreakMode = .byWordWrapping
    }
    controls.put(help, 15, helpWraps && !compact ? 34 : 37, helpWidth, helpWraps ? compact ? 34 : 30 : 19)
    let selected = workspace.p.keyboardTerminalPrefix
    let prefix = Choice("Terminal prefix key", TerminalPrefixChoice.allCases.map(\.title), selected.title) { [weak self] value in
      guard let next = TerminalPrefixChoice.allCases.first(where: { $0.title == value }) else { return }
      self?.change { $0.keyboardTerminalPrefix = next }
    }
    prefix.shownTitle = selected.title
    prefix.useSettingsStyle(s, general: true)
    controls.put(prefix, compact ? 16 : width - 176, compact ? 75 : 20, 160, 28)
    keyboardDivider(controls, y: compact ? 111 : 67, width: width)
    let buttonsY: CGFloat = compact ? 163 : 81
    let add = keyboardButton("", bordered: true) { [weak self] in
      self?.beginKeyboardEdit()
    }
    add.isEnabled = keyboardEditable && keyboardNewDraft == nil
    add.setAccessibilityLabel("Add keybinding")
    let plus = NSImageView(image: s.symbol("plus", size: 14) ?? NSImage())
    plus.contentTintColor = s.muted
    plus.setAccessibilityElement(false)
    let addLabel = s.label("Add keybinding", -1, add.isEnabled ? s.text : s.muted)
    addLabel.setAccessibilityElement(false)
    add.put(plus, 10, 9, 14, 14)
    let addWidth = max(151, ceil(addLabel.intrinsicContentSize.width) + 38)
    add.put(addLabel, 28, 6, addWidth - 32, 21)
    controls.put(add, width - 57 - addWidth, buttonsY, addWidth, 32)
    let open = keyboardButton("", "doc.badge.gearshape", bordered: true) { [weak self] in
      self?.openSharedKeybindingsFile()
    }
    open.toolTip = "Open keybindings.json"
    open.setAccessibilityLabel("Open keybindings.json")
    open.isEnabled = keyboardTargetForFile != nil && keyboardConfig?.keybindingsConfigPath != nil
      && keyboardConfig?.availableEditors?.isEmpty == false
    controls.put(open, width - 49, buttonsY, 32, 32)

    var y: CGFloat = 280 + scopeOffset + searchOffset
    var messages = [String]()
    if let message = keyboardAccessMessage { messages.append(message) }
    messages += ([keybindingsError].compactMap { $0 } + (keyboardConfig?.issues ?? []).map(\.message)).prefix(5)
    for message in messages {
      let label = s.label(message, -2, s.muted)
      label.maximumNumberOfLines = 0
      label.lineBreakMode = .byWordWrapping
      let height = max(24, ceil(label.cell?.cellSize(
        forBounds: NSRect(x: 0, y: 0, width: width - 32, height: 400)).height ?? 24))
      page.put(label, 16, y, width - 32, height)
      y += height + 5
    }
    if let draft = keyboardNewDraft {
      let card = keyboardCard()
      let height = keyboardEditor(draft, in: card, y: 0, width: width)
      page.put(card, 0, y, width, height)
      y += height + 30
    }

    let groups = KeyboardShortcutRows.groups(config: keyboardConfig, send: workspace.p.effectiveSendShortcut,
      search: shortcutSearch.stringValue)
    let allRows = shortcutSearch.stringValue.isEmpty ? groups.flatMap(\.rows)
      : KeyboardShortcutRows.groups(config: keyboardConfig, send: workspace.p.effectiveSendShortcut, search: "").flatMap(\.rows)
    var reveal: Surface?
    if keyboardLoading && keyboardConfig == nil {
      for height: CGFloat in [384, 288] {
        page.put(keyboardCard(), 0, y, width, height)
        y += height + 38
      }
    } else {
      for group in groups {
        page.put(s.label(group.title, 1, s.text, .semibold), 15, y + 5, width - 32, 26)
        y += 39
        let card = keyboardCard()
        var offset: CGFloat = 0
        for row in group.rows {
          if offset > 0 { keyboardDivider(card, y: offset, width: width) }
          if let draft = keyboardDraft, draft.original?.command == row.command,
            draft.original?.rule?.shortcut.source == row.rule?.shortcut.source, draft.original?.when == row.when {
            offset += keyboardEditor(draft, in: card, y: offset, width: width)
          } else {
            let item = keyboardRow(row, allRows: allRows, width: width)
            card.put(item, 1, offset, width - 2, item.frame.height)
            if targetRow == row.label, reveal == nil { reveal = item }
            offset += item.frame.height
          }
        }
        page.put(card, 0, y, width, offset)
        y += offset + 32
      }
    }
    if groups.isEmpty && !keyboardLoading {
      let card = keyboardCard()
      let empty = s.label("No keybindings match your search.", 0, s.muted)
      empty.alignment = .center
      card.put(empty, 16, 40, width - 32, 32)
      page.put(card, 0, y, width, 112)
      y += 144
    }
    page.frame = NSRect(x: leading, y: 0, width: width, height: y + 16)
    document.addSubview(page, positioned: .below, relativeTo: shortcutSearch.superview == nil ? nil : shortcutSearch)
    if shortcutSearch.superview == nil { document.addSubview(shortcutSearch) }
    shortcutSearch.frame = NSRect(x: leading + 16, y: controlsTop + (compact ? 121 : 80),
      width: width - (compact ? 32 : 82 + addWidth), height: 34)
    document.setFrameSize(NSSize(width: viewport, height: y + 16))
    if let reveal {
      reveal.scrollToVisible(reveal.bounds)
      reveal.paint(s.sidebarSelected, s.corner(5))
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
    let compact = width < 490
    let height: CGFloat = compact ? 103 : row.isUnassigned ? 67 : 73
    let keyY = compact ? 69 : (height - 22) / 2
    item.frame.size.height = height
    item.identifier = NSUserInterfaceItemIdentifier(row.command)
    let label = s.label(row.label, -1, s.text, .regular)
    label.toolTip = row.command
    label.lineBreakMode = .byTruncatingTail
    let titleLimit = width - (compact ? 32 : 215)
    let labelWidth = row.source == .standard ? titleLimit
      : min(titleLimit - 88, label.intrinsicContentSize.width + 18)
    item.put(label, 15, 13, labelWidth, 21)
    if row.source != .standard {
      let badge = s.label(row.source.rawValue, -3, s.muted)
      badge.alignment = .center
      badge.paint(.clear, s.corner(4), s.line)
      item.put(badge, 23 + labelWidth, 15, badge.intrinsicContentSize.width + 12, 16)
    }
    if row.isUnassigned {
      item.put(s.label("No keyboard shortcut assigned. Click Unassigned to set one.", -2, s.muted), 16, 36, width - (compact ? 32 : 150), 23)
    } else {
      item.put(s.label("When", -2, s.muted.withAlphaComponent(0.8)), 15, 38, 46, 20)
      let condition = row.when.isEmpty ? "Always" : row.when
      let when = keyboardButton(condition, "chevron.down", trailing: true) { [weak self] in
        self?.beginKeyboardEdit(row)
      }
      when.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
      when.attributedTitle = NSAttributedString(string: condition + "  ", attributes: [
        .font: when.font!, .foregroundColor: condition == "Always" ? s.muted : s.text,
      ])
      when.toolTip = condition
      when.isEnabled = keyboardEditable
      when.setAccessibilityLabel("Edit when clause for " + row.label)
      item.put(when, 50, 37, min(width - (compact ? 68 : 240), max(60, when.intrinsicContentSize.width)), 22)
    }

    let marks = row.keyMarks
    let key = KeyboardKeyMarks(style: s, marks: marks)
    key.run = { [weak self] in self?.beginKeyboardEdit(row, recording: true) }
    key.isEnabled = keyboardEditable
    key.setAccessibilityLabel(row.isUnassigned ? "Unassigned" : marks.joined(separator: " "))
    key.toolTip = "Edit keys for " + row.label
    let keyX = width - 16 - key.intrinsicContentSize.width
    item.put(key, keyX, keyY, key.intrinsicContentSize.width, 22)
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
      item.actions = actions
      actions.alphaValue = 0
      actions.responderChanged = { [weak actions] focused in if focused { actions?.alphaValue = 1 } }
      item.put(actions, keyX - 30, keyY - 1, 24, 24)
    }
    if let rule = row.rule, !row.isUnassigned {
      let conflicts = KeyboardShortcutRows.conflictLabels(for: rule.shortcut.source,
        when: row.when, excluding: row, rows: allRows)
      if !conflicts.isEmpty {
        let warning = NSImageView(image: s.symbol("exclamationmark.triangle") ?? NSImage())
        warning.contentTintColor = s.amber
        warning.toolTip = "Conflicts with " + conflicts.joined(separator: ", ")
        warning.setAccessibilityLabel(warning.toolTip)
        item.put(warning, keyX - 53, keyY + 4, 15, 15)
      }
    }
    return item
  }

  func keyboardCard() -> Surface {
    let card = Surface()
    card.paint(workspace.s.panel, workspace.s.corner(8), workspace.s.windowLine)
    card.layer?.masksToBounds = true
    return card
  }

  func keyboardDivider(_ parent: Surface, y: CGFloat, width: CGFloat) {
    let divider = Surface()
    divider.paint(workspace.s.windowLine.withAlphaComponent(0.65))
    parent.put(divider, 1, y, width - 2, 0.5)
  }

  func keyboardButton(_ title: String, _ symbol: String? = nil, bordered: Bool = false,
    trailing: Bool = false, _ run: @escaping () -> Void) -> ActionButton {
    let s = workspace.s
    let button = s.button(title, symbol, run)
    button.isBordered = false
    button.font = s.font(-1, .medium)
    if symbol != nil, !title.isEmpty {
      button.imagePosition = trailing ? .imageTrailing : .imageLeading
      let text = trailing ? title + "  " : "  " + title
      button.attributedTitle = NSAttributedString(string: text, attributes: [
        .font: button.font!, .foregroundColor: s.text,
      ])
    }
    button.setChromeFocus(s.accent)
    if bordered {
      button.paint(s.canvas, s.corner(8), s.muted.withAlphaComponent(0.7))
      if symbol != nil && !title.isEmpty { button.alignment = .center }
    }
    return button
  }
}

private final class KeyboardRowSurface: Surface {
  weak var actions: ActionButton?

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    for area in trackingAreas where area.owner === self { removeTrackingArea(area) }
    if actions != nil {
      addTrackingArea(NSTrackingArea(rect: .zero, options: [.activeInKeyWindow, .inVisibleRect, .mouseEnteredAndExited], owner: self))
    }
  }

  override func mouseEntered(with event: NSEvent) { actions?.alphaValue = 1 }
  override func mouseExited(with event: NSEvent) {
    if window?.firstResponder !== actions { actions?.alphaValue = 0 }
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

  private var attrs: [NSAttributedString.Key: Any] { [.font: style.font(-2), .foregroundColor: style.muted] }
  private var widths: [CGFloat] { marks.map { max(20, ceil(($0 as NSString).size(withAttributes: attrs).width) + 8) } }
  override var intrinsicContentSize: NSSize {
    let width = marks.isEmpty ? 84 : widths.reduce(0, +) + CGFloat(max(0, marks.count - 1) * 4)
    return NSSize(width: width, height: 22)
  }

  override func draw(_ dirtyRect: NSRect) {
    super.draw(dirtyRect)
    if marks.isEmpty {
      let text = "Unassigned" as NSString
      let size = text.size(withAttributes: attrs)
      text.draw(at: NSPoint(x: bounds.maxX - size.width, y: (bounds.height - size.height) / 2), withAttributes: attrs)
      return
    }
    var x: CGFloat = 0
    for (mark, width) in zip(marks, widths) {
      style.text.withAlphaComponent(style.dark ? 0.13 : 0.075).setFill()
      NSBezierPath(roundedRect: NSRect(x: x, y: 1, width: width, height: 20), xRadius: 4, yRadius: 4).fill()
      let text = mark as NSString
      let size = text.size(withAttributes: attrs)
      text.draw(at: NSPoint(x: x + (width - size.width) / 2, y: (bounds.height - size.height) / 2), withAttributes: attrs)
      x += width + 4
    }
  }
}
