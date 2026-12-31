import AppKit
import CGhostty
import FoxKit

/// APP integration (main actor)
/// Create TerminalView(frame: bounds), add it to the pane and call
/// view.connect(server.terminal(ref, size: view.terminalSize)).
/// Focus with window.makeFirstResponder(view). Assign view.theme (0xRRGGBB)
/// and view.optionAsMeta. Set searchText, then findNext(older:) to cycle.
/// Call disconnect() before removing the view. This detaches, leaving the PTY alive.
@MainActor
public final class TerminalView: NSView, @MainActor NSTextInputClient, NSDraggingSource,
  @MainActor NSServicesMenuRequestor
{
  public var optionAsMeta = false
  public var optionAsAlt = "off"
  public var confirmPaste = true
  public var highlightInput = true
  public var historyLines = 5_000
  public var grayscaleFonts = true {
    didSet {
      if oldValue != grayscaleFonts { renderer = nil; invalidate() }
    }
  }
  private var blinkTick: Task<Void, Never>?

  private func showBlink(_ active: Bool) {
    if !active {
      blinkTick?.cancel()
      blinkTick = nil
      viewport.hideCursor = false
    } else if blinkTick == nil {
      blinkTick = Task { [weak self] in
        while !Task.isCancelled {
          try? await Task.sleep(for: .milliseconds(530))
          guard !Task.isCancelled, let self else { return }
          guard visible, window?.isKeyWindow == true, window?.firstResponder === self else {
            resetCursorBlink()
            return
          }
          viewport.hideCursor.toggle()
          invalidate()
        }
      }
    }
  }
  public var cursorStyle = "block" { didSet { if cursorStyle != oldValue { configureCursor() } } }
  public var cursorBlink = true { didSet { if cursorBlink != oldValue { configureCursor() } } }
  private var altKeys: Set<UInt16> = []

  private func sendsOptionAsAlt(_ event: NSEvent) -> Bool {
    guard event.modifierFlags.contains(.option) else { return false }
    return optionAsMeta || optionAsAlt == "both"
      || optionAsAlt == "left" && (altKeys.contains(58) || event.modifierFlags.rawValue & 0x20 != 0)
      || optionAsAlt == "right" && (altKeys.contains(61) || event.modifierFlags.rawValue & 0x40 != 0)
  }

  private func configureCursor() {
    let cursor = cursorStyle
    let blink = cursorBlink
    engine.access { $0.defaultCursor(style: cursor, blink: blink) }
    invalidate()
  }

  public var commandMarks = true {
    didSet {
      if commandMarks != oldValue { viewport.commandMarks = commandMarks; invalidate() }
    }
  }
  package var reservesCommandGutter = false {
    didSet {
      guard reservesCommandGutter != oldValue else { return }
      viewport.commandGutter = reservesCommandGutter ? 14 : 0
      resizeGrid()
      invalidate()
    }
  }

  @discardableResult
  package func jumpToCommand(older: Bool) -> Bool {
    guard commandMarks, engine.access({ $0.jumpToCommand(older: older) }) else { return false }
    viewport.offset = 0
    invalidate()
    return true
  }

  @objc public func previousCommand() { jumpToCommand(older: true) }
  @objc public func nextCommand() { jumpToCommand(older: false) }
  public var searchText = "" {
    didSet {
      if searchText != oldValue {
        viewport.search = searchText
        findNext()
      }
    }
  }
  package var onFindStatus: ((Int, Int) -> Void)?
  package var onGridConflict: ((Bool) -> Void)?
  package var onAddToChat: ((String, ClosedRange<Int>) -> Void)?
  package var canWrite: () -> Bool = { true }
  package var shouldConfirmPaste: () -> Bool = { true }
  package var openFileLink: (([String]) -> Void)?
  package var onWebLink: ((URL, Bool) -> Void)?
  package var usesLocalDropPaths = false
  let linkHover = LinkHover()
  /// Rows of the place that holds this terminal, such as splitting and closing.
  package var placeItems: (() -> [NSMenuItem])?
  package var onFind: (() -> Void)?
  package var menuWords: (String) -> String = { $0 }
  private var pressedWebLink: (url: URL, point: NSPoint, external: Bool)?
  package var resolveDroppedURL: ((URL) async throws -> String)?
  package var onDropStatus: ((String?, Bool, String?) -> Void)?
  package var loadMessageDraft: (() -> TerminalMessageDraft?)?
  package var saveMessageDraft: ((TerminalMessageDraft?) -> Void)?
  private var messageDraft: TerminalMessageDraft?
  private var messageEditor: TerminalMessageEditor?
  private var refreshMessageEditor: (() -> Void)?
  package var placeMessageEditor: ((NSView?) -> Void)?
  package var messageSendOnReturn = true
  package var messageColors: (background: NSColor, foreground: NSColor, line: NSColor, muted: NSColor)? {
    didSet { if let messageColors { messageEditor?.apply(messageColors) } }
  }
  private var messageSession: (any TerminalMessageSession)?
  private var messageCompletion: ((Bool) -> Void)?
  private var exited = false
  private var fileDropTask: Task<Void, Never>?
  public var onTitle: ((String) -> Void)?
  public var onExit: ((Int) -> Void)?
  public var onError: ((Error) -> Void)?
  public var onLink: ((URL) -> Void)?
  public var theme = TerminalTheme() {
    didSet {
      engine.access { $0.apply(theme) }
      invalidate()
    }
  }
  public private(set) var fontSize = 14
  private var fontFamily = "Menlo"
  private var cell = NSSize(width: 9, height: 19)
  private var cellScale: SIMD2<Float> { [Float(cell.width / 9), Float(cell.height / 19)] }
  private var commandGutterWidth: CGFloat { CGFloat(viewport.commandGutter) / 18 * cell.width }

  public func setTypography(family: String, size: Int) {
    let points = min(32, max(8, size))
    let requested = NSFont(name: family, size: CGFloat(points))
    let face = requested?.isFixedPitch == true ? requested!.fontName : "Menlo"
    guard face != fontFamily || points != fontSize else { return }
    let font = NSFont(name: face, size: CGFloat(points))
      ?? NSFont.monospacedSystemFont(ofSize: CGFloat(points), weight: .regular)
    let width = ("M" as NSString).size(withAttributes: [.font: font]).width
    cell = NSSize(width: max(1, ceil(width)), height: ceil(font.ascender - font.descender + font.leading + 2))
    if face == "Menlo", points == 14 { cell = NSSize(width: 9, height: 19) }
    fontFamily = face
    fontSize = points
    renderer = nil
    resizeGrid()
    invalidate()
  }

  @objc public func clearScreen(_ sender: Any?) { send(Data([12])) }

  @objc func clearScreenAndHistory(_ sender: Any?) {
    if engine.access({ ft_alternate_screen($0.vt) }) {
      clearScreen(sender)
    } else {
      clearScreen(sender)
      clearHistory(sender)
    }
  }

  @objc func jumpToLatest(_ sender: Any?) {
    _ = engine.access { $0.scroll(Int(Int32.max)) }
    clearSelection()
    manualPan = false
    invalidate()
  }

  @objc public func clearHistory(_ sender: Any?) {
    if !engine.access({ ft_alternate_screen($0.vt) }) {
      requests?.yield(.clearHistory)
    } else {
      clearScreen(sender)
    }
  }

  public private(set) var terminalSize = TerminalSize(cols: 80, rows: 24)
  public var gridSize: TerminalSize { engine.access { $0.size } }
  private var engine = Engine(.init(cols: 80, rows: 24))
  private var remoteGrid = false
  private var metal: CAMetalLayer?
  var hasSurface: Bool { metal != nil }
  public var cursorTrail = false
  public var smoothScrolling = false
  public var copyFlash = true
  public var animates: () -> Bool = { false }
  var scrollLink: CADisplayLink?
  var scrollRemainder: Float = 0
  var lastCursor: CGRect?
  private var preparing = false
  private var idle: Task<Void, Never>?
  private var draggingText: NSPoint?
  private var copyAnchor: Int?
  package var prefixEnabled = false {
    didSet { if !prefixEnabled { prefix = false } }
  }
  package var alternatePrefix = false
  /// False when the key has no action. The hint then stays.
  package var prefixAction: ((String) -> Bool)?
  package var prefixMissed: ((String) -> Void)?
  package var modeChanged: ((Bool, Bool) -> Void)?
  private var prefix = false { didSet { if oldValue != prefix { modeChanged?(prefix, copyMode) } } }
  private var copyMode = false {
    didSet { if oldValue != copyMode { modeChanged?(prefix, copyMode) } }
  }
  private func resetCursorBlink() {
    showBlink(false)
    invalidate()
  }

  public override func becomeFirstResponder() -> Bool {
    guard super.becomeFirstResponder() else { return false }
    resetCursorBlink()
    return true
  }

  public override func resignFirstResponder() -> Bool {
    guard super.resignFirstResponder() else { return false }
    prefix = false
    resetCursorBlink()
    return true
  }
  private var manualPan = false
  private var viewport = Viewport()
  package var cursorIsActive = true {
    didSet {
      guard cursorIsActive != oldValue else { return }
      viewport.cursorIsActive = cursorIsActive
      invalidate()
    }
  }
  private var anchor: Int?
  private var selectionRange = NSRange(location: 0, length: 0)
  private var keyEvent: NSEvent?
  private var pending = true
  private var drawnRevision: UInt64?
  private var forceDisplay = true
  private var renderer: Renderer?
  private var windowObservers = [NSObjectProtocol]()
  private var reader: Task<Void, Never>?
  private var writer: Task<Void, Never>?
  private enum Request: Sendable {
    case write(Data)
    case message(Data, Bool, TerminalMessageTarget)
    case reply(Data)
    case takeOver(TerminalSize)
    case resize(TerminalSize)
    case clearHistory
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
        rect: .zero, options: [.mouseMoved, .mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self))
    setAccessibilityElement(true)
    setAccessibilityRole(.textArea)
    setAccessibilityLabel("Terminal")
    resizeGrid()
  }
  isolated deinit {
    for observer in windowObservers { NotificationCenter.default.removeObserver(observer) }
    disconnect()
  }
  private var pendingSession: ((TerminalSize) -> any TerminalSession)?

  public func disconnect() {
    pendingSession = nil
    cancelFileDrop()
    releaseSurface()
    reader?.cancel()
    searchTask?.cancel()
    writer?.cancel()
    requests?.finish()
    reader = nil
    writer = nil
    requests = nil
    messageSession = nil
    finishMessage(false)
    refreshMessageEditor?()
  }
  package func connectWhenPlaced(_ session: @escaping (TerminalSize) -> any TerminalSession) {
    pendingSession = session
    needsLayout = true
  }

  public override func layout() {
    super.layout()
    guard let pendingSession, superview != nil, !bounds.isEmpty else { return }
    connect(pendingSession(terminalSize))
  }

  public func connect(_ session: any TerminalSession) {
    disconnect()
    remoteGrid = false
    exited = false
    onGridConflict?(false)
    copyMode = false
    viewport = Viewport()
    viewport.commandMarks = commandMarks
    viewport.commandGutter = reservesCommandGutter ? 14 : 0
    viewport.cursorIsActive = cursorIsActive
    viewport.search = searchText
    drawnRevision = nil
    manualPan = false
    draggingText = nil
    let pipe = AsyncStream<Request>.makeStream()
    requests = pipe.continuation
    engine = Engine(terminalSize) { data in pipe.continuation.yield(.reply(data)) }
    let history = historyLines
    engine.access {
      $0.historyLines = history
      $0.configureHistory()
    }
    configureCursor()
    engine.access { $0.apply(theme) }
    invalidate()
    let grid = session as? any GridSession
    let messages = session as? any TerminalMessageSession
    messageSession = messages
    writer = Task { [weak self] in
      for await request in pipe.stream {
        guard !Task.isCancelled else { return }
        do {
          switch request {
          case .write(let bytes): try await session.write(bytes)
          case .message(let bytes, let submit, let target):
            var accepted = false
            if let messages, self?.canWrite() == true {
              do {
                try await messages.writeMessage(bytes, submit: submit, target: target)
                accepted = true
              } catch {}
            }
            if !Task.isCancelled { self?.finishMessage(accepted) }
          case .reply(let data):
            if let grid { try await grid.reply(data) } else { try await session.write(data) }
          case .takeOver(let size): try await grid?.takeOver(size)
          case .resize(let size): try await session.resize(size)
          case .clearHistory:
            if let history = session as? any TerminalHistorySession { try await history.clearHistory() }
            try await session.write(Data([12]))
          }
        } catch { if !Task.isCancelled { self?.onError?(error) } }
      }
    }
    reader = Task.detached(priority: .userInitiated) { [weak self, engine] in
      do {
        if let grid {
          for try await item in grid.gridEvents() {
            guard !Task.isCancelled else { return }
            switch item {
            case .size(let size):
              let changed = engine.access { screen in
                let changed = size != screen.size
                screen.resize(size)
                return changed
              }
              await self?.adoptGrid(engine, changed: changed)
            case .terminal(let event):
              if !(await Self.consume(event, engine, self)) { return }
            }
          }
        } else {
          for try await event in session.events() {
            guard !Task.isCancelled, await Self.consume(event, engine, self) else { return }
          }
        }
      } catch { if !Task.isCancelled { await self?.failed(error, engine) } }
    }
  }
  private func failed(_ error: Error, _ source: Engine) {
    if engine === source { onError?(error) }
  }
  private func adoptGrid(_ source: Engine, changed: Bool) {
    guard engine === source else { return }
    remoteGrid = true
    onGridConflict?(gridSize != terminalSize)
    guard changed else { return }
    manualPan = false
    clearSelection()
    invalidate()
  }
  nonisolated private static func consume(
    _ event: TerminalEvent, _ source: Engine, _ view: TerminalView?
  ) async -> Bool {
    guard let view else { return false }
    if case .output = event, !source.receive(event) { return true }
    if case .snapshot = event { source.receive(event) }
    return await view.handle(event, source)
  }
  private func handle(_ event: TerminalEvent, _ source: Engine) -> Bool {
    guard engine === source, !Task.isCancelled else { return false }
    switch event {
    case .title(let text): onTitle?(text)
    case .exit(let code):
      exited = true
      messageEditor?.setReady(false)
      refreshMessageEditor?()
      onExit?(code)
      return false
    case .snapshot:
      exited = false
      clearSelection()
      refreshMessageEditor?()
      requests?.yield(.resize(terminalSize))
      invalidate()
    case .output: invalidate(force: false)
    }
    return true
  }
  private func clearSelection() {
    anchor = nil
    copyAnchor = nil
    copyMode = false
    viewport.caret = nil
    viewport.block = false
    viewport.selection = nil
    viewport.offset = 0
  }
  private func send(_ data: Data) {
    guard !data.isEmpty, !exited else { return }
    _ = engine.access { $0.scroll(Int(Int32.max)) }
    clearSelection()
    manualPan = false
    invalidate()
    requests?.yield(.write(data))
  }
  private var onScreen: Bool {
    window?.isVisible == true && window?.isMiniaturized == false
      && !isHiddenOrHasHiddenAncestor && !visibleRect.isEmpty
  }
  // A covered window keeps its last frame, which Mission Control and screenshots still show.
  private var visible: Bool {
    onScreen
      && (window?.occlusionState.contains(.visible) == true
        || metal == nil && layer?.contents == nil)
  }
  private func invalidate(force: Bool = true) {
    forceDisplay = forceDisplay || force
    pending = true
    if !onScreen { releaseSurface() }
    needsDisplay = true
  }
  public override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    for observer in windowObservers { NotificationCenter.default.removeObserver(observer) }
    windowObservers.removeAll()
    if let window {
      for event in [NSWindow.didChangeOcclusionStateNotification, NSWindow.didBecomeKeyNotification,
        NSWindow.didResignKeyNotification] {
        let observer = NotificationCenter.default.addObserver(forName: event, object: window, queue: .main) {
          [weak self] _ in MainActor.assumeIsolated { self?.resetCursorBlink() }
        }
        windowObservers.append(observer)
      }
    }
    resetCursorBlink()
  }
  public override func viewDidHide() {
    super.viewDidHide()
    releaseSurface()
  }
  private func releaseSurface() {
    stopScrolling()
    lastCursor = nil
    showBlink(false)
    idle?.cancel()
    idle = nil
    metal?.removeFromSuperlayer()
    metal = nil
    layer?.contents = nil
    renderer = nil
    pending = true
    forceDisplay = true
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
      cols: min(1000, max(1, Int((bounds.width - commandGutterWidth) / cell.width))),
      rows: min(500, max(1, Int(bounds.height / cell.height))))
    guard size != terminalSize else { return }
    terminalSize = size
    clearSelection()
    if !remoteGrid { engine.access { $0.resize(size) } }
    onGridConflict?(remoteGrid && gridSize != terminalSize)
    requests?.yield(.resize(size))
  }
  @objc public func useMySize(_ sender: Any?) { requests?.yield(.takeOver(terminalSize)) }

  package var scrollback: (position: Double, proportion: Double)? {
    let scroll = engine.access { $0.scroll(0) }
    guard scroll.total > scroll.len, scroll.len > 0 else { return nil }
    return (Double(scroll.offset) / Double(scroll.total - scroll.len),
      Double(scroll.len) / Double(scroll.total))
  }

  package var onScrollbackChanged: (() -> Void)?

  package func scrollHistory(to position: Double) {
    engine.access { screen in
      let scroll = screen.scroll(0)
      guard scroll.total > scroll.len else { return }
      let target = Int((min(1, max(0, position)) * Double(scroll.total - scroll.len)).rounded())
      screen.scroll(target - Int(scroll.offset))
    }
    viewport.offset = 0
    invalidate()
  }

  package func offscreenBitmap() -> CGImage? {
    let renderer = fontFamily == "Menlo" ? Renderer.fallback : try? Renderer(device: nil, family: fontFamily, grayscale: grayscaleFonts)
    return renderer?.bitmap(engine.access { DisplayFrame($0) }, viewport)
  }
  public override func updateLayer() {
    guard onScreen else {
      releaseSurface()
      return
    }
    guard visible, pending, !preparing else { return }
    preparing = true
    pending = false
    Task.detached(priority: .userInitiated) { [weak self, engine] in
      let frame = engine.frame()
      await self?.present(frame, engine)
    }
  }
  private func present(_ screen: DisplayFrame, _ source: Engine) {
    preparing = false
    defer { if pending && visible { needsDisplay = true } }
    guard source === engine, visible, let layer,
      screen.revision != drawnRevision || forceDisplay
    else { return }
    viewport.highlightInput = highlightInput
    showBlink(screen.frame.blinking && screen.frame.shape >= 0 && window?.isKeyWindow == true
      && window?.firstResponder === self && !copyMode)
    if renderer == nil {
      do {
        renderer = try fontFamily == "Menlo" && grayscaleFonts
          ? Renderer.shared.get() : Renderer(family: fontFamily, grayscale: grayscaleFonts)
      } catch {
        renderer = try? Renderer(device: nil, family: fontFamily, grayscale: grayscaleFonts)
        onError?(error)
      }
    }
    guard let renderer else { return }
    let maxX = max(0, screen.size.cols - terminalSize.cols)
    let maxY = max(0, screen.size.rows - terminalSize.rows)
    viewport.panX = min(viewport.panX, maxX)
    viewport.panY = min(viewport.panY, maxY)
    if !manualPan && !copyMode && viewport.selection == nil && screen.frame.shape >= 0 {
      let x = Int(screen.frame.x)
      let y = Int(screen.frame.y)
      viewport.panX = min(maxX, max(0, max(x - terminalSize.cols + 1, min(x, viewport.panX))))
      viewport.panY = min(maxY, max(0, max(y - terminalSize.rows + 1, min(y, viewport.panY))))
    }
    drawnRevision = screen.revision
    forceDisplay = false
    onScrollbackChanged?()
    NSAccessibility.post(element: self, notification: .valueChanged)
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    if let device = renderer.device {
      if metal == nil {
        let surface = CAMetalLayer()
        surface.device = device
        surface.pixelFormat = .bgra8Unorm
        layer.addSublayer(surface)
        metal = surface
      }
      guard let metal else { return }
      let scale = window?.backingScaleFactor ?? 2
      metal.frame = layer.bounds
      metal.contentsScale = scale
      let targetSize = CGSize(
        width: ceil(bounds.width * scale), height: ceil(bounds.height * scale))
      if metal.drawableSize != targetSize { metal.drawableSize = targetSize }
      if metal.maximumDrawableCount != 3 { metal.maximumDrawableCount = 3 }
      idle?.cancel()
      idle = Task { [weak self] in
        try? await Task.sleep(for: .milliseconds(200))
        if !Task.isCancelled { self?.metal?.maximumDrawableCount = 2 }
      }
      guard let drawable = metal.nextDrawable(),
        renderer.draw(
          screen, viewport, to: drawable.texture, scale: Float(scale), drawable: drawable, cellScale: cellScale)
      else {
        invalidate()
        return
      }
      if screen.frame.shape >= 0 {
        let color = Int(screen.frame.cursor)
        trail(to: CGRect(x: CGFloat(Int(screen.frame.x) - viewport.panX) * cell.width + commandGutterWidth,
          y: CGFloat(Int(screen.frame.y) - viewport.panY) * cell.height, width: cell.width, height: cell.height),
          color: NSColor(srgbRed: CGFloat(color >> 16 & 255) / 255, green: CGFloat(color >> 8 & 255) / 255,
            blue: CGFloat(color & 255) / 255, alpha: 1))
      }
    } else {
      layer.contentsGravity = .topLeft
      layer.contentsScale = 2
      if let bitmap = renderer.bitmap(screen, viewport) {
        layer.contents = bitmap
        layer.contentsGravity = .resize
        layer.contentsRect = CGRect(x: 0, y: 0,
          width: bounds.width / (CGFloat(screen.size.cols) * cell.width + commandGutterWidth),
          height: bounds.height / CGFloat(screen.size.rows) / cell.height)
      }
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
    let consumed = text.isEmpty ? 0 : mods & (sendsOptionAsAlt(e) ? 1 : 5)
    let action: Int32 = release ? 0 : (e.isARepeat ? 2 : 1)
    let bytes = engine.access {
      $0.key(
        e.keyCode, action: action, mods: mods, consumed: consumed, base: base, text: text)
    }
    send(bytes.isEmpty && !release ? Data(text.utf8) : bytes)
  }
  package func takesKey(_ event: NSEvent) -> Bool {
    window?.firstResponder === self && event.type == .keyDown && !event.modifierFlags.contains(.command)
  }

  public override func performKeyEquivalent(with event: NSEvent) -> Bool {
    if takesKey(event) {
      keyDown(with: event)
      return true
    }
    if window?.firstResponder === self,
      event.modifierFlags.intersection(.deviceIndependentFlagsMask) == [.command, .shift],
      event.charactersIgnoringModifiers?.lowercased() == "c"
    {
      enterCopyMode(nil)
      return true
    }
    guard window?.firstResponder === self,
      event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command
    else { return super.performKeyEquivalent(with: event) }
    if commandMarks, event.keyCode == 126 || event.keyCode == 125,
      !engine.access({ ft_alternate_screen($0.vt) }) {
      jumpToCommand(older: event.keyCode == 126)
      return true
    }
    switch event.charactersIgnoringModifiers {
    case "a":
      selectAll(nil)
      return true
    case "g":
      findNext(older: false)
      return true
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
    if prefixEnabled && !copyMode && !hasMarkedText() {
      let key = event.charactersIgnoringModifiers ?? ""
      let chord =
        (alternatePrefix ? event.keyCode == 49 : key.lowercased() == "b")
        && event.modifierFlags.intersection([.control, .command, .option, .shift]) == .control
      if prefix {
        prefix = false
        if chord {
          send(Data([alternatePrefix ? 0 : 2]))
        } else if key == "[" {
          enterCopyMode(nil)
        } else if key == "?" {
          prefix = true
        } else if event.keyCode != 53 {
          let arrows: [UInt16: String] = [123: "left", 124: "right", 125: "down", 126: "up"]
          if prefixAction?(arrows[event.keyCode] ?? key) == false {
            prefix = true
            prefixMissed?(key)
          }
        }
        return
      }
      if chord && !event.isARepeat {
        prefix = true
        return
      }
    }
    if copyMode {
      let motions: [UInt16: String] = [
        123: "h", 124: "l", 125: "j", 126: "k", 116: "u", 121: "d", 115: "g", 119: "G", 53: "q",
        36: "y",
      ]
      moveCopyCursor(
        motions[event.keyCode] ?? event.charactersIgnoringModifiers ?? "",
        extend: event.modifierFlags.contains(.shift) && motions[event.keyCode] != nil)
      return
    }
    let f = event.modifierFlags
    if !hasMarkedText()
      && (f.contains(.control) || (sendsOptionAsAlt(event)) || f.contains(.command))
    {
      let text =
        sendsOptionAsAlt(event) && !f.contains(.control)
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
    if event.keyCode == 54 || event.keyCode == 55, let window {
      hoverLink(at: window.mouseLocationOutsideOfEventStream, command: event.modifierFlags.contains(.command))
    }
    guard !copyMode else { return }
    let flag: NSEvent.ModifierFlags
    switch event.keyCode {
    case 56, 60: flag = .shift
    case 59, 62: flag = .control
    case 58, 61:
      if !event.modifierFlags.contains(.option) { altKeys.removeAll() }
      else if altKeys.contains(event.keyCode) { altKeys.remove(event.keyCode) }
      else { altKeys.insert(event.keyCode) }
      flag = .option
    case 54, 55: flag = .command
    case 57: flag = .capsLock
    default: return
    }
    let data = engine.access { screen -> Data in
      var kitty: UInt8 = 0
      ghostty_terminal_get(
        ft_terminal(screen.vt), GHOSTTY_TERMINAL_DATA_KITTY_KEYBOARD_FLAGS, &kitty)
      guard kitty & 8 != 0 else { return Data() }
      return screen.key(
        event.keyCode, action: event.modifierFlags.contains(flag) ? 1 : 0, mods: modifiers(event))
    }
    send(data)
  }
  public override func keyUp(with event: NSEvent) {
    if !copyMode && !hasMarkedText() { encode(event, release: true) }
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
    viewport.markedSelection = selectedRange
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
    let frame = engine.access {
      $0.update()
      return $0.frame
    }
    let prefix = String(
      decoding: viewport.marked.utf16.prefix(
        max(0, min(range.location, viewport.marked.utf16.count))), as: UTF16.self)
    let size = gridSize
    var col = Int(frame.x)
    var row = Int(frame.y)
    for ch in prefix {
      let width = Viewport.columns(ch)
      if col + width > size.cols {
        col = 0
        row = min(size.rows - 1, row + 1)
      }
      col += width
    }
    let r = NSRect(
      x: commandGutterWidth + CGFloat(col - viewport.panX) * cell.width,
      y: CGFloat(row - viewport.panY) * cell.height,
      width: cell.width, height: cell.height)
    actualRange?.pointee = range
    return window?.convertToScreen(convert(r, to: nil)) ?? .zero
  }
  public override func accessibilityValue() -> Any? {
    engine.access { $0.selected(0...($0.count - 1)) }
  }
  public override func accessibilityNumberOfCharacters() -> Int {
    (accessibilityValue() as? String)?.utf16.count ?? 0
  }
  public override func accessibilityString(for range: NSRange) -> String? {
    guard let text = accessibilityValue() as? NSString, range.location >= 0,
      range.length >= 0, range.location <= text.length, range.length <= text.length - range.location
    else { return nil }
    return text.substring(with: range)
  }
  public override func accessibilitySelectedText() -> String? {
    viewport.selection.map { span in engine.access { $0.selected(span, block: viewport.block) } }
  }
  @objc public func copy(_ sender: Any?) {
    _ = writeSelection(to: .general, types: [.string])
  }
  @objc public func paste(_ sender: Any?) {
    paste(from: .general)
  }
  private func paste(from pasteboard: NSPasteboard) {
    paste(text: pasteboard.string(forType: .string)) {
      Self.clipboardPNG(pasteboard)
    }
  }

  package func paste(text: String?, png: () -> Data?) {
    guard canWrite(), !exited else { return }
    if let text, !text.isEmpty {
      pasteText(text)
      return
    }
    guard resolveDroppedURL != nil, fileDropTask == nil, let png = png() else { return }
    _ = insertClipboardImage(png)
  }

  static func clipboardPNG(_ board: NSPasteboard) -> Data? {
    board.data(forType: .png) ?? board.data(forType: .tiff)
      .flatMap(NSBitmapImageRep.init(data:))?.representation(using: .png, properties: [:])
  }

  private func insertClipboardImage(_ png: Data, insert: ((String) -> Bool)? = nil) -> Bool {
    guard canWrite(), !exited, resolveDroppedURL != nil, fileDropTask == nil else { return false }
    guard png.count <= 50 * 1024 * 1024 else {
      onDropStatus?("The file is too large to upload.", false, nil)
      return true
    }
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let url = directory.appendingPathComponent("clipboard.png")
    do {
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false,
        attributes: [.posixPermissions: 0o700])
      try png.write(to: url, options: .atomic)
      let started = insertDroppedFiles([url], upload: true,
        cleanup: { try? FileManager.default.removeItem(at: directory) }, insert: insert)
      if started { return true }
    } catch { onDropStatus?(error.localizedDescription, false, nil) }
    try? FileManager.default.removeItem(at: directory)
    return true
  }

  package static func pastePreview(_ text: String) -> String {
    let normalized = String(text.prefix(2_000))
      .replacingOccurrences(of: "\r\n", with: "\n")
      .replacingOccurrences(of: "\r", with: "\n")
    var preview = ""
    for scalar in normalized.unicodeScalars {
      if scalar == "\n" || scalar == "\t" {
        preview.unicodeScalars.append(scalar)
      } else if scalar.value < 32, let visible = Unicode.Scalar(0x2400 + scalar.value) {
        preview.unicodeScalars.append(visible)
      } else if scalar.value == 127 {
        preview += "␡"
      } else if scalar.properties.generalCategory == .control || scalar.properties.generalCategory == .format {
        preview += "�"
      } else {
        preview.unicodeScalars.append(scalar)
      }
    }
    return preview + (text.count > 2_000 ? "…" : "")
  }

  package static func pastePreviewView(_ text: String) -> NSScrollView {
    let scroll = NSTextView.scrollableTextView()
    scroll.frame = NSRect(x: 0, y: 0, width: 380, height: 116)
    scroll.hasVerticalScroller = true
    scroll.autohidesScrollers = true
    if let preview = scroll.documentView as? NSTextView {
      preview.string = pastePreview(text)
      preview.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
      preview.isEditable = false
      preview.isSelectable = true
      preview.textContainerInset = NSSize(width: 6, height: 6)
      preview.setAccessibilityLabel("Paste preview")
    }
    return scroll
  }

  private func pasteAlert(_ text: String, canEdit: Bool = false) -> NSAlert {
    let alert = NSAlert()
    alert.messageText = "Paste this text into the terminal?"
    alert.informativeText = "It has line breaks or control characters, and the program may run each line as you paste."
    alert.accessoryView = Self.pastePreviewView(text)
    alert.addButton(withTitle: "Paste")
    alert.addButton(withTitle: "Cancel").keyEquivalent = "\u{1b}"
    if canEdit { alert.addButton(withTitle: "Edit first") }
    if let colors = messageColors {
      if let preview = (alert.accessoryView as? NSScrollView)?.documentView as? NSTextView {
        preview.backgroundColor = colors.background
        preview.textColor = colors.foreground
      }
      for (index, button) in alert.buttons.enumerated() {
        button.isBordered = false
        button.attributedTitle = NSAttributedString(string: button.title, attributes: [
          .font: NSFont.systemFont(ofSize: 13, weight: .medium),
          .foregroundColor: colors.foreground,
        ])
        button.wantsLayer = true
        button.layer?.cornerRadius = 6
        button.layer?.borderWidth = 1
        button.layer?.borderColor = colors.line.cgColor
        button.layer?.backgroundColor = index == 0
          ? colors.foreground.withAlphaComponent(0.10).cgColor : colors.background.cgColor
      }
    }
    return alert
  }

  private func pasteText(_ text: String) {
    guard !text.isEmpty, canWrite() else { return }
    let dangerous = text.unicodeScalars.contains {
      $0.properties.generalCategory == .control || $0.properties.generalCategory == .format
    }
    if !confirmPaste || !shouldConfirmPaste() || !dangerous {
      send(engine.access { $0.paste(text) })
      return
    }
    guard let window, window.attachedSheet == nil else { return }
    let alert = pasteAlert(text, canEdit: true)
    alert.beginSheetModal(for: window) { [weak self, weak engine] response in
      guard let self, self.engine === engine, canWrite() else { return }
      if response == .alertFirstButtonReturn {
        send(self.engine.access { $0.paste(text) })
      } else if response == .alertThirdButtonReturn {
        editMessage(text)
      }
    }
  }

  @objc private func writeMessage(_ sender: Any?) { editMessage(nil) }

  private func finishMessage(_ accepted: Bool) {
    let completion = messageCompletion
    messageCompletion = nil
    completion?(accepted)
  }

  private func storeMessage(_ text: String, target: TerminalMessageTarget?) {
    messageDraft = text.isEmpty ? nil : .init(text: text, target: target)
    saveMessageDraft?(messageDraft)
  }

  package func sendMessage(_ text: String, submit: Bool, target: TerminalMessageTarget,
    completion: @escaping (Bool) -> Void)
  {
    guard canWrite(), !exited, messageCompletion == nil, messageSession != nil, let requests else {
      completion(false)
      return
    }
    let data = engine.access { $0.paste(text) }
    guard !data.isEmpty else { completion(false); return }
    messageCompletion = completion
    if case .enqueued = requests.yield(.message(data, submit, target)) { return }
    finishMessage(false)
  }

  package var hasRecoverableInput: Bool {
    !(loadMessageDraft?() ?? messageDraft ?? .init(text: "", target: nil)).text.isEmpty || fileDropTask != nil
  }

  @discardableResult
  package func editMessage(_ initial: String?) -> Task<Void, Never>? {
    if let editor = messageEditor { window?.makeFirstResponder(editor.editor); return nil }
    let saved = loadMessageDraft?() ?? messageDraft
    guard saved?.text.isEmpty == false || (canWrite() && !exited && messageSession != nil) else { return nil }
    let source = engine
    return Task { [weak self] in
      guard let self else { return }
      let current = exited || !canWrite() ? nil : await messageSession?.messageTarget()
      guard engine === source, window != nil, messageEditor == nil else { return }
      let draft = initial.map { TerminalMessageDraft(text: $0, target: current) }
        ?? loadMessageDraft?() ?? messageDraft
      var target = draft?.target ?? current
      let editor = TerminalMessageEditor(text: draft?.text ?? "")
      messageEditor = editor
      editor.editor.sendOnReturn = { [weak self] in self?.messageSendOnReturn ?? true }
      if let messageColors { editor.apply(messageColors) }
      editor.close = { [weak self] in self?.closeMessageEditor() }
      editor.changed = { [weak self, weak editor] text in
        guard let self, let editor else { return }
        storeMessage(text, target: target)
        editor.status("")
        refreshMessageEditor?()
      }
      editor.receiveFiles = { [weak self, weak editor] urls in
        guard let self, let editor else { return false }
        return insertDroppedFiles(urls, insert: editor.insertPathsAtSelection())
      }
      editor.receiveImage = { [weak self, weak editor] png in
        guard let self, let editor else { return false }
        return insertClipboardImage(png, insert: editor.insertPathsAtSelection())
      }
      refreshMessageEditor = { [weak self, weak editor] in
        guard let self, let editor else { return }
        Task { [weak self, weak editor] in
          guard let self, let editor, editor === messageEditor else { return }
          let active = exited || !canWrite() ? nil : await self.messageSession?.messageTarget()
          if target == nil, let active {
            target = active
            storeMessage(editor.text, target: active)
          }
          editor.setReady(engine === source && canWrite() && active != nil && target == active && fileDropTask == nil)
        }
      }
      editor.submit = { [weak self, weak editor] text, submit in
        guard let self, let editor, let target, engine === source, canWrite(), fileDropTask == nil else { return }
        let encoded = engine.access { $0.paste(text) }
        guard String(decoding: encoded, as: UTF8.self).utf16.count <= TerminalMessageTarget.maximumWriteLength else {
          editor.status("The terminal message is too long.")
          return
        }
        let send = { [weak self, weak editor] in
          guard let self, let editor, editor === messageEditor, engine === source, canWrite() else { return }
          editor.setPending(true)
          sendMessage(text, submit: submit, target: target) { [weak self, weak editor] success in
            guard let self, let editor else { return }
            editor.setPending(false)
            if success {
              if submit { storeMessage("", target: nil) }
              closeMessageEditor()
            } else {
              editor.status("Could not write the terminal message.")
              refreshMessageEditor?()
            }
          }
        }
        if Self.riskyMessage(text) && !engine.access({ $0.acceptsPasteAsBlock }) {
          guard let window, window.attachedSheet == nil else { return }
          let alert = pasteAlert(text)
          alert.beginSheetModal(for: window) { response in
            if response == .alertFirstButtonReturn { send() }
          }
        } else { send() }
      }
      storeMessage(editor.text, target: target)
      editor.setReady(current != nil && target == current)
      if let placeMessageEditor { placeMessageEditor(editor) }
      else {
        editor.frame = NSRect(x: 0, y: max(0, bounds.height - 140), width: bounds.width, height: 140)
        editor.autoresizingMask = [.width, .minYMargin]
        addSubview(editor)
      }
      window?.makeFirstResponder(editor.editor)
    }
  }

  private func closeMessageEditor() {
    messageEditor?.removeFromSuperview()
    messageEditor = nil
    refreshMessageEditor = nil
    placeMessageEditor?(nil)
    window?.makeFirstResponder(self)
  }

  package var isEditingMessage: Bool {
    messageEditor?.editor === window?.firstResponder && messageEditor != nil
  }

  package func refreshMessageAvailability() {
    if !canWrite() { messageEditor?.setReady(false) }
    refreshMessageEditor?()
  }

  package static func riskyMessage(_ text: String) -> Bool {
    text.unicodeScalars.contains {
      $0.value != 9 && $0.properties.generalCategory == .control
    }
  }

  public override func draggingEntered(_ sender: any NSDraggingInfo) -> NSDragOperation {
    guard canWrite(), !exited, fileDropTask == nil else { return [] }
    onDropStatus?("Drop to insert the path", false, nil)
    return .copy
  }

  public override func draggingExited(_ sender: (any NSDraggingInfo)?) {
    if fileDropTask == nil { onDropStatus?(nil, false, nil) }
  }

  public override func performDragOperation(_ sender: any NSDraggingInfo) -> Bool {
    guard
      let urls = sender.draggingPasteboard.readObjects(
        forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL], !urls.isEmpty
    else { return false }
    return insertDroppedFiles(urls)
  }

  @discardableResult
  package func insertDroppedFiles(_ urls: [URL], upload: Bool = false, cleanup: (() -> Void)? = nil,
    insert: ((String) -> Bool)? = nil) -> Bool {
    guard canWrite(), !exited, fileDropTask == nil else { return false }
    let resolve = usesLocalDropPaths && !upload ? nil : resolveDroppedURL
    let origin = engine
    let session = messageSession
    fileDropTask = Task { [weak self] in
      var paths = [String]()
      defer { cleanup?(); self?.fileDropTask = nil; self?.refreshMessageEditor?() }
      do {
        let target = await session?.messageTarget()
        for url in urls {
          try Task.checkCancellation()
          guard let self, engine === origin, canWrite() else { return }
          if resolve != nil { onDropStatus?(url.lastPathComponent, true, nil) }
          let access = url.startAccessingSecurityScopedResource()
          defer { if access { url.stopAccessingSecurityScopedResource() } }
          let path = try await resolve?(url) ?? url.path
          guard !path.unicodeScalars.contains(where: {
            $0.properties.generalCategory == .control || $0.properties.generalCategory == .format
          }) else { throw FoxClientError.rejected("The file path contains a control character.") }
          paths.append("'" + path.replacingOccurrences(of: "'", with: "'\\''") + "' ")
        }
        guard !Task.isCancelled, let self else { return }
        let text = paths.joined()
        guard engine === origin, canWrite(), !exited, requests != nil else {
          onDropStatus?("The terminal program ended or restarted.", false, text)
          return
        }
        if let insert {
          guard insert(text) else {
            onDropStatus?("Could not insert the paths.", false, text)
            return
          }
        } else if session != nil {
          guard let target else {
            onDropStatus?("The terminal program ended or restarted.", false, text)
            return
          }
          let accepted = await withCheckedContinuation { completion in
            sendMessage(text, submit: false, target: target) { completion.resume(returning: $0) }
          }
          guard !Task.isCancelled else { return }
          guard accepted else {
            onDropStatus?("Could not insert the paths.", false, text)
            return
          }
        } else { pasteText(text) }
        onDropStatus?(nil, false, nil)
      } catch {
        guard !Task.isCancelled else { return }
        self?.onDropStatus?(error.localizedDescription, false, paths.isEmpty ? nil : paths.joined())
      }
    }
    return true
  }

  package func cancelFileDrop() {
    fileDropTask?.cancel()
    onDropStatus?(nil, false, nil)
  }

  public func findNext(older: Bool = true) {
    let place = copyMode ? viewport.caret : nil
    clearSelection()
    if let place {
      copyMode = true
      viewport.caret = place
    }
    let needle = searchText
    let source = engine
    searchTask?.cancel()
    searchTask = Task.detached(priority: .userInitiated) { [weak self] in
      let result = source.access { screen in
        let span = screen.find(needle, older: older)
        return (span, screen.findStatus)
      }
      guard !Task.isCancelled else { return }
      await self?.showMatch(result.0, source, needle: needle, status: result.1)
    }
  }
  private var searchTask: Task<Void, Never>?
  private func showMatch(_ span: ClosedRange<Int>?, _ source: Engine, needle: String,
    status: (selected: Int, total: Int)
  ) {
    guard source === engine, searchText == needle, !Task.isCancelled else { return }
    onFindStatus?(status.selected, status.total)
    viewport.selection = span
    if let span {
      if copyMode { viewport.caret = span.lowerBound }
      reveal(span.lowerBound)
    }
    invalidate()
  }
  private func reveal(_ index: Int) {
    let grid = gridSize
    let x = index % grid.cols
    let row = index / grid.cols
    let y = engine.access { screen in
      let dy = row - screen.top
      if dy < 0 { screen.scroll(dy) }
      if dy >= grid.rows { screen.scroll(dy - grid.rows + 1) }
      return row - screen.top
    }
    viewport.panX = max(0, max(x - terminalSize.cols + 1, min(x, viewport.panX)))
    viewport.panY = max(0, max(y - terminalSize.rows + 1, min(y, viewport.panY)))
  }

  @objc public func enterCopyMode(_ sender: Any?) {
    clearSelection()
    copyMode = true
    viewport.caret = engine.access { screen in
      screen.update()
      let f = screen.frame
      let local = f.shape < 0 ? 0 : Int(f.y) * screen.size.cols + Int(f.x)
      return screen.top * screen.size.cols + local
    }
    invalidate()
  }
  func moveCopyCursor(_ key: String, extend: Bool = false) {
    guard let old = viewport.caret else { return }
    let cols = gridSize.cols
    let last = engine.access { $0.count - 1 }
    var next = old
    if extend && copyAnchor == nil { copyAnchor = old }
    switch key {
    case "h": next -= 1
    case "l": next += 1
    case "j": next += cols
    case "k": next -= cols
    case "u": next -= cols * terminalSize.rows
    case "d": next += cols * terminalSize.rows
    case "g": next = 0
    case "G": next = last
    case "0": next -= old % cols
    case "$": next += cols - 1 - old % cols
    case "w", "e": next = engine.access { $0.word(from: old, last: last, end: key == "e") }
    case "/":
      onFind?()
      return
    case "n", "N":
      if !searchText.isEmpty { findNext(older: key == "N") }
      return
    case "v", "b":
      viewport.block = key == "b"
      copyAnchor = copyAnchor == nil ? old : nil
    case "y", "q":
      if key == "y" { copy(nil) }
      clearSelection()
      invalidate()
      return
    default: return
    }
    next = max(0, min(last, next))
    viewport.caret = next
    viewport.selection = copyAnchor.map { min(next, $0)...max(next, $0) }
    reveal(next)
    invalidate()
  }

  public override func selectAll(_ sender: Any?) {
    viewport.block = false
    viewport.selection = engine.access { 0...($0.count - 1) }
    invalidate()
  }
  public override func validRequestor(
    forSendType send: NSPasteboard.PasteboardType?,
    returnType receive: NSPasteboard.PasteboardType?
  ) -> Any? {
    if (send == .string && viewport.selection != nil || send == nil)
      && (receive == nil || receive == .string)
    {
      return self
    }
    return super.validRequestor(forSendType: send, returnType: receive)
  }
  public func writeSelection(to board: NSPasteboard, types: [NSPasteboard.PasteboardType]) -> Bool {
    guard types.contains(.string), let text = accessibilitySelectedText(), !text.isEmpty else {
      return false
    }
    board.clearContents()
    guard board.setString(text, forType: .string) else { return false }
    if copyFlash, animates() { flash(selectedRects()) }
    return true
  }
  private func selectedRects() -> [CGRect] {
    guard let selection = viewport.selection else { return [] }
    let cols = gridSize.cols
    let top = engine.access { $0.top } + viewport.panY
    let first = max(top, selection.lowerBound / cols)
    let last = min(top + terminalSize.rows - 1, selection.upperBound / cols)
    guard first <= last else { return [] }
    let (low, high) = (selection.lowerBound % cols, selection.upperBound % cols)
    return (first...last).map { row in
      let start = viewport.block ? min(low, high) : row == selection.lowerBound / cols ? low : 0
      let end = viewport.block ? max(low, high) : row == selection.upperBound / cols ? high : cols - 1
      return CGRect(x: CGFloat(start - viewport.panX) * cell.width + commandGutterWidth,
        y: (CGFloat(row - top) + CGFloat(viewport.offset) / 38) * cell.height,
        width: CGFloat(end - start + 1) * cell.width, height: cell.height)
    }
  }
  public func readSelection(from board: NSPasteboard) -> Bool {
    guard let value = board.string(forType: .string) else { return false }
    pasteText(value)
    return true
  }
  @objc private func addSelectionToChat(_ sender: Any?) {
    guard let range = viewport.selection, let text = accessibilitySelectedText(), !text.isEmpty else { return }
    let columns = max(1, gridSize.cols)
    onAddToChat?(text, (range.lowerBound / columns + 1)...(range.upperBound / columns + 1))
  }

  @objc private func copyCommandOutput(_ sender: NSMenuItem) {
    guard let output = sender.representedObject as? String, !output.isEmpty else { return }
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(output, forType: .string)
  }

  @objc private func sendCommandToChat(_ sender: NSMenuItem) {
    guard let command = sender.representedObject as? (String, ClosedRange<Int>) else { return }
    onAddToChat?(command.0, command.1)
  }

  public override func menu(for event: NSEvent) -> NSMenu? {
    let menu = NSMenu()
    menu.autoenablesItems = false
    func item(_ label: String, _ action: Selector, enabled: Bool = true, text: Any? = nil) {
      let entry = menu.addItem(withTitle: menuWords(label), action: action, keyEquivalent: "")
      entry.target = self
      entry.isEnabled = enabled
      entry.representedObject = text
    }
    let clicked = cell(at: event)
    let link = engine.access { $0.screenLink(row: clicked / $0.size.cols - $0.top, column: clicked % $0.size.cols) }
    if let link {
      switch link.target {
      case .web:
        item("Open link", #selector(openClickedLink(_:)), text: link)
        item("Open in browser", #selector(openClickedLink(_:)), text: link)
        menu.items.last?.tag = 1
        item("Copy link", #selector(copyClickedLink(_:)), text: link)
        menu.addItem(.separator())
      case .file where openFileLink != nil:
        item("Open file", #selector(openClickedLink(_:)), text: link)
        menu.addItem(.separator())
      case .file: break
      }
    }
    if commandMarks, let command = engine.access({ $0.command(at: clicked) }),
      command.line == clicked / gridSize.cols + 1
    {
      item("Copy command output", #selector(copyCommandOutput(_:)), enabled: !command.output.isEmpty,
        text: command.output)
      if onAddToChat != nil {
        let context = command.output.isEmpty ? command.input : command.input + "\n" + command.output
        let end = command.line + context.split(separator: "\n", omittingEmptySubsequences: false).count - 1
        item("Send command to chat", #selector(sendCommandToChat(_:)), text: (context, command.line...end))
      }
      menu.addItem(.separator())
    }
    if onAddToChat != nil, viewport.selection != nil {
      item("Add to chat", #selector(addSelectionToChat(_:)))
      menu.addItem(.separator())
    }
    item("Copy", #selector(copy(_:)), enabled: viewport.selection != nil)
    item("Paste", #selector(paste(_:)), enabled: canWrite() && !exited)
    item("Select all", #selector(selectAll(_:)))
    menu.addItem(.separator())
    if onFind != nil { item("Find", #selector(openFind(_:))) }
    item("Clear", #selector(clearHistory(_:)), enabled: canWrite())
    if hasRecoverableInput { item("Write message", #selector(writeMessage(_:))) }
    if let places = placeItems?(), !places.isEmpty {
      menu.addItem(.separator())
      places.forEach(menu.addItem)
    }
    return menu
  }
  package func writeMessage(_ text: String, submit: Bool) {
    guard !text.isEmpty else { return }
    send(engine.access { $0.paste(text) })
    if submit { send(Data([13])) }
  }

  package func scrollToLatest() {
    viewport.offset = 0
    _ = engine.access { $0.scroll(Int(Int32.max)) }
    invalidate()
  }

  public func draggingSession(
    _ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext
  ) -> NSDragOperation { .copy }

  private func cell(at event: NSEvent) -> Int {
    let p = convert(event.locationInWindow, from: nil)
    return engine.access { screen in
      let x = min(screen.size.cols - 1, max(0, Int((p.x - commandGutterWidth) / cell.width) + viewport.panX))
      let y = min(
        screen.size.rows - 1, max(0, Int(p.y / cell.height - CGFloat(viewport.offset) / 38) + viewport.panY)
      )
      return (screen.top + y) * screen.size.cols + x
    }
  }
  private func report(_ event: NSEvent, _ action: Int32, _ button: Int32) -> Bool {
    guard !event.modifierFlags.contains(.shift), !copyMode else { return false }
    let p = convert(event.locationInWindow, from: nil)
    return engine.access { screen in
      guard ft_tracking(screen.vt) else { return false }
      var bytes = [UInt8](repeating: 0, count: 128)
      let count = ft_mouse(
        screen.vt, action, button, modifiers(event),
        Float(max(0, p.x - commandGutterWidth) / cell.width * 9) + Float(viewport.panX * 9),
        Float(p.y / cell.height * 19) + Float(viewport.panY * 19),
        Int32(screen.size.cols * 9), Int32(screen.size.rows * 19), &bytes, 128)
      if count > 0 { requests?.yield(.write(Data(bytes.prefix(count)))) }
      return true
    }
  }
  public override func mouseDown(with event: NSEvent) {
    window?.makeFirstResponder(self)
    let i = cell(at: event)
    let cols = gridSize.cols
    pressedWebLink = nil
    let link = engine.access { $0.link(i - $0.top * cols) }
    if event.clickCount == 1, event.modifierFlags.contains(.command), !event.modifierFlags.contains(.option),
      let link, ["http", "https"].contains(link.scheme?.lowercased() ?? "")
    {
      pressedWebLink = (link, event.locationInWindow, event.modifierFlags.contains(.shift))
    } else if event.modifierFlags.contains(.command) {
      if let openFileLink {
        let candidates = engine.access { $0.fileLinkCandidates(at: i) }
        if !candidates.isEmpty { openFileLink(candidates); return }
      }
    }
    let block = event.modifierFlags.contains(.option)
    if !block && pressedWebLink == nil && report(event, 0, 1) { return }
    anchor = i
    if event.clickCount == 1 && !block && viewport.contains(i, width: 1, cols: cols) {
      draggingText = event.locationInWindow
      return
    }
    viewport.selection = nil
    viewport.block = block
    if event.clickCount >= 2 {
      let start = i - i % cols
      if event.clickCount >= 3 {
        viewport.selection = start...(start + cols - 1)
      } else {
        viewport.selection = engine.access { screen in
          screen.update()
          let y = i / cols - screen.top
          guard screen.cells.indices.contains(y) else { return nil }
          let row = screen.cells[y]
          var left = i % cols
          var right = left
          while left > 0 && row[left - 1].text != " " { left -= 1 }
          while right + 1 < row.count && row[right + 1].text != " " { right += 1 }
          return (start + left)...(start + right)
        }
      }
    }
    invalidate()
  }
  public override func mouseDragged(with event: NSEvent) {
    if let web = pressedWebLink, hypot(web.point.x - event.locationInWindow.x, web.point.y - event.locationInWindow.y) >= 3 {
      pressedWebLink = nil
    }
    guard let anchor else {
      _ = report(event, 2, 1)
      return
    }
    if let start = draggingText, let text = accessibilitySelectedText() {
      guard hypot(start.x - event.locationInWindow.x, start.y - event.locationInWindow.y) >= 3
      else { return }
      draggingText = nil
      let item = NSDraggingItem(pasteboardWriter: text as NSString)
      let label = NSAttributedString(
        string: String(text.prefix(40)),
        attributes: [.font: NSFont.monospacedSystemFont(ofSize: 14, weight: .regular)])
      let image = NSImage(size: label.size(), flipped: false) { _ in
        label.draw(at: .zero)
        return true
      }
      item.setDraggingFrame(
        NSRect(origin: convert(start, from: nil), size: image.size), contents: image)
      beginDraggingSession(with: [item], event: event, source: self)
      self.anchor = nil
      return
    }
    let p = convert(event.locationInWindow, from: nil)
    if p.y < 0 || p.y > bounds.height {
      _ = engine.access { $0.scroll(p.y < 0 ? -1 : 1) }
    }
    let i = cell(at: event)
    viewport.selection = min(i, anchor)...max(i, anchor)
    invalidate()
  }
  public override func mouseUp(with event: NSEvent) {
    let web = pressedWebLink
    pressedWebLink = nil
    if let web, hypot(web.point.x - event.locationInWindow.x, web.point.y - event.locationInWindow.y) < 3 {
      anchor = nil
      if draggingText != nil {
        draggingText = nil
        clearSelection()
      }
      if let onWebLink { onWebLink(web.url, web.external) }
      else if let onLink { onLink(web.url) }
      else { NSWorkspace.shared.open(web.url) }
      return
    }
    if draggingText != nil {
      draggingText = nil
      viewport.selection = nil
      invalidate()
    }
    if anchor == nil { _ = report(event, 1, 1) }
    anchor = nil
  }
  public override func mouseMoved(with event: NSEvent) {
    _ = report(event, 2, 0)
    hoverLink(at: event.locationInWindow, command: event.modifierFlags.contains(.command))
  }
  public override func mouseExited(with event: NSEvent) { linkHover.clear() }

  /// A web link shows itself under the pointer. A file name does so with Command, because most words with a dot are none.
  func hoverLink(at point: NSPoint, command: Bool) {
    let place = convert(point, from: nil)
    guard bounds.contains(place), !copyMode else { linkHover.clear(); return }
    let shift = CGFloat(viewport.offset) / 38 * cell.height
    let column = Int(((place.x - commandGutterWidth) / cell.width).rounded(.down)) + viewport.panX
    let row = Int(((place.y - shift) / cell.height).rounded(.down)) + viewport.panY
    var link = engine.access { $0.screenLink(row: row, column: column) }
    if case .file = link?.target, !command || openFileLink == nil { link = nil }
    linkHover.show(link, in: self, cell: cell, origin: CGPoint(
      x: commandGutterWidth - CGFloat(viewport.panX) * cell.width, y: shift - CGFloat(viewport.panY) * cell.height))
  }

  @objc private func openClickedLink(_ sender: NSMenuItem) {
    guard let link = sender.representedObject as? ScreenLink else { return }
    switch link.target {
    case .web(let url):
      if let onWebLink { onWebLink(url, sender.tag == 1) }
      else if let onLink { onLink(url) }
      else { NSWorkspace.shared.open(url) }
    case .file(let paths): openFileLink?(paths)
    }
  }

  @objc private func copyClickedLink(_ sender: NSMenuItem) {
    guard let link = sender.representedObject as? ScreenLink else { return }
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(link.target.words, forType: .string)
  }

  @objc private func openFind(_ sender: Any?) { onFind?() }
  public override func rightMouseDown(with event: NSEvent) {
    if !report(event, 0, 2), let menu = menu(for: event) {
      NSMenu.popUpContextMenu(menu, with: event, for: self)
    }
  }
  public override func rightMouseDragged(with event: NSEvent) { _ = report(event, 2, 2) }
  public override func rightMouseUp(with event: NSEvent) { _ = report(event, 1, 2) }
  public override func otherMouseDown(with event: NSEvent) { _ = report(event, 0, 3) }
  public override func otherMouseDragged(with event: NSEvent) { _ = report(event, 2, 3) }
  public override func otherMouseUp(with event: NSEvent) { _ = report(event, 1, 3) }
  public override func scrollWheel(with event: NSEvent) {
    let dy = event.scrollingDeltaY
    let grid = gridSize
    if event.scrollingDeltaX != 0 && grid.cols > terminalSize.cols {
      manualPan = true
      viewport.panX = max(
        0,
        min(
          grid.cols - terminalSize.cols,
          viewport.panX - Int(event.scrollingDeltaX.rounded(.awayFromZero))))
      invalidate()
    }
    guard dy != 0 else { return }
    if grid.rows > terminalSize.rows {
      let next = max(
        0, min(grid.rows - terminalSize.rows, viewport.panY - Int(dy.rounded(.awayFromZero))))
      if next != viewport.panY {
        manualPan = true
        viewport.panY = next
        invalidate()
        return
      }
    }
    if report(event, 0, dy > 0 ? 4 : 5) { return }
    if event.hasPreciseScrollingDeltas { scrollPixels(Float(dy) * 2) } else { scrollSmoothly(by: Float(dy) * 38) }
  }

  func scrollPixels(_ amount: Float) {
    var pixels = viewport.offset + amount
    let steps = Int(floor(pixels / 38))
    let (old, now) = engine.access { ($0.scroll(0), $0.scroll(-steps)) }
    pixels -= Float(steps * 38)
    if now.offset == 0 && amount > 0
      || now.offset + now.len >= now.total && steps < 0 && old.offset + old.len >= old.total
    {
      pixels = 0
    }
    guard old.offset != now.offset || pixels != viewport.offset else { return }
    viewport.offset = pixels
    invalidate()
  }
}
