import AppKit
import FoxKit

/// What goes on or ends when Fox quits.
struct QuitWork: Equatable {
  var agents = [String]()
  var terminals = [String]()
  /// False while the list of this computer has not arrived.
  var known = true
  var controlsComputer = false

  var isEmpty: Bool { known && agents.isEmpty && terminals.isEmpty }

  init(agents: [String] = [], terminals: [String] = [], known: Bool = true, controlsComputer: Bool = false) {
    self.agents = agents
    self.terminals = terminals
    self.known = known
    self.controlsComputer = controlsComputer
  }

  init(chats: [Chat], terminals: [TerminalInfo], known: Bool, controlsComputer: Bool) {
    self.init(
      agents: chats.filter { $0.status == .working || $0.activeRunID != nil || $0.needsYou }.map(\.title),
      terminals: terminals.filter { ["running", "starting"].contains($0.status) }.map(\.label),
      known: known, controlsComputer: controlsComputer)
  }

  @MainActor private func amount(_ count: Int, _ one: String, _ many: String) -> String? {
    count == 0 ? nil : NativeStrings.text(count == 1 ? one : many).replacingOccurrences(of: "%@", with: String(count))
  }

  @MainActor var summary: String {
    let parts = [amount(agents.count, "1 agent", "%@ agents"), amount(terminals.count, "1 terminal", "%@ terminals")]
      .compactMap { $0 }
    guard parts.count == 2 else { return parts.first ?? "" }
    return NativeStrings.text("%1 and %2").replacingOccurrences(of: "%1", with: parts[0])
      .replacingOccurrences(of: "%2", with: parts[1])
  }

  @MainActor var names: String {
    let all = agents + terminals
    var lines = all.prefix(3).map { "• " + ($0.count > 60 ? $0.prefix(59) + "…" : $0) }
    if all.count > 3 {
      lines.append(NativeStrings.text("and %@ more").replacingOccurrences(of: "%@", with: String(all.count - 3)))
    }
    return lines.joined(separator: "\n")
  }
}

@MainActor func quitAlert(_ style: Style, work: QuitWork = QuitWork(known: false), stopping: Bool = false) -> NSAlert {
  func text(_ source: String) -> String { NativeStrings.text(source) }
  let alert = NSAlert()
  alert.window.appearance = style.appearance
  let icon = ProviderLogo.image("fox-app", name: "Fox", ink: style.text, dark: style.dark)
  icon.size = NSSize(width: 64, height: 64)
  alert.icon = icon
  let busy = !work.agents.isEmpty || !work.terminals.isEmpty
  var lines = busy ? [work.names] : []
  if stopping {
    alert.messageText = busy ? text("Stop %@ and quit?").replacingOccurrences(of: "%@", with: work.summary)
      : text("Stop everything and quit?")
    if !busy { lines.append(text("Agents and terminals on this Mac end, and the local server shuts down.")) }
  } else {
    alert.messageText = busy ? text("Keep %@ working?").replacingOccurrences(of: "%@", with: work.summary) : text("Quit Fox?")
    if !busy {
      lines.append(text("Keep agents and terminals running in the background, or end local work and shut down the local server."))
    }
    if work.controlsComputer { lines.append(text("Agents cannot control this computer while Fox is closed.")) }
    lines.append(text("Fox remembers Keep working. You can change it in Settings, General."))
    alert.showsSuppressionButton = true
    alert.suppressionButton?.title = text("Do not ask again")
    alert.suppressionButton?.state = .off
  }
  alert.informativeText = lines.joined(separator: "\n\n")
  for title in (stopping ? [] : ["Keep working"]) + ["Stop everything", "Cancel"] { alert.addButton(withTitle: text(title)) }
  let main = alert.buttons[0], cancel = alert.buttons[alert.buttons.count - 1]
  main.keyEquivalent = "\r"
  main.isBordered = false
  main.contentTintColor = stopping ? style.canvas : style.onAccent
  if !stopping {
    alert.buttons[1].keyEquivalent = ""
    alert.buttons[1].hasDestructiveAction = true
    alert.buttons[1].contentTintColor = style.red
  }
  cancel.keyEquivalent = "\u{1b}"
  cancel.isBordered = false
  cancel.contentTintColor = style.muted
  for button in alert.buttons { button.controlSize = .large }
  alert.layout()
  let height = max(28, stopping ? 28 : alert.buttons[1].bounds.height)
  for button in [main, cancel] { button.heightAnchor.constraint(equalToConstant: height).isActive = true }
  alert.layout()
  main.wantsLayer = true
  main.layer?.backgroundColor = (stopping ? style.red.readable(on: [style.canvas]) : style.accent).cgColor
  main.layer?.cornerRadius = height / 2
  return alert
}

extension QuitAction {
  /// Keeping work is safe to repeat. Stopping it is repeated only when the person ticked the box.
  func remembered(ticked: Bool) -> QuitAction? {
    switch self {
    case .keep: .keep
    case .stop: ticked ? .stop : nil
    case .ask: nil
    }
  }
}

enum QuitStep: Equatable {
  case leave, keep, stop, ask, confirmStop

  static func next(_ action: QuitAction, mayStop: Bool, everything: Bool, work: QuitWork) -> Self {
    guard mayStop else { return .leave }
    if everything { return work.isEmpty ? .stop : .confirmStop }
    switch action {
    case .keep: return .keep
    case .stop: return .stop
    case .ask: return work.isEmpty ? .stop : .ask
    }
  }
}
