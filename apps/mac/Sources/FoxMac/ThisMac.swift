import AppKit
import FoxKit

/// The App Store edition runs Codex on this Mac, but macOS does not let it control a terminal there.
/// A computer connected to the same window still has terminals.
extension Application {
  var runsInTheAppSandbox: Bool {
    #if FOX_STORE_ENGINE
      root.destination?.local == true
    #else
      false
    #endif
  }

  var offersTerminals: Bool { !runsInTheAppSandbox || root.pairedEnvironments.contains { !$0.local } }

  func permissionsHere(_ found: Set<String>) -> Set<String> {
    runsInTheAppSandbox ? found.subtracting(["terminal:operate"]) : found
  }

  func withoutTerminals(_ commands: [Command]) -> [Command] {
    guard !offersTerminals else { return commands }
    func dropped(_ command: Command) -> Bool {
      command.group == "Terminal" || command.title.contains("Terminal") || ["Split Down", "Access Settings…"].contains(command.title)
    }
    // Two keys do something else when no terminal has the focus.
    let heirs = ["Changes": "Changes or Split Terminal", "Search…": "Clear History"]
    return commands.filter { !dropped($0) }.map { command in
      guard command.key.isEmpty, let heir = heirs[command.title],
        let old = commands.first(where: { $0.title == heir }) else { return command }
      return Command(command.group, command.title, old.key, old.flags, command.run)
    }
  }

  func refreshCommands() {
    for window in [root] + root.children { window.workspace.commands = window.catalog() }
    (root.children.first { $0.main.isKeyWindow } ?? root).installMenus()
  }
}

extension Workspace {
  static let noTerminals = "Terminals do not work on this Mac"
  static let noTerminalsReason =
    "Apple does not let an App Store app control a terminal. Codex still runs commands in the folders you chose. To use terminals, connect to another computer with Fox."

  func lacksTerminals(_ chat: String?) -> Bool {
    owner?.runsInTheAppSandbox == true && ComputerID.computer(chat) == nil
  }

  func explainTerminals() {
    guard let window, window.attachedSheet == nil else { return }
    GeneralDialog.consent(s, title: NativeStrings.text(Self.noTerminals), message: NativeStrings.text(Self.noTerminalsReason),
      allow: "Connect to another computer", symbol: "terminal") { [weak self] connect in
      if connect { self?.addComputer() }
    }.present(on: window)
  }
}

/// A terminal of an earlier version or of a link says why it stays empty.
final class NoTerminalPanel: Surface {
  let connect: PageControl
  private let page: PageEmpty

  init(_ style: Style, connect run: @escaping () -> Void) {
    connect = PageControl(style, NativeStrings.text("Connect to another computer"), run)
    page = PageEmpty(style, symbol: "terminal", NativeStrings.text(Workspace.noTerminals),
      NativeStrings.text(Workspace.noTerminalsReason), [connect])
    super.init(frame: .zero)
    paint(style.canvas)
    addSubview(page)
  }

  required init?(coder: NSCoder) { fatalError() }

  override func layout() {
    super.layout()
    let height = page.height(for: bounds.width)
    put(page, 0, max(12, (bounds.height - height) / 2), bounds.width, height)
  }
}
