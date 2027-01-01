import AppKit

final class PictureMarkup: NSView {
  enum Tool { case draw, arrow, text, erase }

  private struct Mark {
    let tool: Tool
    var points: [NSPoint]
    let color: NSColor
    var text = ""

    var lines: [[NSPoint]] {
      guard let first = points.first, let last = points.last else { return [] }
      if tool == .arrow {
        let angle = atan2(last.y - first.y, last.x - first.x)
        return [[first, last]] + [-CGFloat.pi / 6, .pi / 6].map { offset in
          [last, NSPoint(x: last.x - 17 * cos(angle + offset), y: last.y - 17 * sin(angle + offset))]
        }
      }
      return [points.count == 1 ? [first, NSPoint(x: first.x + 0.1, y: first.y)] : points]
    }

    var path: NSBezierPath {
      let path = NSBezierPath()
      for line in lines {
        guard let first = line.first else { continue }
        path.move(to: first)
        for point in line.dropFirst() { path.line(to: point) }
      }
      return path
    }

    var textStyle: [NSAttributedString.Key: Any] {
      [.font: NSFont.systemFont(ofSize: 20, weight: .semibold), .foregroundColor: color,
        .strokeWidth: -2, .strokeColor: NSColor.black.withAlphaComponent(0.55)]
    }

    func draw() {
      color.setStroke()
      if tool == .text, let point = points.first {
        (text as NSString).draw(at: point, withAttributes: textStyle)
      } else {
        let path = path
        path.lineCapStyle = .round
        path.lineJoinStyle = .round
        path.lineWidth = 4
        path.stroke()
      }
    }

    func touches(_ point: NSPoint) -> Bool {
      let tolerance: CGFloat = 12
      if tool == .text, let origin = points.first {
        let area = NSRect(origin: origin, size: (text as NSString).size(withAttributes: textStyle))
        return area.insetBy(dx: -tolerance, dy: -tolerance).contains(point)
      }
      return lines.contains { line in
        zip(line, line.dropFirst()).contains { start, end in
          let dx = end.x - start.x, dy = end.y - start.y
          let lengthSquared = dx * dx + dy * dy
          let projection = lengthSquared == 0 ? 0
            : min(1, max(0, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared))
          return hypot(point.x - (start.x + projection * dx), point.y - (start.y + projection * dy)) <= tolerance
        }
      }
    }
  }

  private let image: NSImage
  private let source: Data
  private var marks = [Mark]()
  private var states = [[Mark]]()
  private var drawing: Mark?
  private var textField: NSTextField?
  private var textOrigin: NSPoint?
  var tool = Tool.draw
  var color = NSColor.systemRed
  var changed: (() -> Void)?
  var isEnteringText: Bool { textField != nil }
  var canUndo: Bool { !states.isEmpty }
  var isEdited: Bool { !marks.isEmpty }

  init(_ image: NSImage, source: Data) {
    self.image = image
    self.source = source
    super.init(frame: NSRect(origin: .zero, size: image.size))
    setAccessibilityRole(.image)
    setAccessibilityLabel(NativeStrings.text("Picture"))
  }

  required init?(coder: NSCoder) { fatalError() }

  override func draw(_ dirtyRect: NSRect) {
    image.draw(in: bounds)
    marks.forEach { $0.draw() }
    drawing?.draw()
  }

  func undo() {
    guard let previous = states.popLast() else { return }
    drawing = nil
    marks = previous
    update()
  }

  private func update() {
    needsDisplay = true
    changed?()
  }

  private func point(_ event: NSEvent) -> NSPoint { convert(event.locationInWindow, from: nil) }

  override func mouseDown(with event: NSEvent) {
    finishText()
    let point = point(event)
    switch tool {
    case .draw, .arrow:
      drawing = Mark(tool: tool, points: [point], color: color)
    case .text:
      let field = LiteralTextField(frame: NSRect(x: point.x, y: point.y, width: max(40, min(180, bounds.maxX - point.x)), height: 24))
      field.target = self
      field.action = #selector(finishText)
      field.setAccessibilityLabel(NativeStrings.text("Text"))
      addSubview(field)
      textField = field
      textOrigin = point
      window?.makeFirstResponder(field)
      changed?()
    case .erase:
      if let index = marks.lastIndex(where: { $0.touches(point) }) {
        states.append(marks)
        marks.remove(at: index)
        update()
      }
    }
  }

  override func mouseDragged(with event: NSEvent) {
    guard var mark = drawing else { return }
    if mark.tool == .arrow, let start = mark.points.first { mark.points = [start, point(event)] }
    else { mark.points.append(point(event)) }
    drawing = mark
    needsDisplay = true
  }

  override func mouseUp(with event: NSEvent) {
    guard let drawing else { return }
    states.append(marks)
    marks.append(drawing)
    self.drawing = nil
    update()
  }

  @objc func finishText() {
    guard let field = textField, let origin = textOrigin else { return }
    let text = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    field.removeFromSuperview()
    textField = nil
    textOrigin = nil
    if !text.isEmpty {
      states.append(marks)
      marks.append(Mark(tool: .text, points: [origin], color: color, text: text))
      update()
    }
  }

  private func originalImage() -> NSImage? {
    guard let input = CGImageSourceCreateWithData(source as CFData, nil),
      let properties = CGImageSourceCopyPropertiesAtIndex(input, 0, nil) as? [CFString: Any],
      let width = properties[kCGImagePropertyPixelWidth] as? Int,
      let height = properties[kCGImagePropertyPixelHeight] as? Int,
      width > 0, height > 0, width <= 36_000_000 / height,
      let original = CGImageSourceCreateThumbnailAtIndex(input, 0, [
        kCGImageSourceThumbnailMaxPixelSize: max(width, height), kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
      ] as CFDictionary) else { return nil }
    return NSImage(cgImage: original, size: NSSize(width: original.width, height: original.height))
  }

  func png() -> Data? {
    finishText()
    guard isEdited, bounds.width > 0, bounds.height > 0, let output = originalImage() else { return nil }
    guard let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(output.size.width), pixelsHigh: Int(output.size.height),
        bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
        colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0),
      let context = NSGraphicsContext(bitmapImageRep: bitmap) else { return nil }
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = context
    output.draw(in: NSRect(origin: .zero, size: output.size), from: .zero, operation: .copy, fraction: 1)
    context.cgContext.scaleBy(x: output.size.width / bounds.width, y: output.size.height / bounds.height)
    marks.forEach { $0.draw() }
    NSGraphicsContext.restoreGraphicsState()
    return bitmap.representation(using: .png, properties: [:])
  }
}
