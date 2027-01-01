import AppKit

/// Covers detected private details while text is drawn. The text itself, what is copied and what is sent stay as they are.
@MainActor enum ScreenMask {
  static var on = false {
    didSet {
      _ = tips
      guard on != oldValue else { return }
      hints.allObjects.forEach { $0.coverHint() }
      for case let window as NSWindow in titles.keyEnumerator().allObjects {
        if let title = titles.object(forKey: window) { window.title = plain(title as String) }
      }
      for window in NSApp?.windows ?? [] { window.contentView.map(redraw) }
    }
  }
  static let ink = NSColor(rgb: 0x808080)

  // The web app has the same rules in broadcastRules.ts.
  private nonisolated static let octet = #"(?:25[0-5]|2[0-4]\d|1?\d?\d)"#
  /// A name such as SECRET_KEY, token or DB_PASSWORD.
  private nonisolated static let secretName =
    #"(?<![\w.-])[\w.-]{0,128}(?:(?:api|access|private|secret)[_-]?key|token|passw(?:or)?d|passphrase|secret)(?:[_-]?(?:access|key|base|value))*"#
  private nonisolated static let typeName =
    #"(?:string|str|bool|boolean|int|integer|float|double|number|char|data|any|object|null|nil|none|undefined|unknown|void|never)"#
  private nonisolated static let type = #"(?:(?:optional|option|maybe|array|list|set|promise)<|\[)*"# + typeName + #"[\]>?]*"#
  /// What may follow the name of a secret and stay readable. Everything else counts as the secret.
  private nonisolated static let onlyTypes = "(?!" + type + #"(?:\|"# + type + #")*(?![^\s,;)}]))"#

  private nonisolated static let sensitive = try! NSRegularExpression(pattern: [
    #"://[^\s/:@]{0,64}:[^\s/]{1,256}@"#,
    #"[\w.+%-]{1,64}@[\w.-]+\.[a-z]{2,}"#,
    #"(?<![\w.])(?<!\bversion )(?<!/(?=\d{1,3}\.0\.0\.0\b))(?:"# + octet + #"\.){3}"# + octet + #"(?![\w]|\.\d)"#,
    #"(?<!\w)(?:[\da-f]{2}:){5}[\da-f]{2}(?!\w)"#,
    #"(?<!\w)(?=[\da-f:]*\d)(?:(?:[\da-f]{1,4}:){7}[\da-f]{1,4}|(?=[\da-f:]*::)[\da-f]{0,4}(?::[\da-f]{0,4}){2,7})(?!\w)"#,
    #"\b(?:sk[-_]|gh[pousr]_|github_pat_|glpat-|xox[baprs]-|AIza|AKIA|npm_|hf_)[\w-]{8,}"#,
    #"\bbearer\s+(?!tokens?\b|auth)[\w.+/%=~-]{6,}"#,
    secretName + #"["']?[ \t]*(?::=|=>|[:=])[ \t]*(?:"[^"\n]+"|'[^'\n]+'|"# + onlyTypes + #"(?=[^\s"'`<>]*\w)[^\s"'`<>]+)"#,
    #"(?:US\$|[€£])\s?\d[\d,.\u00a0\u202f]*|\$\s?\d(?:[\d,.\u00a0\u202f]*\d|(?=(?:k|m|bn)\b|\s(?:million|billion|thousand|usd|per|an?)\b))"#,
    #"\b\d[\d,.\u00a0\u202f]{0,32}\s?(?:US\$|\$US\b|[€£]|\$(?![\w{(])|USD\b)"#,
  ].joined(separator: "|"), options: .caseInsensitive)

  nonisolated static func ranges(in text: String, _ part: NSRange? = nil) -> [NSRange] {
    sensitive.matches(in: text, range: part ?? NSRange(location: 0, length: (text as NSString).length)).map(\.range)
  }

  /// For text that macOS draws itself: notifications, window titles and tooltips.
  static func plain(_ text: String, entirely: Bool = false) -> String {
    guard on else { return text }
    if entirely { return text.isEmpty ? "" : "•••" }
    let plain = NSMutableString(string: text)
    for range in ranges(in: text).reversed() { plain.replaceCharacters(in: range, with: "•••") }
    return plain as String
  }

  private static let titles = NSMapTable<NSWindow, NSString>.weakToStrongObjects()

  static func title(_ title: String, in window: NSWindow) {
    titles.setObject(title as NSString, forKey: window)
    window.title = plain(title)
  }

  fileprivate static let hints = NSHashTable<NSView>.weakObjects()
  /// Tooltips are set in many places, so the setter itself follows the switch.
  private static let tips: Void = {
    guard let set = class_getInstanceMethod(NSView.self, #selector(setter: NSView.toolTip)),
      let cover = class_getInstanceMethod(NSView.self, #selector(NSView.setHint(_:))) else { return }
    method_exchangeImplementations(set, cover)
  }()

  private static func redraw(_ view: NSView) {
    view.needsDisplay = true
    view.subviews.forEach(redraw)
  }

  static func attributed(_ value: NSAttributedString, entirely: Bool = false) -> NSAttributedString? {
    guard on, value.length > 0 else { return nil }
    let found = entirely ? [NSRange(location: 0, length: value.length)] : ranges(in: value.string)
    guard !found.isEmpty else { return nil }
    let covered = NSMutableAttributedString(attributedString: value)
    for range in found {
      covered.removeAttribute(.link, range: range)
      covered.removeAttribute(.underlineStyle, range: range)
      covered.addAttributes([.foregroundColor: ink, .backgroundColor: ink], range: range)
    }
    return covered
  }

  fileprivate static func cell(for field: MaskingLabel) -> NSCell? {
    guard field.currentEditor() == nil,
      let covered = attributed(field.attributedStringValue, entirely: field.masksEntireValue),
      let cell = field.cell?.copy() as? NSTextFieldCell else { return nil }
    cell.attributedStringValue = covered
    return cell
  }

  fileprivate static func cover(_ view: MaskingText, in dirty: NSRect) {
    guard on, let manager = view.layoutManager, let container = view.textContainer else { return }
    let text = view.string, whole = text as NSString, origin = view.textContainerOrigin
    guard whole.length > 0 else { return }
    let glyphs = manager.glyphRange(forBoundingRect: dirty.offsetBy(dx: -origin.x, dy: -origin.y), in: container)
    let seen = manager.characterRange(forGlyphRange: glyphs, actualGlyphRange: nil)
    var part = whole.paragraphRange(for: seen)
    if part.length > 20_000 {
      let start = max(part.location, seen.location - 500)
      part = NSRange(location: start, length: min(NSMaxRange(part), NSMaxRange(seen) + 500) - start)
    }
    ink.setFill()
    for range in view.masksEntireValue ? [part] : ranges(in: text, part) {
      manager.enumerateEnclosingRects(forGlyphRange: manager.glyphRange(forCharacterRange: range, actualCharacterRange: nil),
        withinSelectedGlyphRange: NSRange(location: NSNotFound, length: 0), in: container) { rect, _ in
        rect.offsetBy(dx: origin.x, dy: origin.y).fill()
      }
    }
  }
}

@MainActor class MaskingText: NSTextView {
  var masksEntireValue = false

  override func draw(_ dirtyRect: NSRect) {
    super.draw(dirtyRect)
    ScreenMask.cover(self, in: dirtyRect)
  }
}

@MainActor class MaskingLabel: NSTextField {
  var masksEntireValue = false

  override class var cellClass: AnyClass? {
    get { Cell.self }
    set {}
  }

  override func draw(_ dirtyRect: NSRect) {
    if let cell = ScreenMask.cell(for: self) { cell.draw(withFrame: bounds, in: self) } else { super.draw(dirtyRect) }
  }

  /// Selected text shows in an editor above the label, so that editor covers it too.
  fileprivate lazy var editor: MaskingText = {
    let editor = MaskingText(usingTextLayoutManager: false)
    editor.isFieldEditor = true
    return editor
  }()

  private final class Cell: NSTextFieldCell {
    override func fieldEditor(for controlView: NSView) -> NSTextView? {
      guard ScreenMask.on, let label = controlView as? MaskingLabel else {
        return super.fieldEditor(for: controlView)
      }
      label.editor.masksEntireValue = label.masksEntireValue
      return label.editor
    }
  }
}

extension NSView {
  private static var hintKey: UInt8 = 0

  /// Trades places with the setter of toolTip, so here setHint is the one of AppKit.
  @objc fileprivate dynamic func setHint(_ text: String?) {
    objc_setAssociatedObject(self, &Self.hintKey, text, .OBJC_ASSOCIATION_COPY_NONATOMIC)
    if text == nil { ScreenMask.hints.remove(self) } else { ScreenMask.hints.add(self) }
    setHint(text.map { ScreenMask.plain($0, entirely: (self as? MaskingLabel)?.masksEntireValue == true) })
  }

  fileprivate func coverHint() {
    guard let text = objc_getAssociatedObject(self, &Self.hintKey) as? String else { return }
    setHint(ScreenMask.plain(text, entirely: (self as? MaskingLabel)?.masksEntireValue == true))
  }
}
