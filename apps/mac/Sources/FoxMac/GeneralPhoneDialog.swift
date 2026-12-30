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

  init(settings: Settings, server: any GeneralHostAPI, address: PhoneAlertsSetup? = nil) {
    self.settings = settings
    self.server = server
    self.address = address
    dialog = GeneralDialog(settings.workspace.s)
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
        let address = try? await server.phoneAlertsSetup()
        guard !Task.isCancelled, self?.accept(address) == true else { return }
        do { try await Task.sleep(for: .seconds(3)) } catch { return }
      }
    }
  }

  private func accept(_ next: PhoneAlertsSetup?) -> Bool {
    guard let settings, dialog.panel.sheetParent != nil else { return false }
    let resolved = settings.workspace.connected ? next : nil
    let wasLoading = address == nil && problem == nil
    if resolved == nil, wasLoading || address != nil {
      problem = "Could not load the address. Try again when the environment is connected."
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
    dialog.note("Alerts on your phone", heading: true)
    dialog.note("Fox sends each message encrypted, through the push service of the phone’s browser: Google’s for Chrome, Apple’s for an iPhone. You need no account with them for this.")
    dialog.step(1, "An address with HTTPS that the phone can open")
    if let base {
      dialog.note(base.absoluteString).isSelectable = true
      dialog.step(2, "Open Fox on the phone")
      let choice = Choice("Kind of phone", ["iPhone", "Android"], kind) { [weak self] value in
        self?.kind = value
        self?.render()
      }
      dialog.add(choice, height: 28, width: 160)
      if settings.workspace.permissions.contains("access:write") {
        dialog.note("Install Tailscale on the phone and sign in to the same account.")
        dialog.note("Scan the code with the phone’s camera and open the page.")
        if kind == "iPhone" {
          dialog.note("In Safari, tap Share, then Add to Home Screen. You need iOS 16.4 or later.")
          dialog.note("Open Fox from the Home Screen and enter this pairing token:")
          if let fragment = link?.url.fragment,
            let token = URLComponents(string: "?" + fragment)?.queryItems?.first?.value
          {
            dialog.note(token).isSelectable = true
          }
        }
        dialog.note("On the phone, open Settings, General, and press Turn on for this phone. Allow notifications.")
        if let link {
          let qr = CIFilter.qrCodeGenerator()
          qr.message = Data((kind == "iPhone" ? base : link.url).absoluteString.utf8)
          if let output = qr.outputImage?.transformed(by: .init(scaleX: 6, y: 6)),
            let image = CIContext().createCGImage(output, from: output.extent)
          {
            let code = NSImageView(image: NSImage(cgImage: image, size: NSSize(width: 148, height: 148)))
            code.setAccessibilityLabel("Address of Fox for the phone")
            dialog.add(code, height: 148, width: 148)
          }
          dialog.note("Works once, for five minutes.")
        }
        dialog.button(link == nil ? "Show the code" : "New code", primary: link == nil) {
          [weak self] in self?.requestCode(at: base)
        }.isEnabled = !requesting
      } else {
        dialog.note("This connection may not add devices. Open this page on the computer that runs Fox.")
      }
      dialog.step(3, "Send a test message")
      let phones = settings.generalHost.phones?.phones ?? []
      if phones.isEmpty { dialog.note("The phone appears here once you turned alerts on there.") }
      for phone in phones {
        dialog.note((phone.label ?? "Phone") + " · " + settings.generalPhoneTestStatus(phone))
        dialog.button("Send a test") { [weak settings] in settings?.sendGeneralPhoneTest(phone) }
          .isEnabled = !settings.generalHost.writing
      }
    } else {
      switch address?.state {
      case "no-tailscale":
        dialog.note("Fox has no HTTPS address yet. Tailscale, a free app, gives this computer one that only your own devices can open. Install it here and on the phone, and sign in to the same account on both.")
        dialog.button("Get Tailscale") { NSWorkspace.shared.open(URL(string: "https://tailscale.com/download")!) }
      case "tailscale-off":
        dialog.note("Tailscale is on this computer but not connected. Open it, sign in and turn it on. This page notices by itself.")
      case "no-certificates":
        dialog.note("Tailscale is connected, but HTTPS is off for your network. On its DNS page, turn on MagicDNS and HTTPS Certificates.")
        dialog.button("Open Tailscale’s DNS page") { NSWorkspace.shared.open(URL(string: "https://login.tailscale.com/admin/dns")!) }
      case .some:
        dialog.note("Tailscale is ready. Now let it share Fox with your own devices: turn on Tailscale HTTPS under Sharing & access.")
        dialog.button("Open Sharing & access") { [weak self, weak settings] in
          self?.dialog.close()
          settings?.select(.access)
        }
      case nil:
        if problem == nil { dialog.note("Loading…") }
      }
    }
    if let problem { dialog.note(problem) }
    if let problem = settings.generalHost.phoneMessage { dialog.note(problem) }
    let close = dialog.button("Done", footer: true) { [weak self] in self?.dialog.close() }
    close.keyEquivalent = "\u{1b}"
    dialog.layout()
  }

  private func requestCode(at base: URL) {
    guard !requesting else { return }
    requesting = true
    problem = nil
    render()
    Task { [weak self, server] in
      do {
        let code = try await server.phonePairingLink(at: base)
        guard let self, dialog.panel.sheetParent != nil, self.base == base else {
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
