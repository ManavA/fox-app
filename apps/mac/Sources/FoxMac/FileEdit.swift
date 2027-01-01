import AppKit
import FoxKit

/// The text of one open file. It saves a second after the last key and stays in memory until it is on disk.
@MainActor final class FileEdit {
  enum State: Equatable { case saved, waiting, saving, conflict(gone: Bool), failed(String) }
  private static var unsaved = [String: FileEdit]()

  let path, chat: String
  private let writer: any ProjectFileWriter
  private let returns: Bool
  private(set) var base: String
  private(set) var text: String
  private(set) var state = State.saved {
    didSet {
      if state == .saved { Self.unsaved[key] = nil } else { Self.unsaved[key] = self }
      if state != oldValue { changed?() }
    }
  }
  private(set) var work: Task<Void, Never>?
  private var timer: Task<Void, Never>?
  private var theirs: String?
  private var again = false
  var delay = Duration.seconds(1)
  var changed: (() -> Void)?

  init(_ path: String, chat: String, text: String, writer: any ProjectFileWriter) {
    self.path = path
    self.chat = chat
    self.writer = writer
    base = text
    returns = text.contains("\r\n") && !text.replacingOccurrences(of: "\r\n", with: "").contains("\n")
    self.text = returns ? text.replacingOccurrences(of: "\r\n", with: "\n") : text
  }

  private var key: String { Self.key(path, chat) }
  private static func key(_ path: String, _ chat: String) -> String { chat + "\n" + path }
  static func pending(_ path: String, chat: String) -> FileEdit? { unsaved[key(path, chat)] }
  static var pending: [FileEdit] { unsaved.values.sorted { $0.path < $1.path } }

  /// Writes typed text before the program ends. Text that cannot be written is lost only when the person says so.
  static func quit(_ sender: NSApplication, _ style: Style, stayed: @escaping @MainActor () -> Void = {},
    _ go: @escaping @MainActor () -> NSApplication.TerminateReply) -> NSApplication.TerminateReply
  {
    guard !pending.isEmpty else { return go() }
    Task {
      await saveSoon()
      if let left = pending.first {
        var leaves = false
        GeneralDialog.confirmation(style, title: NativeStrings.text("Quit without your changes?"),
          message: NativeStrings.text("Your text in %@ is not saved.").replacingOccurrences(of: "%@", with: left.path),
          action: NativeStrings.text("Quit Anyway"), destructive: true) { leaves = true }.runAlone()
        guard leaves else { stayed(); sender.reply(toApplicationShouldTerminate: false); return }
      }
      switch go() {
      case .terminateNow: sender.reply(toApplicationShouldTerminate: true)
      case .terminateCancel: sender.reply(toApplicationShouldTerminate: false)
      default: break
      }
    }
    return .terminateLater
  }

  static func saveSoon(_ patience: Duration = .seconds(3)) async {
    for edit in pending { edit.save() }
    let end = ContinuousClock.now + patience
    while pending.contains(where: { $0.work != nil }), .now < end { try? await Task.sleep(for: .milliseconds(20)) }
  }

  private var onDisk: String { returns ? text.replacingOccurrences(of: "\n", with: "\r\n") : text }

  func type(_ next: String) {
    guard next != text else { return }
    text = next
    if case .conflict = state { return }
    if work == nil { state = .waiting }
    timer?.cancel()
    timer = Task { [weak self, delay] in
      try? await Task.sleep(for: delay)
      if !Task.isCancelled { self?.save() }
    }
  }

  func save() {
    if case .conflict = state { return }
    timer?.cancel()
    guard work == nil else { again = true; return }
    guard state != .saved else { return }
    write(over: base)
  }

  func saveBeforeOpening() async throws {
    save()
    while let saving = work {
      await saving.value
      if state == .waiting { save() }
    }
    guard state == .saved else {
      throw FoxClientError.rejected(NativeStrings.format("Your text in %@ is not saved.", path))
    }
  }

  private func write(over known: String?) {
    let sending = onDisk
    guard sending != known else { state = .saved; return }
    again = false
    state = .saving
    work = Task {
      let next: State
      do {
        switch try await writer.saveFile(path, chat: chat, text: sending, over: known) {
        case .saved:
          base = sending
          next = onDisk == sending ? .saved : .waiting
        case .changedOnDisk:
          let file = try await writer.editableFile(path, chat: chat)
          theirs = file.exists && !file.truncated ? file.text : nil
          next = .conflict(gone: !file.exists)
        }
      } catch { next = .failed(error.localizedDescription) }
      work = nil
      state = next
      if again, next == .waiting { save() }
    }
  }

  func keepMine() {
    guard case .conflict = state else { return }
    write(over: theirs)
  }

  /// The text now on disk, for the editor to show. The typed text stays in its undo steps.
  func useNew() -> String? {
    guard case .conflict = state, let theirs else { return nil }
    base = theirs
    text = returns ? theirs.replacingOccurrences(of: "\r\n", with: "\n") : theirs
    state = .saved
    return text
  }

  /// Takes over what another program wrote, as long as nothing here waits to be saved.
  func refresh() async -> String? {
    guard state == .saved, let file = try? await writer.editableFile(path, chat: chat), state == .saved,
      file.exists, !file.truncated, file.text != base else { return nil }
    base = file.text
    text = returns ? file.text.replacingOccurrences(of: "\r\n", with: "\n") : file.text
    return text
  }
}

/// Source text with its line numbers drawn beside it, so the text itself stays as in the file.
final class SourceText: MaskingText {
  private var starts = [0]
  private var sourceStyle: Style?
  var diagnostics = [Int: CapturedDiagnostic.Severity]() {
    didSet { if diagnostics != oldValue { needsDisplay = true } }
  }
  private var numberStyle: [NSAttributedString.Key: Any] = [:]
  private(set) var gutter: CGFloat = 0
  var numbered = false { didSet { measure() } }
  var clicked: ((Int) -> Void)?
  var leave: (() -> Void)?
  var saveNow: (() -> Void)?
  var focused: ((Bool) -> Void)?

  func use(_ style: Style) {
    sourceStyle = style
    numberStyle = [.font: style.font(-1, mono: true), .foregroundColor: style.muted]
    insertionPointColor = style.text
    typingAttributes = [.font: style.font(-1, mono: true), .foregroundColor: style.code["foreground"] ?? style.text]
    measure()
  }

  func measure() {
    let value = string as NSString
    starts = [0]
    var place = 0
    while place < value.length {
      let end = NSMaxRange(value.lineRange(for: NSRange(location: place, length: 0)))
      guard end > place else { break }
      if end < value.length || value.character(at: end - 1) == 10 || value.character(at: end - 1) == 13 { starts.append(end) }
      place = end
    }
    let width = numbered && !numberStyle.isEmpty
      ? ceil((String(max(10, starts.count)) as NSString).size(withAttributes: numberStyle).width) + 18 : 0
    if gutter != width {
      gutter = width
      textContainerInset = NSSize(width: gutter / 2, height: 0)
      invalidateTextContainerOrigin()
    }
    needsDisplay = true
  }

  override var textContainerOrigin: NSPoint { NSPoint(x: gutter, y: super.textContainerOrigin.y) }

  func lineNumber(at offset: Int) -> Int {
    var low = 0, high = starts.count
    while high - low > 1 {
      let middle = (low + high) / 2
      if starts[middle] <= offset { low = middle } else { high = middle }
    }
    return low + 1
  }

  func show(line: Int) {
    let place = starts[min(max(1, line), starts.count) - 1]
    setSelectedRange(NSRange(location: place, length: 0))
    scrollRangeToVisible(NSRange(location: place, length: 0))
  }

  override func didChangeText() {
    measure()
    super.didChangeText()
  }

  override func drawBackground(in rect: NSRect) {
    super.drawBackground(in: rect)
    guard numbered, let layoutManager, let textContainer else { return }
    let origin = textContainerOrigin
    func draw(_ line: Int, _ y: CGFloat, _ height: CGFloat) {
      let number = NSAttributedString(string: String(line), attributes: numberStyle)
      if let sourceStyle, let diagnostic = diagnostics[line]?.symbol(sourceStyle) {
        diagnostic.draw(at: NSPoint(x: 1, y: y + origin.y + floor((height - diagnostic.size().height) / 2)))
      }
      let size = number.size()
      number.draw(at: NSPoint(x: gutter - 12 - size.width, y: y + origin.y + floor((height - size.height) / 2)))
    }
    let glyphs = layoutManager.glyphRange(forBoundingRect: rect.offsetBy(dx: -origin.x, dy: -origin.y), in: textContainer)
    layoutManager.enumerateLineFragments(forGlyphRange: glyphs) { box, _, _, range, _ in
      let place = layoutManager.characterIndexForGlyph(at: range.location)
      let line = self.lineNumber(at: place)
      if self.starts[line - 1] == place { draw(line, box.minY, box.height) }
    }
    let extra = layoutManager.extraLineFragmentRect
    if extra.height > 0, extra.offsetBy(dx: 0, dy: origin.y).intersects(NSRect(x: -9e6, y: rect.minY, width: 18e6, height: rect.height)) {
      draw(starts.count, extra.minY, extra.height)
    }
  }

  override func mouseDown(with event: NSEvent) {
    super.mouseDown(with: event)
    guard let clicked, selectedRange().length == 0 else { return }
    let place = characterIndexForInsertion(at: convert(event.locationInWindow, from: nil))
    if place < (textStorage?.length ?? 0), textStorage?.attribute(.link, at: place, effectiveRange: nil) != nil { return }
    clicked(place)
  }

  override func keyDown(with event: NSEvent) {
    if let clicked, event.keyCode == 36 { clicked(selectedRange().location) } else { super.keyDown(with: event) }
  }

  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    let keys = event.modifierFlags.intersection([.command, .shift, .option, .control])
    guard isEditable, window?.firstResponder === self, keys == .command, event.charactersIgnoringModifiers == "s",
      let saveNow else { return super.performKeyEquivalent(with: event) }
    saveNow()
    return true
  }

  override func cancelOperation(_ sender: Any?) { leave?() }

  override func becomeFirstResponder() -> Bool {
    let taken = super.becomeFirstResponder()
    if taken { focused?(true) }
    return taken
  }
  override func resignFirstResponder() -> Bool {
    let given = super.resignFirstResponder()
    if given { focused?(false) }
    return given
  }
}
