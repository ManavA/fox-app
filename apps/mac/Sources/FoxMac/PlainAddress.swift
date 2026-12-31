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

  @MainActor static func ask(_ base: URL, _ window: NSWindow, _ connect: @escaping () -> Void) {
    guard window.attachedSheet == nil else { return }
    let alert = NSAlert()
    alert.messageText = "Connect to \(base.host ?? "")?"
    alert.informativeText = base.absoluteString + "\n\n" + warning
    alert.addButton(withTitle: "Cancel")
    alert.addButton(withTitle: "Allow and Connect")
    alert.beginSheetModal(for: window) { if $0 == .alertSecondButtonReturn { connect() } }
  }
}

extension Workspace {
  var plainComputers: [String] {
    let app = owner?.root
    let home = connected && app?.destination.map { PlainAddress.name($0.base) != nil } == true ? [app?.homeName ?? "This computer"] : []
    return home + computers.filter { $0.facts.connected && PlainAddress.name($0.destination.base) != nil }.map(\.name)
  }
}
