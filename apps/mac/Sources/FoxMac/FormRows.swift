import AppKit

/// Labelled controls below each other in a dialog. A row takes room only while it is shown.
class FormRows: Surface {
  private struct Row {
    let label: NSTextField?
    let view: NSView
    let height: (CGFloat) -> CGFloat
    let shown: () -> Bool
  }

  let style: Style
  var changed: () -> Void = {}
  private var rows = [Row]()
  private(set) var wanted: CGFloat = 0
  private var width: CGFloat { bounds.width > 1 ? bounds.width : 468 }

  init(_ style: Style) {
    self.style = style
    super.init(frame: .zero)
  }
  required init?(coder: NSCoder) { fatalError() }

  func row(_ title: String?, _ view: NSView, height: CGFloat = 28, when shown: @escaping () -> Bool = { true }) {
    let label = title.map { style.label(NativeStrings.text($0), -1, style.muted, .medium) }
    label?.setAccessibilityElement(false)
    (view as? Choice)?.useSettingsStyle(style)
    [label, view].compactMap { $0 }.forEach(addSubview)
    rows.append(Row(label: label, view: view, height: { _ in height }, shown: shown))
  }

  @discardableResult
  func note(_ text: String = "", when shown: @escaping () -> Bool = { true }) -> NSTextField {
    let label = MaskingLabel(wrappingLabelWithString: text.isEmpty ? "" : NativeStrings.text(text))
    label.font = style.font(-2)
    label.textColor = style.muted
    label.isSelectable = false
    note(label, when: shown)
    return label
  }

  func note(_ label: NSTextField, when shown: @escaping () -> Bool = { true }) {
    addSubview(label)
    rows.append(Row(label: nil, view: label, height: { [weak label] width in
      ceil(label?.sizeThatFits(NSSize(width: width, height: .greatestFiniteMagnitude)).height ?? 0)
    }, shown: { [weak label] in label?.stringValue.isEmpty == false && shown() }))
  }

  func nest(_ inner: FormRows, when shown: @escaping () -> Bool = { true }) {
    addSubview(inner)
    rows.append(Row(label: nil, view: inner, height: { [weak inner] _ in inner?.wanted ?? 0 }, shown: { [weak inner] in
      shown() && (inner?.wanted ?? 0) > 0
    }))
    inner.changed = { [weak self] in self?.refresh() }
  }

  func field(
    _ title: String, value: String = "", hint: String = "", secure: Bool = false, name: String? = nil, sensitiveOutput: Bool = false
  ) -> NSTextField {
    let input: NSTextField
    if sensitiveOutput {
      let output = MaskingLabel(labelWithString: value)
      output.masksEntireValue = true
      input = output
    } else {
      input = secure ? NSSecureTextField(string: value) : LiteralTextField(string: value)
      input.cell = secure ? SettingsSecretCell(textCell: value) : ProjectNameCell(textCell: value)
    }
    input.isEditable = !sensitiveOutput
    input.isSelectable = true
    input.isBezeled = false
    input.drawsBackground = false
    input.cell?.isScrollable = true
    input.cell?.usesSingleLineMode = true
    input.font = style.font(-1)
    input.textColor = style.text
    input.placeholderAttributedString = NSAttributedString(string: hint, attributes: [.foregroundColor: style.muted, .font: style.font(-1)])
    input.paint(style.settingsControlFill, style.corner(8), style.settingsContrastEdge)
    input.setAccessibilityLabel(name ?? NativeStrings.text(title))
    return input
  }

  func remove(_ views: [NSView]) {
    for row in rows where views.contains(row.view) { [row.label, row.view].compactMap { $0 }.forEach { $0.removeFromSuperview() } }
    rows.removeAll { views.contains($0.view) }
  }

  /// Moves the rows that were added last to the place behind a view.
  func move(last count: Int, behind view: NSView) {
    let moved = Array(rows.suffix(count))
    rows.removeLast(count)
    rows.insert(contentsOf: moved, at: (rows.firstIndex { $0.view === view } ?? rows.count - 1) + 1)
  }

  func refresh() {
    arrange()
    changed()
  }

  private func arrange() {
    var y: CGFloat = 0
    for row in rows {
      let shown = row.shown()
      row.view.isHidden = !shown
      row.label?.isHidden = !shown
      guard shown else { continue }
      if y > 0 { y += row.view is NSTextField && row.label == nil ? 4 : 10 }
      if let label = row.label {
        put(label, 0, y, width, 19)
        y += 22
      }
      let height = row.height(width)
      put(row.view, 0, y, width, height)
      y += height
    }
    wanted = y
  }

  override func layout() {
    super.layout()
    arrange()
  }
}

/// Views in one line; the first takes the room that is left.
final class FormLine: Surface {
  private let views: [NSView]
  init(_ views: [NSView]) {
    self.views = views
    super.init(frame: .zero)
    views.forEach(addSubview)
  }
  required init?(coder: NSCoder) { fatalError() }

  override func layout() {
    super.layout()
    var right = bounds.width
    for view in views.dropFirst().reversed() where !view.isHidden {
      let width = switch view {
      case let choice as Choice: choice.titleWidth
      case let unit as SettingsUnit: unit.settingsWidth + 6
      case is SettingsSwitch: SettingsSwitch.size.width
      default: ceil(view.intrinsicContentSize.width)
      }
      let height = view is SettingsSwitch ? SettingsSwitch.size.height : view is SettingsUnit ? 19 : min(bounds.height, 28)
      right -= width
      put(view, right, floor((bounds.height - height) / 2), width, height)
      right -= 8
    }
    if let first = views.first {
      let height = (first as? NSTextField).map { !$0.isEditable && !$0.isSelectable } == true ? 19 : min(bounds.height, 28)
      put(first, 0, floor((bounds.height - height) / 2), max(0, right), height)
    }
  }
}
