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
  static let headerHeight: CGFloat = 30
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
  private lazy var actions = Quiet.attach(self) { [weak self] in self.map { [$0.close, $0.zoom] } ?? [] }
  var outline: CGRect? { edge.isHidden ? nil : edge.frame }
  var outlineLayer: CALayer? { edge.layer }
  override func hitTest(_ point: NSPoint) -> NSView? { leaving ? nil : super.hitTest(point) }
  var terminalStopped: Bool { stopped }
  var renamingTerminal: Bool { renameField?.superview != nil }
  var focused = false {
    didSet { if focused != oldValue { updateChrome(); needsLayout = true } }
  }
  var hovered = false {
    didSet { if hovered != oldValue { updateChrome(); needsLayout = true } }
  }
  var selectedTerminal = false {
    didSet { if selectedTerminal != oldValue { updateChrome() } }
  }
  private func updateChrome() {
    guard let palette else { return }
    let highlighted = focused || selectedTerminal
    if pane?.terminalRef != nil, docked {
      let terminal = content as? TerminalView
      terminal?.cursorIsActive = focused
      let background = terminal.map { NSColor(rgb: Int($0.theme.background)) } ?? palette.canvas
      header.paint(highlighted ? palette.sidebarSelected : background)
      label.font = palette.font(-3, highlighted ? .medium : .regular)
      folderLabel.font = palette.font(-3, .regular)
    } else {
      header.paint(focused ? palette.panel : palette.sidebar)
    }
    label.textColor = highlighted ? palette.text : palette.muted
    if pane?.terminalRef != nil {
      kind.contentTintColor = highlighted ? palette.text
        : palette.muted.blended(withFraction: 0.35, of: palette.text) ?? palette.muted
    }
    edge.layer?.backgroundColor = palette.paneFocusInk(
      terminalBackground: (content as? TerminalView)?.theme.background).cgColor
    edge.isHidden = chatHeaderHidden || standalone || !focused
    actions.settle()
  }
  private let folderLabel = NSTextField(labelWithString: "")
  private let historyScroller = TerminalHistoryScroller()
  private let findBar = Surface()
  private var findControls = [ActionButton]()
  private let find = LiteralSearchField()
  private let findStatus = NSTextField(labelWithString: "")
  private let dropBanner = Surface()
  private var terminalEditor: NSView?
  private var interruptedOffer: InterruptedTerminalOffer?
  private let dropLabel = NSTextField(labelWithString: "")
  private let dropProgress = WorkingSign()
  private var dropAction: ActionButton?
  private var copyDroppedPath: ActionButton?
  private var gridConflict = false
  private lazy var useMySize = palette?.button("Use my size") { [weak self] in
    (self?.content as? TerminalView)?.useMySize(nil)
  }
  private weak var renameField: WorkspaceNameField?
  private let hints = NSTextField(wrappingLabelWithString: "")
  private(set) var finding = false
  private var prefix = false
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
    term.copyFlash = prefs.terminalCopyFlash != false
    term.animates = { [weak term] in term.map { Motion.runs(in: $0) } ?? false }
    term.setTypography(family: s.terminalFont().fontName, size: Int(s.terminalSize))
    term.messageSendOnReturn = prefs.sendReturn
    term.messageColors = (s.panel, s.text, s.line, s.muted)
  }

  func configure(_ s: Style, _ prefs: Preferences) {
    palette = s
    if let browser = content as? Browser { browser.apply(s) }
    if let panel = content as? Inspector {
      panel.apply(s)
      panel.applyDiffPreferences(prefs)
    }
    label.font = s.font(-2, .semibold)
    label.lineBreakMode = .byTruncatingMiddle
    folderLabel.font = s.font(-3)
    folderLabel.textColor = s.muted
    folderLabel.lineBreakMode = .byTruncatingMiddle
    for b in [close, zoom] {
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
    paint(NSColor(rgb: Int(term.theme.background)))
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
    term.onGridConflict = { [weak self] conflict in self?.gridConflict = conflict; self?.needsLayout = true }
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
      dropProgress.isHidden = !running
      dropBanner.subviews = [dropLabel, dropProgress] + [dropAction, copy].compactMap { $0 }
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
  }
  override func mouseEntered(with event: NSEvent) { hovered = true; needsLayout = true }
  override func mouseExited(with event: NSEvent) { hovered = false; needsLayout = true }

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
  let close, zoom: ActionButton
  var standalone = false
  var docked = false {
    didSet {
      guard docked != oldValue else { return }
      (content as? TerminalView)?.reservesCommandGutter = docked
      updateChrome()
      needsLayout = true
    }
  }
  var terminalHeaderVisible = true {
    didSet { if terminalHeaderVisible != oldValue { needsLayout = true } }
  }
  var terminalCanZoom = false {
    didSet { if terminalCanZoom != oldValue { needsLayout = true } }
  }
  var chatHeaderHidden = false
  init(_ view: NSView, _ name: String, _ style: Style) {
    content = view
    label = style.label(name, -2, nil, .medium)
    close = style.button("Close pane", "xmark") {}
    zoom = style.button("Zoom pane", "arrow.up.left.and.arrow.down.right") {}
    super.init(frame: .zero)
    paint(style.sidebar)
    header.host = self
    header.subviews = [kind, label, folderLabel, zoom, close]
    edge.wantsLayer = true
    dropBanner.isHidden = true
    findBar.isHidden = true
    findBar.subviews = [find, findStatus] + findControls
    historyScroller.isHidden = true
    subviews = [content, header, edge, historyScroller, dropBanner, findBar]
  }
  required init?(coder: NSCoder) { fatalError() }
  var responder: NSView {
    if let chat = content as? Conversation { return chat.finding ? chat.findBar.field : chat.editor }
    return (content as? Browser)?.address as NSView? ?? content
  }
  override func layout() {
    super.layout()
    let w = bounds.width
    let terminal = content is TerminalView
    let simpleTerminal = terminal && docked && !terminalHeaderVisible && !renamingTerminal
    header.isHidden = chatHeaderHidden || content is Inspector || simpleTerminal
      || (standalone && !renamingTerminal)
    edge.isHidden = header.isHidden || !focused
    let headerHeight: CGFloat = terminal && docked ? 28 : Self.headerHeight
    let start: CGFloat = header.isHidden ? 0 : headerHeight
    put(header, 0, 0, w, headerHeight)
    put(edge, 0, 0, w, 2)
    let compact = w < 180
    let paneActions = terminal && docked && terminalHeaderVisible
    let terminalGroup = pane.flatMap { workspace?.tabs.layout?.terminalGroup(containing: $0) }
    let paneZoomed = workspace?.maximizedTerminal(in: terminalGroup) == pane && pane != nil
    let showPaneZoom = paneActions && terminalCanZoom && !compact && (hovered || paneZoomed)
    if showPaneZoom {
      zoom.toolTip = "Full-size pane on or off"
      zoom.setAccessibilityValue(paneZoomed)
      zoom.setAccessibilityLabel(zoom.toolTip)
      zoom.image = NSImage(systemSymbolName: paneZoomed ? "arrow.down.right.and.arrow.up.left"
        : "arrow.up.left.and.arrow.down.right", accessibilityDescription: nil)?
        .withSymbolConfiguration(.init(pointSize: 12, weight: .regular))
    }
    let showPaneClose = paneActions && hovered && !finding
      && workspace?.allowsWorkspaceOperation("terminal:operate") == true
    let place = place
    if folderLabel.stringValue != place {
      folderLabel.stringValue = place
      folderLabel.toolTip = place
    }
    header.setAccessibilityLabel([label.stringValue, place].filter { !$0.isEmpty }.joined(separator: ", "))
    let trailing: CGFloat = compact ? 29 : 57
    let showsTerminalTools = !docked
    let rightInset = terminal && !showsTerminalTools ? (showPaneZoom ? 26.0 : 12.0) : trailing
    let available = max(0, w - Self.textInset - rightInset)
    let titleWidth = min(
      ceil(label.cell?.cellSize.width ?? label.intrinsicContentSize.width) + (docked ? 0 : 6),
      place.isEmpty ? available : max(available * 0.65, available - 120))
    kind.isHidden = showPaneClose
    folderLabel.isHidden = place.isEmpty
    header.put(kind, 10, 8, 13, 13)
    let titleHeight = ceil(label.fittingSize.height)
    let y = floor((headerHeight - titleHeight) / 2)
    header.put(label, Self.textInset, y, titleWidth, titleHeight)
    if let renameField, renameField.superview === header { header.put(renameField, Self.textInset, 3, min(180, available), 24) }
    let folderBaseline =
      y + label.firstBaselineOffsetFromTop - folderLabel.firstBaselineOffsetFromTop
    let folderGap: CGFloat = docked ? 3 : 6
    header.put(
      folderLabel, Self.textInset + titleWidth + folderGap, folderBaseline,
      available - titleWidth - folderGap, ceil(folderLabel.fittingSize.height))
    header.put(close, paneActions ? 3 : w - 29, 2, 26, 24)
    header.put(zoom, paneActions ? w - 28 : w - 55, 2, 26, 24)
    if paneActions {
      close.toolTip = "Close \(label.stringValue)"
      close.setAccessibilityLabel(close.toolTip)
    }
    close.isHidden = paneActions ? !showPaneClose : standalone || (terminal && !showsTerminalTools)
    zoom.isHidden = paneActions ? !showPaneZoom || finding : standalone || compact || (terminal && docked)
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
    let x: CGFloat = docked ? 3 : 10
    var terminalTop = start
    if let interruptedOffer, !interruptedOffer.isHidden {
      put(interruptedOffer, 0, start, w, 30)
      terminalTop += 30
    }
    let topInset: CGFloat = docked ? (paneActions && terminalCanZoom ? 3 : 9) : 6
    let editorHeight = terminalEditor == nil ? 0 : min(140, bounds.height * 0.75)
    put(content, x, terminalTop + topInset, max(0, w - x - 4),
      max(0, bounds.height - terminalTop - topInset - 4 - editorHeight))
    if let terminalEditor { put(terminalEditor, 0, bounds.height - editorHeight, w, editorHeight) }
    put(historyScroller, w - 12, terminalTop, 12, max(0, bounds.height - terminalTop - 2 - editorHeight))
    updateHistoryScroller()
    if let useMySize {
      useMySize.isHidden = !gridConflict || (!focused && !hovered) || copying || finding
      put(useMySize, max(0, w - 102), start + 4, 94, 25)
    }
    if !dropBanner.isHidden {
      let width = max(0, w - 16)
      put(dropBanner, 8, max(start, bounds.height - 38), width, 30)
      dropBanner.put(dropLabel, 8, 6, max(0, width - (copyDroppedPath == nil ? 94 : 156)), 18)
      dropBanner.put(dropProgress, width - 88, 6, 18, 18)
      if let dropAction { dropBanner.put(dropAction, width - 62, 2, 58, 26) }
      if let copyDroppedPath { dropBanner.put(copyDroppedPath, width - 146, 2, 82, 26) }
    }
    hints.isHidden = !prefix && (!copying || finding)
    if !hints.isHidden {
      hints.stringValue =
        prefix
        ? "C tab, % right, \" down, Z zoom, X close\nN/P cycle, 1–9 tab, [ copy, / find, ⌃B send"
        : "Copy mode (↑↓ move, V select, Y copy, Esc exit)"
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
  override func hitTest(_ point: NSPoint) -> NSView? {
    guard let view = super.hitTest(point), !isHidden else { return nil }
    if view is NSControl, !(view is NSTextField) || (view as? NSTextField)?.isEditable == true {
      return view
    }
    return self
  }
  override func menu(for event: NSEvent) -> NSMenu? {
    guard let host, let pane = host.pane, pane.terminalRef != nil, let workspace = host.workspace else {
      return nil
    }
    let menu = NSMenu()
    let allowed = workspace.allowsWorkspaceOperation("terminal:operate")
    menu.chatAction("Rename", enabled: allowed) { [weak host] in host?.renameTerminal() }
    menu.chatAction("Close Terminal", enabled: allowed) { [weak workspace] in workspace?.requestPaneClose(pane) }
    return menu
  }

  override func mouseDown(with event: NSEvent) {
    guard let host, let workspace = host.workspace, let pane = host.pane,
      let id = workspace.tabs.active
    else { return }
    workspace.focus(pane, markRead: pane != workspace.selected)
    if event.clickCount == 2, pane.terminalRef != nil {
      host.renameTerminal()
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
      zoomed = pane.terminalRef == nil ? pane : nil
      needsLayout = true
    }
    for (key, view) in panes { view.focused = key == pane }
    if changedSelection {
      needsLayout = true
      updateSidebar()
      rebuildStrip()
      changed?()
    }
    if markRead, case .chat(let chat) = pane, live && facts(for: chat).connected,
      shell.chats.first(where: { $0.id == chat })?.unread == true,
      unreadSubmitted.insert(chat).inserted
    {
      Task {
        do {
          try await server.send(.markRead(chat, true))
        } catch {
          unreadSubmitted.remove(chat)
          report(error.localizedDescription)
        }
      }
    }
    if takingResponder {
      layoutSubtreeIfNeeded()
      window?.makeFirstResponder(host.responder)
    }
    if window?.isKeyWindow == true { owner?.root.attention.frontChanged() }
  }
  func cycle(_ step: Int) {
    guard let target = selected, let i = leaves.firstIndex(of: target) else { return }
    focus(leaves[(i + step + leaves.count) % leaves.count])
  }
  func maximizedTerminal(in group: Layout?) -> Pane? {
    guard let group, let groupID = group.splitID, tabs.maximizedTerminalGroups.contains(groupID)
    else { return nil }
    return tabs.focusedTerminal(in: group.leaves)
  }

  var effectiveZoom: Pane? {
    let terminal = selected?.terminalRef != nil ? selected : leaves.first { $0.terminalRef != nil }
    return zoomed ?? terminal.flatMap { maximizedTerminal(in: tabs.layout?.terminalGroup(containing: $0)) }
  }

  func toggleZoom(_ key: Pane?) {
    guard leaves.count > 1 else { return }
    motion.begin()
    defer { motion.end() }
    if let zoomed {
      self.zoomed = nil
      focus(zoomed)
    } else if let target = key?.terminalRef == nil ? effectiveZoom : key,
      let groupID = tabs.layout?.terminalGroup(containing: target)?.splitID
    {
      if tabs.maximizedTerminalGroups.remove(groupID) == nil { tabs.maximizedTerminalGroups.insert(groupID) }
      focus(target)
      changed?()
    } else if key?.terminalRef == nil {
      zoomed = key
      focus(key)
    }
    needsLayout = true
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
    guard allowsWorkspaceOperation("terminal:operate"),
      let folder = workspaceLaunchProject,
      let chat = (focused ?? primary)?.id ?? contextChat?.id
    else { return }
    let openInTab = tab
    guard openInTab || leaves.count < 4 else {
      report("Close a pane before adding another.")
      return
    }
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
      if !openInTab && self.tabs.active == origin && self.leaves.count < 4 {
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
      Task {
        defer {
          openingTerminals.remove(ref)
          if drawer { openingDrawer = false }
        }
        let path: String
        if let newChat = drafts[chat]?.newChat {
          path = newChat.worktreePath ?? folder.path
        } else if let remote = server as? RemoteServer {
          guard let directory = await remote.directory(chat) else {
            report("Folder unavailable.")
            return
          }
          path = directory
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
    host.standalone = true
    host.focused = true
    host.close.run = { [weak panel] in panel?.dismiss() }
    panel.classicPane = host
    panel.customContent = host
    if let target = host.content as? TerminalView { window?.makeFirstResponder(target) }
    return host
  }

  func showPanel(_ value: Pane?, down: Bool = false, beside anchor: Pane? = nil) {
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
    guard let id = tabs.active, let tree = tabs.layout, let target = anchor ?? selected else { return }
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
    if value.dockSurface != nil || value.isBrowser,
      let beside = workspaceBesideSurface
    {
      tabs.replace(id, with: tree.replacing(beside, with: .pane(value)))
      tabs.remember(value, in: id)
      zoomed = nil
      displayTab()
      focus(value)
      return
    }
    guard leaves.count < 4 else {
      report("Close a pane before adding another.")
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
    tabs.replace(id, with: updated)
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
    tabs.replace(id, with: next)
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
        !candidate.leaves.isEmpty && candidate.leaves.count <= 4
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
      if layout.leaves.filter({ $0.terminalRef != nil }) == [pane],
        layout.leaves.contains(where: { if case .chat = $0 { return true }; return false })
      { tabs.emptyTerminalDocks.insert(tab) }
      removeTerminalPane(pane)
      if leaves.contains(where: { $0.terminalRef != nil }) { tabs.emptyTerminalDocks.remove(tab) }
    } else if let tree = layout.removing(pane) {
      tabs.replace(tab, with: tree)
      displayTab()
    } else {
      close(tab)
    }
    drawerPanes = drawerPanes.filter { $0.value != pane }
    if allowsWorkspaceOperation("terminal:operate") { dispatch(.closeTerminal(ref)) }
  }

  func makePane(_ key: Pane) -> PaneView {
    let host: PaneView
    switch key {
    case .chat(let id):
      host = PaneView(conversation(id), "Chat", s)
    case .dock(let surface, _):
      let content: NSView = mountedInspector(key, surface: surface) ?? s.label("Connect to open this pane.")
      host = PaneView(content, surface.rawValue, s)
    case .web, .browser:
      let browser = Browser(s)
      #if FOX_STORE
        browser.allowsChatPreview = p.pinnedWorkspacePane == .preview
      #endif
      host = PaneView(browser, "Browser", s)
    case .terminal(let chat, let id):
      if openingTerminals.contains(.init(chatID: chat, terminalID: id)) {
        host = PaneView(s.label("Opening terminal…", -3, s.muted), "Terminal", s)
        break
      }
      if let failure = tabs.terminalLaunchFailures[key] {
        let openChat: (() -> Void)? = key.terminalRef?.agent == nil ? nil : { [weak self] in
          self?.openFailedTerminalAsChat(key)
        }
        host = PaneView(TerminalLaunchPanel(s, message: failure.message, stopped: failure.stopped == true,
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
      if let remote = server(for: chat) as? RemoteServer {
        view.usesLocalDropPaths = facts(for: chat).destination?.local == true
        view.resolveDroppedURL = { url in try await remote.uploadTerminalFile(url, threadID: chat) }
        view.openFileLink = { [weak host] candidates in
          guard let workspace = host?.workspace,
            workspace.allowsWorkspaceOperation("orchestration:operate"),
            workspace.allowsWorkspaceOperation("filesystem:read"),
            let cwd = workspace.terminals.first(where: { $0.ref == ref })?.cwd
              ?? workspace.shell.projects.first(where: { $0.id == project })?.path else { return }
          let editor = workspace.p.favoriteDraftEditor
          Task { [weak workspace] in
            do { try await remote.openTerminalFile(candidates, cwd: cwd, preferredEditor: editor) }
            catch { workspace?.report(error.localizedDescription) }
          }
        }
      }
      view.onWebLink = { [weak host] url, external in
        if let workspace = host?.workspace { workspace.openTerminalWebLink(url, external: external) }
        else { NSWorkspace.shared.open(url) }
      }
      view.prefixAction = { [weak host] keyName in
        guard let self = host?.workspace, self.selected == key else { return }
        switch keyName.lowercased() {
        case "c": self.showWorkspaceLaunchMenu()
        case "%", "s": self.splitWorkspaceTerminal(source: key, down: false)
        case "\"": self.splitWorkspaceTerminal(source: key, down: true)
        case "z": self.toggleZoom(key)
        case "x": self.requestPaneClose(key)
        case "n": self.cycleTab(1)
        case "p": self.cycleTab(-1)
        case "/": host?.search(true)
        default:
          if let number = Int(keyName) { self.selectTabNumber(number) }
        }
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
    }
    if let browser = host.content as? Browser {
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
      motion.retire(host, key)
      shelve(host)
      if retained.contains(key) { parked[key] = host }
      panes[key] = nil
    }
    parked = parked.filter { retained.contains($0.key) }
    if let zoomed, !wanted.contains(zoomed) { self.zoomed = nil }
    updateSidebar()
    for key in displayed {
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
        let instance = info?.model?.instanceId ?? ""
        let provider = place.providers.first { $0.instanceId == instance }
        chat.transcript.setAgent(
          provider?.title ?? chat.rememberedModel?.title ?? (instance.isEmpty ? "Agent" : instance),
          driver: provider?.driver ?? chat.rememberedModel?.driver ?? instance,
          vendor: provider?.vendor ?? chat.rememberedModel?.vendor)
        chat.transcript.root = shell.projects.first { $0.id == info?.projectID }?.path
        chat.openAgentSettings = { [weak self, weak chat] in
          guard let self, let owner, let chat else { return }
          if chat.draft.newChat != nil { owner.showAgentOnboarding() }
          else { owner.openSettings(.agents) }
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
      host.standalone = leaves.count == 1 && !host.terminalStopped
      host.chatHeaderHidden = key == primary.map { .chat($0.id) }
        && (leaves.contains { $0.terminalRef != nil || $0.dockSurface != nil }
          || tabs.active.map(tabs.emptyTerminalDocks.contains) == true)
        && leaves.filter { if case .chat = $0 { true } else { false } }.count == 1
      host.needsLayout = true
      if host.superview == nil { canvas.addSubview(host, positioned: .below, relativeTo: nil) }
    }
    if usesWorkspaceTabs { rebuildStrip() } else { bar.isHidden = true; newTab.isHidden = true }
    if usesWorkspaceTabs && lastDisplayedTab != tabs.active { revealActiveTab() }
    lastDisplayedTab = tabs.active
    needsLayout = true
    changed?()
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
      let proposed = tabs.dockWidths[dock.rawValue] ?? 480
      let width = min(max(0, length - 300), proposed)
      fraction = ((length - width) / length).nextUp
    } else { fraction = ratio }
    let (a, b) = Layout.partition(rect, down: down, ratio: fraction)
    return .split(id, down, fraction, presentedRatios(leading, in: a), presentedRatios(trailing, in: b))
  }

  func sizePanes(_ resize: (Layout) -> Layout) {
    guard let tree = tabs.layout else { return }
    let shown = presentedRatios(tree, in: canvas.bounds)
    let next = resize(shown)
    guard next != shown else { return }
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

  func layoutPanes() {
    var visible = Set<Pane>()
    var used = Set<UUID>()
    var usedDocks = Set<Pane>()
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
        let shown = maximizedTerminal(in: groupLayout).map(Layout.pane) ?? tree
        place(shown, room, terminalDock: dock)
        return
      }
      switch tree {
      case .pane(let key):
        if let host = panes[key] {
          visible.insert(key)
          host.docked = terminalDock != nil
          host.terminalHeaderVisible = terminalDock?.showsPaneHeaders ?? true
          host.terminalCanZoom = (tabs.layout?.terminalGroup(containing: key)?.leaves.count ?? 0) > 1
          if let ref = key.terminalRef {
            let group = tabs.layout?.terminalGroup(containing: key)?.leaves ?? [key]
            host.selectedTerminal = tabs.focusedTerminal(in: group) == key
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
            host.frame = dock.place(in: rect, terminals: group.leaves, files: key)
          } else {
            host.frame = rect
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
        d.rule = s.line
        d.accent = s.accent
        d.resize = { [weak self] fraction in
          guard let self, let id = tabs.active, let tree = tabs.layout else { return }
          if let rightDock, let target = b.leaves.first {
            let width = length * (1 - fraction)
            if width < 140 {
              if rightDock == .terminal { toggleWorkspaceSplit(.terminal) }
              else { (panes[target]?.content as? Inspector)?.dismiss() }
              return
            }
            tabs.dockWidths[rightDock.rawValue] = min(max(300, length - 300), max(260, width))
          }
          tabs.replace(id, with: tree.resized(key, fraction))
          needsLayout = true
          changed?()
        }
        d.ratio = ratio
        d.axisOrigin = axisIsDown ? rect.minY : rect.minX
        d.axisLength = length
        canvas.put(
          d, axisIsDown ? rect.minX : right.minX - 3, axisIsDown ? right.minY - 3 : rect.minY,
          axisIsDown ? rect.width : 7, axisIsDown ? 7 : rect.height)
      }
    }
    let hiddenTerminal = tabs.active.map { tabs.hiddenStandaloneTerminals.contains($0) } == true
    revealTerminal.isHidden = !hiddenTerminal
    if hiddenTerminal {
      revealTerminal.imagePosition = .imageLeading
      canvas.put(revealTerminal, max(0, (canvas.bounds.width - 156) / 2),
        max(0, (canvas.bounds.height - 30) / 2), 156, 30)
    }
    let normalTree = zoomed.flatMap { $0.terminalRef == nil ? Layout.pane($0) : nil } ?? workspaceLayout
    let expanded = zoomedTerminalTab != nil && zoomedTerminalTab == tabs.active
    let terminalTree = (selected?.terminalRef != nil ? selected : effectiveZoom).flatMap { normalTree?.terminalGroup(containing: $0) }
      ?? normalTree?.leaves.first(where: { $0.terminalRef != nil }).flatMap { normalTree?.terminalGroup(containing: $0) }
    let tree = hiddenTerminal ? nil : (expanded ? terminalTree ?? normalTree : normalTree)
    let sized = tree.map { presentedRatios($0, in: canvas.bounds) }
    let shown = sized?.presentation(in: canvas.bounds, focused: selected)
    let collapsed = sized != shown
    switchPane.isHidden = !collapsed
    var room = canvas.bounds
    if collapsed {
      switchPane.title = NativeStrings.text("Switch pane")
      switchPane.contentTintColor = s.text
      switchPane.paint(s.panel, s.corner(6), s.line)
      let width = ceil(switchPane.intrinsicContentSize.width) + 20
      canvas.put(switchPane, room.maxX - width - 9, 3, width, 24)
      canvas.addSubview(switchPane, positioned: .above, relativeTo: nil)
      room = room.divided(atDistance: 30, from: .minYEdge).remainder
    }
    if let key = emptyStandaloneTerminal, !hiddenTerminal {
      let dock = terminalDocks[key] ?? TerminalDock(self)
      terminalDocks[key] = dock
      usedDocks.insert(key)
      _ = dock.place(in: room, terminals: [])
    } else if let tab = tabs.active, tabs.emptyTerminalDocks.contains(tab),
      let chat = contextChat?.id ?? primary?.id, let shown
    {
      let key = Pane.chat(chat)
      let dock = terminalDocks[key] ?? TerminalDock(self)
      terminalDocks[key] = dock
      usedDocks.insert(key)
      let width = min(tabs.dockWidths[WorkspaceSplitSurface.terminal.rawValue] ?? 480, room.width * 0.6)
      let division = room.divided(atDistance: width, from: .maxXEdge)
      place(shown, division.remainder)
      _ = dock.place(in: division.slice, terminals: [])
    } else if let shown { place(shown, room) }
    placeTerminalCloseOffer()
    for (key, host) in panes { host.isHidden = motion.hides(host, !visible.contains(key)) }
    for (key, dock) in Array(terminalDocks) where !usedDocks.contains(key) {
      dock.remove()
      terminalDocks[key] = nil
    }
    for (key, handle) in Array(handles) where !used.contains(key) {
      handle.removeFromSuperview()
      handles[key] = nil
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
