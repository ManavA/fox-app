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
  private let retry, earlier: SoftButton
  private var historyTask: Task<Void, Never>?
  private var snapshotCursor: String?
  private var historyCursor: String?
  private var older = [ChatMessage]()

  init(_ style: Style, _ server: RemoteServer, chat: String, environment: String, place: String?, helper: String) {
    self.server = server
    self.chat = chat
    self.environment = environment
    self.place = place
    self.helper = helper
    transcript = Transcript(style)
    note = style.softLabel("", 12, muted: true, wraps: true)
    retry = SoftButton(NativeStrings.text("Retry"), .second, style: style, height: 24) {}
    earlier = SoftButton(NativeStrings.text("Load Earlier"), .second, style: style, height: 24) {}
    super.init(frame: .zero)
    paint(style.canvas)
    rule.paint(style.softLine)
    subviews = [transcript, note, retry, earlier, rule]
    retry.isHidden = true
    earlier.isHidden = true
    earlier.run = { [weak self] in self?.loadEarlier() }
    retry.run = { [weak self] in self?.read() }
    transcript.openLink = { link, _ in if case .web(let url) = link { Outside.open(url) } }
    read()
  }
  required init?(coder: NSCoder) { fatalError() }
  deinit { reading?.cancel(); historyTask?.cancel() }

  func stop() {
    reading?.cancel()
    historyTask?.cancel()
  }

  /// The same chat in a new look.
  func again(_ style: Style) -> LinkedChatView {
    let next = LinkedChatView(style, server, chat: chat, environment: environment, place: place, helper: helper)
    next.older = older
    next.snapshotCursor = snapshotCursor
    next.historyCursor = historyCursor
    return next
  }

  private func loadEarlier() {
    guard historyTask == nil, let cursor = historyCursor else { return }
    earlier.isEnabled = false
    historyTask = Task { [weak self, server, chat, environment] in
      do {
        let page = try await server.linkedChatHistory(chat, on: environment, before: cursor)
        guard let self, !Task.isCancelled else { return }
        transcript.flush()
        let shown = Set(transcript.items.map(\.id))
        let added = page.rows.filter { !shown.contains($0.id) }
        older.insert(contentsOf: added, at: 0)
        transcript.accept(.snapshot(added + transcript.items))
        historyCursor = page.nextCursor == cursor ? nil : page.nextCursor
        say()
      } catch {
        guard let self, !Task.isCancelled else { return }
        note.stringValue = NativeStrings.text("Could not load earlier messages.")
        needsLayout = true
      }
      self?.historyTask = nil
      self?.earlier.isEnabled = true
    }
  }

  private func say(_ problem: String? = nil) {
    note.stringValue = problem ?? NativeStrings.format("Read only. This chat is on %1$@, shown through %2$@.",
      place ?? NativeStrings.text("another computer"), helper)
    retry.isHidden = problem == nil
    earlier.isHidden = problem != nil || historyCursor == nil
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
      guard !Task.isCancelled else { return }
      do {
        for try await event in server.linkedChat(chat, on: environment) {
          guard let self, !Task.isCancelled else { return }
          switch event {
          case .title(let title):
            if let window { ScreenMask.title(title, in: window) }
          case .history(let cursor):
            if cursor != snapshotCursor {
              historyTask?.cancel()
              historyTask = nil
              earlier.isEnabled = true
              older.removeAll()
              snapshotCursor = cursor
              historyCursor = cursor
            }
            say()
          case .change(.snapshot(let rows)):
            let live = Set(rows.map(\.id))
            transcript.accept(.snapshot(older.filter { !live.contains($0.id) } + rows))
          case .change(let change): transcript.accept(change)
          }
        }
      } catch {
        guard let self, !Task.isCancelled else { return }
        historyTask?.cancel()
        historyTask = nil
        earlier.isEnabled = true
        say(NativeStrings.format("Could not read this chat: %@", settingsRefusal(error)))
      }
    }
  }

  override func layout() {
    super.layout()
    let control = retry.isHidden ? earlier : retry
    let button = control.isHidden ? 0 : control.intrinsicContentSize.width + 12
    let width = max(80, bounds.width - 32 - button)
    let tall = ceil(note.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: width, height: 200)).height ?? 17)
    let head = max(40, tall + 22)
    put(note, 16, floor((head - tall) / 2), width, tall)
    put(control, bounds.width - 16 - button + 12, floor((head - 24) / 2), max(0, button - 12), 24)
    put(rule, 0, head - 1, bounds.width, 1)
    put(transcript, 0, head, bounds.width, max(0, bounds.height - head))
  }
}

private final class LinkedChatWindow: NSWindow, NSWindowDelegate {
  var didClose: ((NSWindow) -> Void)?

  func windowWillClose(_ notification: Notification) {
    (contentView as? LinkedChatView)?.stop()
    didClose?(self)
  }
}

extension Workspace {
  /// Shows a chat of a computer that is not added, when the computer of `source` may know it.
  func readLinkedChat(_ chat: String, on environment: String, from source: String?, title: String? = nil, place: String? = nil) {
    guard let remote = linkedReaderServer(from: source) else {
      report("Connect to a computer first.")
      return
    }
    showLinkedChat(chat, on: environment, via: remote, helper: linkedReaderName(from: source), title: title, place: place)
  }

  func linkedReaderServer(from source: String?) -> RemoteServer? {
    guard facts(for: source).connected else { return nil }
    if ComputerID.computer(source) != nil { return computer(for: source)?.server as? RemoteServer }
    return server as? RemoteServer
  }

  func linkedReaderName(from source: String?) -> String {
    let facts = facts(for: source)
    return computer(for: source)?.name ?? facts.serverInfo?.name ?? facts.name ?? NativeStrings.text("This computer")
  }

  func showLinkedChat(_ chat: String, on environment: String, via remote: RemoteServer, helper: String,
    title: String?, place: String?
  ) {
    let view = LinkedChatView(s, remote, chat: chat, environment: environment, place: place, helper: helper)
    let window = LinkedChatWindow(contentRect: NSRect(x: 0, y: 0, width: 760, height: 720),
      styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.contentMinSize = NSSize(width: 420, height: 360)
    window.appearanceSource = self.window
    ScreenMask.title(title ?? NativeStrings.text("Linked chat"), in: window)
    window.contentView = view
    window.delegate = window
    window.didClose = { [weak self] closed in self?.pairedChats.removeAll { $0 === closed } }
    pairedChats.append(window)
    LinkedChatView.show(window)
  }
}
