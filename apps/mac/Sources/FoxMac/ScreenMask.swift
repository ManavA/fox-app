import AppKit

/// Covers detected private details while text is drawn. The text itself, what is copied and what is sent stay as they are.
@MainActor enum ScreenMask {
  static var on = false {
    didSet {
      guard on != oldValue else { return }
      for window in NSApp?.windows ?? [] { window.contentView.map(redraw) }
    }
  }
  static let ink = NSColor(rgb: 0x808080)

  private nonisolated static let sensitive = try! NSRegularExpression(pattern: [
    #"[\w.+%-]{1,64}@[\w.-]+\.[a-z]{2,}"#,
    #"\b(?:\d{1,3}\.){3}\d{1,3}\b"#,
    #"(?:[\da-f]{0,4}:){3,7}[\da-f]{0,4}|[\da-f]{0,4}::[\da-f]{1,4}\b"#,
    #"\b(?:sk[-_]|gh[pousr]_|github_pat_|glpat-|xox[baprs]-|AIza|AKIA|npm_|hf_)[\w-]{8,}"#,
    #"\b(?:bearer\s+|[\w-]{0,64}(?:api[_-]?key|token|password|secret)\b["']?\s*[:=]\s*["']?)[\w.+/%=~-]{6,}"#,
    #"(?:US\$|[$€£])\s?\d[\d,.\u00a0\u202f]*|\b\d[\d,.\u00a0\u202f]{0,32}\s?(?:US\$|\$US\b|[$€£]|USD\b)"#,
  ].joined(separator: "|"), options: .caseInsensitive)

  nonisolated static func ranges(in text: String, _ part: NSRange? = nil) -> [NSRange] {
    sensitive.matches(in: text, range: part ?? NSRange(location: 0, length: (text as NSString).length)).map(\.range)
  }

  private static func redraw(_ view: NSView) {
    view.needsDisplay = true
    view.subviews.forEach(redraw)
  }

  fileprivate static func cell(for field: NSTextField) -> NSCell? {
    guard on, field.currentEditor() == nil else { return nil }
    let value = field.attributedStringValue, found = ranges(in: value.string)
    guard !found.isEmpty, let cell = field.cell?.copy() as? NSTextFieldCell else { return nil }
    let covered = NSMutableAttributedString(attributedString: value)
    for range in found {
      covered.removeAttribute(.link, range: range)
      covered.removeAttribute(.underlineStyle, range: range)
      covered.addAttributes([.foregroundColor: ink, .backgroundColor: ink], range: range)
    }
    cell.attributedStringValue = covered
    return cell
  }

  fileprivate static func cover(_ view: NSTextView, in dirty: NSRect) {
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
    for range in ranges(in: text, part) {
      manager.enumerateEnclosingRects(forGlyphRange: manager.glyphRange(forCharacterRange: range, actualCharacterRange: nil),
        withinSelectedGlyphRange: NSRange(location: NSNotFound, length: 0), in: container) { rect, _ in
        rect.offsetBy(dx: origin.x, dy: origin.y).fill()
      }
    }
  }
}

@MainActor class MaskingText: NSTextView {
  override func draw(_ dirtyRect: NSRect) {
    super.draw(dirtyRect)
    ScreenMask.cover(self, in: dirtyRect)
  }
}

@MainActor class MaskingLabel: NSTextField {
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
      ScreenMask.on ? (controlView as? MaskingLabel)?.editor : super.fieldEditor(for: controlView)
    }
  }
}
