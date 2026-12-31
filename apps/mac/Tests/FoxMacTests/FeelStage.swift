import AppKit
import FoxTerm
import QuartzCore
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor final class FeelStage {
  let app: Application
  let window: NSWindow
  var w: Workspace { app.workspace }
  let chats: [Chat]
  let tab: String
  let terminals = (1...4).map { Pane.terminal("chat-1", "terminal-\($0)") }
  private var printers = [FeelPrinter]()

  init(width: CGFloat = 1280, height: CGFloat = 800, tabs count: Int = 4, rows: Int = 40, look: Look = .fox,
    mode: Mode = .dark) throws
  {
    NSApplication.shared.setActivationPolicy(.prohibited)
    window = FeelWindow(contentRect: NSRect(x: 0, y: 0, width: width, height: height),
      styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    app = Application(server: WorkspacePictureServer(), live: false, window: window)
    let projects = [Project(id: "trail", name: "trail-map", path: "/sample/trail-map"),
      Project(id: "notes", name: "field-notes", path: "/sample/field-notes")]
    let titles = ["Fix the distance function", "Review trail labels", "Check elevation", "Update route notes"]
    let date = Date.now.addingTimeInterval(-7200)
    chats = (1...max(count, 4) + 1).map { index in
      Chat(id: "chat-\(index)", projectID: index % 3 == 0 ? "notes" : "trail",
        title: titles[(index - 1) % 4] + (index > 4 ? " \(index)" : ""),
        status: index == 2 ? .working : .idle, updatedAt: date.addingTimeInterval(Double(-index)),
        model: .init(instanceId: "codex", model: "gpt-5.4"))
    }
    let w = app.workspace
    w.providers = [.init(status: "ready", instanceId: "codex", driver: "codex", displayName: "Codex",
      models: [.init(slug: "gpt-5.4", name: "GPT-5.4", capabilities: nil)])]
    var p = w.p
    p.look = look
    p.mode = mode
    w.apply(p)
    w.update(.init(projects: projects, chats: chats))
    w.terminals = try JSONDecoder().decode([TerminalInfo].self, from: JSONSerialization.data(withJSONObject: (1...4).map {
      ["threadId": "chat-1", "terminalId": "terminal-\($0)", "cwd": "/sample/trail-map", "label": "Terminal \($0)", "status": "running"]
    }))
    w.tabs = Tabs()
    let ids = chats.prefix(count).map { w.tabs.open($0.id) }
    tab = ids[0]
    w.tabs.active = tab
    w.displayTab()
    w.layoutSubtreeIfNeeded()
    fill("chat-1", rows)
    w.displayIfNeeded()
    CATransaction.flush()
  }

  var side: Pane { .chat(chats[chats.count - 1].id) }
  func split() {
    w.showPanel(side)
    fill(side.chatID ?? "", 6)
  }

  func close() {
    for printer in printers { printer.stop() }
    for host in w.panes.values { (host.content as? TerminalView)?.disconnect() }
    window.close()
  }

  func chat(_ id: String) -> Conversation? { w.panes[.chat(id)]?.content as? Conversation }

  func fill(_ id: String, _ rows: Int) {
    let sample = ThemePictures.comparisonChat(at: .now)
    let messages = (0..<rows).map { index in
      ChatMessage(id: "\(id)-\(index)", role: sample[index % 2].role, text: sample[index % 2].text, createdAt: .now)
    }
    chat(id)?.acceptChatUpdate(.snapshot(messages))
    w.layoutSubtreeIfNeeded()
  }

  func answer(_ text: String, id: String = "stream", chat target: String = "chat-1") {
    var row = ChatMessage(id: id, role: .assistant, text: text, createdAt: .now)
    row.streaming = true
    chat(target)?.acceptChatUpdate(.upsert(row))
  }

  func openTerminals(_ count: Int = 4, printing: Bool = false) {
    var group = Layout.pane(terminals[count - 1])
    for index in (0..<(count - 1)).reversed() {
      group = .split(UUID(), true, 1 / Double(count - index), .pane(terminals[index]), group)
    }
    w.tabs.replace(tab, with: .split(UUID(), false, 0.6, .pane(.chat("chat-1")), group))
    w.displayTab()
    w.layoutSubtreeIfNeeded()
    for pane in terminals.prefix(count) {
      let printer = FeelPrinter(running: printing)
      printers.append(printer)
      (w.panes[pane]?.content as? TerminalView)?.connect(printer)
    }
  }
}

final class FeelWindow: NSWindow {
  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }
  override func orderFront(_ sender: Any?) {}
  override func makeKeyAndOrderFront(_ sender: Any?) {}
  override func orderFrontRegardless() {}
}

final class FeelPrinter: TerminalSession, @unchecked Sendable {
  private let stream = AsyncThrowingStream<TerminalEvent, Error>.makeStream()
  private var task: Task<Void, Never>?
  init(running: Bool) {
    stream.continuation.yield(.snapshot(Data("trail-map % git status --short\r\n M distance.ts\r\ntrail-map % ".utf8)))
    guard running else { return }
    task = Task.detached { [continuation = stream.continuation] in
      var line = 0
      while !Task.isCancelled {
        let text = (0..<20).map { "\u{1b}[3\($0 % 7 + 1)mline \(line + $0)\u{1b}[0m compiled distance.ts without errors\r\n" }.joined()
        line += 20
        continuation.yield(.output(Data(text.utf8)))
        try? await Task.sleep(for: .milliseconds(16))
      }
    }
  }
  func stop() { task?.cancel(); stream.continuation.finish() }
  func events() -> AsyncThrowingStream<TerminalEvent, Error> { stream.stream }
  func write(_ bytes: Data) async throws {}
  func resize(_ size: TerminalSize) async throws {}
}

@MainActor enum FeelFilm {
  // Puts every layer where it is on screen, so that drawing clips once, as the window server does.
  private static func still(_ root: CALayer, _ draw: () -> Void) {
    var undo = [() -> Void]()
    func walk(_ layer: CALayer) {
      if layer.animationKeys()?.isEmpty == false, let shown = layer.presentation() {
        let paths = ["position", "bounds", "opacity", "transform", "zPosition", "backgroundColor", "borderColor", "shadowOpacity",
          "shadowRadius"]
        let values = paths.map { layer.value(forKey: $0) }
        undo.append { zip(paths, values).forEach { layer.setValue($1, forKey: $0) } }
        paths.forEach { layer.setValue(shown.value(forKey: $0), forKey: $0) }
      }
      layer.sublayers?.forEach(walk)
      if let order = layer.sublayers, order.contains(where: { $0.zPosition != order[0].zPosition }) {
        undo.append { layer.sublayers = order }
        layer.sublayers = order.enumerated().sorted { ($0.element.zPosition, $0.offset) < ($1.element.zPosition, $1.offset) }.map(\.element)
      }
    }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    walk(root)
    draw()
    undo.reversed().forEach { $0() }
    CATransaction.commit()
  }

  static func strip(_ frames: [CGImage]) -> CGImage? {
    guard let first = frames.first else { return nil }
    let (width, height) = (first.width, first.height)
    guard let context = CGContext(data: nil, width: width * 2 + 8, height: (height + 8) * 3, bitsPerComponent: 8,
      bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
    for (index, frame) in frames.enumerated() {
      context.draw(frame, in: CGRect(x: index % 2 * (width + 8), y: (2 - index / 2) * (height + 8), width: width, height: height))
    }
    return context.makeImage()
  }

  static func picture(_ view: NSView, scale: CGFloat = 1) -> CGImage? {
    guard let root = view.layer else { return nil }
    let size = view.bounds.size
    guard let context = CGContext(data: nil, width: Int(size.width * scale), height: Int(size.height * scale),
      bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
    context.scaleBy(x: scale, y: scale)
    if root.contentsAreFlipped() {
      context.translateBy(x: 0, y: size.height)
      context.scaleBy(x: 1, y: -1)
    }
    still(root) { root.render(in: context) }
    return context.makeImage()
  }
}
