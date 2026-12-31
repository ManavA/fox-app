import AppKit
import FoxKit

final class ProjectScopeChoice: Choice, NSPopoverDelegate {
  struct Option {
    let title: String
    var detail = ""
    var offline = false

    var searchText: String { title + " " + detail }
  }

  private let options: [Option]
  private let style: Style
  private let popover = NSPopover()

  init(_ name: String, options: [Option], selected: Int, style: Style, choose: @escaping (Int) -> Void) {
    self.options = options
    self.style = style
    let counts = Dictionary(grouping: options, by: \.title).mapValues(\.count)
    let titles = options.map { option in
      counts[option.title, default: 0] > 1 ? option.title + " · " + option.detail : option.title
    }
    super.init(name, titles, titles[selected]) { value in
      if let index = titles.firstIndex(of: value) { choose(index) }
    }
    if titles[selected] != options[selected].title { shownTitle = options[selected].title }
  }

  required init?(coder: NSCoder) { fatalError() }
  override func mouseDown(with event: NSEvent) { showChoices() }
  override func keyDown(with event: NSEvent) {
    if [36, 49, 125].contains(event.keyCode) { showChoices() }
    else { super.keyDown(with: event) }
  }
  override func accessibilityPerformPress() -> Bool {
    showChoices()
    return true
  }

  func popoverDidClose(_ notification: Notification) { popover.contentViewController = nil }

  private func showChoices() {
    guard isEnabled, !popover.isShown else { return }
    let body = choicesView()
    let controller = NSViewController()
    controller.view = body
    popover.contentViewController = controller
    popover.contentSize = body.frame.size
    popover.appearance = style.appearance
    popover.behavior = .transient
    popover.delegate = self
    popover.show(relativeTo: bounds, of: self, preferredEdge: .maxY)
    body.window?.makeFirstResponder(body.subviews.first(where: { $0 is ProjectPickerField }) ?? body)
  }

  func choicesView() -> NSView {
    let compact = accessibilityLabel() == "Project" && options.count <= 6
      && Set(options.map(\.title)).count == options.count && options.allSatisfy { !$0.offline }
    let rowHeight: CGFloat = compact ? 29 : 36
    let width: CGFloat = compact ? 296 : 476
    let height: CGFloat = compact ? rowHeight * CGFloat(options.count) + 16 : 315
    let body = ProjectScopeMenuView(frame: NSRect(x: 0, y: 0, width: width, height: height))
    body.paint(style.panel, style.corner(8), style.line)
    let search = ProjectPickerField()
    search.font = style.font(-1)
    search.textColor = style.text
    search.isBezeled = false
    search.drawsBackground = false
    search.paint(style.panel, style.corner(8), style.line)
    search.placeholderString = "Search " + (accessibilityLabel() ?? "").lowercased() + "s"
    search.setAccessibilityLabel(search.placeholderString)
    search.delegate = search
    let list = ProjectPickerList(height: compact ? height - 8 : 260)
    if compact {
      body.put(list, 4, 4, width - 8, height - 8)
    } else {
      body.put(search, 12, 12, width - 24, 30)
      body.put(list, 12, 49, width - 24, 254)
    }
    let active = indexOfSelectedItem
    var highlighted = active
    var matches = Array(options.indices)

    let entries = options
    let marks = itemArray.map(\.image)
    let rowStyle = style
    func render() {
      let rows: [NSView] = matches.map { [weak self] index in
        let option = entries[index]
        let detail = option.detail + (option.offline ? (option.detail.isEmpty ? "Offline" : " · Offline") : "")
        let row = ProjectPickerResult(style: rowStyle, title: option.title, detail: compact ? "" : detail, image: marks[index],
          highlighted: index == highlighted, checked: index == active, compact: compact) {
          guard let self else { return }
          self.popover.close()
          self.selectItem(at: index)
          self.change()
        }
        row.toolTip = compact && !detail.isEmpty ? detail : nil
        return row
      }
      list.show(rows.isEmpty ? [ProjectInsetLabel(rowStyle.label("No matches.", -1, rowStyle.muted))] : rows,
        resetScroll: false, rowHeight: rowHeight, width: compact ? width - 8 : 452, firstRowGap: compact ? 8 : 0)
      if !compact, let position = matches.firstIndex(of: highlighted) { list.reveal(position, rowHeight: rowHeight) }
    }

    search.pickerChange = { [options] query in
      matches = options.indices.filter { index in
        query.split(separator: " ").allSatisfy { options[index].searchText.localizedStandardContains(String($0)) }
      }
      if !matches.contains(highlighted) { highlighted = matches.first ?? -1 }
      render()
    }
    search.pickerMove = { delta in
      guard !matches.isEmpty else { return }
      let position = matches.firstIndex(of: highlighted) ?? 0
      highlighted = matches[max(0, min(matches.count - 1, position + delta))]
      render()
    }
    search.pickerSubmit = { [weak self] in
      guard let self, matches.contains(highlighted) else { return }
      self.popover.close()
      self.selectItem(at: highlighted)
      self.change()
    }
    body.move = search.pickerMove
    body.submit = search.pickerSubmit
    body.cancel = { [weak self] in self?.popover.close() }
    render()
    return body
  }
}

private final class ProjectScopeMenuView: Surface {
  var move: ((Int) -> Void)?
  var submit: (() -> Void)?
  var cancel: (() -> Void)?

  override var acceptsFirstResponder: Bool { true }
  override func moveUp(_ sender: Any?) { move?(-1) }
  override func moveDown(_ sender: Any?) { move?(1) }
  override func insertNewline(_ sender: Any?) { submit?() }
  override func cancelOperation(_ sender: Any?) { cancel?() }
  override func keyDown(with event: NSEvent) { interpretKeyEvents([event]) }
}

final class ProjectPickerResult: Surface {
  private let title, detail: NSTextField
  private let image: NSImageView?
  private let checked: NSTextField?
  private let button: ActionButton
  private let compact: Bool

  init(style: Style, title: String, detail: String, image: NSImage?, highlighted: Bool, checked: Bool = false,
    compact: Bool = false, choose: @escaping () -> Void
  ) {
    self.compact = compact
    self.title = style.label(title, -1, style.text)
    self.detail = style.label(detail, -2, style.muted)
    self.detail.lineBreakMode = .byTruncatingMiddle
    self.image = image.map(NSImageView.init(image:))
    self.checked = checked ? style.label("✓", -1, style.muted) : nil
    button = style.button(title, nil, choose)
    button.setAccessibilityLabel([title, detail].filter { !$0.isEmpty }.joined(separator: ", "))
    button.isTransparent = true
    super.init(frame: .zero)
    paint(highlighted ? style.panel.mixed(toward: style.text, amount: 0.08) : .clear, 6)
    subviews = [self.title, self.detail, self.image, self.checked, button].compactMap { $0 }
  }

  required init?(coder: NSCoder) { fatalError() }

  override func layout() {
    super.layout()
    let left: CGFloat = image == nil ? 8 : compact ? 28 : 36
    let iconSize: CGFloat = compact ? 15 : 20
    if let image { put(image, 8, (bounds.height - iconSize) / 2, iconSize, iconSize) }
    if let checked { put(checked, bounds.width - 23, (bounds.height - 19) / 2, 17, 19) }
    let width = bounds.width - left - 27
    if detail.stringValue.isEmpty {
      put(title, left, (bounds.height - 19) / 2, width, 19)
    } else {
      put(title, left, 2, width, 17)
      put(detail, left, 18, width, 15)
    }
    put(button, 0, 0, bounds.width, bounds.height)
  }
}

final class ProjectScopeBar: Surface {
  private let pairs: [(NSTextField, Choice)]

  init(_ values: [(String, Choice)], style: Style) {
    pairs = values.map { text, choice in
      let label = style.label(text, -0.5, style.muted)
      label.lineBreakMode = .byClipping
      return (label, choice)
    }
    super.init(frame: .zero)
    for (label, choice) in pairs {
      choice.useSettingsStyle(style, general: true)
      choice.paint(style.panel, style.corner(8), style.muted.withAlphaComponent(0.7))
      addSubview(label)
      addSubview(choice)
    }
  }

  required init?(coder: NSCoder) { fatalError() }

  private func fit(width: CGFloat, place: Bool) -> CGFloat {
    let inset: CGFloat = 16
    var x = inset
    var y: CGFloat = 0
    for (label, choice) in pairs {
      let textWidth = (label.stringValue as NSString).size(withAttributes: [.font: label.font ?? .systemFont(ofSize: 14)]).width
      let labelWidth = ceil(textWidth) + (label.stringValue == "Applying settings for" ? 0 : 2)
      let title = choice.shownTitle ?? choice.titleOfSelectedItem ?? ""
      let choiceTextWidth = (title as NSString).size(withAttributes: [.font: choice.font ?? .systemFont(ofSize: 14)]).width
      let icon: CGFloat = choice.selectedItem?.image != nil ? 15 : 0
      let controlWidth = min(max(105, ceil(choiceTextWidth) + 38 + icon), max(75, width - 2 * inset - labelWidth - 6))
      if x > inset && x + labelWidth + controlWidth + 6 > width - inset {
        x = inset
        y += 34
      }
      if place {
        put(label, x, y + 4, labelWidth + 2, 21)
        put(choice, x + labelWidth + 6, y, controlWidth, 28)
      }
      x += labelWidth + controlWidth + 12
    }
    return y + 28
  }

  func height(for width: CGFloat) -> CGFloat { fit(width: width, place: false) }

  override func layout() {
    super.layout()
    _ = fit(width: bounds.width, place: true)
  }
}

final class ProjectEmptyChoice: Surface {
  private let mark = Surface()
  private let markLeft = Surface()
  private let markRight = Surface()
  private let icon: NSImageView
  private let title, summary: NSTextField
  private let add: NSButton

  init(_ style: Style, add: NSButton) {
    self.add = add
    title = style.label("Choose a project", -1, style.text, .semibold)
    summary = style.label("Choose a project to manage its name, icon, folders and actions.", -1, style.muted)
    icon = NSImageView(image: ProjectLucideArtwork.image("folder-open") ??
      NSImage(systemSymbolName: "folder", accessibilityDescription: nil) ?? NSImage())
    super.init(frame: .zero)
    title.alignment = .center
    summary.alignment = .center
    summary.maximumNumberOfLines = 2
    summary.lineBreakMode = .byWordWrapping
    mark.paint(style.panel, style.corner(6), style.line)
    markLeft.paint(style.panel, style.corner(6), style.line)
    markRight.paint(style.panel, style.corner(6), style.line)
    markLeft.frameCenterRotation = 8
    markRight.frameCenterRotation = -8
    icon.contentTintColor = style.text
    mark.addSubview(icon)
    subviews = [markLeft, markRight, mark, title, summary, add]
  }

  required init?(coder: NSCoder) { fatalError() }

  override func layout() {
    super.layout()
    put(markLeft, round(bounds.midX - 22), 12, 34, 30)
    put(markRight, round(bounds.midX - 12), 12, 34, 30)
    put(mark, round(bounds.midX - 18), 8, 36, 36)
    mark.put(icon, 9, 9, 18, 18)
    put(title, 0, 72, bounds.width, 22)
    put(summary, 0, 98, bounds.width, 40)
    let addWidth = max(118, ceil(add.intrinsicContentSize.width) + 12)
    put(add, round(bounds.midX - addWidth / 2), 146, addWidth, 28)
  }
}

final class ProjectNotice: Surface {
  private let icon: NSImageView
  private let label: NSTextField

  init(_ style: Style, text: String) {
    label = NSTextField(wrappingLabelWithString: text)
    label.font = style.font(-1)
    label.textColor = style.muted
    icon = NSImageView(image: NSImage(systemSymbolName: "info.circle", accessibilityDescription: nil) ?? NSImage())
    super.init(frame: .zero)
    paint(style.canvas.mixed(toward: style.blue, amount: 0.05), 12, style.blue.withAlphaComponent(0.35))
    icon.contentTintColor = style.blue
    subviews = [icon, label]
  }

  required init?(coder: NSCoder) { fatalError() }

  private func textHeight(for width: CGFloat) -> CGFloat {
    max(22, ceil(label.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: max(1, width - 52), height: 2000)).height ?? 22))
  }

  func height(for width: CGFloat) -> CGFloat { textHeight(for: width) + 24 }

  override func layout() {
    super.layout()
    put(icon, 16, 15, 15, 15)
    put(label, 39, 12, max(1, bounds.width - 52), textHeight(for: bounds.width))
  }
}

final class ProjectSettingsMark: Surface {
  private let size: CGFloat

  override var intrinsicContentSize: NSSize { NSSize(width: size, height: size) }

  init(_ project: Project, scratch: Bool, style: Style, size: CGFloat, image: NSImage? = nil) {
    self.size = size
    super.init(frame: .zero)
    let value = project.projectIcon?.fields ?? [:]
    let fallback = project.name.split(whereSeparator: { $0 == "-" || $0 == " " }).prefix(2).compactMap(\.first)
    let color = Self.palette(style)[value["color"]?.string ?? ""] ??
      (fallback.first?.lowercased() == "f" ? NSColor.systemPink : NSColor.systemPurple)
    if let image, value.isEmpty {
      let view = NSImageView(image: image)
      view.imageScaling = .scaleProportionallyUpOrDown
      put(view, 0, 0, size, size)
      return
    }
    let defaultScratch = scratch && (value.isEmpty || project.projectIcon == ProjectSettingsValues.scratchIcon)
    if defaultScratch || value["kind"]?.string == "lucide" {
      let symbol = ProjectLucideArtwork.image(value["name"]?.string ?? "message-square-dashed", size: size - 4)
        ?? NSImage(systemSymbolName: "square.dashed", accessibilityDescription: nil)
      if let symbol {
        let view = NSImageView(image: symbol)
        view.contentTintColor = defaultScratch ? style.muted : color
        put(view, 1, 1, size - 2, size - 2)
      }
    } else {
      let label = style.label(value["emoji"]?.string ?? value["text"]?.string ?? String(fallback).uppercased(),
        size == 16 ? -6 : -3, color, .semibold)
      label.alignment = .center
      label.lineBreakMode = .byClipping
      label.font = .systemFont(ofSize: size == 16 ? 8 : 11, weight: .semibold)
      put(label, 0, (size - label.intrinsicContentSize.height) / 2, size, label.intrinsicContentSize.height)
    }
    if !defaultScratch && value["kind"] != .string("emoji") { paint(color.withAlphaComponent(style.dark ? 0.22 : 0.16), style.corner(size / 4)) }
  }

  static func palette(_ style: Style) -> [String: NSColor] {
    [
      "gray": style.muted, "red": style.red, "orange": .systemOrange, "amber": style.amber,
      "yellow": .systemYellow, "lime": .systemGreen, "green": style.green, "emerald": .systemGreen,
      "teal": .systemTeal, "cyan": .systemCyan, "sky": .systemCyan, "blue": style.blue,
      "indigo": .systemIndigo, "violet": .systemPurple, "purple": .systemPurple,
      "fuchsia": .systemPink, "pink": .systemPink, "rose": .systemPink,
    ]
  }

  required init?(coder: NSCoder) { fatalError() }
}

@MainActor enum ProjectLucideArtwork {
  static let shapes: [String: String] = {
    load(Bundle.main.url(forResource: "Lucide", withExtension: "json", subdirectory: "ProjectArtwork")
      ?? Bundle.module.url(forResource: "Lucide", withExtension: "json", subdirectory: "ProjectArtwork"))
  }()

  static func load(_ url: URL?) -> [String: String] {
    guard let url, let data = try? Data(contentsOf: url) else { return [:] }
    return (try? JSONDecoder().decode([String: String].self, from: data)) ?? [:]
  }

  static func image(_ name: String, size: CGFloat = 16) -> NSImage? {
    guard let shape = shapes[name] else { return nil }
    let markup = """
      <svg xmlns="http://www.w3.org/2000/svg" width="\(size)" height="\(size)" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\(shape)</svg>
      """
    let image = NSImage(data: Data(markup.utf8))
    image?.isTemplate = true
    return image
  }
}

final class ProjectListEntry: Surface {
  private let mark: ProjectSettingsMark
  private let open: ActionButton
  private let name, path: NSTextField
  private let arrow: NSImageView
  private let remove: ActionButton?
  private let line = Surface()
  private var tracking: NSTrackingArea?
  private var hovered = false

  init(_ style: Style, member: ProjectSettingsState.Member, title: String, image: NSImage?, detail: String,
    open: ActionButton, remove: ActionButton?
  ) {
    self.open = open
    self.remove = remove
    mark = ProjectSettingsMark(member.project, scratch: member.scratch, style: style, size: 16, image: image)
    name = style.label(title, -1, style.text)
    path = style.label(detail, -2.5, style.muted)
    path.lineBreakMode = .byTruncatingMiddle
    path.toolTip = detail
    arrow = NSImageView(image: NSImage(systemSymbolName: "chevron.right", accessibilityDescription: nil) ?? NSImage())
    arrow.contentTintColor = style.muted.mixed(toward: style.text, amount: 0.23)
    super.init(frame: .zero)
    line.paint(style.line.withAlphaComponent(0.55))
    open.isTransparent = true
    open.paint(.clear)
    subviews = [line, mark, name, path, arrow, open] + (remove.map { [$0] } ?? [])
    remove?.alphaValue = 0
  }

  required init?(coder: NSCoder) { fatalError() }

  override func updateTrackingAreas() {
    if let tracking { removeTrackingArea(tracking) }
    let area = NSTrackingArea(rect: bounds, options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect],
      owner: self, userInfo: nil)
    addTrackingArea(area)
    tracking = area
    super.updateTrackingAreas()
  }

  override func mouseEntered(with event: NSEvent) { hovered = true; remove?.alphaValue = 1 }
  override func mouseExited(with event: NSEvent) { hovered = false; remove?.alphaValue = 0 }

  override func layout() {
    super.layout()
    put(line, 0, 44.5, bounds.width, 0.5)
    put(mark, 16, 15, 16, 16)
    let width = ceil(name.intrinsicContentSize.width) + 8
    put(name, 44, 13, width, 21)
    put(path, 46 + width, 15, max(0, bounds.width - 100 - width), 19)
    put(arrow, bounds.width - 28, 17, 9, 11)
    put(open, 0, 0, bounds.width - (hovered && remove != nil ? 62 : 0), bounds.height)
    if let remove { put(remove, bounds.width - 62, 9, 27, 27) }
  }
}

final class ProjectDiagnosticEntry: Surface {
  private let title, value: NSTextField
  private let hint: NSTextField?

  init(_ style: Style, title: String, value: String, hint: String?) {
    self.title = style.label(title, -1, style.text)
    self.value = style.label(value, -1, style.muted)
    self.hint = hint.map { text in
      let field = NSTextField(wrappingLabelWithString: text)
      field.textColor = style.muted
      field.font = style.font(-1)
      return field
    }
    super.init(frame: .zero)
    subviews = [self.title, self.value, self.hint].compactMap { $0 }
  }

  required init?(coder: NSCoder) { fatalError() }

  func height(for width: CGFloat) -> CGFloat {
    guard let hint, let cell = hint.cell else { return 28 }
    return 30 + ceil(cell.cellSize(forBounds: NSRect(x: 0, y: 0, width: max(1, width * 0.66 - 16), height: 500)).height)
  }

  override func layout() {
    super.layout()
    let column = round(bounds.width * 0.344)
    let rightWidth = max(1, bounds.width - column - 16)
    put(title, 16, 1, max(1, column - 24), 20)
    put(value, column, 1, rightWidth, 20)
    if let hint { put(hint, column, 21, rightWidth, max(1, bounds.height - 24)) }
  }
}

final class ProjectActionEntry: Surface {
  private let mark: NSImageView
  private let title, command: NSTextField
  private let badges: [NSTextField]
  private let shortcut: NSTextField?
  private let edit: ProjectActionEditButton
  private let divider = Surface()
  private var hovered = false

  init(_ style: Style, action: [String: JSONValue], shortcut: String?, enabled: Bool, run: @escaping () -> Void) {
    let icons = ["test": "flask-conical", "lint": "list-checks", "configure": "wrench", "build": "hammer", "debug": "bug"]
    let name = action["name"]?.string ?? "Action"
    mark = NSImageView(image: ProjectLucideArtwork.image(icons[action["icon"]?.string ?? ""] ?? "play", size: 16) ?? NSImage())
    mark.contentTintColor = style.muted
    title = style.label(name, -1, style.text, .medium)
    command = style.label(action["command"]?.string ?? "", -2.5, style.muted)
    command.font = .monospacedSystemFont(ofSize: command.font?.pointSize ?? 12, weight: .regular)
    command.toolTip = command.stringValue
    let labels: [String?] = [
      action["runOnWorktreeCreate"] == .bool(true) ? "setup" : nil,
      action["runOnSettle"] == .bool(true) ? "when done" : nil,
      action["previewUrl"]?.string != nil ? "preview · desktop only" : nil,
    ]
    badges = labels.compactMap { $0 }.map { label in
      let badge = style.label(label, -3, style.muted)
      badge.alignment = .center
      badge.paint(.clear, style.corner(4), style.line)
      return badge
    }
    self.shortcut = shortcut.map { style.label(ProjectActionShortcut.label($0), -2.5, style.muted) }
    edit = ProjectActionEditButton(title: "", target: nil, action: nil)
    edit.isBordered = false
    edit.image = NSImage(systemSymbolName: "gearshape", accessibilityDescription: nil)
    edit.contentTintColor = style.muted
    edit.setAccessibilityLabel("Edit " + name)
    edit.toolTip = "Edit " + name
    edit.target = edit
    edit.action = #selector(ActionButton.invoke)
    edit.run = run
    edit.isEnabled = enabled
    super.init(frame: .zero)
    divider.paint(style.line.withAlphaComponent(0.55))
    subviews = [divider, mark, title, command, self.shortcut, edit].compactMap { $0 } + badges
    edit.focusChanged = { [weak self] focused in self?.edit.showIcon = focused || self?.hovered == true }
  }

  required init?(coder: NSCoder) { fatalError() }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    for area in trackingAreas where area.owner === self { removeTrackingArea(area) }
    addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect],
      owner: self))
  }

  override func mouseEntered(with event: NSEvent) { hovered = true; edit.showIcon = true }
  override func mouseExited(with event: NSEvent) {
    hovered = false
    edit.showIcon = window?.firstResponder === edit
  }

  override func layout() {
    super.layout()
    put(divider, 0, bounds.height - 0.5, bounds.width, 0.5)
    put(mark, 16, 12, 16, 16)
    put(edit, bounds.width - 44, 15, 28, 28)
    let shortcutWidth = shortcut.map { max(0, $0.intrinsicContentSize.width) + 8 } ?? 0
    if let shortcut { put(shortcut, bounds.width - 44 - shortcutWidth, 19, shortcutWidth, 20) }
    let badgeWidths = badges.map { ceil($0.intrinsicContentSize.width) + 12 }
    let titleWidth = min(ceil(title.intrinsicContentSize.width), max(50,
      bounds.width - 98 - shortcutWidth - badgeWidths.reduce(0, +) - CGFloat(badges.count * 6)))
    put(title, 40, 10, titleWidth, 20)
    var x = 40 + titleWidth + 6
    for (badge, width) in zip(badges, badgeWidths) {
      put(badge, x, 11, width, 18)
      x += width + 6
    }
    put(command, 16, 32, max(1, bounds.width - 72 - shortcutWidth), 17)
  }
}

private final class ProjectActionEditButton: ActionButton {
  var showIcon = false { didSet { needsDisplay = true } }
  var focusChanged: ((Bool) -> Void)?

  override func draw(_ dirtyRect: NSRect) {
    if showIcon { super.draw(dirtyRect) }
  }
  override func becomeFirstResponder() -> Bool {
    guard super.becomeFirstResponder() else { return false }
    focusChanged?(true)
    return true
  }
  override func resignFirstResponder() -> Bool {
    guard super.resignFirstResponder() else { return false }
    focusChanged?(false)
    return true
  }
}

final class ProjectNameField: NSTextField, NSTextFieldDelegate {
  private let initial: String
  private let save: (String) -> Void
  var afterEditing: (() -> Void)?

  init(_ value: String, style: Style, enabled: Bool, save: @escaping (String) -> Void) {
    initial = value
    self.save = save
    super.init(frame: .zero)
    cell = ProjectNameCell(textCell: value)
    stringValue = value
    delegate = self
    font = style.font(-1)
    textColor = style.text
    isBezeled = false
    isBordered = false
    drawsBackground = false
    isEditable = enabled
    isSelectable = enabled
    isEnabled = enabled
    (cell as? NSTextFieldCell)?.sendsActionOnEndEditing = false
    paint(style.dark ? style.panel.mixed(toward: style.text, amount: 0.13) : style.canvas, style.corner(8), style.muted.withAlphaComponent(0.7))
    setAccessibilityLabel("Project name")
  }

  required init?(coder: NSCoder) { fatalError() }

  func controlTextDidEndEditing(_ notification: Notification) {
    let title = stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    if title.isEmpty { stringValue = initial }
    if title != initial { save(title) }
    afterEditing?()
  }

  func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
    if selector == #selector(NSResponder.cancelOperation(_:)) {
      textView.string = initial
      stringValue = initial
      window?.makeFirstResponder(nil)
      return true
    }
    if selector == #selector(NSResponder.insertNewline(_:)) {
      window?.makeFirstResponder(nil)
      return true
    }
    return false
  }
}

final class ProjectNameCell: NSTextFieldCell {
  override func drawingRect(forBounds rect: NSRect) -> NSRect {
    super.drawingRect(forBounds: rect.insetBy(dx: 9, dy: 4))
  }
}
