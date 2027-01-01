import AppKit
import FoxKit
import FoxTerm

extension TerminalInfo {
  enum ListState: Int, CaseIterable {
    case blocked, done, working, idle, closed
    var words: String { ["Needs you", "Done", "Working", "Idle", "Closed"][rawValue] }
    var search: String { ["blocked waiting attention error", "finished result", "running busy", "free", "exited ended"][rawValue] }
  }

  var listState: ListState {
    switch programStatus?.state ?? notice?.kind {
    case "blocked", "error", "bell", "message": return .blocked
    case "done": return .done
    case "working": return .working
    default: break
    }
    if status != "running" && status != "starting" { return .closed }
    return hasRunningSubprocess == true && agent == nil ? .working : .idle
  }
}

extension Workspace {
  /// Every terminal with its state, chat and computer. Those that need the person come first.
  var terminalListCommands: [Command] {
    let chats = Dictionary(shell.chats.map { ($0.id, $0.title) }, uniquingKeysWith: { first, _ in first })
    let sorted = terminals.enumerated().sorted { ($0.element.listState.rawValue, $0.offset) < ($1.element.listState.rawValue, $1.offset) }
    return sorted.map { _, info in
      let state = info.listState, words = NativeStrings.text(state.words)
      let computer = markStyle(for: info.threadId)?.name
      let place = [words, chats[info.threadId] ?? info.paneDetail, computer].compactMap { $0 }.filter { !$0.isEmpty && $0 != info.label }
      return Command("Terminals", info.label, icon: "terminal", subtitle: place.joined(separator: " · "),
        searchTerms: [state.search, state.words, words, computer ?? "", info.cwd].joined(separator: " ")) { [weak self] in
        self?.resumeWorkspaceTerminal(chat: info.threadId, terminal: info.terminalId)
      }
    }
  }
}

/// Says who sets the size of a terminal that is open on two devices.
final class TerminalSizeNote: Surface {
  let words: NSTextField, button: ActionButton
  var failed = false { didSet { write() } }

  init(_ s: Style, take: @escaping () -> Void) {
    words = s.label("", -2, s.text)
    button = s.button(NativeStrings.text("Use my size"), nil, take)
    super.init(frame: .zero)
    paint(s.panel, s.corner(7), s.line)
    subviews = [words, button]
    setAccessibilityRole(.group)
    write()
  }
  required init?(coder: NSCoder) { fatalError() }

  private func write() {
    words.stringValue = NativeStrings.text(failed ? "The size did not change. Try again." : "Another device sets the size.")
    setAccessibilityLabel(words.stringValue)
    needsLayout = true
    superview?.needsLayout = true
  }

  func width(_ most: CGFloat) -> CGFloat {
    let full = ceil(words.intrinsicContentSize.width) + ceil(button.intrinsicContentSize.width) + 42
    return min(most, full)
  }

  override func layout() {
    super.layout()
    let action = ceil(button.intrinsicContentSize.width) + 12, tall = ceil(words.intrinsicContentSize.height)
    put(words, 10, floor((bounds.height - tall) / 2), max(0, bounds.width - action - 18), tall)
    put(button, bounds.width - action - 3, 2, action, bounds.height - 4)
  }
}
