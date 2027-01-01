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
      terminals: terminals.filter { ["running", "starting"].contains($0.status) && $0.hasRunningSubprocess != false }.map(\.label),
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

enum QuitChoice { case keep, stop, cancel }

/// `answer` gets the choice and whether "Do not ask again" is ticked.
@MainActor func quitDialog(_ style: Style, work: QuitWork = QuitWork(known: false), stopping: Bool = false,
  answer: @escaping (QuitChoice, Bool) -> Void
) -> GeneralDialog {
  func text(_ source: String) -> String { NativeStrings.text(source) }
  let dialog = GeneralDialog(style, width: 460)
  let busy = !work.agents.isEmpty || !work.terminals.isEmpty
  dialog.icon("power", stopping ? .red : .blue)
  var ticked = false
  if stopping {
    dialog.note(busy ? text("Stop %@ and quit?").replacingOccurrences(of: "%@", with: work.summary)
      : "Stop everything and quit?", heading: true)
    dialog.note(busy ? work.names : "Agents and terminals on this Mac end, and the local server shuts down.")
  } else {
    dialog.note(busy ? text("Keep %@ working?").replacingOccurrences(of: "%@", with: work.summary) : "Quit Fox?", heading: true)
    dialog.note(busy ? work.names
      : "Keep agents and terminals running in the background, or end local work and shut down the local server.")
    if work.controlsComputer { dialog.note("Agents cannot control this computer while Fox is closed.") }
    dialog.note("Fox remembers Keep working. You can change it in Settings, General.")
    _ = dialog.option(text("Do not ask again"), detail: nil, on: false) { ticked = $0 }
  }
  let choices: [(String, QuitChoice)] = [("Cancel", .cancel), ("Stop everything", .stop)] + (stopping ? [] : [("Keep working", .keep)])
  for (title, choice) in choices {
    dialog.button(title, primary: choice == (stopping ? .stop : .keep), destructive: choice == .stop, footer: true) { [weak dialog] in
      dialog?.close()
      answer(choice, ticked)
    }
  }
  dialog.layout()
  return dialog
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
