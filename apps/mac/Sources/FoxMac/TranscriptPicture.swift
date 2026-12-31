import AppKit
import FoxKit

@MainActor final class TranscriptPictures {
  private var sizes = [String: NSSize]()
  private let files = NSCache<NSString, NSData>()

  init() { files.totalCostLimit = 64 * 1024 * 1024 }

  func data(_ id: String) -> Data? { files.object(forKey: id as NSString) as Data? }

  func store(_ data: Data, for id: String) -> Bool {
    files.setObject(data as NSData, forKey: id as NSString, cost: data.count)
    let known = sizes[id]
    sizes[id] = Self.measure(data)
    return known != sizes[id]
  }

  func frame(_ id: String, maximum: CGFloat) -> NSSize {
    let source = sizes[id] ?? NSSize(width: 240, height: 150)
    let scale = min(1, maximum / source.width, Measures.pictureWidth / source.width,
      Measures.pictureHeight / source.height)
    return NSSize(width: max(24, floor(source.width * scale)), height: max(24, floor(source.height * scale)))
  }

  private static func measure(_ data: Data) -> NSSize? {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
      let values = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
      let width = values[kCGImagePropertyPixelWidth] as? CGFloat,
      let height = values[kCGImagePropertyPixelHeight] as? CGFloat, width > 0, height > 0
    else { return nil }
    let turned = (values[kCGImagePropertyOrientation] as? Int ?? 1) > 4
    return turned ? NSSize(width: height, height: width) : NSSize(width: width, height: height)
  }
}

final class PictureTile: Surface {
  let preview: PreviewButton
  let download: ActionButton
  private let strip = Surface()
  private let name: NSTextField
  private let open: ActionButton

  init(_ title: String, style s: Style, save: @escaping (Data) -> Void) {
    preview = PreviewButton(title, style: s)
    name = s.label(title, -3, s.text)
    name.lineBreakMode = .byTruncatingMiddle
    download = s.button("Download " + title, "arrow.down.to.line") {}
    open = s.button("Open " + title, "arrow.up.left.and.arrow.down.right") {}
    super.init(frame: .zero)
    paint(s.panel, s.corner(Measures.controlRadius))
    layer?.masksToBounds = true
    preview.setAccessibilityLabel("Preview " + title)
    preview.imagePosition = .imageOnly
    preview.imageScaling = .scaleProportionallyUpOrDown
    open.run = { [weak self] in self?.preview.preview() }
    download.run = { [weak self] in
      if let data = self?.preview.data { save(data) }
    }
    strip.paint(s.panel.withAlphaComponent(0.94))
    strip.subviews = [name, open, download]
    strip.alphaValue = 0
    subviews = [preview, strip]
    for control in [open, download] {
      control.isEnabled = false
      control.setInteraction(hover: s.hover, pressed: s.pressed)
      control.responderChanged = { [weak self] focused in self?.reveal(focused) }
    }
    preview.menu = pictureMenu()
    menu = preview.menu
  }

  required init?(coder: NSCoder) { fatalError() }

  func show(_ data: Data) {
    let label = preview.accessibilityLabel()
    preview.show(data)
    preview.setAccessibilityLabel(label)
    preview.imageScaling = .scaleProportionallyUpOrDown
    open.isEnabled = true
    download.isEnabled = true
  }

  func reveal(_ visible: Bool) { strip.alphaValue = visible ? 1 : 0 }

  private func pictureMenu() -> NSMenu {
    let menu = NSMenu()
    menu.chatAction("Open picture") { [weak self] in self?.open.invoke() }
    menu.chatAction("Save picture…") { [weak self] in self?.download.invoke() }
    return menu
  }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    trackingAreas.filter { $0.owner === self }.forEach(removeTrackingArea)
    addTrackingArea(NSTrackingArea(
      rect: .zero, options: [.activeInKeyWindow, .inVisibleRect, .mouseEnteredAndExited], owner: self))
  }
  override func mouseEntered(with event: NSEvent) { reveal(true) }
  override func mouseExited(with event: NSEvent) { reveal(false) }

  override func layout() {
    super.layout()
    let height: CGFloat = 28
    put(preview, 0, 0, bounds.width, bounds.height)
    put(strip, 0, bounds.height - height, bounds.width, height)
    strip.put(name, 8, 6, bounds.width - 72, 16)
    strip.put(open, bounds.width - 56, 2, 24, 24)
    strip.put(download, bounds.width - 30, 2, 24, 24)
  }
}
