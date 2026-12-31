import AppKit
import CryptoKit
import FoxTerm
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor private final class StillWindow: NSWindow {
  override var backingScaleFactor: CGFloat { 2 }
  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }
}

/// Draws the window with three computers into files. No window is shown.
@Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["FOX_COMPUTER_PICTURES"] != nil))
@MainActor struct ComputersPictures {
  @Test(.timeLimit(.minutes(5))) func capture() async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let folder = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_COMPUTER_PICTURES"]))
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    #if FOX_STORE
      let edition = "store"
    #else
      let edition = "direct"
    #endif
    let servers = [try await ComputerServer("studio", "Studio"), try await ComputerServer("laptop", "Laptop"),
      try await ComputerServer("cabin", "Cabin")]
    defer { servers.forEach { $0.stop() } }
    let suite = "FoxComputersPictures." + UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let window = StillWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 820),
      styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let home = try servers[0].client()
    let app = Application(server: home, window: window,
      destination: Destination(base: servers[0].base, environmentID: "studio", local: false),
      workspaceKey: SymmetricKey(size: .bits256), defaults: defaults)
    app.start(hidden: true)
    let states = Task { for await state in home.connection() { app.connection(state) } }
    defer { states.cancel(); app.computers.forEach { $0.detach() }; app.shellTask?.cancel(); app.terminalTask?.cancel(); window.close() }
    for (index, id) in [(1, "laptop"), (2, "cabin")] {
      let server = try servers[index].client()
      app.addComputer(Destination(base: servers[index].base, environmentID: id, local: false)) { server }
    }
    let w = app.workspace
    func wait(_ check: () -> Bool) async throws {
      for _ in 0..<400 where !check() { try await Task.sleep(for: .milliseconds(25)) }
      let summary = "\(w.connected) \(w.shell.chats.count) " + app.computers.map { "\($0.id) \($0.label) \($0.current)" }.joined(separator: ", ")
      try #require(check(), "\(summary)")
    }
    try await wait { w.connected && w.shell.chats.count == 9 && app.computers.allSatisfy(\.current) }
    app.renameComputer("studio", "Studio")
    let cabin = ComputerID.join("cabin", "chat-2")
    let cabinTerminal = ComputerID.join("cabin", "chat-1")
    w.open(cabinTerminal)
    w.showPanel(.terminal(cabinTerminal, "one"))
    try await Task.sleep(for: .milliseconds(900))
    w.open(cabin)
    try await wait { w.focused?.composerRequest.message != nil }
    try await Task.sleep(for: .milliseconds(600))
    try await servers[2].ask("drop")
    try await wait { !app.computers[1].facts.connected }

    func shot(_ name: String) async throws {
      try await Task.sleep(for: .milliseconds(500))
      w.layoutSubtreeIfNeeded()
      let size = w.bounds.size
      let image = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width * 2),
        pixelsHigh: Int(size.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
        colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 32))
      image.size = size
      w.cacheDisplay(in: w.bounds, to: image)
      NSGraphicsContext.saveGraphicsState()
      NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: image)
      for host in w.panes.values where !host.isHidden {
        guard let terminal = host.content as? TerminalView, let pixels = terminal.offscreenBitmap() else { continue }
        var rect = terminal.convert(terminal.bounds, to: w)
        if w.isFlipped { rect.origin.y = size.height - rect.maxY }
        NSImage(cgImage: pixels, size: rect.size).draw(in: rect)
      }
      NSGraphicsContext.restoreGraphicsState()
      try #require(image.representation(using: .png, properties: [:]))
        .write(to: folder.appending(path: "\(edition)-\(name).png"))
    }
    func look(_ look: Look, _ mode: Mode) {
      var preferences = w.p
      preferences.look = look
      preferences.mode = mode
      w.apply(preferences)
    }
    let far = ComputerID.join("laptop", "chat-1")
    w.open("chat-1")
    w.showPanel(.chat(far))
    let other = try #require(Look(rawValue: "fox-nord"))
    for (name, theme, mode) in [("dark", Look(rawValue: "fox-default")!, Mode.dark), ("light", Look(rawValue: "fox-default")!, .light), ("other", other, .dark)] {
      look(theme, mode)
      for width in [800, 1280, 1920] {
        window.setContentSize(NSSize(width: width, height: width == 1920 ? 1080 : 820))
        try await shot("\(name)-\(width)")
      }
    }
    look(Look(rawValue: "fox-default")!, .dark)
    window.setContentSize(NSSize(width: 1280, height: 820))
    w.askWhereToRun()
    w.palette?.paint(w.s.panel, 14, w.s.line)
    try await shot("where-to-run")
    w.hidePalette()

    w.open(cabin)
    w.focused?.replaceComposerPrompt("Ask for the snow report before Friday")
    try await shot("lost-connection")

    w.open("chat-2")
    w.showPanel(.terminal("chat-2", "one"))
    w.showPanel(.terminal(ComputerID.join("laptop", "chat-2"), "one"), down: true)
    try await shot("terminals")
    w.open(cabinTerminal)
    try await shot("terminal-offline")

    let settings = Settings(w)
    settings.frame = NSRect(x: 0, y: 0, width: 1000, height: 720)
    window.contentView = settings
    settings.select(.computers)
    try await Task.sleep(for: .milliseconds(800))
    settings.layoutSubtreeIfNeeded()
    let page = try #require(settings.bitmapImageRepForCachingDisplay(in: settings.bounds))
    settings.cacheDisplay(in: settings.bounds, to: page)
    try #require(page.representation(using: .png, properties: [:])).write(to: folder.appending(path: "\(edition)-settings.png"))
  }
}
