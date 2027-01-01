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

/// A pairing link, or an address with the code that the other computer shows.
func routeLink(_ address: String, code: String) throws -> URL {
  let text = address.trimmingCharacters(in: .whitespacesAndNewlines)
  let code = text.contains("#") ? "" : code.trimmingCharacters(in: .whitespacesAndNewlines)
  guard !text.isEmpty else { throw FoxClientError.invalidEndpoint }
  if text.contains("://") {
    if let parts = URLComponents(string: text), parts.scheme?.lowercased() == "http", !Destination.allows(parts) {
      throw FoxClientError.rejected("Enter an address that starts with https://.")
    }
    return try storeLink(text, code: code)
  }
  let plain = URLComponents(string: "http://" + text).map(Destination.allows) == true
  return try storeLink((plain ? "http://" : "https://") + text, code: code)
}

extension Settings {
  static var announceRoute: (Settings, String) -> Void = { settings, words in
    NSAccessibility.post(element: settings, notification: .announcementRequested, userInfo: [
      .announcement: words, .priority: NSAccessibilityPriorityLevel.high.rawValue,
    ])
  }

  /// A search result inside the details of a computer opens them.
  func openDetailsForSearch(_ host: HostPage) {
    guard let targetRow, let app = workspace.owner?.root else { return }
    switch targetRow {
    case "Reach my computers from anywhere":
      if let id = host.target?.id { hostState.open.insert(Self.connectionFold(id)) }
    case "Routes":
      if let id = host.environments.map(\.id).first(where: app.keepsRoutes) { hostState.open.insert(Self.connectionFold(id)) }
      else { self.targetRow = "Computers" }
    default: break
    }
  }

  /// The addresses of one computer, in its details.
  func routeRows(_ host: HostPage, _ id: String, name: String) {
    guard let app = workspace.owner?.root, app.keepsRoutes(id) else { return }
    let routes = app.routes(of: id), state = app.routeStates[id]
    host.rows.item("Routes", routes.count > 1 ? "Fox uses the first one that answers." : "", controls: [
      host.button("Add route", for: name) { [weak self, weak app] in
        if let self, let app { addRoute(to: id, app) }
      },
    ])
    let config = host.answer("server.getConfig", on: id)
    let capabilities = config?["environment"]?["capabilities"]
    let reported = config?["directEndpoints"]?.elements ?? []
    let target = host.environments.first { $0.id == id }
    for base in Self.suggestedRoutes(reported, excluding: routes) {
      let action: ActionButton
      if state?.canPairDirectly == true, capabilities?["sessionKeyPairing"]?.bool == true,
        capabilities?["accessTokenRenewal"]?.bool == true,
        let target, host.can("access:write", on: target), PlainAddress.accepted(base, in: app.workspaceDefaults)
      {
        action = host.button("Pair directly", for: Self.spokenRoute(base)) { [weak app] in
          guard let app else { return }
          host.mutate(on: target) { _ in try await app.pairDirectRoute(base, to: id) }
        }
      } else {
        action = host.button("Add route", for: Self.spokenRoute(base)) { [weak self, weak app] in
          if let self, let app { addRoute(to: id, app, address: base.absoluteString) }
        }
      }
      host.rows.item(RouteKind.name(base), base.absoluteString, controls: [action])
    }
    guard routes.count > 1 else { return }
    for (index, base) in routes.enumerated() {
      let kind = RouteKind.name(base), address = base.absoluteString
      let blocked = !PlainAddress.accepted(base, in: app.workspaceDefaults), refused = state?.refused.contains(base) == true
      let spoken = Self.spokenRoute(base)
      var controls: [NSView] = []
      if blocked {
        controls.append(host.button("Allow", for: spoken) { [weak self, weak app] in
          guard let app, let window = self?.window else { return }
          app.askPlain(base, window) {
            Task {
              await app.allowRoute(base, of: id)
              self?.redrawHostPage()
            }
          }
        })
      }
      if index > 0 {
        controls.append(host.button("Move up", for: spoken) { [weak self, weak app] in
          if let app { self?.moveRouteUp(base, of: id, app) }
        })
      }
      controls.append(host.button("Remove", for: spoken, destructive: true) { [weak app] in
        host.confirm(NativeStrings.format("Remove the route %@?", kind), address, "Remove") {
          Task { await app?.removeRoute(base, of: id) }
        }
      })
      host.rows.item(kind, [address, state?.active == base ? NativeStrings.text("In use") : nil].compactMap { $0 }.joined(separator: " · "),
        controls: controls,
        status: blocked ? "Not encrypted. Fox uses it only after you allow it."
          : refused ? "The host refused this device's sign-in. Pair this address again with Add route." : nil)
    }
  }

  private static func suggestedRoutes(_ reported: [JSONValue], excluding saved: [URL]) -> [URL] {
    var shown = saved
    var suggestions = [URL]()
    for entry in reported {
      guard let raw = entry["httpBaseUrl"]?.string, var parts = URLComponents(string: raw),
        Destination.allows(parts), parts.query == nil, parts.fragment == nil,
        parts.path.isEmpty || parts.path == "/"
      else { continue }
      parts.path = ""
      guard let base = parts.url, RouteKind(base) != .here || saved.contains(where: { RouteKind($0) == .here }),
        !shown.contains(where: { RouteKind.same($0, base) })
      else { continue }
      shown.append(base)
      suggestions.append(base)
    }
    return suggestions
  }

  private static func spokenRoute(_ base: URL) -> String { RouteKind.name(base) + ", " + base.absoluteString }

  /// The button of the first address is gone after the move, so the keyboard goes on with the next one.
  private func moveRouteUp(_ base: URL, of id: String, _ app: Application) {
    func button(_ base: URL) -> NSButton? {
      func all(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(all) }
      let label = NativeStrings.text("Move up") + " " + Self.spokenRoute(base)
      return all(self).lazy.compactMap { $0 as? NSButton }.first { $0.accessibilityLabel() == label }
    }
    let focused = button(base).map { window?.firstResponder === $0 } == true
    Task {
      await app.moveRouteUp(base, of: id)
      redrawHostPage()
      let routes = app.routes(of: id)
      guard let place = routes.firstIndex(of: base) else { return }
      let previous = NativeStrings.choice
      NativeStrings.choice = workspace.p.language
      defer { NativeStrings.choice = previous }
      if focused, let next = button(base) ?? routes.dropFirst(place + 1).first.flatMap(button) { window?.makeFirstResponder(next) }
      Self.announceRoute(self, NativeStrings.format("%1$@ is now route %2$d.", RouteKind.name(base), place + 1))
    }
  }

  private func addRoute(to id: String, _ app: Application, address initialAddress: String = "") {
    guard let window, window.attachedSheet == nil else { return }
    let form = SettingsForm(workspace.s, title: "Add route", verb: "Add route", language: workspace.p.language)
    form.note("Enter another address of this computer and a pairing code from it. A pairing link needs no code.")
    let address = form.field("Address or pairing link", value: initialAddress), code = form.field("Pairing code")
    var work: Task<Void, Never>?
    form.present(on: window, onClose: { work?.cancel() }) { [weak self, weak form, weak address, weak code, weak app] in
      guard let form, let app, work == nil else { return "" }
      let link: URL
      do { link = try routeLink(address?.stringValue ?? "", code: code?.stringValue ?? "") } catch FoxClientError.invalidEndpoint {
        return "Enter an address with a pairing code, or a pairing link."
      } catch { return settingsRefusal(error) }
      guard let base = try? Destination.origin(link) else { return "Enter an address with a pairing code, or a pairing link." }
      let pair = {
        form.tell("Connecting…", calm: true)
        work = Task {
          do {
            try await app.addRoute(link, to: id)
            form.dismiss()
            self?.redrawHostPage()
          } catch { if !Task.isCancelled { form.tell(settingsRefusal(error)) } }
          work = nil
        }
      }
      // After this closure, so that its empty answer does not clear the line.
      Task {
        if PlainAddress.accepted(base, in: app.workspaceDefaults) { pair() }
        else {
          app.askPlain(base, form.dialog.panel) {
            PlainAddress.accept(base, in: app.workspaceDefaults)
            pair()
          }
        }
      }
      return ""
    }
  }
}
