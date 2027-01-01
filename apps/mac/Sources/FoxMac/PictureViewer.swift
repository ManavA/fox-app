import AppKit
import FoxKit

/// Shows the pictures of one message large, over the window they are in.
final class PictureViewer: Surface {
  struct Picture {
    let name: String
    let data: Data
    var saveMarkup: ((Data) -> Bool)? = nil
  }

  let pictures: [Picture]
  private(set) var index: Int
  private(set) var fits = true
  let scroll = NSScrollView()
  let count: NSTextField, name: NSTextField
  let previous, next, smaller, larger, close: ActionButton
  private let bar = Surface()
  private let markupBar = Surface()
  private let markupError: NSTextField
  private let markup, draw, arrow, text, erase, color, undo, cancel, save: ActionButton
  private var canvas: PictureMarkup?
  private var restoreZoom: CGFloat = 1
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
    markup = s.button(NativeStrings.text("Markup"), "pencil.tip") {}
    draw = s.button(NativeStrings.text("Draw"), "pencil") {}
    arrow = s.button(NativeStrings.text("Arrow"), "arrow.up.right") {}
    text = s.button(NativeStrings.text("Text"), "textformat") {}
    erase = s.button(NativeStrings.text("Erase"), "eraser") {}
    color = s.button(NativeStrings.text("Stroke color"), "paintpalette") {}
    undo = s.button(NativeStrings.text("Undo"), "arrow.uturn.backward") {}
    cancel = s.button(NativeStrings.text("Cancel drawing"), "xmark") {}
    save = s.button(NativeStrings.text("Save")) {}
    markupError = s.label(NativeStrings.text("Could not save picture"), -2)
    markupError.lineBreakMode = .byTruncatingTail
    markupError.isHidden = true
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
    subviews = [scroll, bar, markupBar]
    bar.subviews = [name, count, previous, next, smaller, larger, markup, close]
    markupBar.subviews = [draw, arrow, text, erase, color, undo, cancel, save, markupError]
    markupBar.isHidden = true
    for control in [previous, next, smaller, larger, markup, close, draw, arrow, text, erase, color, undo, cancel, save] {
      control.setInteraction(hover: s.hover, pressed: s.pressed)
      control.setChromeFocus(s.accent)
    }
    previous.run = { [weak self] in self?.step(-1) }
    next.run = { [weak self] in self?.step(1) }
    smaller.run = { [weak self] in self?.zoom(by: 1 / 1.5) }
    larger.run = { [weak self] in self?.zoom(by: 1.5) }
    close.run = { [weak self] in self?.dismiss() }
    markup.run = { [weak self] in self?.beginMarkup() }
    draw.run = { [weak self] in self?.selectMarkup(.draw) }
    arrow.run = { [weak self] in self?.selectMarkup(.arrow) }
    text.run = { [weak self] in self?.selectMarkup(.text) }
    erase.run = { [weak self] in self?.selectMarkup(.erase) }
    color.run = { [weak self] in self?.chooseMarkupColor() }
    undo.run = { [weak self] in self?.canvas?.undo() }
    cancel.run = { [weak self] in self?.endMarkup() }
    save.run = { [weak self] in self?.saveMarkup() }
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
    let viewer = PictureViewer(buttons.map {
      .init(name: $0.pictureName, data: $0.data ?? Data(), saveMarkup: $0.saveMarkup)
    }, at: index, style: style)
    viewer.opener = window.firstResponder
    viewer.frame = room.bounds
    viewer.autoresizingMask = [.width, .height]
    room.addSubview(viewer)
    window.makeFirstResponder(viewer)
    return viewer
  }

  func dismiss() {
    if canvas != nil { endMarkup(); return }
    let window = window, opener = opener
    removeFromSuperview()
    window?.makeFirstResponder((opener as? NSView)?.window === window ? opener : nil)
  }

  func step(_ by: Int) {
    guard canvas == nil, pictures.indices.contains(index + by) else { return }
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
    let source = CGImageSourceCreateWithData(shown.data as CFData, nil)
    markup.isHidden = shown.saveMarkup == nil || source.map(CGImageSourceGetCount) != 1
    picture.image = nil
    if let source,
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

  private func beginMarkup() {
    guard let image = picture.image, canvas == nil, !markup.isHidden else { return }
    let view = PictureMarkup(image, source: pictures[index].data)
    view.changed = { [weak self] in self?.refreshMarkupButtons() }
    canvas = view
    restoreZoom = scroll.magnification
    scroll.documentView = view
    scroll.magnification = restoreZoom
    markupBar.isHidden = false
    bar.isHidden = true
    selectMarkup(.draw)
    needsLayout = true
  }

  private func selectMarkup(_ tool: PictureMarkup.Tool) {
    guard let canvas else { return }
    canvas.finishText()
    canvas.tool = tool
    for (choice, button) in [(PictureMarkup.Tool.draw, draw), (.arrow, arrow), (.text, text), (.erase, erase)] {
      let selected = tool == choice
      button.paint(selected ? style.raised : .clear, style.corner(7))
      button.setAccessibilitySelected(selected)
    }
    refreshMarkupButtons()
  }

  private func refreshMarkupButtons() {
    undo.isEnabled = canvas?.canUndo == true
    save.isEnabled = canvas?.isEdited == true || canvas?.isEnteringText == true
  }

  private func chooseMarkupColor() {
    let menu = NSMenu()
    for (name, ink) in [("Red", NSColor.systemRed), ("Blue", .systemBlue), ("Green", .systemGreen),
      ("Yellow", .systemYellow), ("White", .white), ("Black", .black)] {
      menu.chatAction(name) { [weak self] in
        guard let self else { return }
        canvas?.color = ink
        color.contentTintColor = ink
        if canvas?.tool == .erase { selectMarkup(.draw) }
      }
    }
    menu.popUp(positioning: nil, at: .zero, in: color)
  }

  private func endMarkup() {
    canvas = nil
    markupError.isHidden = true
    scroll.documentView = picture
    scroll.magnification = restoreZoom
    markupBar.isHidden = true
    bar.isHidden = false
    window?.makeFirstResponder(self)
    needsLayout = true
  }

  private func saveMarkup() {
    guard let canvas else { return }
    canvas.finishText()
    guard canvas.isEdited else { refreshMarkupButtons(); return }
    guard let data = canvas.png(), pictures[index].saveMarkup?(data) == true else {
      markupError.isHidden = false
      needsLayout = true
      NSAccessibility.post(element: self, notification: .announcementRequested, userInfo: [
        .announcement: markupError.stringValue, .priority: NSAccessibilityPriorityLevel.medium.rawValue])
      return
    }
    endMarkup()
    dismiss()
  }

  override var acceptsFirstResponder: Bool { true }
  override func mouseDown(with event: NSEvent) {}
  override func magnify(with event: NSEvent) { zoom(by: 1 + event.magnification) }
  override func cancelOperation(_ sender: Any?) { dismiss() }
  override func keyDown(with event: NSEvent) {
    if canvas != nil && event.charactersIgnoringModifiers == "z" && event.modifierFlags.contains(.command) {
      canvas?.undo()
      return
    }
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
    let pictureTop = top + (markupError.isHidden ? 0 : 22)
    put(markupBar, 0, 0, bounds.width, pictureTop)
    markupBar.put(markupError, 12, top - 4, max(0, bounds.width - 24), 20)
    var toolX: CGFloat = 12
    for button in [draw, arrow, text, erase, color, undo] {
      markupBar.put(button, toolX, 10, 28, 28)
      toolX += 31
    }
    markupBar.put(cancel, bounds.width - 99, 10, 28, 28)
    markupBar.put(save, bounds.width - 68, 10, 58, 28)
    put(scroll, 0, pictureTop, bounds.width, max(0, bounds.height - pictureTop))
    var x = bounds.width - 40
    for control in [close, markup, larger, smaller, next, previous] where !control.isHidden {
      bar.put(control, x, 10, 28, 28)
      x -= 32
    }
    let counted = count.isHidden ? 0 : ceil(count.fittingSize.width)
    if counted > 0 { bar.put(count, x + 24 - counted, 15, counted, 18) }
    bar.put(name, left, 15, max(0, x + 12 - counted - left), 18)
    let imageFrame = (canvas ?? picture).frame
    if fits, imageFrame.width > 0 {
      let room = NSSize(width: max(1, scroll.bounds.width - 32), height: max(1, scroll.bounds.height - 32))
      scroll.magnification = min(1, room.width / imageFrame.width, room.height / imageFrame.height)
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
