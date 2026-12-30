#if !FOX_STORE
  import AppKit
  import CoreImage.CIFilterBuiltins

  final class PhonePairingCard: Surface {
    let connection: Choice?
    let code: NSImageView?
    let copyLink: ActionButton?
    private let computer = NSImageView(), phone = NSImageView()
    private let line = Surface()
    private let codeBackground = Surface()
    private let note: NSTextField
    private let instructions: NSTextField
    private let title: NSTextField
    private let style: Style

    init(style: Style, tailscaleReady: Bool) {
      let choices = ["Same network", "Tailscale, from anywhere"]
      connection = Choice("Connection", choices, choices[tailscaleReady ? 1 : 0]) { _ in }
      code = nil
      copyLink = nil
      title = style.label("Pair a phone or tablet", 4, nil, .semibold)
      instructions = style.label("Choose how it reaches this computer.", -1, style.muted)
      note = style.label(tailscaleReady ? "A shared Tailscale address is ready."
        : "This Mac currently listens only on its own address.", -2, style.muted)
      self.style = style
      super.init(frame: NSRect(x: 0, y: 0, width: 378, height: 190))
      buildDevices(reachable: tailscaleReady)
    }

    init(style: Style, url: URL, previewImage: NSImage? = nil) {
      connection = nil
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
        copyLink = style.button("Copy pairing link") {
          NSPasteboard.general.clearContents()
          NSPasteboard.general.setString(url.absoluteString, forType: .string)
        }
      } else { copyLink = nil }
      title = style.label("Open Fox on the phone", 4, nil, .semibold)
      instructions = style.label("Scan this with the camera. Fox opens in the browser.", -1, style.muted)
      note = style.label(copyLink == nil ? "Waiting for the phone…"
        : "The QR code is unavailable. Open the pairing link on your phone.", -2, style.muted)
      self.style = style
      super.init(frame: NSRect(x: 0, y: 0, width: 378, height: 333))
      buildDevices(reachable: true)
    }

    required init?(coder: NSCoder) { fatalError() }

    private func buildDevices(reachable: Bool) {
      computer.image = NSImage(systemSymbolName: "desktopcomputer", accessibilityDescription: nil)
      phone.image = NSImage(systemSymbolName: "iphone", accessibilityDescription: nil)
      for image in [computer, phone] {
        image.paint(style.panel, 12, style.line)
        image.contentTintColor = reachable ? style.accent : style.muted
      }
      line.paint(reachable ? style.accent : style.line, 1)
      note.alignment = .center
    }

    override func layout() {
      super.layout()
      let w = bounds.width
      put(title, 10, 0, w - 20, 28)
      put(instructions, 10, 33, w - 20, 24)
      put(computer, w / 2 - 102, 65, 49, 49)
      put(line, w / 2 - 42, 89, 84, 2)
      put(phone, w / 2 + 53, 65, 49, 49)
      if let connection { put(connection, 10, 126, w - 20, 27) }
      if let copyLink { put(copyLink, 10, 179, w - 20, 30) }
      if let code, code.image != nil {
        codeBackground.paint(.white, 12)
        put(codeBackground, w / 2 - 91, 130, 182, 175)
        codeBackground.put(code, 10, 6, 162, 162)
      }
      put(note, 0, bounds.height - 19, w, 19)
    }
  }
#endif
