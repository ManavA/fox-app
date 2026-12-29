import AppKit
import CGhostty
import FoxKit

@MainActor public final class TerminalView: NSView, @MainActor NSTextInputClient {
  public var optionAsMeta = false
  public var searchText = "" {
    didSet {
      if searchText != oldValue {
        viewport.search = searchText
        invalidate()
      }
    }
  }
  public var onTitle: ((String) -> Void)?
  public var onExit: ((Int) -> Void)?
  public var onError: ((Error) -> Void)?
  public var onLink: ((URL) -> Void)?
  public var terminalSize: TerminalSize { screen.size }
  private var screen = Screen()
  private var viewport = Viewport()
  private var anchor: Int?
  private var selectionRange = NSRange(location: 0, length: 0)
  private var keyEvent: NSEvent?
  private var pending = true
  private var drawnRevision: UInt64?
  private var forceDisplay = true
  private var renderer: Renderer?
  private var observation: NSObjectProtocol?
  private var reader: Task<Void, Never>?
  private var writer: Task<Void, Never>?
  private enum Request: Sendable {
    case write(Data)
    case resize(TerminalSize)
  }
  private var requests: AsyncStream<Request>.Continuation?
  public override var acceptsFirstResponder: Bool { true }
  public override var isFlipped: Bool { true }
  public override var wantsUpdateLayer: Bool { true }
  public override init(frame: NSRect) {
    super.init(frame: frame)
    setup()
  }
  public required init?(coder: NSCoder) {
    super.init(coder: coder)
    setup()
  }
  private func setup() {
    wantsLayer = true
    layerContentsRedrawPolicy = .onSetNeedsDisplay
    registerForDraggedTypes([.fileURL])
    addTrackingArea(
      NSTrackingArea(
        rect: .zero, options: [.mouseMoved, .activeInKeyWindow, .inVisibleRect], owner: self))
    setAccessibilityElement(true)
    setAccessibilityRole(.textArea)
    setAccessibilityLabel("Terminal")
    resizeGrid()
  }
  isolated deinit {
    if let observation { NotificationCenter.default.removeObserver(observation) }
    disconnect()
  }
  public func disconnect() {
    reader?.cancel()
    writer?.cancel()
    requests?.finish()
    reader = nil
    writer = nil
    requests = nil
  }
  public func connect(_ session: any TerminalSession) {
    disconnect()
    screen = Screen(cols: screen.size.cols, rows: screen.size.rows)
    viewport.selection = nil
    viewport.offset = 0
    invalidate()
    let pipe = AsyncStream<Request>.makeStream()
    requests = pipe.continuation
    screen.reply = { data in pipe.continuation.yield(.write(data)) }
    writer = Task { [weak self] in
      for await request in pipe.stream {
        guard !Task.isCancelled else { return }
        do {
          switch request {
          case .write(let bytes): try await session.write(bytes)
          case .resize(let size): try await session.resize(size)
          }
        } catch { if !Task.isCancelled { self?.onError?(error) } }
      }
    }
    reader = Task { [weak self] in
      do {
        for try await event in session.events() {
          guard !Task.isCancelled, let self else { return }
          switch event {
          case .title(let title): self.onTitle?(title)
          case .exit(let code):
            self.onExit?(code)
            return
          case .snapshot, .output:
            if case .snapshot = event {
              self.viewport.offset = 0
              self.viewport.selection = nil
              self.requests?.yield(.resize(self.screen.size))
            }
            self.screen.receive(event)
            self.invalidate(force: false)
          }
        }
      } catch { if !Task.isCancelled { self?.onError?(error) } }
    }
  }
  private func send(_ data: Data) {
    guard !data.isEmpty else { return }
    if viewport.offset != 0 || viewport.selection != nil
      || screen.scroll(0).offset + UInt64(screen.size.rows) < screen.scroll(0).total
    {
      screen.scroll(Int(Int32.max))
      viewport.offset = 0
      viewport.selection = nil
      invalidate()
    }
    requests?.yield(.write(data))
  }
  private var visible: Bool {
    window?.occlusionState.contains(.visible) == true && !isHiddenOrHasHiddenAncestor
      && !visibleRect.isEmpty
  }
  private func invalidate(force: Bool = true) {
    forceDisplay = forceDisplay || force
    pending = true
    if visible { needsDisplay = true }
  }
  public override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    if let observation { NotificationCenter.default.removeObserver(observation) }
    if let window {
      observation = NotificationCenter.default.addObserver(
        forName: NSWindow.didChangeOcclusionStateNotification, object: window, queue: .main
      ) { [weak self] _ in
        MainActor.assumeIsolated {
          if let self, self.visible, self.pending { self.needsDisplay = true }
        }
      }
    }
    invalidate()
  }
  public override func viewDidUnhide() {
    super.viewDidUnhide()
    invalidate()
  }
  public override func viewDidChangeBackingProperties() {
    super.viewDidChangeBackingProperties()
    invalidate()
  }
  public override func setFrameSize(_ newSize: NSSize) {
    super.setFrameSize(newSize)
    resizeGrid()
    invalidate()
  }
  private func resizeGrid() {
    let size = TerminalSize(
      cols: min(1024, max(1, Int(bounds.width / 9))),
      rows: min(512, max(1, Int(bounds.height / 19))))
    guard size != screen.size else { return }
    viewport.selection = nil
    viewport.offset = 0
    screen.resize(size)
    requests?.yield(.resize(size))
  }
  public override func makeBackingLayer() -> CALayer {
    do { renderer = try Renderer() } catch {
      renderer = try? Renderer(device: nil)
      onError?(error)
    }
    if let device = renderer?.device {
      let l = CAMetalLayer()
      l.device = device
      l.pixelFormat = .bgra8Unorm
      return l
    }
    return CALayer()
  }
  public override func updateLayer() {
    guard visible, pending, let renderer, let layer else { return }
    screen.update()
    guard screen.revision != drawnRevision || forceDisplay else {
      pending = false
      return
    }
    drawnRevision = screen.revision
    forceDisplay = false
    if let metal = layer as? CAMetalLayer {
      let scale = window?.backingScaleFactor ?? 2
      let targetSize = CGSize(width: bounds.width * scale, height: bounds.height * scale)
      if metal.drawableSize != targetSize { metal.drawableSize = targetSize }
      guard let drawable = metal.nextDrawable() else {
        forceDisplay = true
        return
      }
      pending = !renderer.draw(
        screen, viewport, to: drawable.texture, scale: Float(scale), drawable: drawable)
    } else {
      layer.contentsGravity = .topLeft
      layer.contentsScale = 2
      layer.contents = renderer.bitmap(screen, viewport)
      pending = false
    }
  }

  private func modifiers(_ e: NSEvent) -> Int32 {
    let f = e.modifierFlags
    var m: Int32 = 0
    if f.contains(.shift) { m |= 1 }
    if f.contains(.control) { m |= 2 }
    if f.contains(.option) { m |= 4 }
    if f.contains(.command) { m |= 8 }
    if f.contains(.capsLock) { m |= 16 }
    return m
  }
  private func encode(_ e: NSEvent, _ text: String = "", release: Bool = false) {
    let base = e.characters(byApplyingModifiers: [])?.unicodeScalars.first?.value ?? 0
    let mods = modifiers(e)
    let consumed = text.isEmpty ? 0 : mods & (optionAsMeta ? 1 : 5)
    let action: Int32 = release ? 0 : (e.isARepeat ? 2 : 1)
    let bytes = screen.key(
      e.keyCode, action: action, mods: mods, consumed: consumed, base: base, text: text)
    send(bytes.isEmpty && !release ? Data(text.utf8) : bytes)
  }
  public override func performKeyEquivalent(with event: NSEvent) -> Bool {
    guard window?.firstResponder === self,
      event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command
    else { return super.performKeyEquivalent(with: event) }
    switch event.charactersIgnoringModifiers {
    case "v":
      paste(nil)
      return true
    case "c" where viewport.selection != nil:
      copy(nil)
      return true
    default: return super.performKeyEquivalent(with: event)
    }
  }
  public override func keyDown(with event: NSEvent) {
    let f = event.modifierFlags
    if !hasMarkedText()
      && (f.contains(.control) || (optionAsMeta && f.contains(.option)) || f.contains(.command))
    {
      let text =
        optionAsMeta && f.contains(.option) && !f.contains(.control)
        ? event.characters(byApplyingModifiers: f.intersection(.shift)) ?? "" : ""
      encode(
        event,
        text.unicodeScalars.first.map { $0.value >= 32 && $0.value < 0xf700 } == true ? text : "")
      return
    }
    keyEvent = event
    defer { keyEvent = nil }
    interpretKeyEvents([event])
  }
  public override func flagsChanged(with event: NSEvent) {
    let flag: NSEvent.ModifierFlags
    switch event.keyCode {
    case 56, 60: flag = .shift
    case 59, 62: flag = .control
    case 58, 61: flag = .option
    case 54, 55: flag = .command
    case 57: flag = .capsLock
    default: return
    }
    var kitty: UInt8 = 0
    ghostty_terminal_get(ft_terminal(screen.vt), GHOSTTY_TERMINAL_DATA_KITTY_KEYBOARD_FLAGS, &kitty)
    guard kitty & 8 != 0 else { return }
    send(
      screen.key(
        event.keyCode, action: event.modifierFlags.contains(flag) ? 1 : 0, mods: modifiers(event)))
  }
  public override func keyUp(with event: NSEvent) {
    if !hasMarkedText() { encode(event, release: true) }
  }
  public override func doCommand(by selector: Selector) {
    if let keyEvent { encode(keyEvent) } else { super.doCommand(by: selector) }
  }
  private func plain(_ value: Any) -> String {
    (value as? NSAttributedString)?.string ?? value as? String ?? ""
  }
  public func insertText(_ string: Any, replacementRange: NSRange) {
    let text = plain(string)
    let composed = hasMarkedText()
    unmarkText()
    if let keyEvent, !composed, text.count == 1 {
      encode(keyEvent, text)
    } else {
      send(Data(text.utf8))
    }
  }
  public func setMarkedText(_ string: Any, selectedRange: NSRange, replacementRange: NSRange) {
    viewport.marked = plain(string)
    selectionRange = selectedRange
    invalidate()
  }
  public func unmarkText() {
    if hasMarkedText() {
      viewport.marked = ""
      invalidate()
    }
  }
  public func hasMarkedText() -> Bool { !viewport.marked.isEmpty }
  public func markedRange() -> NSRange {
    NSRange(location: hasMarkedText() ? 0 : NSNotFound, length: viewport.marked.utf16.count)
  }
  public func selectedRange() -> NSRange {
    hasMarkedText() ? selectionRange : NSRange(location: 0, length: 0)
  }
  public func validAttributesForMarkedText() -> [NSAttributedString.Key] { [] }
  public func attributedSubstring(forProposedRange range: NSRange, actualRange: NSRangePointer?)
    -> NSAttributedString?
  {
    let span = NSIntersectionRange(range, NSRange(location: 0, length: viewport.marked.utf16.count))
    guard span.length > 0 else { return nil }
    actualRange?.pointee = span
    return NSAttributedString(string: viewport.marked).attributedSubstring(from: span)
  }
  public func characterIndex(for point: NSPoint) -> Int { NSNotFound }
  public func firstRect(forCharacterRange range: NSRange, actualRange: NSRangePointer?) -> NSRect {
    screen.update()
    let r = NSRect(x: Int(screen.frame.x) * 9, y: Int(screen.frame.y) * 19, width: 9, height: 19)
    return window?.convertToScreen(convert(r, to: nil)) ?? .zero
  }
  public override func accessibilityValue() -> Any? { screen.lines.joined(separator: "\n") }
  public override func accessibilitySelectedText() -> String? {
    viewport.selection.map(screen.selected)
  }
  @objc public func copy(_ sender: Any?) {
    guard let text = accessibilitySelectedText(), !text.isEmpty else { return }
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text, forType: .string)
  }
  @objc public func paste(_ sender: Any?) {
    if let text = NSPasteboard.general.string(forType: .string) { pasteText(text) }
  }
  private func pasteText(_ text: String) {
    guard !text.isEmpty else { return }
    if text.withCString({ ghostty_paste_is_safe($0, text.utf8.count) })
      && !text.unicodeScalars.contains(where: { $0.value < 32 || $0.value == 127 })
    {
      send(screen.paste(text))
      return
    }
    guard let window else { return }
    let alert = NSAlert()
    alert.messageText = "Paste into the terminal?"
    alert.informativeText =
      "Line breaks or control characters could run commands.\n\n" + String(text.prefix(400))
    alert.addButton(withTitle: "Cancel")
    alert.addButton(withTitle: "Paste")
    alert.beginSheetModal(for: window) { [weak self, weak screen] response in
      if response == .alertSecondButtonReturn, let self, self.screen === screen {
        self.send(self.screen.paste(text))
      }
    }
  }
  public override func draggingEntered(_ sender: any NSDraggingInfo) -> NSDragOperation { .copy }
  public override func performDragOperation(_ sender: any NSDraggingInfo) -> Bool {
    guard
      let urls = sender.draggingPasteboard.readObjects(
        forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL], !urls.isEmpty
    else { return false }
    pasteText(
      urls.map { "'" + $0.path.replacingOccurrences(of: "'", with: "'\\''") + "'" }.joined(
        separator: " "))
    return true
  }

  private func cell(at event: NSEvent) -> Int {
    let p = convert(event.locationInWindow, from: nil)
    let x = min(screen.size.cols - 1, max(0, Int(p.x / 9)))
    let y = min(screen.size.rows - 1, max(0, Int((p.y - CGFloat(viewport.offset) / 2) / 19)))
    return y * screen.size.cols + x
  }
  private func report(_ event: NSEvent, _ action: Int32, _ button: Int32) -> Bool {
    guard !event.modifierFlags.contains(.shift), ft_tracking(screen.vt) else { return false }
    let p = convert(event.locationInWindow, from: nil)
    var bytes = [UInt8](repeating: 0, count: 128)
    let count = ft_mouse(
      screen.vt, action, button, modifiers(event), Float(p.x), Float(p.y),
      Int32(screen.size.cols * 9), Int32(screen.size.rows * 19), &bytes, 128)
    if count > 0 { requests?.yield(.write(Data(bytes.prefix(count)))) }
    return true
  }
  public override func mouseDown(with event: NSEvent) {
    window?.makeFirstResponder(self)
    let i = cell(at: event)
    if event.modifierFlags.contains(.command), let url = screen.link(i),
      ["http", "https"].contains(url.scheme?.lowercased() ?? "")
    {
      if let onLink { onLink(url) } else { NSWorkspace.shared.open(url) }
      return
    }
    if report(event, 0, 1) { return }
    anchor = i
    viewport.selection = nil
    if event.clickCount >= 2 {
      screen.update()
      let row = screen.cells[i / screen.size.cols]
      var left = i % screen.size.cols
      var right = left
      if event.clickCount == 2 {
        while left > 0 && row[left - 1].text != " " { left -= 1 }
        while right + 1 < row.count && row[right + 1].text != " " { right += 1 }
      } else {
        left = 0
        right = row.count - 1
      }
      let start = i - i % screen.size.cols
      viewport.selection = (start + left)...(start + right)
    }
    invalidate()
  }
  public override func mouseDragged(with event: NSEvent) {
    guard let anchor else {
      _ = report(event, 2, 1)
      return
    }
    let i = cell(at: event)
    viewport.selection = min(i, anchor)...max(i, anchor)
    invalidate()
  }
  public override func mouseUp(with event: NSEvent) {
    if anchor == nil { _ = report(event, 1, 1) }
    anchor = nil
  }
  public override func mouseMoved(with event: NSEvent) { _ = report(event, 2, 0) }
  public override func rightMouseDown(with event: NSEvent) {
    if !report(event, 0, 2) { super.rightMouseDown(with: event) }
  }
  public override func rightMouseDragged(with event: NSEvent) { _ = report(event, 2, 2) }
  public override func rightMouseUp(with event: NSEvent) { _ = report(event, 1, 2) }
  public override func otherMouseDown(with event: NSEvent) { _ = report(event, 0, 3) }
  public override func otherMouseDragged(with event: NSEvent) { _ = report(event, 2, 3) }
  public override func otherMouseUp(with event: NSEvent) { _ = report(event, 1, 3) }
  public override func scrollWheel(with event: NSEvent) {
    let dy = event.scrollingDeltaY
    guard dy != 0 else { return }
    if report(event, 0, dy > 0 ? 4 : 5) { return }
    let old = screen.scroll(0)
    var pixels = viewport.offset + Float(dy) * (event.hasPreciseScrollingDeltas ? 2 : 38)
    let steps = Int(floor(pixels / 38))
    let now = screen.scroll(-steps)
    pixels -= Float(steps * 38)
    if now.offset == 0 && dy > 0
      || now.offset + now.len >= now.total && steps < 0 && old.offset + old.len >= old.total
    {
      pixels = 0
    }
    guard old.offset != now.offset || pixels != viewport.offset else { return }
    viewport.offset = pixels
    viewport.selection = nil
    invalidate()
  }
}
