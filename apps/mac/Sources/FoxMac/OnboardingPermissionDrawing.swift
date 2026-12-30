#if !FOX_STORE
  import AppKit

  final class OnboardingPermissionDrawing: Surface {
    let style: Style
    let title: String
    let symbol: String
    let browserPrompt: Bool

    init(style: Style, title: String, symbol: String, browserPrompt: Bool) {
      self.style = style
      self.title = title
      self.symbol = symbol
      self.browserPrompt = browserPrompt
      super.init(frame: .zero)
      paint(style.panel, 12, style.line)
      setAccessibilityElement(true)
      setAccessibilityRole(.image)
      setAccessibilityLabel("System Settings permission illustration")
    }

    required init?(coder: NSCoder) { fatalError() }
    override var intrinsicContentSize: NSSize {
      NSSize(width: NSView.noIntrinsicMetric, height: 206)
    }

    override func draw(_ dirtyRect: NSRect) {
      super.draw(dirtyRect)
      func rect(_ x: CGFloat, _ y: CGFloat, _ width: CGFloat, _ height: CGFloat,
        _ color: NSColor, _ radius: CGFloat = 0) {
        color.setFill()
        NSBezierPath(roundedRect: NSRect(x: x, y: y, width: width, height: height),
          xRadius: radius, yRadius: radius).fill()
      }
      func label(_ text: String, at point: NSPoint, ink: NSColor, size: CGFloat) {
        (text as NSString).draw(at: point, withAttributes: [
          .foregroundColor: ink, .font: NSFont.systemFont(ofSize: size, weight: .medium),
        ])
      }
      for i in 0..<3 { rect(14 + CGFloat(i) * 16, 14, 10, 10, style.line, 5) }
      label(title, at: NSPoint(x: 67, y: 11), ink: style.text, size: 14)
      rect(0, 36, bounds.width, 1, style.line)
      if browserPrompt {
        let image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
        image?.draw(in: NSRect(x: bounds.midX - 17, y: 58, width: 34, height: 34),
          from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
        label("Fox", at: NSPoint(x: bounds.midX - 12, y: 105), ink: style.text, size: 15)
        rect(bounds.midX - 107, 146, 99, 30, style.raised, 8)
        rect(bounds.midX + 8, 146, 99, 30, style.accent, 8)
        label("Don’t Allow", at: .init(x: bounds.midX - 94, y: 153), ink: style.text, size: 13)
        label("Allow", at: .init(x: bounds.midX + 43, y: 153), ink: style.onAccent, size: 13)
      } else {
        rect(16, 52, bounds.width - 32, 136, style.canvas, 10)
        for row in 0..<3 {
          let y = 56 + CGFloat(row) * 43
          if row == 1 {
            rect(17, y, bounds.width - 34, 43, style.accent.withAlphaComponent(0.12))
            let image = ProviderLogo.image("fox-app", name: "Fox", ink: style.text, dark: style.dark)
            image.draw(in: NSRect(x: 29, y: y + 9, width: 23, height: 23),
              from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
            label("Fox", at: .init(x: 66, y: y + 12), ink: style.text, size: 14)
          } else {
            rect(28, y + 8, 24, 23, style.line.withAlphaComponent(0.42), 5)
            rect(65, y + 16, row == 0 ? 79 : 113, 8, style.line.withAlphaComponent(0.42), 4)
          }
          rect(bounds.width - 66, y + 11, 35, 20, row == 1 ? style.accent : style.line.withAlphaComponent(0.42), 10)
          if row == 1 { rect(bounds.width - 49, y + 13, 16, 16, style.onAccent, 8) }
        }
      }
    }
  }
#endif
