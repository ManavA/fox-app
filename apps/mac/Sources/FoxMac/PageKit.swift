import AppKit
import FoxKit

@MainActor protocol Fitted: NSView { func height(for width: CGFloat) -> CGFloat }

final class PageColumn: Surface, Fitted {
  private(set) var rows = [(view: any Fitted, gap: CGFloat)]()
  var inset: CGFloat = 0
  var padding: CGFloat = 0
  var resized: (() -> Void)?

  @discardableResult
  func add<V: Fitted>(_ view: V, gap: CGFloat = 0) -> V {
    rows.append((view, gap))
    addSubview(view)
    return view
  }

  func clear() {
    rows.forEach { $0.view.removeFromSuperview() }
    rows = []
  }

  func height(for width: CGFloat) -> CGFloat {
    rows.reduce(2 * padding) { $0 + $1.gap + $1.view.height(for: width - 2 * inset) }
  }

  override func layout() {
    super.layout()
    var y = padding
    for (view, gap) in rows {
      let height = view.height(for: bounds.width - 2 * inset)
      y += gap
      put(view, inset, y, bounds.width - 2 * inset, height)
      y += height
    }
  }

  func changed() {
    var parent: NSView? = self
    while let view = parent {
      (view as? PageColumn)?.needsLayout = true
      if let scroll = view as? PageScroll { scroll.needsLayout = true; break }
      parent = view.superview
    }
  }
}

final class PageScroll: OverlayScroll {
  let column = PageColumn()
  var maximum: CGFloat = .greatestFiniteMagnitude

  override init(frame: NSRect) {
    super.init(frame: frame)
    documentView = column
    drawsBackground = false
    hasVerticalScroller = true
    automaticallyAdjustsContentInsets = false
  }

  required init?(coder: NSCoder) { fatalError() }

  override func layout() {
    super.layout()
    let width = bounds.width
    let side = max(0, (width - maximum) / 2)
    if column.inset != side + 20 { column.inset = side + 20 }
    let height = column.height(for: width)
    column.setFrameSize(NSSize(width: width, height: max(height, bounds.height)))
    column.needsLayout = true
  }
}

final class PageSpace: Surface, Fitted {
  let size: CGFloat
  init(_ size: CGFloat) { self.size = size; super.init(frame: .zero) }
  required init?(coder: NSCoder) { fatalError() }
  func height(for width: CGFloat) -> CGFloat { size }
}

final class PageRule: Surface, Fitted {
  init(_ style: Style) { super.init(frame: .zero); paint(style.windowLine) }
  required init?(coder: NSCoder) { fatalError() }
  func height(for width: CGFloat) -> CGFloat { Measures.hairline(in: window) }
}

final class PageNote: MaskingLabel, Fitted {
  static func make(_ text: String, _ font: NSFont, _ color: NSColor, selectable: Bool = false,
    alignment: NSTextAlignment = .natural) -> PageNote
  {
    let note = PageNote(wrappingLabelWithString: text)
    note.font = font
    note.textColor = color
    note.alignment = alignment
    note.isSelectable = selectable
    return note
  }
  func height(for width: CGFloat) -> CGFloat {
    stringValue.isEmpty ? 0
      : ceil(cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: max(1, width), height: 100_000)).height ?? 18)
  }
}

final class PageMarkdown: MaskingText, NSTextViewDelegate, Fitted {
  private var measured: (width: CGFloat, height: CGFloat)?

  static func make(_ text: String, _ style: Style) -> PageMarkdown {
    let storage = NSTextStorage(), manager = NSLayoutManager()
    let container = NSTextContainer(size: NSSize(width: 100, height: CGFloat.greatestFiniteMagnitude))
    container.lineFragmentPadding = 0
    container.widthTracksTextView = true
    manager.addTextContainer(container)
    storage.addLayoutManager(manager)
    let view = PageMarkdown(frame: .zero, textContainer: container)
    view.isEditable = false
    view.drawsBackground = false
    view.textContainerInset = .zero
    view.isVerticallyResizable = false
    view.delegate = view
    view.linkTextAttributes = [.foregroundColor: style.accent.readable(on: [style.canvas, style.panel]),
      .cursor: NSCursor.pointingHand]
    let clean = PageText.readable(text) ?? ""
    storage.setAttributedString(written(clean, style))
    return view
  }

  private static func written(_ text: String, _ style: Style) -> NSAttributedString {
    let whole = NSMutableAttributedString()
    for part in Block.split(text) {
      if whole.length > 0 { whole.append(NSAttributedString(string: "\n", attributes: [.font: style.font(-4)])) }
      switch part {
      case .prose(let words): whole.append(style.rich(.page(words.trimmingCharacters(in: .newlines)), asMarkdown: true))
      case .picture(let name, let address):
        whole.append(NSAttributedString(string: name.isEmpty ? "Picture" : name, attributes: [.font: style.font(), .link: address]))
      case .code(let language, let code): whole.append(boxed(style.highlight(code, language: language), style))
      case .table(let table):
        whole.append(boxed(NSAttributedString(string: MarkdownTableClipboard(table).aligned,
          attributes: [.font: style.font(-1, mono: true), .foregroundColor: style.text]), style))
      }
    }
    return whole
  }

  private static func boxed(_ text: NSAttributedString, _ style: Style) -> NSAttributedString {
    let box = NSTextBlock()
    box.backgroundColor = style.codeBackground
    box.setWidth(10, type: .absoluteValueType, for: .padding)
    box.setContentWidth(100, type: .percentageValueType)
    let paragraph = NSMutableParagraphStyle()
    paragraph.textBlocks = [box]
    paragraph.lineSpacing = 2
    let value = NSMutableAttributedString(attributedString: text)
    value.append(NSAttributedString(string: "\n", attributes: [.font: style.font(-1, mono: true)]))
    value.addAttribute(.paragraphStyle, value: paragraph, range: NSRange(location: 0, length: value.length))
    return value
  }

  func height(for width: CGFloat) -> CGFloat {
    if let measured, measured.width == width { return measured.height }
    guard let manager = layoutManager, let container = textContainer else { return 0 }
    if frame.width != width { setFrameSize(NSSize(width: max(1, width), height: frame.height)) }
    manager.ensureLayout(for: container)
    let height = ceil(manager.usedRect(for: container).height)
    measured = (width, height)
    return height
  }

  func textView(_ textView: NSTextView, clickedOnLink link: Any, at index: Int) -> Bool {
    if let url = (link as? URL) ?? (link as? String).flatMap(URL.init), ["https", "http"].contains(url.scheme) {
      Outside.open(url)
    }
    return true
  }
}

final class PageControl: ActionButton, Fitted {
  enum Look { case outline, quiet, primary, danger }
  private let style: Style
  private(set) var look: Look
  var caption: String { didSet { changed() } }
  var symbol: String? { didSet { changed() } }
  var glyph: NSImage?
  var badge = 0 { didSet { changed() } }
  var disclosure = false
  var on = false { didSet { setAccessibilityValue(on ? 1 : 0); needsDisplay = true } }
  var ink: NSColor?
  private var over = false, down = false
  private var disarm: Task<Void, Never>?
  private(set) var armed = false
  var rounded = false
  private var plain = ""

  init(_ style: Style, _ caption: String, symbol: String? = nil, look: Look = .outline, _ run: @escaping () -> Void) {
    self.style = style
    self.caption = caption
    self.symbol = symbol
    self.look = look
    super.init(frame: .zero)
    title = ""
    isBordered = false
    self.run = run
    target = self
    action = #selector(ActionButton.invoke)
    setAccessibilityLabel(caption)
    setChromeFocus(style.accent)
    interaction = { [weak self] over, down in
      self?.over = over
      self?.down = down
      self?.needsDisplay = true
    }
  }

  required init?(coder: NSCoder) { fatalError() }

  static func icon(_ style: Style, _ label: String, _ symbol: String, _ run: @escaping () -> Void) -> PageControl {
    let button = PageControl(style, "", symbol: symbol, look: .quiet, run)
    button.setAccessibilityLabel(label)
    button.toolTip = label
    return button
  }

  private func changed() {
    if !caption.isEmpty { setAccessibilityLabel(caption) }
    invalidateIntrinsicContentSize()
    superview?.needsLayout = true
    needsDisplay = true
  }

  func ask(_ question: String, then act: @escaping () -> Void) {
    let first = run
    plain = caption
    let restore = { [weak self] in
      guard let self, armed else { return }
      armed = false
      disarm?.cancel()
      caption = plain
      run = first
    }
    armed = true
    caption = question
    run = { restore(); act() }
    responderChanged = { focused in if !focused { restore() } }
    disarm?.cancel()
    disarm = Task {
      try? await Task.sleep(for: .seconds(3))
      if !Task.isCancelled { restore() }
    }
  }

  private var words: NSAttributedString {
    let color: NSColor = switch look {
    case .primary: style.onAccent
    case .danger: style.red
    default: ink ?? (on ? style.text : look == .quiet ? style.muted : style.text)
    }
    return NSAttributedString(string: caption, attributes: [.font: style.font(-2, .medium),
      .foregroundColor: isEnabled ? color : color.withAlphaComponent(0.5)])
  }

  override var intrinsicContentSize: NSSize {
    let text = caption.isEmpty ? 0 : ceil(words.size().width)
    let mark: CGFloat = symbol == nil && glyph == nil ? 0 : 14
    let gap: CGFloat = text > 0 && mark > 0 ? 6 : 0
    let edge: CGFloat = text > 0 ? 20 : 14
    return NSSize(width: text + mark + gap + edge + (badge > 0 ? 22 : 0) + (disclosure ? 14 : 0), height: 28)
  }
  func height(for width: CGFloat) -> CGFloat { 28 }

  override func draw(_ dirtyRect: NSRect) {
    let radius = rounded ? bounds.height / 2 : Measures.rowRadius
    let shape = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: style.corner(radius), yRadius: style.corner(radius))
    let strength: CGFloat = isEnabled ? 1 : 0.5
    switch look {
    case .primary:
      (down || over ? style.sendHover : style.accent).withAlphaComponent(strength).setFill()
      shape.fill()
    case .outline, .danger:
      (down ? style.pressed : over || on ? style.hover : style.panel).setFill()
      shape.fill()
      style.windowLine.setStroke()
      shape.lineWidth = Measures.hairline(in: window)
      shape.stroke()
    case .quiet:
      if down || over || on { (down ? style.pressed : style.hover).setFill(); shape.fill() }
    }
    let size = intrinsicContentSize.width
    var x = max(caption.isEmpty ? 7 : 10, (bounds.width - size) / 2 + (caption.isEmpty ? 7 : 10))
    if let image = glyph ?? symbol.flatMap({ style.mark($0, size: 12) }) {
      let tint: NSColor = look == .primary ? style.onAccent : look == .danger ? style.red
        : ink ?? (on ? style.text : style.muted)
      Self.draw(image, tint: glyph == nil ? tint.withAlphaComponent(strength) : nil,
        in: NSRect(x: x, y: (bounds.height - 14) / 2, width: 14, height: 14))
      x += 14 + (caption.isEmpty ? 0 : 6)
    }
    let text = words, height = ceil(text.size().height)
    let room = bounds.width - x - 10 - (badge > 0 ? 22 : 0) - (disclosure ? 14 : 0)
    text.draw(with: NSRect(x: x, y: floor((bounds.height - height) / 2), width: max(0, room), height: height),
      options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine])
    x += min(room, ceil(text.size().width))
    if badge > 0 {
      let count = NSAttributedString(string: "\(badge)", attributes: [.font: style.font(-4, .semibold),
        .foregroundColor: style.onAccent])
      let pill = NSRect(x: x + 6, y: (bounds.height - 16) / 2, width: 16, height: 16)
      style.accent.setFill()
      NSBezierPath(roundedRect: pill, xRadius: style.corner(8), yRadius: style.corner(8)).fill()
      let size = count.size()
      count.draw(at: NSPoint(x: pill.midX - size.width / 2, y: pill.midY - size.height / 2))
      x += 22
    }
    if disclosure, let arrow = style.mark("chevron.down", size: 8) {
      Self.draw(arrow, tint: style.muted, in: NSRect(x: x + 4, y: (bounds.height - 10) / 2, width: 10, height: 10))
    }
    if window?.firstResponder === self, window?.isKeyWindow == true {
      style.accent.setStroke()
      shape.lineWidth = Measures.focusWidth
      shape.stroke()
    }
  }

  static func draw(_ image: NSImage, tint: NSColor?, in box: NSRect) {
    let size = image.size, scale = min(1, box.width / size.width, box.height / size.height)
    let rect = NSRect(x: box.midX - size.width * scale / 2, y: box.midY - size.height * scale / 2,
      width: size.width * scale, height: size.height * scale)
    let shown = tint.map { tint in
      NSImage(size: rect.size, flipped: false) { area in
        image.draw(in: area)
        tint.setFill()
        area.fill(using: .sourceAtop)
        return true
      }
    } ?? image
    shown.draw(in: rect, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
  }

  func drop(_ menu: NSMenu) {
    menu.appearance = style.appearance
    menu.popUp(positioning: nil, at: NSPoint(x: 0, y: bounds.maxY + 4), in: self)
  }
}

final class PageFlow: Surface, Fitted {
  let gap: CGFloat
  var items = [NSView]() {
    didSet {
      subviews = items
      needsLayout = true
    }
  }
  init(_ items: [NSView] = [], gap: CGFloat = 6) {
    self.gap = gap
    self.items = items
    super.init(frame: .zero)
    subviews = items
  }
  required init?(coder: NSCoder) { fatalError() }

  private func place(_ width: CGFloat, _ each: (NSView, NSRect) -> Void) -> CGFloat {
    var x: CGFloat = 0, y: CGFloat = 0, tall: CGFloat = 0
    for item in items where !item.isHidden {
      let size = item.intrinsicContentSize
      let height = item is PageControl ? 28 : max(18, ceil(size.height)), wide = min(width, ceil(size.width) + (item is NSTextField ? 5 : 0))
      if x > 0, x + wide > width { x = 0; y += tall + 6; tall = 0 }
      each(item, NSRect(x: x, y: y, width: wide, height: height))
      x += wide + gap
      tall = max(tall, height)
    }
    return y + tall
  }
  func height(for width: CGFloat) -> CGFloat { place(width) { _, _ in } }
  override func layout() {
    super.layout()
    var rows = [CGFloat: CGFloat]()
    _ = place(bounds.width) { rows[$1.minY] = max(rows[$1.minY] ?? 0, $1.height) }
    _ = place(bounds.width) { item, rect in
      self.put(item, rect.minX, rect.minY + floor(((rows[rect.minY] ?? rect.height) - rect.height) / 2), rect.width, rect.height)
    }
  }
}

final class PageChip: Surface {
  private let words: NSAttributedString
  private let dot: NSColor?
  private let style: Style
  init(_ style: Style, _ text: String, dot: NSColor? = nil, ink: NSColor? = nil) {
    self.style = style
    self.dot = dot
    words = NSAttributedString(string: text, attributes: [.font: style.font(-3), .foregroundColor: ink ?? style.text])
    super.init(frame: .zero)
    setAccessibilityElement(true)
    setAccessibilityRole(.staticText)
    setAccessibilityLabel(text)
  }
  required init?(coder: NSCoder) { fatalError() }
  override var intrinsicContentSize: NSSize {
    NSSize(width: ceil(words.size().width) + 16 + (dot == nil ? 0 : 12), height: 20)
  }
  override func draw(_ dirtyRect: NSRect) {
    let shape = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: style.corner(10), yRadius: style.corner(10))
    style.windowLine.setStroke()
    shape.lineWidth = Measures.hairline(in: window)
    shape.stroke()
    var x: CGFloat = 8
    if let dot {
      dot.setFill()
      NSBezierPath(ovalIn: NSRect(x: x, y: bounds.midY - 3.5, width: 7, height: 7)).fill()
      x += 12
    }
    let height = ceil(words.size().height)
    words.draw(with: NSRect(x: x, y: (bounds.height - height) / 2, width: bounds.width - x - 6, height: height),
      options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine])
  }
  static func color(_ hex: String?) -> NSColor? {
    guard let hex = hex?.replacingOccurrences(of: "#", with: ""), hex.count == 6, let value = Int(hex, radix: 16)
    else { return nil }
    return NSColor(rgb: value)
  }
}

final class PageEditor: Surface, NSTextViewDelegate, Fitted {
  let text = NSTextView()
  private let style: Style
  private let prompt: NSTextField
  private let scroll = OverlayScroll()
  let buttons = PageFlow()
  private let send: PageControl
  private var perform: ((String) async throws -> Void)?
  private let failure: PageNote
  private let allowsEmpty: Bool
  private(set) var busy = false
  var changed: ((String) -> Void)?
  var lines: CGFloat = 4
  var question: String?
  var accepts: Bool { allowsEmpty }

  init(_ style: Style, _ placeholder: String, value: String = "", action: String, cancel: (() -> Void)? = nil,
    allowsEmpty: Bool = false, perform: @escaping (String) async throws -> Void)
  {
    self.style = style
    self.perform = perform
    self.allowsEmpty = allowsEmpty
    prompt = style.label(placeholder, -1, style.muted)
    failure = .make("", style.font(-2), style.red)
    send = PageControl(style, action, look: .primary) {}
    super.init(frame: .zero)
    paint(style.panel, style.corner(Measures.controlRadius), style.windowLine)
    text.string = value
    text.font = style.font(-1)
    text.textColor = style.text
    text.insertionPointColor = style.text
    text.drawsBackground = false
    text.isRichText = false
    text.allowsUndo = true
    text.isVerticallyResizable = true
    text.autoresizingMask = [.width]
    text.textContainer?.widthTracksTextView = true
    text.textContainerInset = NSSize(width: 6, height: 8)
    text.delegate = self
    text.setAccessibilityLabel(placeholder)
    scroll.documentView = text
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    send.run = { [weak self] in
      guard let self else { return }
      if let question { send.ask(question) { [weak self] in self?.submit() } } else { submit() }
    }
    send.toolTip = "⌘↩"
    if let cancel { buttons.items = [PageControl(style, "Cancel", look: .quiet, cancel), send] } else { buttons.items = [send] }
    [scroll, prompt, failure, buttons].forEach(addSubview)
    update()
  }

  required init?(coder: NSCoder) { fatalError() }

  /// The keys do what the button does, its question included.
  private func pressSend() { if send.isEnabled { send.run?() } }

  func submit() {
    let value = text.string
    guard !busy, allowsEmpty || !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, let perform else { return }
    busy = true
    failure.stringValue = ""
    update()
    Task { [weak self] in
      do {
        try await perform(value)
        guard let self else { return }
        busy = false
        text.string = ""
        changed?("")
      } catch {
        guard let self else { return }
        busy = false
        failure.stringValue = pageMessage(error)
      }
      self?.update()
    }
  }

  private func update() {
    prompt.isHidden = !text.string.isEmpty
    send.isEnabled = !busy && (allowsEmpty || !text.string.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    send.needsDisplay = true
    needsLayout = true
    var parent = superview
    while let view = parent, !(view is PageScroll) { (view as? PageColumn)?.changed(); parent = view.superview }
  }
  func textDidChange(_ notification: Notification) { update(); changed?(text.string) }
  func textView(_ textView: NSTextView, doCommandBy selector: Selector) -> Bool {
    guard selector == #selector(NSResponder.insertNewline(_:)), NSApp.currentEvent?.modifierFlags.contains(.command) == true
    else { return false }
    pressSend()
    return true
  }
  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    if event.keyCode == 36, event.modifierFlags.contains(.command), window?.firstResponder === text { pressSend(); return true }
    return super.performKeyEquivalent(with: event)
  }
  func height(for width: CGFloat) -> CGFloat {
    let note = failure.height(for: width - 24)
    return lines * 18 + 16 + 40 + (note > 0 ? note + 6 : 0)
  }
  override func layout() {
    super.layout()
    let note = failure.height(for: bounds.width - 24)
    let bottom = bounds.height - 36
    put(scroll, 4, 2, bounds.width - 8, bottom - (note > 0 ? note + 6 : 0) - 4)
    put(prompt, 15, 10, bounds.width - 30, ceil(prompt.fittingSize.height))
    put(failure, 12, bottom - note - 2, bounds.width - 24, note)
    let width = buttons.items.reduce(CGFloat(-6)) { $0 + $1.intrinsicContentSize.width + 6 }
    put(buttons, bounds.width - width - 8, bottom, width, 28)
  }
}

final class PageEmpty: Surface, Fitted {
  func work(_ style: Style) { icon.showsWorking(true, tint: style.onAccent); icon.isHidden = false }
  private let tile: SoftTile
  private let icon = NSImageView()
  private let heading, words: PageNote
  private let actions: PageFlow
  init(_ style: Style, symbol: String, _ title: String, _ text: String, _ buttons: [PageControl] = []) {
    heading = .make(title, style.font(1, .semibold), style.text, alignment: .center)
    words = .make(text, style.font(-1), style.muted, alignment: .center)
    actions = PageFlow(buttons, gap: 8)
    tile = SoftTile(symbol, .blue, side: 52, style: style)
    super.init(frame: .zero)
    buttons.forEach { $0.rounded = true }
    icon.isHidden = true
    icon.setAccessibilityElement(false)
    [tile, icon, heading, words, actions].forEach(addSubview)
  }
  required init?(coder: NSCoder) { fatalError() }
  private func text(_ width: CGFloat) -> CGFloat { max(1, min(420, width - 32)) }
  func height(for width: CGFloat) -> CGFloat {
    let wide = text(width)
    return 64 + heading.height(for: wide) + 6 + words.height(for: wide) + (actions.items.isEmpty ? 0 : 44)
  }
  override func layout() {
    super.layout()
    let wide = text(bounds.width), x = (bounds.width - wide) / 2
    put(tile, (bounds.width - 52) / 2, 0, 52, 52)
    put(icon, (bounds.width - 36) / 2, 8, 36, 36)
    let title = heading.height(for: wide), body = words.height(for: wide)
    put(heading, x, 64, wide, title)
    put(words, x, 70 + title, wide, body)
    let row = max(0, actions.items.reduce(CGFloat(-8)) { $0 + $1.intrinsicContentSize.width + 8 })
    put(actions, (bounds.width - row) / 2, 86 + title + body, row, 28)
  }
}

final class PagePicker: Surface, NSSearchFieldDelegate, NSTableViewDataSource, NSTableViewDelegate {
  struct Row {
    let id, title: String
    var detail: String?
    var color: NSColor?
    var on = false
  }
  private let style: Style
  private let field = LiteralSearchField()
  private let table = NSTableView()
  private let scroll = OverlayScroll()
  private let note: NSTextField
  private let empty, missing: String
  private let load: (String) async throws -> [Row]
  private let choose: (Row) -> Void
  private var task: Task<Void, Never>?
  private(set) var rows = [Row]()
  weak var popover: NSPopover?

  init(_ style: Style, prompt: String, empty: String, missing: String, known: [Row] = [],
    load: @escaping (String) async throws -> [Row], choose: @escaping (Row) -> Void)
  {
    self.style = style
    self.empty = empty
    self.missing = missing
    self.load = load
    self.choose = choose
    rows = known
    note = style.label("", -2, style.muted)
    super.init(frame: NSRect(x: 0, y: 0, width: 280, height: 320))
    paint(style.panel)
    appearance = style.appearance
    field.placeholderString = prompt
    field.setAccessibilityLabel(prompt)
    field.font = style.font(-1)
    field.focusRingType = .none
    field.delegate = self
    table.addTableColumn(NSTableColumn(identifier: .init("row")))
    table.headerView = nil
    table.style = .plain
    table.backgroundColor = .clear
    table.selectionHighlightStyle = .none
    table.intercellSpacing = .zero
    table.dataSource = self
    table.delegate = self
    table.target = self
    table.action = #selector(pick)
    table.setAccessibilityLabel(prompt)
    scroll.documentView = table
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    [field, scroll, note].forEach(addSubview)
    reload(quick: true)
  }
  required init?(coder: NSCoder) { fatalError() }

  func show(from anchor: NSView) {
    let popover = NSPopover(), controller = NSViewController()
    controller.view = self
    popover.contentViewController = controller
    popover.contentSize = frame.size
    popover.animates = Motion.enabled
    popover.behavior = .transient
    popover.appearance = style.appearance
    self.popover = popover
    popover.show(relativeTo: anchor.bounds, of: anchor, preferredEdge: .maxY)
    window?.makeFirstResponder(field)
  }

  private func reload(quick: Bool = false) {
    task?.cancel()
    note.stringValue = rows.isEmpty ? NativeStrings.text("Loading…") : ""
    let query = field.stringValue.trimmingCharacters(in: .whitespaces)
    task = Task { [weak self] in
      if !quick { try? await Task.sleep(for: .milliseconds(180)) }
      guard !Task.isCancelled, let load = self?.load else { return }
      do {
        let found = try await load(query)
        guard let self, !Task.isCancelled else { return }
        rows = found
        note.stringValue = found.isEmpty ? (query.isEmpty ? empty : missing) : ""
      } catch {
        guard let self, !Task.isCancelled else { return }
        note.stringValue = pageMessage(error)
      }
      self?.table.reloadData()
      self?.highlight(0)
    }
  }
  private func highlight(_ row: Int) {
    guard rows.indices.contains(row) else { return }
    let old = table.selectedRow
    table.selectRowIndexes([row], byExtendingSelection: false)
    table.scrollRowToVisible(row)
    for row in [old, row] where row >= 0 && row < rows.count { table.view(atColumn: 0, row: row, makeIfNecessary: false)?.needsDisplay = true }
  }
  @objc private func pick() {
    let row = table.clickedRow >= 0 ? table.clickedRow : table.selectedRow
    guard rows.indices.contains(row) else { return }
    popover?.close()
    choose(rows[row])
  }
  func controlTextDidChange(_ obj: Notification) { reload() }
  func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
    switch selector {
    case #selector(NSResponder.moveDown(_:)): highlight(min(rows.count - 1, table.selectedRow + 1))
    case #selector(NSResponder.moveUp(_:)): highlight(max(0, table.selectedRow - 1))
    case #selector(NSResponder.insertNewline(_:)): pick()
    case #selector(NSResponder.cancelOperation(_:)): popover?.close()
    default: return false
    }
    return true
  }
  func numberOfRows(in tableView: NSTableView) -> Int { rows.count }
  func tableView(_ tableView: NSTableView, heightOfRow row: Int) -> CGFloat { rows[row].detail == nil ? 30 : 42 }
  func tableView(_ tableView: NSTableView, viewFor column: NSTableColumn?, row: Int) -> NSView? {
    PagePickerRow(style, rows[row]) { [weak table] in table?.selectedRow == row }
  }
  override func layout() {
    super.layout()
    put(field, 8, 8, bounds.width - 16, 26)
    put(scroll, 4, 40, bounds.width - 8, bounds.height - 44)
    put(note, 14, 48, bounds.width - 28, 20)
    table.sizeLastColumnToFit()
  }
}

private final class PagePickerRow: Surface {
  private let style: Style, row: PagePicker.Row, picked: () -> Bool
  init(_ style: Style, _ row: PagePicker.Row, picked: @escaping () -> Bool) {
    self.style = style
    self.row = row
    self.picked = picked
    super.init(frame: .zero)
    setAccessibilityElement(true)
    setAccessibilityLabel([row.title, row.detail, row.on ? NativeStrings.text("Selected") : nil].compactMap { $0 }.joined(separator: ", "))
  }
  required init?(coder: NSCoder) { fatalError() }
  override func draw(_ dirtyRect: NSRect) {
    if picked() {
      style.hover.setFill()
      NSBezierPath(roundedRect: bounds.insetBy(dx: 2, dy: 1), xRadius: style.corner(6), yRadius: style.corner(6)).fill()
    }
    var x: CGFloat = 12
    if let color = row.color {
      color.setFill()
      NSBezierPath(ovalIn: NSRect(x: x, y: (row.detail == nil ? bounds.midY : 14) - 4, width: 8, height: 8)).fill()
      x += 16
    }
    drawPageText(row.title, style.font(-1), style.text, x, row.detail == nil ? (bounds.height - 18) / 2 : 5, bounds.width - x - 34)
    if let detail = row.detail { drawPageText(detail, style.font(-3), style.muted, x, 23, bounds.width - x - 34) }
    if row.on, let check = style.mark("checkmark", size: 10) {
      PageControl.draw(check, tint: style.accent, in: NSRect(x: bounds.width - 26, y: bounds.midY - 6, width: 12, height: 12))
    }
  }
}

@MainActor @discardableResult
func drawPageText(_ text: String, _ font: NSFont, _ color: NSColor, _ x: CGFloat, _ y: CGFloat, _ width: CGFloat,
  right: Bool = false) -> CGFloat
{
  let words = NSAttributedString(string: text, attributes: [.font: font, .foregroundColor: color])
  let size = words.size(), wide = min(max(0, width), ceil(size.width))
  (ScreenMask.attributed(words) ?? words).draw(with: NSRect(x: right ? x - wide : x, y: y, width: wide, height: ceil(size.height)),
    options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine])
  return wide
}

func pageMessage(_ error: Error) -> String {
  switch error {
  case FoxClientError.rejected(let text) where text != "RPC": text
  case FoxClientError.disconnected: "The connection to this computer was lost."
  case FoxClientError.needsPairing: "Sign in to this computer again."
  case FoxClientError.invalidFrame, is DecodingError: "The server sent an answer that this version of Fox cannot read."
  default: error.localizedDescription
  }
}
