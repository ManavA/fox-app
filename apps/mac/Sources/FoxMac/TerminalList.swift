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
  var terminalListCommands: [Command] { terminalListCommands(in: nil) }

  func terminalListLevel() -> Palette.Level {
    let states = TerminalInfo.ListState.allCases.map { state in
      Command("", state.words, next: { [weak self] in
        Palette.Level(prompt: "Search terminals…", commands: self?.terminalListCommands(in: state) ?? [])
      })
    }
    let status = Command("Terminals", "Status", icon: "line.3.horizontal.decrease", next: {
      Palette.Level(prompt: "Status", commands: states)
    })
    return Palette.Level(prompt: "Search terminals…", commands: [status] + terminalListCommands)
  }

  private func terminalListCommands(in filter: TerminalInfo.ListState?) -> [Command] {
    let chats = Dictionary(shell.chats.map { ($0.id, $0.title) }, uniquingKeysWith: { first, _ in first })
    let visible = terminals.filter { filter == nil || $0.listState == filter }
    let sorted = visible.enumerated().sorted { ($0.element.listState.rawValue, $0.offset) < ($1.element.listState.rawValue, $1.offset) }
    return sorted.map { _, info in
      let state = info.listState, words = NativeStrings.text(state.words)
      let computer = facts(for: info.threadId).name ?? ComputerID.computer(info.threadId) ?? NativeStrings.text("This computer")
      let chat = chats[info.threadId] ?? info.paneDetail
      let place = [words, chat == info.label ? "" : chat, computer].filter { !$0.isEmpty }
      return Command("Terminals", info.label, icon: "terminal", subtitle: place.joined(separator: " · "),
        searchTerms: [state.search, state.words, words, computer, info.cwd].joined(separator: " ")) { [weak self] in
        self?.resumeWorkspaceTerminal(chat: info.threadId, terminal: info.terminalId)
      }
    }
  }
}

/// Says who sets the size of a terminal that is open on two devices.
final class TerminalSizeNote: Surface {
  let words: NSTextField, button: ActionButton
  var failed = false { didSet { write() } }

  func allowTakeover(blockedBy reason: String?) {
    let allowed = reason == nil
    button.isEnabled = allowed
    button.toolTip = reason ?? button.title
    button.setAccessibilityHelp(reason)
    toolTip = reason
    setAccessibilityHelp(reason)
    if !allowed && failed { failed = false }
  }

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
    let full = ceil(words.intrinsicContentSize.width) + actionWidth + 30
    return min(most, full)
  }

  private var actionWidth: CGFloat { ceil(button.intrinsicContentSize.width) + 12 }

  override func layout() {
    super.layout()
    let action = actionWidth, tall = ceil(words.intrinsicContentSize.height)
    put(words, 10, floor((bounds.height - tall) / 2), max(0, bounds.width - action - 18), tall)
    put(button, bounds.width - action - 3, 2, action, bounds.height - 4)
  }
}
