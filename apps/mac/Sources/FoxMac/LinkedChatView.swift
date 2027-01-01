import AppKit
import FoxKit

/// A chat on a computer that is not added here, read through the one that is linked to it.
final class LinkedChatView: Surface {
  static var show: (NSWindow) -> Void = {
    $0.center()
    $0.makeKeyAndOrderFront(nil)
  }
  private(set) var transcript: Transcript
  let note: NSTextField
  private let rule = Surface()
  private let server: RemoteServer
  private let chat, environment, helper: String
  private var place: String?
  private var reading: Task<Void, Never>?
  private let retry: SoftButton

  init(_ style: Style, _ server: RemoteServer, chat: String, environment: String, place: String?, helper: String) {
    self.server = server
    self.chat = chat
    self.environment = environment
    self.place = place
    self.helper = helper
    transcript = Transcript(style)
    note = style.softLabel("", 12, muted: true, wraps: true)
    retry = SoftButton(NativeStrings.text("Retry"), .second, style: style, height: 24) {}
    super.init(frame: .zero)
    paint(style.canvas)
    rule.paint(style.softLine)
    subviews = [transcript, note, retry, rule]
    retry.isHidden = true
    retry.run = { [weak self] in self?.read() }
    transcript.openLink = { link, _ in if case .web(let url) = link { Outside.open(url) } }
    read()
  }
  required init?(coder: NSCoder) { fatalError() }
  deinit { reading?.cancel() }

  /// The same chat in a new look.
  func again(_ style: Style) -> LinkedChatView {
    LinkedChatView(style, server, chat: chat, environment: environment, place: place, helper: helper)
  }

  private func say(_ problem: String? = nil) {
    note.stringValue = problem ?? NativeStrings.format("Read only. This chat is on %1$@, shown through %2$@.",
      place ?? NativeStrings.text("another computer"), helper)
    retry.isHidden = problem == nil
    needsLayout = true
  }

  func read() {
    reading?.cancel()
    say()
    reading = Task { [weak self, server, chat, environment] in
      if self?.place == nil, let name = try? await server.linkedComputers()[environment] {
        self?.place = name
        self?.say()
      }
      do {
        for try await event in server.linkedChat(chat, on: environment) {
          guard let self, !Task.isCancelled else { return }
          switch event {
          case .title(let title): window?.title = title
          case .change(let change): transcript.accept(change)
          }
        }
      } catch {
        if !Task.isCancelled { self?.say(NativeStrings.format("Could not read this chat: %@", settingsRefusal(error))) }
      }
    }
  }

  override func layout() {
    super.layout()
    let button = retry.isHidden ? 0 : retry.intrinsicContentSize.width + 12
    let width = max(80, bounds.width - 32 - button)
    let tall = ceil(note.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: width, height: 200)).height ?? 17)
    let head = max(40, tall + 22)
    put(note, 16, floor((head - tall) / 2), width, tall)
    put(retry, bounds.width - 16 - button + 12, floor((head - 24) / 2), max(0, button - 12), 24)
    put(rule, 0, head - 1, bounds.width, 1)
    put(transcript, 0, head, bounds.width, max(0, bounds.height - head))
  }
}

extension Workspace {
  /// Shows a chat of a computer that is not added, when the computer of `source` may know it.
  func readLinkedChat(_ chat: String, on environment: String, from source: String?, title: String? = nil, place: String? = nil) {
    guard let remote = server(for: source) as? RemoteServer, facts(for: source).connected else {
      report("Connect to a computer first.")
      return
    }
    let helper = computer(for: source)?.name ?? facts(for: source).serverInfo?.name ?? NativeStrings.text("This computer")
    let view = LinkedChatView(s, remote, chat: chat, environment: environment, place: place, helper: helper)
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 760, height: 720),
      styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.contentMinSize = NSSize(width: 420, height: 360)
    window.appearanceSource = self.window
    window.title = title ?? NativeStrings.text("Linked chat")
    window.contentView = view
    pairedChats.removeAll { !$0.isVisible }
    pairedChats.append(window)
    LinkedChatView.show(window)
  }
}
