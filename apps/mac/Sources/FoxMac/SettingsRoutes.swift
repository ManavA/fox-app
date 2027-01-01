import AppKit
import FoxKit

extension RouteKind {
  @MainActor static func name(_ base: URL) -> String {
    switch RouteKind(base) {
    case .here: NativeStrings.text("This device")
    case .lan: "LAN"
    case .tailscale: base.scheme == "https" ? "Tailscale HTTPS" : "Tailscale"
    case .vpn: "VPN"
    case .other: base.host ?? NativeStrings.text("Remote link")
    }
  }
}

extension Settings {
  /// The addresses of one computer, in its details.
  func routeRows(_ host: HostPage, _ id: String, name: String) {
    guard let app = workspace.owner?.root, app.keepsRoutes(id) else { return }
    let routes = app.routes(of: id), state = app.routeStates[id]
    host.rows.item("Routes", routes.count > 1 ? "Fox uses the first one that answers." : "", controls: [
      host.button("Add route", for: name) { [weak self, weak app] in
        if let self, let app { addRoute(to: id, app) }
      },
    ])
    guard routes.count > 1 else { return }
    for (index, base) in routes.enumerated() {
      let kind = RouteKind.name(base), address = base.absoluteString, refused = state?.refused.contains(base) == true
      let spoken = kind + ", " + address
      var controls: [NSView] = []
      if index > 0 {
        controls.append(host.button("Move up", for: spoken) { [weak app] in Task { await app?.moveRouteUp(base, of: id) } })
      }
      controls.append(host.button("Remove", for: spoken, destructive: true) { [weak app] in
        host.confirm(NativeStrings.format("Remove the route %@?", kind), address, "Remove") {
          Task { await app?.removeRoute(base, of: id) }
        }
      })
      host.rows.item(kind, [address, state?.active == base ? NativeStrings.text("In use") : nil].compactMap { $0 }.joined(separator: " · "),
        controls: controls,
        status: refused ? "The host refused this device's sign-in. Pair this address again with Add route." : nil)
    }
  }

  private func addRoute(to id: String, _ app: Application) {
    guard let window, window.attachedSheet == nil else { return }
    let form = SettingsForm(workspace.s, title: "Add route", verb: "Add route", language: workspace.p.language)
    form.note("Paste a pairing link of the same computer with its other address.")
    let field = form.field("Pairing link")
    var busy = false
    form.present(on: window) { [weak form, weak field, weak app] in
      guard let form, let app, !busy else { return "" }
      let text = field?.stringValue.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      guard text.utf8.count < 16_384, let link = URL(string: text), link.fragment?.contains("token=") == true,
        let base = try? Destination.origin(link) else { return "Check the server address and pairing link." }
      let pair = {
        busy = true
        Task {
          form.tell("Connecting…", calm: true)
          do {
            try await app.addRoute(link, to: id)
            form.dismiss()
          } catch { form.tell(settingsRefusal(error)) }
          busy = false
        }
      }
      if PlainAddress.accepted(base, in: app.workspaceDefaults) { _ = pair() }
      else {
        app.askPlain(base, form.dialog.panel) {
          PlainAddress.accept(base, in: app.workspaceDefaults)
          _ = pair()
        }
      }
      return ""
    }
  }
}
