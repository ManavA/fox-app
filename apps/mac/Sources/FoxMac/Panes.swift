import AppKit
import FoxKit
import FoxTerm

extension NSColor {
  var terminalRGB: UInt32 {
    let rgb = usingColorSpace(.sRGB) ?? self
    return UInt32((rgb.redComponent * 255).rounded()) << 16
      | UInt32((rgb.greenComponent * 255).rounded()) << 8
      | UInt32((rgb.blueComponent * 255).rounded())
  }
}

final class PaneView: Surface, NSSearchFieldDelegate {
  static let headerHeight: CGFloat = 28
  static let gap: CGFloat = 7
  static let control = NSSize(width: 22, height: 24)
  static let controlGap: CGFloat = 8
  static let textInset: CGFloat = 28
  let header = PaneHeader()
  private let kind = NSImageView()
  private let edge = DragDecoration()
  weak var workspace: Workspace?
  var pane: Pane?
  var browserTitle: String? {
    guard let browser = content as? Browser else { return nil }
    return browser.page?.title.flatMap { $0.isEmpty ? nil : $0 } ?? browser.page?.url?.host
  }
  var titleChanged: (() -> Void)?
  var leaving = false
  override func draggingEntered(_ info: any NSDraggingInfo) -> NSDragOperation {
    content is Conversation ? .copy : []
  }
  override func performDragOperation(_ info: any NSDraggingInfo) -> Bool {
    guard let chat = content as? Conversation, chat.intake(info.draggingPasteboard) else { return false }
    if let pane { workspace?.focus(pane) }
    return true
  }
  private lazy var actions = Quiet.attach(self) { [weak self] in self.map { ($0.zoomedIn ? [$0.close] : [$0.split, $0.zoom, $0.close]) + [$0.refresh].compactMap { $0 } } ?? [] }
  /// Changes has a bar of its own with choices.
  private var ownsHeader: Bool { (content as? Inspector)?.sharesHeader == false }
  private var refresh: ActionButton? { (content as? Inspector).flatMap { $0.sharesHeader ? $0.refresh : nil } }
  func lookForPointer() { actions.look() }
  /// Which of the panes shows alone, such as "1 of 2".
  let position = MaskingLabel(labelWithString: "")
  var outline: CGRect? { edge.isHidden ? nil : edge.frame }
  var outlineLayer: CALayer? { edge.layer }
  override func hitTest(_ point: NSPoint) -> NSView? {
    guard !leaving, let view = super.hitTest(point) else { return nil }
    guard ownsHeader, headerShown, convert(point, from: superview).y < Self.headerHeight + 4,
      !(view is NSControl) || (view as? NSTextField)?.isEditable == false
    else { return view }
    return header
  }
  override func resetCursorRects() {
    guard ownsHeader, headerShown else { return }
    addCursorRect(NSRect(x: 0, y: 0, width: bounds.width, height: Self.headerHeight + 4), cursor: .openHand)
  }
  var terminalStopped: Bool { stopped }
  var renamingTerminal: Bool { renameField?.superview != nil }
  var focused = false {
    didSet { if focused != oldValue { updateChrome(); needsLayout = true } }
  }
  var hovered = false {
    didSet { if hovered != oldValue { updateChrome(); needsLayout = true } }
  }
  var headerShown = false {
    didSet { if headerShown != oldValue { needsLayout = true; updateHeaderArea() } }
  }
  var framed = false {
    didSet { if framed != oldValue { updateChrome() } }
  }
  var headerOnHover = false {
    didSet { if headerOnHover != oldValue { needsLayout = true; updateTrackingAreas() } }
  }
  private var headerTouched = false {
    didSet { if headerTouched != oldValue { needsLayout = true } }
  }
  private var headerArea: NSTrackingArea?
  private var headerFloats: Bool { headerOnHover && !renamingTerminal && !NSWorkspace.shared.isVoiceOverEnabled }

  func touchHeader(_ touched: Bool) { headerTouched = touched }
  private func updateHeaderArea() {
    if let headerArea { removeTrackingArea(headerArea) }
    headerArea = nil
    guard headerOnHover, headerShown else { return }
    let area = NSTrackingArea(rect: NSRect(x: 0, y: 0, width: bounds.width, height: Self.headerHeight),
      options: [.activeInKeyWindow, .mouseEnteredAndExited, .enabledDuringMouseDrag], owner: self)
    addTrackingArea(area)
    headerArea = area
  }
  var zoomedIn = false {
    didSet {
      guard zoomedIn != oldValue else { return }
      zoom.alphaValue = 1
      actions.settle()
      needsLayout = true
    }
  }
  var headerReserve: CGFloat = 0 {
    didSet { if headerReserve != oldValue { needsLayout = true } }
  }
  var attention: TabAttention? {
    didSet { if attention != oldValue { updateState(); needsLayout = true } }
  }
  private let stateMark = NSImageView()
  private func updateState() {
    guard let palette else { return }
    stateMark.image = attention.flatMap { NSImage(systemSymbolName: $0.symbol, accessibilityDescription: $0.label) }?
      .withSymbolConfiguration(.init(pointSize: 11, weight: .medium))
    stateMark.contentTintColor = attention?.tint(palette)
    stateMark.toolTip = attention?.label
    stateMark.showsWorking(attention == .working, tint: attention?.tint(palette) ?? palette.muted)
  }
  private func updateChrome() {
    guard let palette else { return }
    let highlighted = focused
    if pane?.terminalRef != nil, docked {
      let terminal = content as? TerminalView
      terminal?.cursorIsActive = focused
      let background = terminal.map { NSColor(rgb: Int($0.theme.background)) } ?? palette.canvas
      header.paint(background)
    } else {
      header.paint(palette.canvas)
    }
    label.font = palette.font(-3, highlighted ? .medium : .regular)
    label.textColor = highlighted ? palette.text : palette.muted
    position.font = palette.font(-3)
    position.textColor = palette.muted
    if pane?.terminalRef != nil {
      kind.contentTintColor = highlighted ? palette.text
        : palette.muted.blended(withFraction: 0.35, of: palette.text) ?? palette.muted
    }
    let radius = framed ? palette.corner(10) : 0
    edge.paint(.clear, radius, palette.paneFocusInk(
      terminalBackground: (content as? TerminalView)?.theme.background))
    edge.layer?.borderWidth = 1.5
    let ground = (content as? TerminalView).map { NSColor(rgb: Int($0.theme.background)) } ?? palette.canvas
    paint(ground, radius, framed && !focused && palette.terminal
      ? palette.line.withAlphaComponent(palette.line.alphaComponent * 0.5) : nil)
    layer?.masksToBounds = framed
    edge.isHidden = !framed || !focused
    updateState()
    actions.settle()
  }
  private let historyScroller = TerminalHistoryScroller()
  private let findBar = Surface()
  private var findControls = [ActionButton]()
  private let find = LiteralSearchField()
  private let findStatus = MaskingLabel(labelWithString: "")
  private let dropBanner = Surface()
  private var terminalEditor: NSView?
  private var interruptedOffer: InterruptedTerminalOffer?
  private let dropLabel = MaskingLabel(labelWithString: "")
  private let dropProgress = WorkingSign()
  private let dropPercent = NSTextField(labelWithString: "")
  private var dropRunning = false
  private var dropAction: ActionButton?
  private var copyDroppedPath: ActionButton?
  private var gridConflict = false
  private var terminalSizeBlock: String? {
    guard let ref = pane?.terminalRef, let workspace else { return NativeStrings.text("This computer is not connected") }
    return workspace.terminalOperationBlock(ref)
  }
  private(set) lazy var sizeNote: TerminalSizeNote? = palette.map { TerminalSizeNote($0) { [weak self] in
    guard let self, terminalSizeBlock == nil else { return }
    sizeNote?.failed = false
    (content as? TerminalView)?.useMySize(nil)
  } }
  private weak var renameField: WorkspaceNameField?
  private let hints = MaskingLabel(wrappingLabelWithString: "")
  private(set) var finding = false
  private var prefix = false
  private(set) var prefixMiss: String?
  private var prefixHelp: Task<Void, Never>?
  private var copying = false
  private var stopped = false
  private var palette: Style?
  var folder = ""
  var place: String {
    let computer = pane?.chatID.flatMap { workspace?.markStyle(for: $0)?.name } ?? ""
    return [folder, computer].filter { !$0.isEmpty }.joined(separator: " · ")
  }
  var program = "Shell"
  func terminalTitle(_ name: String, stopped: Bool = false) {
    let changed = name != program || self.stopped != stopped
    program = name
    self.stopped = stopped
    label.stringValue = name
    needsLayout = true
    if changed { titleChanged?() }
  }
  static func configureTerminalAppearance(_ term: TerminalView, style s: Style, preferences prefs: Preferences) {
    let base = prefs.appearanceTerminalTheme(s)
    #if FOX_STORE
      term.theme = base
    #else
      if prefs.terminalThemeID == nil, let imported = prefs.importedTerminalLook {
        term.theme = imported.apply(to: base, ensureReadable: prefs.terminalReadableColors != false)
      } else {
        term.theme = base
      }
    #endif
    term.alternatePrefix = prefs.keyboardTerminalPrefix == .controlSpace
    term.prefixEnabled = prefs.keyboardTerminalPrefix != .off
    term.optionAsMeta = prefs.terminalOptionAsAlt == nil && prefs.optionMeta == true
    term.optionAsAlt = prefs.terminalOptionAsAlt ?? "off"
    term.confirmPaste = prefs.confirmTerminalPaste != false
    term.grayscaleFonts = s.fontSmoothing
    term.cursorStyle = prefs.terminalCursorStyle ?? "block"
    term.cursorBlink = prefs.terminalCursorBlink != false
    term.cursorTrail = prefs.terminalCursorTrail == true
    term.smoothScrolling = prefs.terminalSmoothScroll == true
    term.scrollSpeed = Double(prefs.terminalScrollSpeed ?? 100) / 100
    term.copyFlash = prefs.terminalCopyFlash != false
    term.animates = { [weak term] in term.map { Motion.runs(in: $0) } ?? false }
    term.setTypography(family: s.terminalFont().fontName, size: Int(s.terminalSize),
      lineHeight: prefs.terminalLineHeight ?? 100)
    term.messageSendOnReturn = prefs.sendReturn
    term.messageColors = (s.panel, s.text, s.line, s.muted)
    term.asksPaste { s }
  }

  func configure(_ s: Style, _ prefs: Preferences) {
    palette = s
    if let browser = content as? Browser { browser.apply(s) }
    (content as? DevicePanel)?.apply(s)
    if let panel = content as? Inspector {
      panel.apply(s)
      panel.applyDiffPreferences(prefs)
    }
    label.lineBreakMode = .byTruncatingMiddle
    for b in [split, close, zoom] {
      b.contentTintColor = s.muted
      b.setInteraction(hover: s.hover, pressed: s.pressed)
    }
    kind.image = pane.flatMap {
      NSImage(systemSymbolName: $0.symbol, accessibilityDescription: nil)
    }?
    .withSymbolConfiguration(.init(pointSize: 11, weight: .medium))
    kind.contentTintColor = s.muted
    guard let term = content as? TerminalView else {
      updateChrome()
      return
    }
    Self.configureTerminalAppearance(term, style: s, preferences: prefs)
    updateChrome()
    hints.font = s.font(-3, .medium, mono: true)
    hints.textColor = s.accent
    hints.paint(s.panel, s.corner(6))
    hints.alignment = .center
    find.delegate = self
    find.placeholderString = "Find in terminal"
    find.setAccessibilityLabel("Find in terminal")
    find.font = s.font(-1)
    find.textColor = s.text
    find.isBordered = false
    find.drawsBackground = false
    find.focusRingType = .none
    (find.cell as? NSSearchFieldCell)?.searchButtonCell = nil
    (find.cell as? NSSearchFieldCell)?.cancelButtonCell = nil
    findBar.paintChrome(s.panel, radius: s.corner(Measures.cardRadius), edge: s.line)
    findStatus.font = s.font(-2)
    findStatus.alignment = .right
    findStatus.textColor = s.muted
    dropLabel.textColor = s.text
    dropLabel.font = s.font(-2)
    dropLabel.lineBreakMode = .byTruncatingTail
    dropPercent.textColor = s.muted
    dropPercent.font = s.font(-2)
    dropPercent.alignment = .right
    dropBanner.paint(s.panel, s.corner(6), s.line)
    term.onFindStatus = { [weak self] selected, total in
      guard let self else { return }
      findStatus.stringValue = find.stringValue.isEmpty ? "" : total == 0 ? "0 matches" : "\(selected) of \(total)"
      for button in findControls.prefix(2) { button.isEnabled = total > 0 }
      needsLayout = true
    }
    historyScroller.scrollerStyle = .overlay
    historyScroller.ink = s.muted.withAlphaComponent(s.dark ? 0.68 : 0.44)
    historyScroller.target = self
    historyScroller.action = #selector(scrollHistory(_:))
    historyScroller.setAccessibilityLabel("Terminal scrollback")
    term.onScrollbackChanged = { [weak self] in self?.updateHistoryScroller() }
    term.onGridConflict = { [weak self] conflict in self?.gridConflict = conflict
      if !conflict { self?.sizeNote?.failed = false }
      self?.needsLayout = true
    }
    term.onSizeRefused = { [weak self] in
      guard let self, terminalSizeBlock == nil else { return }
      sizeNote?.failed = true
    }
    term.onDropStatus = { [weak self, weak term] status, running, path in
      guard let self, let palette else { return }
      dropBanner.isHidden = status == nil
      dropLabel.stringValue = status ?? ""
      let action = palette.button(running ? "Cancel" : "Close") { [weak self, weak term] in
        if running { term?.cancelFileDrop() } else { self?.dropBanner.isHidden = true }
      }
      let copy = path.map { path in
        palette.button("Copy path") {
          NSPasteboard.general.clearContents()
          NSPasteboard.general.setString(path, forType: .string)
        }
      }
      dropAction = status == "Drop to insert the path" ? nil : action
      copyDroppedPath = copy
      dropRunning = running
      dropProgress.isHidden = !running || !dropPercent.stringValue.isEmpty
      dropPercent.isHidden = !running || dropPercent.stringValue.isEmpty
      dropBanner.subviews = [dropLabel, dropProgress, dropPercent] + [dropAction, copy].compactMap { $0 }
      needsLayout = true
    }
    term.onDropProgress = { [weak self] fraction in
      guard let self else { return }
      dropPercent.stringValue = fraction.map { $0.formatted(.percent.precision(.fractionLength(0)).locale(NativeStrings.locale)) } ?? ""
      dropPercent.isHidden = !dropRunning || fraction == nil
      dropProgress.isHidden = !dropRunning || fraction != nil
      needsLayout = true
    }
    findControls = [
      s.button("Previous match", "chevron.up") { [weak term] in term?.findNext() },
      s.button("Next match", "chevron.down") { [weak term] in term?.findNext(older: false) },
      s.button("Close search", "xmark") { [weak self] in self?.search(false) },
    ]
    for button in findControls { button.setInteraction(hover: s.hover, pressed: s.pressed) }
    for button in findControls.prefix(2) { button.isEnabled = false }
    term.modeChanged = { [weak self] prefix, copy in
      guard let self else { return }
      prefixHelp?.cancel()
      self.prefix = false
      prefixMiss = nil
      copying = copy
      needsLayout = true
      if prefix {
        prefixHelp = Task { [weak self] in
          do { try await Task.sleep(for: .milliseconds(400)) } catch { return }
          self?.prefix = true
          self?.needsLayout = true
        }
      }
    }
    term.prefixMissed = { [weak self] key in
      guard let self else { return }
      prefixHelp?.cancel()
      prefixMiss = key
      self.prefix = true
      needsLayout = true
    }
    terminalTitle(program, stopped: stopped)
    needsLayout = true
  }
  func showInterruptedCommand(_ command: String?, canOperate: Bool) {
    guard let command, canOperate, let palette, let ref = pane?.terminalRef,
      content is TerminalView
    else {
      if command == nil { interruptedOffer?.clear() }
      else { interruptedOffer?.isHidden = true }
      if interruptedOffer != nil { needsLayout = true }
      return
    }
    let offer = interruptedOffer ?? InterruptedTerminalOffer(palette) { [weak self] action in
      guard let self, let workspace, workspace.allowsWorkspaceOperation("terminal:operate") else { return nil }
      return Task {
        do {
          try await workspace.server.send(.interruptedTerminalCommand(ref, action: action))
          return true
        } catch {
          workspace.report(error.localizedDescription)
          return false
        }
      }
    }
    interruptedOffer = offer
    offer.update(command, style: palette)
    if offer.superview == nil { addSubview(offer) }
    needsLayout = true
  }

  func renameTerminal() {
    guard let pane, let workspace, let id = workspace.tabs.active,
      pane.terminalRef != nil, workspace.allowsWorkspaceOperation("terminal:operate"),
      renameField?.superview == nil
    else { return }
    let field = WorkspaceNameField(workspace.paneTitle(pane), label: "Terminal name",
      style: workspace.s, returnFocus: responder) { [weak workspace] name in
      workspace?.renameTab(id, pane: pane, to: name)
    }
    renameField = field
    header.addSubview(field)
    needsLayout = true
    layoutSubtreeIfNeeded()
    field.begin()
  }

  private func updateHistoryScroller() {
    guard docked, let term = content as? TerminalView, let scroll = term.scrollback else {
      historyScroller.isHidden = true
      return
    }
    historyScroller.isHidden = false
    historyScroller.doubleValue = scroll.position
    historyScroller.knobProportion = scroll.proportion
    historyScroller.needsDisplay = true
  }

  @objc private func scrollHistory(_ sender: NSScroller) {
    guard let term = content as? TerminalView, let scroll = term.scrollback else { return }
    let position = switch sender.hitPart {
    case .decrementPage, .decrementLine: scroll.position - scroll.proportion
    case .incrementPage, .incrementLine: scroll.position + scroll.proportion
    default: sender.doubleValue
    }
    term.scrollHistory(to: position)
    updateHistoryScroller()
  }

  func search(_ enabled: Bool) {
    guard let term = content as? TerminalView else { return }
    finding = enabled
    updateChrome()
    if !enabled {
      find.stringValue = ""
      term.searchText = ""
    }
    needsLayout = true
    layoutSubtreeIfNeeded()
    window?.makeFirstResponder(enabled ? find as NSView : term)
    if enabled { find.selectText(nil) }
  }
  func controlTextDidChange(_ obj: Notification) {
    (content as? TerminalView)?.searchText = find.stringValue
  }
  func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
    if selector == #selector(cancelOperation(_:)) {
      search(false)
      return true
    }
    let modified = selector == #selector(insertNewlineIgnoringFieldEditor(_:))
    if selector == #selector(insertNewline(_:)) || modified {
      (content as? TerminalView)?.findNext(
        older: modified || NSApp.currentEvent?.modifierFlags.contains(.shift) == true)
      return true
    }
    return false
  }
  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    for area in trackingAreas where area.owner === self { removeTrackingArea(area) }
    addTrackingArea(
      NSTrackingArea(
        rect: .zero, options: [.activeInKeyWindow, .mouseEnteredAndExited, .inVisibleRect],
        owner: self))
    updateHeaderArea()
  }
  override func mouseEntered(with event: NSEvent) {
    if event.trackingArea === headerArea { headerTouched = true } else { hovered = true; needsLayout = true }
  }
  override func mouseExited(with event: NSEvent) {
    if event.trackingArea === headerArea { headerTouched = false } else { hovered = false; needsLayout = true }
  }

  func placeTerminalEditor(_ editor: NSView?) {
    terminalEditor?.removeFromSuperview()
    terminalEditor = editor
    if let editor { addSubview(editor, positioned: .below, relativeTo: dropBanner) }
    needsLayout = true
    layoutSubtreeIfNeeded()
  }

  func applyTerminalIndicator(_ indicator: (image: NSImage?, suffix: String, attention: String?)) {
    kind.image = indicator.image
    kind.toolTip = indicator.attention
    kind.setAccessibilityLabel(indicator.attention)
    label.stringValue = program + indicator.suffix
  }

  func name(_ title: String, folder: String) {
    if pane?.terminalRef != nil { program = title }
    label.stringValue = title
    self.folder = folder
    needsLayout = true
  }
  let content: NSView
  let label: NSTextField
  let split, close, zoom: ActionButton
  var docked = false {
    didSet {
      guard docked != oldValue else { return }
      (content as? TerminalView)?.reservesCommandGutter = docked
      updateChrome()
      needsLayout = true
    }
  }
  init(_ view: NSView, _ name: String, _ style: Style) {
    content = view
    label = style.label(name, -2, nil, .medium)
    split = style.button("Split right", "rectangle.split.2x1") {}
    close = style.button("Close pane", "xmark") {}
    zoom = style.button("Zoom pane", "arrow.up.left.and.arrow.down.right") {}
    super.init(frame: .zero)
    paint(style.sidebar)
    header.host = self
    header.subviews = [kind, label, stateMark, position, split, zoom, close]
    edge.wantsLayer = true
    dropBanner.isHidden = true
    findBar.isHidden = true
    findBar.subviews = [find, findStatus] + findControls
    historyScroller.isHidden = true
    subviews = [content, header, historyScroller, dropBanner, findBar, edge]
    if content is Conversation { registerForDraggedTypes([.fileURL, .png, .tiff]) }
  }
  required init?(coder: NSCoder) { fatalError() }
  var responder: NSView {
    if let chat = content as? Conversation { return chat.program.map(\.terminal) ?? (chat.finding ? chat.findBar.field : chat.editor) }
    return (content as? Browser)?.address as NSView? ?? content
  }
  override func layout() {
    super.layout()
    let w = bounds.width
    let terminal = content is TerminalView
    let floats = headerFloats && headerShown
    header.isHidden = ownsHeader || !(headerShown || renamingTerminal || refresh != nil) || floats && !headerTouched
    edge.isHidden = !framed || !focused
    let headerHeight = Self.headerHeight
    let start: CGFloat = header.isHidden || floats ? 0 : headerHeight
    put(header, 0, 0, w, headerHeight)
    put(edge, 0, 0, w, bounds.height)
    zoom.toolTip = NativeStrings.text(zoomedIn ? "Show all panes" : "Zoom pane")
    zoom.setAccessibilityLabel(zoom.toolTip)
    zoom.setAccessibilityValue(zoomedIn)
    zoom.image = NSImage(systemSymbolName: zoomedIn ? "arrow.down.right.and.arrow.up.left"
      : "arrow.up.left.and.arrow.down.right", accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: 11, weight: .regular))
    let place = place
    header.toolTip = place.isEmpty ? nil : place
    header.setAccessibilityLabel([label.stringValue, place].filter { !$0.isEmpty }.joined(separator: ", "))
    var x = w - 6 - headerReserve
    for (control, minimum) in [(close, CGFloat(90)), (zoom, 150), (split, 220)] + (refresh.map { [($0, 120)] } ?? []) {
      control.isHidden = w - headerReserve < minimum || zoomedIn && control === split
      guard !control.isHidden else { continue }
      x -= Self.control.width
      header.put(control, x, 2, Self.control.width, Self.control.height)
      x -= Self.controlGap
    }
    position.isHidden = !zoomedIn || position.stringValue.isEmpty
    if !position.isHidden {
      let width = ceil(position.cell?.cellSize.width ?? 0) + 2
      x -= width - 2
      header.put(position, x, floor((headerHeight - 16) / 2), width, 16)
      x -= Self.controlGap
    }
    close.isEnabled = pane?.terminalRef == nil || workspace?.lacksTerminals(pane?.chatID) == true
      || workspace?.allowsWorkspaceOperation("terminal:operate") == true
    split.isEnabled = pane.map { workspace?.canSplitPane($0) == true } ?? false
    let markWidth: CGFloat = attention == nil ? 0 : 18
    let available = max(0, x - Self.textInset - markWidth)
    let titleWidth = min(
      ceil(label.cell?.cellSize.width ?? label.intrinsicContentSize.width) + 2, available)
    header.put(kind, 10, 8, 13, 13)
    let titleHeight = ceil(label.fittingSize.height)
    let y = floor((headerHeight - titleHeight) / 2)
    header.put(label, Self.textInset, y, titleWidth, titleHeight)
    if let renameField, renameField.superview === header { header.put(renameField, Self.textInset, 3, min(180, available), 24) }
    stateMark.isHidden = attention == nil
    header.put(stateMark, Self.textInset + titleWidth + 3, 7, 14, 14)
    close.toolTip = NativeStrings.text("Close pane")
    close.setAccessibilityLabel("Close \(label.stringValue)")
    guard terminal else {
      put(content, 0, start, w, bounds.height - start)
      return
    }
    findBar.isHidden = !finding
    if finding {
      let size = Surface.findSize(in: w)
      put(findBar, w - size.width - Measures.findInset, start + Measures.findInset, size.width, size.height)
      findBar.arrangeFind(find, findStatus, findControls.reversed())
    }
    let inset: CGFloat = docked ? 3 : 10
    var terminalTop = start
    if let interruptedOffer, !interruptedOffer.isHidden {
      put(interruptedOffer, 0, start, w, 30)
      terminalTop += 30
    }
    let topInset: CGFloat = docked ? (start == 0 ? 9 : 3) : 6
    let editorHeight = terminalEditor == nil ? 0 : min(140, bounds.height * 0.75)
    put(content, inset, terminalTop + topInset, max(0, w - inset - 4),
      max(0, bounds.height - terminalTop - topInset - 4 - editorHeight))
    if let terminalEditor { put(terminalEditor, 0, bounds.height - editorHeight, w, editorHeight) }
    put(historyScroller, w - 12, terminalTop, 12, max(0, bounds.height - terminalTop - 2 - editorHeight))
    updateHistoryScroller()
    if let sizeNote {
      sizeNote.allowTakeover(blockedBy: terminalSizeBlock)
      sizeNote.isHidden = !gridConflict || copying || finding
      let wide = sizeNote.width(max(0, w - 24))
      put(sizeNote, max(0, w - wide - 16), start + 4, wide, 28)
    }
    if !dropBanner.isHidden {
      let width = max(0, w - 16)
      put(dropBanner, 8, max(start, bounds.height - 38), width, 30)
      dropBanner.put(dropLabel, 8, 6, max(0, width - (copyDroppedPath == nil ? (dropPercent.isHidden ? 94 : 123) : 156)), 18)
      dropBanner.put(dropProgress, width - 88, 6, 18, 18)
      dropBanner.put(dropPercent, width - 113, 6, 43, 18)
      if let dropAction { dropBanner.put(dropAction, width - 62, 2, 58, 26) }
      if let copyDroppedPath { dropBanner.put(copyDroppedPath, width - 146, 2, 82, 26) }
    }
    hints.isHidden = !prefix && (!copying || finding)
    if !hints.isHidden {
      hints.stringValue =
        prefix
        ? "C tab, % right, \" down, Z zoom, X close\nArrows or HJKL pane, , rename, N/P cycle, 1–9 tab\n[ copy, / find, ⌃B send, Esc close"
        : NativeStrings.text("Copy mode: arrows move, W next word, E end of word, V select, / find, N next match, Y copy, Esc ends")
      if prefix, let prefixMiss {
        hints.stringValue = String(format: NativeStrings.text("No action for %@"), prefixMiss) + "\n" + hints.stringValue
      }
      if prefix, (content as? TerminalView)?.alternatePrefix == true {
        hints.stringValue = hints.stringValue.replacingOccurrences(of: "⌃B send", with: "⌃Space send")
      }
      let height =
        ceil(
          hints.cell!.cellSize(forBounds: NSRect(x: 0, y: 0, width: max(30, w - 24), height: 200))
            .height) + 6
      put(hints, Self.textInset, start, w - Self.textInset - 12, height)
    }
  }
}

final class PaneHeader: Surface {
  weak var host: PaneView?
  override var mouseDownCanMoveWindow: Bool { false }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func resetCursorRects() { addCursorRect(bounds, cursor: .openHand) }
  override func hitTest(_ point: NSPoint) -> NSView? {
    guard let view = super.hitTest(point), !isHidden else { return nil }
    if view is NSControl, !(view is NSTextField || view is NSImageView) || (view as? NSTextField)?.isEditable == true {
      return view
    }
    return self
  }
  override func menu(for event: NSEvent) -> NSMenu? {
    guard let host, let pane = host.pane else { return nil }
    return host.workspace?.paneMenu(pane)
  }

  override func mouseDown(with event: NSEvent) {
    guard let host, let workspace = host.workspace, let pane = host.pane,
      let id = workspace.tabs.active
    else { return }
    workspace.focus(pane, markRead: pane != workspace.selected)
    if event.clickCount == 2 {
      workspace.toggleZoom(pane)
      return
    }
    workspace.beginDrag(tab: id, pane: pane, at: event.locationInWindow)
  }
  override func mouseDragged(with event: NSEvent) {
    host?.workspace?.trackDrag(at: event.locationInWindow)
  }
  override func mouseUp(with event: NSEvent) {
    host?.workspace?.endDrag(at: event.locationInWindow)
  }
}

extension Workspace {
  var usesWorkspaceTabs: Bool { p.showTabs != false }
  var workspaceLayout: Layout? {
    usesWorkspaceTabs ? tabs.layout : selected.map(Layout.pane)
  }
  var leaves: [Pane] { workspaceLayout?.leaves ?? [] }
  var selected: Pane? {
    let selected = tabs.active.flatMap { tabs.focused(in: $0) }
    guard !usesWorkspaceTabs else { return selected }
    if case .chat = selected { return selected }
    return tabs.layout?.leaves.first(where: \.isConversation)
      ?? selected?.chatID.flatMap { id in shell.chats.contains { $0.id == id } ? .chat(id) : nil }
  }
  var terminal: TerminalView? { window?.firstResponder as? TerminalView }
  var focused: Conversation? { selected.flatMap { panes[$0]?.content as? Conversation } }
  var primary: Conversation? {
    leaves.lazy.compactMap { self.panes[$0]?.content as? Conversation }.first
  }
  var secondary: NSView? { leaves.dropFirst().first.flatMap { panes[$0]?.content } }
  var current: Chat? {
    guard case .chat(let id) = tabs.active.flatMap(tabSubject) else { return nil }
    return shell.chats.first { $0.id == id }
  }
  var commandChat: Chat? {
    guard let id = selected?.chatID else { return nil }
    return shell.chats.first { $0.id == id }
  }
  var contextChat: Chat? {
    current
      ?? leaves.lazy.compactMap { leaf in
        self.shell.chats.first { $0.id == leaf.chatID }
      }.first
  }

  func updateSidebar() {
    let chats = Set(
      leaves.compactMap { pane -> String? in
        if case .chat(let id) = pane { return id }
        return nil
      })
    sidebar.providers = Dictionary((providers + computers.flatMap(\.facts.providers)).map { ($0.instanceId, $0) }, uniquingKeysWith: { first, _ in first })
    sidebar.visibleChats = chats
    sidebar.projectOrder = orderedSettingsProjects.map(\.id)
    sidebar.update(shell, sidebar.activeTerminalTab?() == nil ? current?.id : nil)
  }

  func focus(_ pane: Pane?, takingResponder: Bool = true, markRead: Bool = true) {
    guard let id = tabs.active, let pane, let host = panes[pane] else { return }
    let changedSelection = pane != selected
    if changedSelection { motion.begin() }
    defer { if changedSelection { motion.end() } }
    tabs.remember(pane, in: id)
    if zoomedTerminalTab == id { needsLayout = true }
    if zoomed != nil {
      zoomed = pane
      needsLayout = true
    }
    for (key, view) in panes { view.focused = key == pane }
    if changedSelection {
      needsLayout = true
      updateSidebar()
      rebuildStrip()
      palette?.paneChanged?()
      if !alerts.isEmpty { offerNoticeActions() }
      changed?()
    }
    if markRead, case .chat(let chat) = pane, live && facts(for: chat).connected,
      let row = shell.chats.first(where: { $0.id == chat }), row.unread
    {
      readResults[chat] = row.resultAt
      sendRead(chat)
    }
    if takingResponder {
      layoutSubtreeIfNeeded()
      window?.makeFirstResponder(host.responder)
    }
    if window?.isKeyWindow == true { owner?.root.attention.frontChanged() }
  }
  private func sendRead(_ chat: String) {
    guard unreadSubmitted.insert(chat).inserted else { return }
    Task {
      do {
        try await server.send(.markRead(chat, true))
      } catch {
        unreadSubmitted.remove(chat)
        report(error.localizedDescription)
      }
    }
  }

  /// A result that arrives while its chat is in front is read. A chat the person marked unread stays so until the next result.
  func readFrontChat() {
    guard live, isInFront(), case .chat(let id) = selected, facts(for: id).connected,
      let chat = shell.chats.first(where: { $0.id == id }), let result = chat.resultAt, readResults[id] != result
    else { return }
    readResults[id] = result
    if chat.unread { sendRead(id) }
  }
  var effectiveZoom: Pane? {
    zoomed ?? (zoomedTerminalTab != nil && zoomedTerminalTab == tabs.active ? selected : nil)
  }

  func toggleZoom(_ key: Pane?) {
    guard leaves.count > 1 || effectiveZoom != nil else { return }
    motion.begin()
    defer { motion.end() }
    if let shown = effectiveZoom {
      zoomed = nil
      zoomedTerminalTab = nil
      focus(shown)
    } else {
      zoomed = key
      focus(key)
    }
    needsLayout = true
    changed?()
  }
  func toggleTerminalDrawer() {
    guard let chat = contextChat, !openingDrawer else { return }
    if !usesWorkspaceTabs {
      if let panel = inspector, panel.classicPane?.content is TerminalView { panel.dismiss() }
      else if let pane = drawerPanes[chat.id] { showClassicPanel(pane, for: chat.id) }
      else { addTerminal(down: true, drawer: true) }
      return
    }
    if let pane = drawerPanes[chat.id] {
      if leaves.contains(pane) {
        closePane(pane)
      } else {
        showPanel(pane, down: true)
      }
      return
    }
    addTerminal(down: true, drawer: true)
  }

  func addTerminal(tab: Bool = false, down: Bool = false, agent: NativeAgent? = nil, drawer: Bool = false) {
    if !drawer, agent == nil, let source = selected, source.terminalRef != nil {
      if tab, let project = workspaceLaunchProject {
        launchWorkspaceTerminal(project, kind: "terminal", agent: nil, model: nil)
      } else if !tab {
        splitWorkspaceTerminal(source: source, down: down)
      }
      return
    }
    guard let chat = selected?.chatID, allowsWorkspaceOperation("terminal:operate", for: chat),
      let folder = workspaceLaunchProject, let server = commandServer(for: chat)
    else { return }
    let openInTab = tab
    let ref =
      agent.map { TerminalRef(chatID: chat, agent: $0) }
      ?? nextShell(in: chat)
    let origin = tabs.active
    let mount = { [weak self] in
      guard let self else { return }
      let pane = Pane.terminal(chat, ref.terminalID)
      if drawer || !usesWorkspaceTabs { self.drawerPanes[chat] = pane; self.openingDrawer = false }
      if !usesWorkspaceTabs {
        showClassicPanel(pane, for: chat)
        return
      }
      if !openInTab && self.tabs.active == origin && self.leaves.count < Layout.limit {
        self.showPanel(pane, down: down)
      } else {
        self.tabs.insert(.pane(pane))
        self.zoomed = nil
        self.displayTab()
        self.focus(pane)
      }
    }
    if live {
      if drawer { openingDrawer = true }
      openingTerminals.insert(ref)
      if usesWorkspaceTabs {
        mount()
        Task { await openMounted(ref, chat: chat, folder: folder, using: server) }
        return
      }
      Task {
        defer {
          openingTerminals.remove(ref)
          if drawer { openingDrawer = false }
        }
        let path: String
        if let newChat = drafts[chat]?.newChat {
          path = newChat.worktreePath ?? folder.path
        } else if let remote = server as? RemoteServer {
          path = await remote.loadedDirectory(chat) ?? folder.path
        } else {
          path = folder.path
        }
        do {
          try await server.send(.openTerminal(ref, cwd: path, size: .init(cols: 90, rows: 28),
            worktree: drafts[chat]?.newChat?.worktreePath, projectRoot: folder.path))
          mount()
        } catch {
          guard origin == tabs.active else { return }
          let pane = Pane.terminal(chat, ref.terminalID)
          tabs.terminalLaunchFailures[pane] = .init(message: error.localizedDescription, directory: path,
            worktree: drafts[chat]?.newChat?.worktreePath, model: nil)
          mount()
        }
      }
    } else {
      mount()
    }
  }
  func openMounted(_ ref: TerminalRef, chat: String, folder: Project, using captured: (any FoxServer)? = nil) async {
    guard let server = captured ?? commandServer(for: chat) else { return }
    let draft = drafts[chat]?.newChat
    let known = draft.map { $0.worktreePath ?? folder.path }
    let path: String
    if let known { path = known } else { path = await (server as? RemoteServer)?.loadedDirectory(chat) ?? folder.path }
    var failure: TerminalLaunchFailure?
    do {
      try await server.send(.openTerminal(ref, cwd: path, size: .init(cols: 90, rows: 28),
        worktree: draft?.worktreePath, projectRoot: folder.path))
    } catch {
      failure = .init(message: error.localizedDescription, directory: path, worktree: draft?.worktreePath,
        model: nil, projectRoot: folder.path)
    }
    finishOpening(ref, .terminal(chat, ref.terminalID), failure: failure, using: server)
  }

  @discardableResult
  func showBrowser() -> Browser? {
    if !usesWorkspaceTabs, let chat = current?.id {
      if let browser = inspector?.classicPane?.content as? Browser { return browser }
      return showClassicPanel(.browser(UUID()), for: chat)?.content as? Browser
    }
    guard let tab = tabs.active else { return nil }
    let browser = leaves.first(where: \.isBrowser) ?? browserPreviews[tab] ?? .browser(UUID())
    browserPreviews[tab] = browser
    let anchor = tabSubject(tab).flatMap { leaves.contains($0) ? $0 : nil }
    showPanel(browser, beside: anchor)
    return panes[browser]?.content as? Browser
  }

  @discardableResult
  private func showClassicPanel(_ value: Pane, for chat: String) -> PaneView? {
    guard current?.id == chat,
      let panel = inspector(value.isBrowser ? "Browser" : "Terminal", chatID: chat)
    else { return nil }
    let host = makePane(value)
    host.focused = true
    host.close.run = { [weak panel] in panel?.dismiss() }
    panel.classicPane = host
    panel.customContent = host
    if let target = host.content as? TerminalView { window?.makeFirstResponder(target) }
    return host
  }

  func showPanel(_ value: Pane?, down: Bool = false, beside anchor: Pane? = nil, in tab: String? = nil) {
    motion.begin()
    defer { motion.end() }
    if !usesWorkspaceTabs {
      switch value {
      case .chat(let id): openSideThread(id)
      case .some(let pane):
        if let chat = current?.id { showClassicPanel(pane, for: chat) }
      case nil: inspector?.dismiss()
      }
      return
    }
    guard let id = tab ?? tabs.active, let tree = tabs.layouts[id],
      let target = anchor ?? tabs.focused(in: id) else { return }
    if tab != nil, !tree.leaves.contains(target) { return }
    let foreground = tabs.active == id
    guard let value else {
      requestPaneClose(target)
      return
    }
    if let existing = tabs.containing(value) {
      if existing == tabs.active {
        focus(value)
      } else {
        tabs.remember(value, in: existing)
        selectTab(existing)
      }
      return
    }
    if foreground, value.dockSurface != nil || value.isBrowser,
      let beside = tree.leaves.first(where: { pane in
        if pane.isBrowser { return true }
        return pane.dockSurface != nil && (value.isBrowser || pane.chatID == value.chatID)
      })
    {
      tabs.replace(id, with: tree.replacing(beside, with: .pane(value)))
      tabs.remember(value, in: id)
      zoomed = nil
      displayTab()
      focus(value)
      return
    }
    guard tree.leaves.count < Layout.limit else {
      let index = tabs.ids.firstIndex(of: id).map { $0 + 1 }
      if !foreground {
        var updated = tabs
        updated.insert(.pane(value), at: index)
        updated.active = tabs.active
        tabs = updated
        rebuildStrip()
        changed?()
        return
      }
      tabs.insert(.pane(value), at: index)
      zoomed = nil
      displayTab()
      focus(value)
      return
    }
    let room = panes[target]?.bounds.size ?? .zero
    let vertical = value.dockSurface == nil && (down || (room.width < 460 && room.height >= 320))
    var updated = tree.adding(value, beside: target, down: vertical)
    #if !FOX_STORE
      if case .terminal = value, !vertical, room.width > 0,
        case .split(let divider, _, _, _, _) = updated, tree.leaves.count == 1
      {
        let initial = Self.terminalPanelWidth(
          window: bounds.width, room: room.width,
          proposed: room.width / 2)
        if initial > 0 { updated = updated.resized(divider, 1 - initial / room.width) }
      }
    #endif
    if tree.leaves.count > 1 { updated = updated.balanced(around: value, down: vertical, keeping: tabs.placedDividers) }
    tabs.replace(id, with: updated)
    if !foreground {
      rebuildStrip()
      changed?()
      return
    }
    tabs.remember(value, in: id)
    zoomed = nil
    displayTab()
    focus(value)
  }
  func closePane(_ value: Pane) {
    motion.begin()
    defer { motion.end() }
    guard let id = tabs.containing(value),
      let tree = tabs.layouts[id] else { return }
    guard let next = tree.removing(value) else {
      closeTabs([id])
      return
    }
    discardUnusedSideChat(value)
    let beside = tree.neighbor(of: value)
    let hadFocus = tabs.focused(in: id) == value
    tabs.replace(id, with: beside.map {
      next.balanced(around: $0.pane, down: $0.down, keeping: tabs.placedDividers)
    } ?? next)
    if hadFocus, let beside { tabs.remember(beside.pane, in: id) }
    if tabs.active == id {
      zoomed = nil
      displayTab()
      focus(selected)
    } else {
      rebuildStrip()
      changed?()
    }
  }
  func discardTerminalView(_ pane: Pane) {
    for host in [panes.removeValue(forKey: pane), parked.removeValue(forKey: pane)].compactMap({ $0 }) {
      (host.content as? TerminalView)?.disconnect()
      host.removeFromSuperview()
    }
  }

  func removeTerminalPane(_ pane: Pane) {
    tabs.forgetTerminalGroupMember(pane)
    if let id = tabs.containing(pane), let layout = tabs.layouts[id],
      let group = layout.terminalGroup(containing: pane),
      group.leaves == [pane], let index = tabs.inactiveTerminalGroups.firstIndex(where: { candidate in
        !candidate.leaves.isEmpty && candidate.leaves.count <= Layout.limit
          && candidate.leaves.allSatisfy { $0.chatID == pane.chatID && tabs.containing($0) == nil }
      })
    {
      let next = tabs.inactiveTerminalGroups.remove(at: index)
      let updated = layout.replacingGroup(group, with: next)
      let target = tabs.focusedTerminal(in: next.leaves)
      if tabs.active == id {
        arrangePanes(updated)
        focus(target)
      } else {
        tabs.replace(id, with: updated)
        if let target { tabs.remember(target, in: id) }
        rebuildStrip()
        changed?()
      }
    } else {
      closePane(pane)
    }
  }

  func terminalDraftNeedsRecovery(_ ref: TerminalRef) -> Bool {
    (owner?.root.workspace ?? self).terminalMessageDrafts[ref]?.text.isEmpty == false
  }

  private func closeExitedTerminal(_ pane: Pane) {
    guard let ref = pane.terminalRef, let tab = tabs.containing(pane), let layout = tabs.layouts[tab] else { return }
    if tab == tabs.active {
      removeTerminalPane(pane)
    } else if let tree = layout.removing(pane) {
      tabs.replace(tab, with: tree)
      displayTab()
    } else {
      close(tab)
    }
    drawerPanes = drawerPanes.filter { $0.value != pane }
    if allowsWorkspaceOperation("terminal:operate", for: ref.chatID) { dispatch(.closeTerminal(ref), for: ref.chatID) }
  }

  func makePane(_ key: Pane) -> PaneView {
    let host: PaneView
    switch key {
    case .chat(let id):
      host = PaneView(conversation(id), "Chat", s)
    case .dock(.device, let chat):
      host = PaneView(DevicePanel(chat, workspace: self), NativeStrings.text("Device"), s)
    case .dock(let surface, _):
      let content: NSView = mountedInspector(key, surface: surface) ?? s.label(waitingWords(for: key.chatID), -2, s.muted)
      host = PaneView(content, NativeStrings.text(surface.title), s)
    case .web, .browser:
      let browser = Browser(s)
      browser.keepsData = live
      #if FOX_STORE
        browser.allowsChatPreview = p.pinnedWorkspacePane == .preview
      #else
        if let saved = tabs.pageAddresses[key] {
          browser.address.stringValue = saved
          browser.loadPage()
        }
      #endif
      host = PaneView(browser, "Browser", s)
    case .terminal(let chat, let id):
      if lacksTerminals(chat) {
        host = PaneView(NoTerminalPanel(s) { [weak self] in self?.addComputer() }, "Terminal", s)
        break
      }
      if openingTerminals.contains(.init(chatID: chat, terminalID: id)) {
        host = PaneView(s.label("Opening terminal…", -3, s.muted), "Terminal", s)
        break
      }
      if let failure = tabs.terminalLaunchFailures[key] {
        let openChat: (() -> Void)? = key.terminalRef?.agent == nil ? nil : { [weak self] in
          self?.openFailedTerminalAsChat(key)
        }
        host = PaneView(TerminalLaunchPanel(s, message: failure.message, stopped: failure.stopped == true,
          continues: failure.continues == true,
          retry: { [weak self] in self?.retryTerminalLaunch(key) }, openChat: openChat), "Terminal", s)
        break
      }
      let view = TerminalView(frame: NSRect(x: 0, y: 0, width: 580, height: 360))
      host = PaneView(view, "Terminal", s)
      let project = shell.chats.first { $0.id == chat }?.projectID
      let metadata = terminals.first { $0.threadId == chat && $0.terminalId == id }
      host.folder =
        metadata.map { ($0.cwd as NSString).lastPathComponent } ?? shell.projects.first {
          $0.id == project
        }?.name ?? ""
      let ref = TerminalRef(chatID: chat, terminalID: id)
      view.placeMessageEditor = { [weak host] in host?.placeTerminalEditor($0) }
      view.loadMessageDraft = { [weak host] in
        let workspace = host?.workspace
        return (workspace?.owner?.root.workspace ?? workspace)?.terminalMessageDrafts[ref]
      }
      view.saveMessageDraft = { [weak host] draft in
        let workspace = host?.workspace
        (workspace?.owner?.root.workspace ?? workspace)?.terminalMessageDrafts[ref] = draft
      }
      let program = ref.agent?.rawValue.capitalized ?? ref.shellNumber.map { "Terminal \($0)" } ?? "Shell"
      host.program = program
      view.onTitle = { [weak host] title in
        host?.terminalTitle(title == id || title.isEmpty ? program : title)
      }
      view.onError = { [weak host] error in
        if (error as? FoxClientError) == .rejected("RPC"), host?.workspace?.reopenLostShell(key) == true { return }
        if ref.agent == nil, (error as? FoxClientError) != .rejected("Terminal startup") {
          host?.workspace?.report(error.localizedDescription)
          return
        }
        host?.terminalTitle(error.localizedDescription, stopped: true)
        host?.workspace?.offerTerminalRecovery(key, message: error.localizedDescription)
      }
      view.onExit = { [weak host] code in
        host?.terminalTitle(code == 0 ? "Terminal closed" : "Process exited (\(code))", stopped: true)
        if key.terminalRef?.agent == nil {
          if (host?.content as? TerminalView)?.hasRecoverableInput != true {
            host?.workspace?.closeExitedTerminal(key)
          }
        }
        else { host?.workspace?.offerTerminalRecovery(key, message: "Process exited (\(code))") }
      }
      linkTerminalFiles(view, ref)
      view.prefixAction = { [weak host] keyName in
        guard let self = host?.workspace, self.selected == key else { return true }
        switch keyName.lowercased() {
        case "left", "h": self.focusPane(dx: -1, dy: 0)
        case "right", "l": self.focusPane(dx: 1, dy: 0)
        case "up", "k": self.focusPane(dx: 0, dy: -1)
        case "down", "j": self.focusPane(dx: 0, dy: 1)
        case ",": host?.renameTerminal()
        case "c": self.showWorkspaceLaunchMenu()
        case "%", "s": self.splitWorkspaceTerminal(source: key, down: false)
        case "\"": self.splitWorkspaceTerminal(source: key, down: true)
        case "z": self.toggleZoom(key)
        case "x": self.requestPaneClose(key)
        case "n": self.cycleTab(1)
        case "p": self.cycleTab(-1)
        case "/": host?.search(true)
        default:
          guard let number = Int(keyName), number > 0 else { return false }
          self.selectTabNumber(number)
        }
        return true
      }
      configureTerminalBehavior(view, of: chat)
      if live {
        let host = server(for: chat)
        view.connectWhenPlaced { size in host.terminal(ref, size: size) }
      }
    }
    bindPane(host, to: key)
    return host
  }

  func linkTerminalFiles(_ view: TerminalView, _ ref: TerminalRef) {
    if let remote = server(for: ref.chatID) as? RemoteServer {
      view.usesLocalDropPaths = facts(for: ref.chatID).destination?.local == true
      view.resolveDroppedUpload = { url, progress in try await remote.uploadTerminalFile(url, threadID: ref.chatID, progress: progress) }
      view.openFileLink = { [weak self, weak view] candidates in
        guard let workspace = view?.terminalWorkspace ?? self,
          workspace.allowsWorkspaceOperation("orchestration:operate"),
          workspace.allowsWorkspaceOperation("filesystem:read") else { return }
        let project = workspace.shell.chats.first { $0.id == ref.chatID }?.projectID
        guard let cwd = workspace.terminals.first(where: { $0.ref == ref })?.cwd
          ?? workspace.shell.projects.first(where: { $0.id == project })?.path else { return }
        let editor = workspace.p.favoriteDraftEditor
        Task { [weak workspace] in
          do { try await remote.openTerminalFile(candidates, cwd: cwd, preferredEditor: editor) }
          catch { workspace?.report(error.localizedDescription) }
        }
      }
    }
    view.onWebLink = { [weak self, weak view] url, external in
      if let workspace = view?.terminalWorkspace ?? self { workspace.openTerminalWebLink(url, external: external) }
      else { Outside.open(url) }
    }
  }

  func addTerminalContext(_ text: String, lines: ClosedRange<Int>, from pane: Pane) {
    guard let ref = pane.terminalRef, !text.isEmpty,
      drafts[ref.chatID]?.newChat != nil || shell.chats.contains(where: { $0.id == ref.chatID })
    else { return }
    let label = paneTitle(pane)
    open(ref.chatID)
    let currentWorkspace = ([owner?.root].compactMap { $0 } + (owner?.root.children ?? []))
      .map(\.workspace).first { $0.focused?.id == ref.chatID } ?? self
    guard let chat = currentWorkspace.focused, chat.id == ref.chatID else { return }
    let context = TerminalMessageContext.Record(terminalID: ref.terminalID, title: label, lines: lines, text: text)
    guard !context.text.isEmpty else { return }
    if chat.append([Attachment(name: context.label, terminalContext: context)]) { currentWorkspace.changed?() }
  }

  func bindPane(_ host: PaneView, to key: Pane) {
    if let chat = host.content as? Conversation { bindConversation(chat) }
    if let terminal = host.content as? TerminalView {
      terminal.shouldConfirmPaste = { [weak host] in host?.workspace?.confirmsTerminalPaste ?? true }
      terminal.canWrite = { [weak host] in
        guard let host, !host.terminalStopped else { return false }
        return host.workspace?.allowsWorkspaceOperation("terminal:operate") == true
      }
      terminal.onAddToChat = { [weak host] text, lines in
        host?.workspace?.addTerminalContext(text, lines: lines, from: key)
      }
      terminal.menuWords = { NativeStrings.text($0) }
      terminal.onFind = { [weak host] in host?.search(true) }
      terminal.placeItems = { [weak host] in host?.workspace?.terminalPlaceItems(key) ?? [] }
    }
    if let browser = host.content as? Browser {
      browser.openChild = { [weak host] opening in host?.workspace?.openPageChild(opening, from: key) }
      browser.closed = { [weak host] in host?.workspace?.closePane(key) }
      browser.titleChanged = { [weak host] in
        guard let host, let workspace = host.workspace else { return }
        host.name(
          workspace.paneTitle(key), folder: (host.content as? Browser)?.page?.url?.host ?? "")
        host.titleChanged?()
      }
      #if !FOX_STORE
        browser.sendToAgent = { [weak host] text in
          guard let self = host?.workspace, let chat = self.focused ?? self.primary else {
            host?.workspace?.report("Open a chat beside the preview to send this context.")
            return
          }
          let merged = [chat.draft.text, text].filter { !$0.isEmpty }.joined(separator: "\n\n")
          chat.draft.text = merged
          chat.editor.setPrompt(merged, style: chat.s)
          chat.refresh()
          self.focus(.chat(chat.id))
          self.report("Preview added to the draft. Review it before sending.")
        }
      #endif
    }
    host.workspace = self
    host.pane = key
    host.configure(s, p)
    if key.terminalRef != nil, !host.terminalStopped {
      host.name(paneTitle(key), folder: terminals.first { $0.ref == key.terminalRef }?.paneDetail ?? host.folder)
    }
    host.titleChanged = { [weak host] in
      host?.workspace?.rebuildStrip()
      host?.workspace?.changed?()
    }
    host.close.run = { [weak host] in host?.workspace?.requestPaneClose(key) }
    host.zoom.run = { [weak host] in host?.workspace?.toggleZoom(key) }
    host.split.run = { [weak host] in host?.workspace?.splitPane(key) }
  }
  func displayTab() {
    if page != nil, tabs.active != pageTab { closePage(focusing: false) }
    let chat = current?.id
    if chat != lastProactiveChat {
      lastProactiveChat = chat
      inspectorRevision += 1
      proactiveTurnTask?.cancel()
    }
    if let inspector = overlayInspector, !leaves.contains(where: { $0.chatID == inspector.chat }) {
      inspector.dismiss()
    }
    let displayed = emptyStandaloneTerminal == nil ? leaves : []
    let wanted = Set(displayed)
    var retained = Set(tabs.layouts.values.flatMap(\.leaves))
      .union(tabs.hiddenTerminalLayouts.values.flatMap(\.leaves))
      .union(tabs.inactiveTerminalGroups.flatMap(\.leaves))
      .union(browserPreviews.values)
      .union(closingTerminals.map { .terminal($0.chatID, $0.terminalID) })
    if let empty = emptyStandaloneTerminal, !closingTerminals.contains(where: { $0 == empty.terminalRef }) {
      retained.remove(empty)
    }
    for (key, host) in panes where !wanted.contains(key) {
      if case .chat(let id) = key { sidebar.running[id] = nil }
      (host.content as? DevicePanel)?.setPresented(false)
      motion.retire(host, key)
      shelve(host)
      if retained.contains(key) { parked[key] = host }
      panes[key] = nil
    }
    parked = parked.filter { retained.contains($0.key) }
    if let zoomed, !wanted.contains(zoomed) { self.zoomed = nil }
    updateSidebar()
    for key in displayed {
      if case .dock = key, (panes[key] ?? parked[key])?.content is NSTextField {
        panes.removeValue(forKey: key)?.removeFromSuperview()
        parked[key] = nil
      }
      let returning = parked.removeValue(forKey: key)
      let host = panes[key] ?? returning ?? makePane(key)
      panes[key] = host
      motion.recall(host)
      if let chat = host.content as? Conversation {
        let info = shell.chats.first { $0.id == chat.id }
        host.name(
          paneTitle(key),
          folder: shell.projects.first { $0.id == info?.projectID }?.name ?? "")
        let place = facts(for: chat.id)
        chat.online = place.connected
        chat.waitingWorkers = shell.chats.filter { $0.parentID == chat.id && $0.needsYou }
        chat.workerApprovals.enabled = place.connected
        chat.workerApprovals.observe(chat.waitingWorkers, live: live && place.connected && chat.window != nil)
        chat.activeRunID = info?.activeRunID
        chat.workflowOrigin = info?.workflowRun
        let instance = info?.model?.instanceId ?? ""
        let provider = place.providers.first { $0.instanceId == instance }
        chat.transcript.setAgent(
          provider?.title ?? chat.rememberedModel?.title ?? (instance.isEmpty ? "Agent" : instance),
          driver: provider?.driver ?? chat.rememberedModel?.driver ?? instance,
          vendor: provider?.vendor ?? chat.rememberedModel?.vendor)
        chat.transcript.root = info?.worktreePath ?? chat.existingCheckout?.worktreePath
        ?? shell.projects.first { $0.id == info?.projectID }?.path
        chat.openAgentSettings = { [weak self, weak chat] instance in
          guard let owner = self?.owner?.root, let chat else { return }
          owner.openSettings(.agents, target: instance.map { _ in "Account" }, provider: instance,
            environment: ComputerID.computer(chat.id) ?? owner.homeID)
        }
        chat.configureModels(place.providers, info?.model ?? (chat.draft.newChat != nil
          ? chat.draft.selection ?? place.defaultModel(root.p) : nil))
        chat.refresh()
        chat.working = info?.status == .working
        chat.updateResume(info)
        if returning != nil { chat.transcript.reopenAtPreferredPosition() }
        chat.markUnread = { [weak self] in self?.markUnread(key.chatID ?? "") }
      }
      if key.isBrowser {
        let browser = host.content as? Browser
        host.name(paneTitle(key), folder: browser?.page?.url?.host ?? "")
      }
      host.focused = key == selected
      host.needsLayout = true
      if host.superview == nil { canvas.addSubview(host, positioned: .below, relativeTo: nil) }
    }
    if usesWorkspaceTabs { rebuildStrip() } else { bar.isHidden = true; newTab.isHidden = true }
    if usesWorkspaceTabs && lastDisplayedTab != tabs.active { revealActiveTab() }
    lastDisplayedTab = tabs.active
    needsLayout = true
    returnKeys()
    changed?()
  }

  /// A pane that leaves takes the keys with it. The chosen pane gets them, unless another view has them.
  func returnKeys() {
    guard let window, page == nil, palette == nil, !overlay, let host = selected.flatMap({ panes[$0] }) else { return }
    var holder = window.firstResponder as? NSView
    while let view = holder, !(view is PaneView) { holder = view.superview }
    let lost = window.firstResponder == nil || window.firstResponder === window
      || holder.map { pane in !panes.values.contains { $0 === pane } } == true
    if lost { window.makeFirstResponder(host.responder) }
  }
  #if !FOX_STORE
    static func terminalPanelWidth(window: CGFloat, room: CGFloat, proposed: CGFloat) -> CGFloat {
      guard window >= 860 else { return 0 }
      let cap = min(480, floor(room * 0.4))
      return min(cap, max(min(260, cap), proposed))
    }
  #endif

  private func rightDock(in trailing: Layout, beside leading: Layout, down: Bool) -> WorkspaceSplitSurface? {
    guard !down else { return nil }
    if trailing.leaves.allSatisfy({ $0.terminalRef != nil }),
      leading.leaves.contains(where: { $0.terminalRef == nil })
    { return .terminal }
    if case .pane(let pane) = trailing { return pane.dockSurface }
    return nil
  }

  func presentedRatios(_ tree: Layout, in rect: NSRect) -> Layout {
    guard case .split(let id, let down, let ratio, let leading, let trailing) = tree else {
      return tree
    }
    let length = down ? rect.height : rect.width
    let fraction: CGFloat
    if let dock = rightDock(in: trailing, beside: leading, down: down), length > 0 {
      let proposed = tabs.dockWidths[dock.rawValue] ?? min(480, length / 2)
      let width = min(max(0, length - leading.least(down: down)), proposed)
      fraction = ((length - width) / length).nextUp
    } else {
      fraction = Layout.fraction(ratio, leading.least(down: down), trailing.least(down: down), in: length)
    }
    let (a, b) = Layout.partition(rect, down: down, ratio: fraction)
    return .split(id, down, fraction, presentedRatios(leading, in: a), presentedRatios(trailing, in: b))
  }

  func sizePanes(_ resize: (Layout) -> Layout) {
    guard let tree = tabs.layout else { return }
    let shown = presentedRatios(tree, in: canvas.bounds)
    let next = resize(shown)
    guard next != shown else { return }
    if next == shown.equalized() { tabs.placedDividers.subtract(next.dividers) }
    else { tabs.placedDividers.formUnion(next.moved(since: shown)) }
    func saveWidths(_ updated: Layout, _ former: Layout, in rect: NSRect) {
      guard case .split(_, let down, let ratio, let a, let b) = updated,
        case .split(_, _, let oldRatio, let oldA, let oldB) = former else { return }
      let (leading, trailing) = Layout.partition(rect, down: down, ratio: ratio)
      if ratio != oldRatio, let dock = rightDock(in: b, beside: a, down: down) {
        tabs.dockWidths[dock.rawValue] = trailing.width
      }
      saveWidths(a, oldA, in: leading)
      saveWidths(b, oldB, in: trailing)
    }
    saveWidths(next, shown, in: canvas.bounds)
    arrangePanes(next)
    needsLayout = true
    changed?()
  }

  /// While a window opens it changes its width without the person, and the saved pane stays in front.
  private var hasSettled: Bool { window?.isVisible != false && !shell.stale }

  /// A window that gets too narrow for the columns keeps the chat and hides the panel.
  private func yieldRoom(to chat: Pane, in tab: String) {
    let hadKeys = selected.flatMap { panes[$0] }.map { host in
      (window?.firstResponder as? NSView)?.isDescendant(of: host) == true
    } == true
    tabs.remember(chat, in: tab)
    for (key, view) in panes { view.focused = key == chat }
    Task { [weak self] in
      guard let self, tabs.active == tab, selected == chat else { return }
      updateSidebar()
      rebuildStrip()
      if hadKeys { focus(chat) }
      changed?()
    }
  }

  func layoutPanes() {
    var visible = Set<Pane>()
    var used = Set<UUID>()
    var usedDocks = Set<Pane>()
    var cards = false
    func card(_ rect: NSRect) -> NSRect {
      cards ? rect.insetBy(dx: PaneView.gap / 2, dy: PaneView.gap / 2) : rect
    }
    func place(_ tree: Layout, _ rect: NSRect, terminalDock: TerminalDock? = nil) {
      if terminalDock == nil, let first = tree.leaves.first, first.terminalRef != nil,
        tree.leaves.allSatisfy({ $0.terminalRef != nil && $0.chatID == first.chatID })
      {
        let groupLayout = tabs.layout?.terminalGroup(containing: first)
        let group = groupLayout?.leaves ?? tree.leaves
        let dockKey = group.first ?? first
        let dock = terminalDocks[dockKey] ?? TerminalDock(self)
        terminalDocks[dockKey] = dock
        usedDocks.insert(dockKey)
        let room = dock.place(in: rect, terminals: group)
        place(tree, room, terminalDock: dock)
        return
      }
      switch tree {
      case .pane(let key):
        if let host = panes[key] {
          visible.insert(key)
          host.docked = terminalDock != nil
          if let ref = key.terminalRef {
            host.applyTerminalIndicator(terminalIndicator(key))
            (host.content as? TerminalLaunchPanel)?.canRetry = allowsWorkspaceOperation("terminal:operate")
            let command = terminals.first { $0.ref == ref && $0.status == "running" }?.interruptedCommand
            host.showInterruptedCommand(command, canOperate: allowsWorkspaceOperation("terminal:operate"))
          }
          if case .dock(.files, let chat) = key, let id = tabs.active,
            let hidden = tabs.hiddenTerminalLayouts[id],
            let first = hidden.leaves.first(where: { $0.terminalRef?.chatID == chat }),
            let group = hidden.terminalGroup(containing: first)
          {
            let dock = terminalDocks[first] ?? TerminalDock(self)
            terminalDocks[first] = dock
            usedDocks.insert(first)
            host.frame = card(dock.place(in: rect, terminals: group.leaves, files: key))
          } else {
            host.frame = card(rect)
          }
        }
      case .split(let key, let down, let ratio, let a, let b):
        used.insert(key)
        let axisIsDown = down
        let length = down ? rect.height : rect.width
        let rightDock = rightDock(in: b, beside: a, down: down)
        let (left, right) = Layout.partition(rect, down: down, ratio: ratio)
        place(a, left, terminalDock: terminalDock)
        place(b, right, terminalDock: terminalDock)
        let d = handles[key] ?? DragHandle()
        handles[key] = d
        d.vertical = !axisIsDown
        d.rule = cards ? .clear : s.line
        d.accent = s.accent
        d.warning = s.red
        d.finish = { [weak self] in
          guard let self, let rightDock, let target = b.leaves.first else { return }
          if rightDock == .terminal { toggleWorkspaceSplit(.terminal) }
          else if rightDock == .device { closePane(target) }
          else { (panes[target]?.content as? Inspector)?.dismiss() }
        }
        d.resize = { [weak self, weak d] proposed in
          guard let self, let id = tabs.active, let tree = tabs.layout else { return }
          let fraction = Layout.fraction(proposed, a.least(down: down), b.least(down: down), in: length)
          if let rightDock {
            let width = length * (1 - proposed)
            d?.closing = width < 140
            tabs.dockWidths[rightDock.rawValue] = min(max(300, length - a.least(down: down)), max(260, width))
          }
          tabs.replace(id, with: tree.resized(key, fraction))
          tabs.placedDividers.insert(key)
          pointerSettles = true
          needsLayout = true
          changed?()
        }
        d.ratio = ratio
        d.axisOrigin = axisIsDown ? rect.minY : rect.minX
        d.axisLength = length
        d.isHidden = false
        canvas.put(
          d, axisIsDown ? rect.minX : right.minX - 4, axisIsDown ? right.minY - 4 : rect.minY,
          axisIsDown ? rect.width : 8, axisIsDown ? 8 : rect.height)
      }
    }
    let hiddenTerminal = tabs.active.map { tabs.hiddenStandaloneTerminals.contains($0) } == true
    revealTerminal.isHidden = !hiddenTerminal
    if hiddenTerminal {
      revealTerminal.imagePosition = .imageLeading
      canvas.put(revealTerminal, max(0, (canvas.bounds.width - 156) / 2),
        max(0, (canvas.bounds.height - 30) / 2), 156, 30)
    }
    let normalTree = zoomed.map(Layout.pane) ?? workspaceLayout
    let expanded = zoomedTerminalTab != nil && zoomedTerminalTab == tabs.active
    let terminalTree = (selected?.terminalRef != nil ? selected : effectiveZoom).flatMap { normalTree?.terminalGroup(containing: $0) }
      ?? normalTree?.leaves.first(where: { $0.terminalRef != nil }).flatMap { normalTree?.terminalGroup(containing: $0) }
    let tree = hiddenTerminal ? nil : (expanded ? terminalTree ?? normalTree : normalTree)
    let sized = tree.map { presentedRatios($0, in: canvas.bounds) }
    var shown = sized?.presentation(in: canvas.bounds, focused: selected)
    if sized != shown, let id = tabs.active, let sized, let former = roomyLayout, former.tab == id, former.leaves == sized.leaves,
      selected?.isConversation == false, let chat = sized.leaves.first(where: \.isConversation)
    {
      yieldRoom(to: chat, in: id)
      shown = sized.presentation(in: canvas.bounds, focused: chat)
    }
    roomyLayout = sized == shown && hasSettled ? tabs.active.flatMap { id in sized.map { (id, $0.leaves) } } : nil
    let collapsed = sized != shown
    let front = collapsed ? shown?.leaves.last : nil
    switchPane.isHidden = front == nil
    var room = canvas.bounds
    var reserve: CGFloat = 0
    if let front {
      styleSwitchPane(hidden: leaves.filter { shown?.leaves.contains($0) != true })
      let width = min(room.width * 0.5, ceil(switchPane.intrinsicContentSize.width) + 14)
      reserve = width + 4
      canvas.put(switchPane, room.maxX - width - 4, 2, width, 24)
      canvas.addSubview(switchPane, positioned: .above, relativeTo: nil)
      if front.dockSurface == .changes { room = room.divided(atDistance: PaneView.headerHeight, from: .minYEdge).remainder }
    }
    cards = (shown?.leaves.count ?? 0) > 1
    if cards { room = room.insetBy(dx: PaneView.gap / 2, dy: PaneView.gap / 2) }
    canvas.paint(cards ? s.sidebar : s.canvas)
    if let key = emptyStandaloneTerminal, !hiddenTerminal {
      let dock = terminalDocks[key] ?? TerminalDock(self)
      terminalDocks[key] = dock
      usedDocks.insert(key)
      _ = dock.place(in: room, terminals: [])
    } else if let shown { place(shown, room) }
    placeTerminalCloseOffer()
    placeMoveNotice()
    let several = leaves.count > 1
    for (key, host) in panes where visible.contains(key) {
      host.headerShown = usesWorkspaceTabs && several && emptyStandaloneTerminal == nil
      host.framed = cards
      host.headerOnHover = p.paneHeadersOnHover == true
      host.zoomedIn = effectiveZoom != nil
      let all = tabs.layout?.leaves ?? []
      host.position.stringValue = effectiveZoom == nil ? "" : all.firstIndex(of: key).map {
        String(format: NativeStrings.text("%d of %d"), $0 + 1, all.count)
      } ?? ""
      host.headerReserve = key == front ? reserve : 0
      host.attention = tabs.active.flatMap { paneState(key, in: $0) }
    }
    for (key, host) in panes {
      let shown = visible.contains(key)
      host.isHidden = motion.hides(host, !shown)
      (host.content as? DevicePanel)?.setPresented(shown)
    }
    for (key, dock) in Array(terminalDocks) where !usedDocks.contains(key) {
      dock.remove()
      terminalDocks[key] = nil
    }
    for (key, handle) in Array(handles) where !used.contains(key) {
      handle.removeFromSuperview()
      handles[key] = nil
    }
    if pointerSettles {
      pointerSettles = false
      settlePointer()
    }
  }
}


final class TerminalHistoryScroller: NSScroller {
  var ink = NSColor.clear {
    didSet { needsDisplay = true }
  }

  var thumbFrame: NSRect {
    let knob = rect(for: .knob)
    guard !knob.isEmpty else { return .zero }
    return NSRect(x: bounds.maxX - 4, y: knob.minY, width: 3, height: knob.height)
  }

  override func draw(_ dirtyRect: NSRect) {
    let thumb = thumbFrame
    guard !thumb.isEmpty else { return }
    ink.setFill()
    NSBezierPath(roundedRect: thumb, xRadius: 1.5, yRadius: 1.5).fill()
  }
}

extension TerminalView {
  /// A pane can move to another window after it was made.
  fileprivate var terminalWorkspace: Workspace? {
    sequence(first: superview, next: { $0?.superview }).lazy.compactMap { $0 as? Workspace }.first
  }
}
