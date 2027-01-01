import AppKit

@MainActor
class SettingsWindow: NSWindow {
  static let initialSize = NSSize(width: 1080, height: 760)
  static let minimumSize = NSSize(width: 500, height: 510)

  let settings: Settings
  private var hasPresented = false
  private let savesSize: Bool
  private let shade = CALayer()
  private static let sizeKey = "nativeSettingsWindowSize"

  init(_ workspace: Workspace) {
    settings = Settings(workspace)
    savesSize = workspace.live
    let size = workspace.live
      ? UserDefaults.standard.string(forKey: Self.sizeKey).map(NSSizeFromString)
      : nil
    let initial = size.flatMap {
      $0.width >= Self.minimumSize.width && $0.height >= Self.minimumSize.height ? $0 : nil
    } ?? Self.initialSize
    super.init(
      contentRect: NSRect(origin: .zero, size: initial),
      styleMask: [.titled, .closable, .resizable, .fullSizeContentView],
      backing: .buffered, defer: false)
    title = "Settings"
    titleVisibility = .hidden
    titlebarAppearsTransparent = true
    titlebarSeparatorStyle = .none
    isReleasedWhenClosed = false
    isMovableByWindowBackground = false
    for kind: NSWindow.ButtonType in [.closeButton, .miniaturizeButton, .zoomButton] {
      standardWindowButton(kind)?.isHidden = true
    }
    contentMinSize = Self.minimumSize
    contentView = settings
    isOpaque = false
    hasShadow = true
    shade.autoresizingMask = [.layerWidthSizable, .layerHeightSizable]
    shade.zPosition = 1000
  }

  override var backgroundColor: NSColor! {
    get { .clear }
    set { super.backgroundColor = .clear }
  }

  func dim(_ parent: NSWindow) {
    guard let layer = parent.contentView?.layer else { return }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    shade.frame = layer.bounds
    layer.addSublayer(shade)
    CATransaction.commit()
    matchShade(settings.workspace.s)
  }

  func matchShade(_ style: Style) { shade.backgroundColor = style.settingsShade.cgColor }

  func present(over parent: NSWindow) {
    appearanceSource = parent
    if !hasPresented {
      let area = parent.screen?.visibleFrame ?? parent.frame
      let size = NSSize(
        width: min(frame.width, area.width, max(Self.minimumSize.width, parent.frame.width - 32)),
        height: min(frame.height, area.height, max(Self.minimumSize.height, parent.frame.height - 32)))
      let origin = NSPoint(x: parent.frame.midX - size.width / 2, y: parent.frame.midY - size.height / 2)
      setFrame(constrainFrameRect(NSRect(origin: origin, size: size), to: parent.screen), display: false)
      hasPresented = true
    }
    if self.parent !== parent {
      parent.addChildWindow(self, ordered: .above)
    }
    dim(parent)
    makeKeyAndOrderFront(nil)
    if settings.workspace.live { Task { await settings.checkOfferedPages() } }
    if settings.page == .general { settings.loadGeneralHost() }
    if settings.page == .appearance { settings.refreshAppearanceTerminalHosts() }
    if settings.page == .projects { settings.loadProjectSettings() }
  }

  override func sendEvent(_ event: NSEvent) {
    if event.type == .keyDown, event.keyCode == 53, settings.endAppearancePreview() { return }
    super.sendEvent(event)
  }

  override func beginSheet(_ sheetWindow: NSWindow, completionHandler handler: ((NSApplication.ModalResponse) -> Void)? = nil) {
    settings.endAppearancePreview()
    super.beginSheet(sheetWindow, completionHandler: handler)
  }

  override func resignKey() {
    settings.endAppearancePreview()
    super.resignKey()
  }

  override func close() {
    settings.sourceControl.trackerDrafts.removeAll()
    settings.endAppearancePreview()
    settings.stopGeneralObservers()
    settings.appearanceTerminalLoad?.cancel()
    if let sheet = attachedSheet { endSheet(sheet, returnCode: .cancel) }
    shade.removeFromSuperlayer()
    let parent = self.parent
    parent?.removeChildWindow(self)
    super.close()
    if parent?.isVisible == true { parent?.makeKey() }
  }

  override func setFrame(_ frameRect: NSRect, display flag: Bool) {
    let oldSize = frame.size
    super.setFrame(frameRect, display: flag)
    if savesSize, hasPresented, oldSize != frame.size {
      UserDefaults.standard.set(NSStringFromSize(frame.size), forKey: Self.sizeKey)
    }
  }
}

final class SettingsDragRegion: Surface {
  override var mouseDownCanMoveWindow: Bool { true }

  override func mouseDown(with event: NSEvent) {
    window?.performDrag(with: event)
  }
}
