import AppKit

/// Addresses on other computers whose connection is not encrypted. A person allows each one once.
enum PlainAddress {
  static let warning = "The connection to this computer is not encrypted. Use it only in a network you trust."
  private static let key = "plainAddresses"

  static func name(_ base: URL) -> String? {
    guard base.scheme?.lowercased() == "http", let host = base.host?.lowercased(),
      !["localhost", "127.0.0.1", "::1", "[::1]"].contains(host) else { return nil }
    return "\(host):\(base.port ?? 80)"
  }

  static func accepted(_ base: URL, in defaults: UserDefaults) -> Bool {
    guard let name = name(base) else { return true }
    return defaults.stringArray(forKey: key)?.contains(name) == true
  }

  static func accept(_ base: URL, in defaults: UserDefaults) {
    guard let name = name(base), !accepted(base, in: defaults) else { return }
    defaults.set((defaults.stringArray(forKey: key) ?? []) + [name], forKey: key)
  }

  /// The first of these addresses that Fox may use without a question.
  static func usable(_ bases: [URL], in defaults: UserDefaults) -> URL? {
    bases.first { base in
      guard let parts = URLComponents(url: base, resolvingAgainstBaseURL: false), parts.query == nil, parts.fragment == nil
      else { return false }
      return Destination.allows(parts) && accepted(base, in: defaults)
    }
  }

  @MainActor static func ask(_ base: URL, _ window: NSWindow, _ connect: @escaping () -> Void) {
    guard window.attachedSheet == nil else { return }
    GeneralDialog.consent(window.dialogStyle, title: said("Connect to %1$@?", base.host ?? ""),
      message: base.absoluteString + "\n\n" + NativeStrings.text(warning), allow: "Allow and Connect",
      symbol: "lock.open") { if $0 { connect() } }.present(on: window)
  }
}

extension Workspace {
  var plainComputers: [String] {
    let app = owner?.root
    let home = connected && app?.homeDestination.map { PlainAddress.name($0.base) != nil } == true ? [app?.homeName ?? "This computer"] : []
    return home + computers.filter { $0.facts.connected && PlainAddress.name(($0.facts.destination ?? $0.destination).base) != nil }.map(\.name)
  }
}
