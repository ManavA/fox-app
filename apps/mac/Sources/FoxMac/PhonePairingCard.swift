#if !FOX_STORE
  import AppKit
  import CoreImage.CIFilterBuiltins

  final class PhonePairingCard: Surface {
    enum Route: String, CaseIterable {
      case local = "Same network"
      case tailscale = "Tailscale, from anywhere"

      var icon: String { self == .local ? "wifi" : "point.3.connected.trianglepath.dotted" }
    }
    private(set) var route: Route?
    private var routeButtons = [Route: PhoneRouteButton]()
    private var localReady = false
    private var tailscaleReady = false
    private var canEnableLocal = false
    private var confirm: ActionButton?
    private var cancel: ActionButton?
    private var accept: ((Route) -> Void)?
    let code: NSImageView?
    let copyLink: ActionButton?
    private let computer = NSImageView(), phone = NSImageView()
    private let line = Surface()
    private let codeBackground = Surface()
    private let note: NSTextField
    private let instructions: NSTextField
    private let title: NSTextField
    private lazy var connectionTitle = style.label(NativeStrings.text("Connection"), -1, nil, .semibold)
    private let style: Style

    init(style: Style, tailscaleReady: Bool, localReady: Bool = false, canEnableLocal: Bool = true,
      accept: ((Route) -> Void)? = nil, close: (() -> Void)? = nil
    ) {
      route = localReady || !tailscaleReady ? .local : .tailscale
      code = nil
      copyLink = nil
      title = style.label(NativeStrings.text("Pair a phone or tablet"), 4, nil, .semibold)
      instructions = NSTextField(wrappingLabelWithString: NativeStrings.text("Choose how it reaches this computer. You need no account with Fox."))
      note = NSTextField(wrappingLabelWithString: "")
      self.style = style
      self.localReady = localReady
      self.tailscaleReady = tailscaleReady
      self.canEnableLocal = canEnableLocal
      self.accept = accept
      super.init(frame: NSRect(x: 0, y: 0, width: 444, height: 480))
      for route in Route.allCases {
        let button = PhoneRouteButton(route, style: style) { [weak self] in self?.select(route) }
        routeButtons[route] = button
      }
      confirm = SoftButton(NativeStrings.text("Continue"), .primary, style: style) { [weak self] in
        guard let self, let route else { return }
        self.accept?(route)
      }
      confirm?.keyEquivalent = "\r"
      cancel = style.button("Close", "xmark") { close?() }
      cancel?.keyEquivalent = "\u{1b}"
      buildDevices(reachable: localReady || tailscaleReady)
      if let route { select(route) }
    }

    private func select(_ route: Route) {
      self.route = route
      let ready = route == .local ? localReady : tailscaleReady
      for (kind, button) in routeButtons {
        button.paint(kind == route ? style.accent.withAlphaComponent(style.dark ? 0.2 : 0.1) : style.text.withAlphaComponent(0.05),
          style.corner(12), kind == route ? style.accent : nil)
        button.setAccessibilityValue(kind == route ? 1 : 0)
      }
      let action: String
      if route == .local && !localReady {
        note.stringValue = NativeStrings.text(canEnableLocal
          ? "Only this computer can open Fox now. If you allow it, devices on your network can reach Fox too, and only those you pair get in. Fox restarts and then comes back here."
          : "The server owner needs to allow access from the local network first.")
        action = "Allow and restart Fox"
      } else if route == .tailscale && !tailscaleReady {
        note.stringValue = NativeStrings.text("Sign in to Tailscale and share this computer before pairing a phone from anywhere.")
        action = "Continue"
      } else {
        note.stringValue = NativeStrings.text(route == .local ? "Connect your phone to the same network as this Mac."
          : "Connect your phone to the same Tailscale network as this Mac.")
        action = "Continue"
      }
      confirm?.title = NativeStrings.text(action)
      confirm?.setAccessibilityLabel(NativeStrings.text(action))
      confirm?.isEnabled = ready || (route == .local && canEnableLocal)
      needsLayout = true
    }

    init(style: Style, url: URL, previewImage: NSImage? = nil) {
      route = nil
      let image = NSImageView()
      let filter = CIFilter.qrCodeGenerator()
      filter.message = Data(url.absoluteString.utf8)
      image.image = previewImage
      if previewImage == nil, let output = filter.outputImage?.transformed(by: .init(scaleX: 6, y: 6)),
        let qr = CIContext().createCGImage(output, from: output.extent) {
        image.image = NSImage(cgImage: qr, size: output.extent.size)
      }
      image.setAccessibilityLabel("Phone pairing QR code")
      image.setAccessibilityElement(true)
      image.imageScaling = .scaleProportionallyUpOrDown
      code = image
      if image.image == nil {
        copyLink = SoftButton(NativeStrings.text("Copy pairing link"), .second, style: style) {
          NSPasteboard.general.clearContents()
          NSPasteboard.general.setString(url.absoluteString, forType: .string)
        }
      } else { copyLink = nil }
      title = style.label(NativeStrings.text("Open Fox on the phone"), 4, nil, .semibold)
      instructions = NSTextField(wrappingLabelWithString: NativeStrings.text("Scan this with the camera. Fox opens in the browser."))
      note = NSTextField(wrappingLabelWithString: NativeStrings.text(copyLink == nil ? "Waiting for the phone…"
        : "The QR code is unavailable. Open the pairing link on your phone."))
      self.style = style
      super.init(frame: NSRect(x: 0, y: 0, width: 444, height: 475))
      buildDevices(reachable: true)
    }

    required init?(coder: NSCoder) { fatalError() }

    private func buildDevices(reachable: Bool) {
      computer.image = NSImage(systemSymbolName: "desktopcomputer", accessibilityDescription: nil)
      phone.image = NSImage(systemSymbolName: "iphone", accessibilityDescription: nil)
      for image in [computer, phone] {
        image.paint(style.text.withAlphaComponent(0.06), style.corner(12))
        image.contentTintColor = reachable ? style.accent : style.overlayMuted
      }
      line.paint(reachable ? style.accent : style.line, style.corner(1))
      for label in [instructions, note] {
        label.font = style.font(-1)
        label.textColor = style.overlayMuted
      }
      note.alignment = route == nil ? .center : .left
    }

    override func layout() {
      super.layout()
      let w = bounds.width
      put(title, 24, 21, w - 72, 28)
      put(instructions, 24, 58, w - 48, 45)
      put(computer, w / 2 - 108, 115, 54, 54)
      put(line, w / 2 - 39, 141, 78, 2)
      put(phone, w / 2 + 54, 115, 54, 54)
      if route != nil {
        put(connectionTitle, 24, 192, w - 48, 21)
        let width = (w - 58) / 2
        for (index, route) in Route.allCases.enumerated() {
          if let button = routeButtons[route] { put(button, 24 + CGFloat(index) * (width + 10), 220, width, 92) }
        }
        if let cancel { put(cancel, w - 47, 15, 26, 26) }
        if let confirm {
          let width = confirm.intrinsicContentSize.width
          put(confirm, w - width - 24, bounds.height - 54, width, SoftButton.height)
        }
        put(note, 24, 335, w - 48, 105)
      } else {
        if let copyLink { put(copyLink, 24, 218, w - 48, 30) }
        if let code, code.image != nil {
          codeBackground.paint(.white, 10)
          put(codeBackground, w / 2 - 108, 190, 216, 216)
          codeBackground.put(code, 9, 9, 198, 198)
        }
        put(note, 24, bounds.height - 48, w - 48, 24)
      }
    }
  }
  @MainActor private final class PhoneRouteButton: ActionButton {
    private let mark: NSImageView
    private let label: NSTextField

    init(_ route: PhonePairingCard.Route, style: Style, choose: @escaping () -> Void) {
      label = style.label(NativeStrings.text(route.rawValue), -2, nil, .medium)
      mark = NSImageView(image: NSImage(systemSymbolName: route.icon, accessibilityDescription: nil)?
        .withSymbolConfiguration(.init(pointSize: 21, weight: .medium)) ?? NSImage())
      super.init(frame: .zero)
      title = ""
      isBordered = false
      target = self
      action = #selector(invoke)
      run = choose
      label.alignment = .center
      mark.contentTintColor = style.overlayMuted
      setAccessibilityRole(.radioButton)
      setAccessibilityLabel(NativeStrings.text(route.rawValue))
      mark.setAccessibilityElement(false)
      label.setAccessibilityElement(false)
    }

    required init?(coder: NSCoder) { fatalError() }
    override var isFlipped: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? {
      super.hitTest(point) == nil ? nil : self
    }
    override func layout() {
      super.layout()
      put(mark, bounds.midX - 13, 21, 26, 26)
      put(label, 5, bounds.height - 35, bounds.width - 10, 20)
    }
  }
#endif
