import AppKit
import CoreImage.CIFilterBuiltins
import FoxKit

@MainActor
final class GeneralPhoneDialog {
  private weak var settings: Settings?
  private let server: any GeneralHostAPI
  let dialog: GeneralDialog
  private var address: PhoneAlertsSetup?
  private var link: (id: String, url: URL)?
  private var kind = "iPhone"
  private var requesting = false
  private var problem: String?
  private var refresh: Task<Void, Never>?
  private var sameAddress: URL?
  private static let qrRenderer = CIContext(options: [.useSoftwareRenderer: true])
  private let phonesBefore: Set<String>
  private(set) var codeRequest: Task<Void, Never>?

  init(settings: Settings, server: any GeneralHostAPI, address: PhoneAlertsSetup? = nil,
    link: (id: String, url: URL)? = nil
  ) {
    self.settings = settings
    self.server = server
    self.address = address
    self.link = link
    phonesBefore = Set(settings.generalHost.phones?.phones.map(\.id) ?? [])
    dialog = GeneralDialog(settings.workspace.s, language: settings.workspace.p.language)
  }

  func present(on window: NSWindow) {
    render()
    dialog.present(on: window) { [weak self] in
      guard let self else { return }
      refresh?.cancel()
      settings?.generalPhoneDialog = nil
    }
    refresh = Task { [weak self, server] in
      while !Task.isCancelled {
        var address: PhoneAlertsSetup?, reason: String?
        do { address = try await server.phoneAlertsSetup() } catch { reason = error.localizedDescription }
        guard !Task.isCancelled, self?.accept(address, reason) == true else { return }
        do { try await Task.sleep(for: .seconds(3)) } catch { return }
      }
    }
  }

  private func accept(_ next: PhoneAlertsSetup?, _ reason: String?) -> Bool {
    guard let settings, dialog.isPresented else { return false }
    let resolved = settings.workspace.connected ? next : nil
    let wasLoading = address == nil && problem == nil
    if resolved == nil, wasLoading || address != nil {
      problem = settings.workspace.connected ? reason : nil
      problem = problem ?? "Could not load the address. Try again when the computer is connected."
    } else if resolved != nil, address == nil {
      problem = nil
    }
    if resolved?.state != address?.state || resolved?.url != address?.url || wasLoading {
      address = resolved
      if sameAddress != base { link = nil }
      render()
    }
    return true
  }

  private var base: URL? {
    guard address?.state == "ready", let url = address?.url, url.scheme == "https",
      url.user == nil, url.password == nil, url.query == nil, url.fragment == nil else { return nil }
    return url
  }

  func render() {
    guard let settings else { return }
    dialog.clear()
    dialog.icon("iphone", .blue)
    dialog.note("Alerts on your phone", heading: true)
    dialog.note("Fox sends each message encrypted, through the push service of the phone’s browser: Google’s for Chrome, Apple’s for an iPhone. You need no account with them for this.")
    dialog.step(1, "An address with HTTPS that the phone can open", done: base != nil)
    if let base {
      dialog.note(base.absoluteString).isSelectable = true
      let phones = settings.generalHost.phones?.phones ?? []
      dialog.step(2, "On the phone", done: phones.contains { !phonesBefore.contains($0.id) })
      let picker = Surface()
      for (index, platform) in ["iPhone", "Android"].enumerated() {
        let button = settings.workspace.s.button(platform) { [weak self] in
          self?.kind = platform
          self?.render()
        }
        let s = settings.workspace.s
        button.paint(platform == kind ? s.overlayChosen : s.text.withAlphaComponent(0.07), s.corner(14))
        button.contentTintColor = platform == kind ? s.overlayChosenInk : s.text
        button.setAccessibilitySelected(platform == kind)
        picker.put(button, 30 + CGFloat(index) * 78, 0, 74, 28)
      }
      dialog.add(picker, height: 28)
      if settings.workspace.permissions.contains("access:write") {
        phoneInstructions(base, style: settings.workspace.s)
      } else {
        dialog.note("This connection may not add devices. Open this page on the computer that runs Fox.")
      }
      dialog.step(3, "Send a test message", done: phones.contains { $0.confirmedAt != nil })
      if phones.isEmpty { dialog.note("The phone appears here once you turned alerts on there.") }
      else {
        let rows = SettingsRows(settings.workspace.s, general: true, embedded: true)
        rows.section("")
        for phone in phones { settings.generalPhoneRow(rows, phone) }
        dialog.add(rows, height: CGFloat(min(3, phones.count)) * 72 + 4)
      }
    } else {
      switch address?.state {
      case "no-tailscale":
        dialog.note("Fox has no HTTPS address yet. Tailscale, a free app, gives this computer one that only your own devices can open. Install it here and on the phone, and sign in to the same account on both.")
        dialog.button("Get Tailscale") { Outside.open(URL(string: "https://tailscale.com/download")!) }
      case "tailscale-off":
        dialog.note("Tailscale is on this computer but not connected. Open it, sign in and turn it on. This page notices by itself.")
      case "no-certificates":
        dialog.note("Tailscale is connected, but HTTPS is off for your network. On its DNS page, turn on MagicDNS and HTTPS Certificates.")
        dialog.button("Open Tailscale’s DNS page") { Outside.open(URL(string: "https://login.tailscale.com/admin/dns")!) }
      case .some:
        dialog.note("Tailscale is ready. Now let it share Fox with your own devices.")
        dialog.button("Share through Tailscale") { [weak self, weak settings, server] in
          self?.dialog.close()
          settings?.pairPhone(server, route: .anywhere)
        }
      case nil:
        if problem == nil { dialog.note("Loading…") }
      }
    }
    if let problem { dialog.note(problem) }
    if let problem = settings.generalHost.phoneMessage { dialog.note(problem) }
    let close = dialog.button("Close", footer: true) { [weak self] in self?.dialog.close() }
    close.keyEquivalent = "\u{1b}"
    dialog.layout()
  }

  private func phoneInstructions(_ base: URL, style: Style) {
    let body = Surface()
    let x: CGFloat = 30
    let codeWidth: CGFloat = 172
    let proseWidth = dialog.contentWidth - x - codeWidth - 16
    var steps = [
      "Install Tailscale on the phone and sign in to the same account.",
      "Scan the code with the phone's camera and open the page.",
    ]
    let token = link?.url.fragment.flatMap { URLComponents(string: "?" + $0)?.queryItems?.first?.value }
    if kind == "iPhone" {
      steps.append("In Safari, tap Share, then Add to Home Screen. You need iOS 16.4 or later.")
      steps.append("Open Fox from the Home Screen and enter this pairing token:")
    }
    steps.append("On the phone, open Settings, General, and press Turn on for this phone. Allow notifications.")
    var y: CGFloat = 0
    for (index, instruction) in steps.enumerated() {
      let number = style.label(String(index + 1) + ".", -1, style.muted)
      let copy = dialog.text(instruction) + (kind == "iPhone" && index == 3 ? token.map { " " + (ScreenMask.on ? "••••••••" : $0) } ?? "" : "")
      let label = MaskingLabel(wrappingLabelWithString: copy)
      label.font = style.font(-1)
      label.textColor = style.text
      label.isSelectable = kind == "iPhone" && index == 3
      let height = ceil(label.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: proseWidth - 20, height: 2000)).height ?? 24)
      body.put(number, x, y, 18, 18)
      body.put(label, x + 20, y, proseWidth - 20, height)
      y += height + 8
    }
    let codeX = dialog.contentWidth - codeWidth
    var codeY: CGFloat = 0
    if let link {
      let qr = CIFilter.qrCodeGenerator()
      qr.message = Data((kind == "iPhone" ? base : link.url).absoluteString.utf8)
      qr.correctionLevel = "M"
      if !ScreenMask.on, let output = qr.outputImage,
        let source = output.cgImage ?? Self.qrRenderer.createCGImage(output, from: output.extent),
        let image = Self.upscaleCode(source)
      {
        let background = Surface()
        background.paint(.white, 12)
        let code = NSImageView(image: NSImage(cgImage: image, size: NSSize(width: 148, height: 148)))
        code.setAccessibilityLabel("Address of Fox for the phone")
        background.put(code, 12, 12, 148, 148)
        body.put(background, codeX, 0, codeWidth, codeWidth)
        codeY = codeWidth + 8
      }
      let caption = NSTextField(wrappingLabelWithString: dialog.text(ScreenMask.on ? PhoneSheet.hiddenCode : "Works once, for five minutes."))
      caption.font = style.font(-2.5)
      caption.textColor = style.muted
      caption.alignment = .center
      let captionHeight = ceil(caption.cell?.cellSize(
        forBounds: NSRect(x: 0, y: 0, width: codeWidth, height: 200)).height ?? 20)
      body.put(caption, codeX, codeY, codeWidth, captionHeight)
      codeY += captionHeight + 8
    }
    let button = SoftButton(dialog.text(link == nil ? "Show the code" : "New code"), link == nil ? .primary : .second, style: style) {
      [weak self] in self?.requestCode(at: base)
    }
    button.isEnabled = !requesting
    let width = min(codeWidth, button.intrinsicContentSize.width)
    body.put(button, codeX + (codeWidth - width) / 2, codeY, width, 30)
    dialog.add(body, height: max(y, codeY + 30))
  }

  private static func upscaleCode(_ code: CGImage) -> CGImage? {
    let size = max(1, 296 / code.width) * code.width
    guard let bitmap = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8,
      bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
    bitmap.interpolationQuality = .none
    bitmap.draw(code, in: CGRect(x: 0, y: 0, width: size, height: size))
    return bitmap.makeImage()
  }

  private func requestCode(at base: URL) {
    guard !requesting else { return }
    requesting = true
    problem = nil
    render()
    codeRequest = Task { [weak self, server] in
      do {
        let code = try await server.phonePairingLink(at: base)
        guard let self, dialog.isPresented, self.base == base else {
          try? await server.closePhonePairingLink(code.id)
          self?.requesting = false
          return
        }
        if let previous = link { try? await server.closePhonePairingLink(previous.id) }
        sameAddress = base
        link = code
      } catch {
        self?.problem = "Could not create the pairing code. Try again."
      }
      self?.requesting = false
      self?.render()
    }
  }
}
