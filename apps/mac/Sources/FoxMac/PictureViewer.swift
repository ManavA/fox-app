import AppKit
import FoxKit

/// Shows the pictures of one message large, over the window they are in.
final class PictureViewer: Surface {
  struct Picture { let name: String; let data: Data }

  let pictures: [Picture]
  private(set) var index: Int
  private(set) var fits = true
  let scroll = NSScrollView()
  let count: NSTextField, name: NSTextField
  let previous, next, smaller, larger, close: ActionButton
  private let bar = Surface()
  private final class NamedPicture: NSImageView {
    override func accessibilityLabel() -> String? {
      super.accessibilityLabel().map { ScreenMask.plain($0) }
    }
  }

  private let picture = NamedPicture()
  private let style: Style
  private weak var opener: NSResponder?

  init(_ pictures: [Picture], at index: Int, style s: Style) {
    self.pictures = pictures
    self.index = index
    style = s
    name = s.label("", -2)
    count = s.label("", -2, s.muted)
    previous = s.button(NativeStrings.text("Previous picture"), "chevron.left") {}
    next = s.button(NativeStrings.text("Next picture"), "chevron.right") {}
    smaller = s.button(NativeStrings.text("Zoom out"), "minus.magnifyingglass") {}
    larger = s.button(NativeStrings.text("Zoom in"), "plus.magnifyingglass") {}
    close = s.button(NativeStrings.text("Close"), "xmark") {}
    super.init(frame: .zero)
    paint(s.canvas)
    scroll.contentView = MiddleClip()
    scroll.drawsBackground = false
    scroll.contentView.drawsBackground = false
    scroll.hasVerticalScroller = true
    scroll.hasHorizontalScroller = true
    scroll.autohidesScrollers = true
    scroll.allowsMagnification = true
    scroll.minMagnification = 0.05
    scroll.maxMagnification = 8
    picture.imageScaling = .scaleAxesIndependently
    scroll.documentView = picture
    name.lineBreakMode = .byTruncatingMiddle
    subviews = [scroll, bar]
    bar.subviews = [name, count, previous, next, smaller, larger, close]
    for control in [previous, next, smaller, larger, close] {
      control.setInteraction(hover: s.hover, pressed: s.pressed)
      control.setChromeFocus(s.accent)
    }
    previous.run = { [weak self] in self?.step(-1) }
    next.run = { [weak self] in self?.step(1) }
    smaller.run = { [weak self] in self?.zoom(by: 1 / 1.5) }
    larger.run = { [weak self] in self?.zoom(by: 1.5) }
    close.run = { [weak self] in self?.dismiss() }
    setAccessibilityRole(.group)
    setAccessibilityLabel(NativeStrings.text("Picture"))
    setAccessibilityModal(true)
    showPicture()
  }
  required init?(coder: NSCoder) { fatalError() }

  static func shown(in window: NSWindow?) -> PictureViewer? {
    window?.contentView?.subviews.lazy.compactMap { $0 as? PictureViewer }.first
  }

  @discardableResult static func open(_ button: PreviewButton, style: Style) -> PictureViewer? {
    guard let window = button.window, let room = window.contentView, shown(in: window) == nil else { return nil }
    let buttons = button.neighbours
    guard let index = buttons.firstIndex(of: button) else { return nil }
    let viewer = PictureViewer(buttons.map { .init(name: $0.pictureName, data: $0.data ?? Data()) }, at: index, style: style)
    viewer.opener = window.firstResponder
    viewer.frame = room.bounds
    viewer.autoresizingMask = [.width, .height]
    room.addSubview(viewer)
    window.makeFirstResponder(viewer)
    return viewer
  }

  func dismiss() {
    let window = window, opener = opener
    removeFromSuperview()
    window?.makeFirstResponder((opener as? NSView)?.window === window ? opener : nil)
  }

  func step(_ by: Int) {
    guard pictures.indices.contains(index + by) else { return }
    index += by
    fits = true
    showPicture()
    needsLayout = true
    NSAccessibility.post(element: self, notification: .announcementRequested, userInfo: [
      .announcement: [ScreenMask.plain(name.stringValue), count.stringValue].joined(separator: ", "),
      .priority: NSAccessibilityPriorityLevel.medium.rawValue])
  }

  func zoom(by factor: CGFloat) {
    fits = false
    let middle = NSPoint(x: scroll.contentView.bounds.midX, y: scroll.contentView.bounds.midY)
    scroll.setMagnification(min(scroll.maxMagnification, max(scroll.minMagnification, scroll.magnification * factor)), centeredAt: middle)
  }

  func fit() { fits = true; needsLayout = true }

  private func showPicture() {
    let shown = pictures[index]
    if let source = CGImageSourceCreateWithData(shown.data as CFData, nil),
      let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
        kCGImageSourceThumbnailMaxPixelSize: 6000, kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true] as CFDictionary)
    {
      picture.image = NSImage(cgImage: image, size: NSSize(width: image.width, height: image.height))
      scroll.magnification = 1
      picture.frame = NSRect(x: 0, y: 0, width: image.width, height: image.height)
    }
    picture.setAccessibilityLabel(shown.name)
    name.stringValue = shown.name
    count.stringValue = said("%1$@ of %2$@", String(index + 1), String(pictures.count))
    for view in [count, previous, next] as [NSView] { view.isHidden = pictures.count < 2 }
    previous.isEnabled = index > 0
    next.isEnabled = index + 1 < pictures.count
  }

  override var acceptsFirstResponder: Bool { true }
  override func mouseDown(with event: NSEvent) {}
  override func magnify(with event: NSEvent) { zoom(by: 1 + event.magnification) }
  override func cancelOperation(_ sender: Any?) { dismiss() }
  override func keyDown(with event: NSEvent) {
    switch (event.keyCode, event.charactersIgnoringModifiers) {
    case (53, _): dismiss()
    case (123, _): step(-1)
    case (124, _): step(1)
    case (_, "+"), (_, "="): zoom(by: 1.5)
    case (_, "-"): zoom(by: 1 / 1.5)
    case (_, "0"): fit()
    default: super.keyDown(with: event)
    }
  }

  override func layout() {
    super.layout()
    let top: CGFloat = 48, left: CGFloat = 88
    put(bar, 0, 0, bounds.width, top)
    put(scroll, 0, top, bounds.width, bounds.height - top)
    var x = bounds.width - 40
    for control in [close, larger, smaller, next, previous] where !control.isHidden {
      bar.put(control, x, 10, 28, 28)
      x -= 32
    }
    let counted = count.isHidden ? 0 : ceil(count.fittingSize.width)
    if counted > 0 { bar.put(count, x + 24 - counted, 15, counted, 18) }
    bar.put(name, left, 15, max(0, x + 12 - counted - left), 18)
    if fits, picture.frame.width > 0 {
      let room = NSSize(width: max(1, scroll.bounds.width - 32), height: max(1, scroll.bounds.height - 32))
      scroll.magnification = min(1, room.width / picture.frame.width, room.height / picture.frame.height)
    }
  }
}

/// Keeps a picture that is smaller than the room in its middle.
private final class MiddleClip: NSClipView {
  override func constrainBoundsRect(_ proposed: NSRect) -> NSRect {
    var rect = super.constrainBoundsRect(proposed)
    guard let size = documentView?.frame.size else { return rect }
    if rect.width > size.width { rect.origin.x = (size.width - rect.width) / 2 }
    if rect.height > size.height { rect.origin.y = (size.height - rect.height) / 2 }
    return rect
  }
}

extension PreviewButton {
  var isPicture: Bool { data.map { CGImageSourceCreateWithData($0 as CFData, nil).map(CGImageSourceGetCount) ?? 0 > 0 } ?? false }

  /// The loaded pictures of the same message, or of the files that wait to be sent.
  var neighbours: [PreviewButton] {
    var scope: NSView = self
    while let parent = scope.superview, !(scope is MessageRow) {
      if parent is NSClipView { break }
      scope = parent
    }
    func pictures(_ view: NSView) -> [PreviewButton] {
      if let button = view as? PreviewButton { return button.isPicture ? [button] : [] }
      return view.subviews.flatMap(pictures)
    }
    return pictures(scope)
  }
}
