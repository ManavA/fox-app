import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["FOX_SEVEN_PICTURES"] != nil)) @MainActor struct DailyPictures {
  static let language = ProcessInfo.processInfo.environment["FOX_TOUR_LANGUAGE"]

  static func save(_ view: NSView, _ name: String) throws {
    let folder = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_SEVEN_PICTURES"]))
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let size = view.bounds.size
    let image = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width * 2), pixelsHigh: Int(size.height * 2),
      bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 32))
    image.size = size
    view.cacheDisplay(in: view.bounds, to: image)
    try #require(image.representation(using: .png, properties: [:])).write(to: folder.appending(path: name + "-" + (language ?? "en") + ".png"))
  }

  static func stage(_ mode: Mode, _ size: NSSize, _ server: any FoxServer) throws -> Application {
    let app = Application(server: server, live: false)
    app.main.setContentSize(size)
    var look = Preferences()
    look.mode = mode
    look.language = language
    app.workspace.apply(look)
    app.workspace.connected = true
    app.workspace.workspaceCapabilities = try JSONDecoder().decode(WorkspaceCapabilities.self, from: Data(
      #"{"queueJoin":true,"savedPrompts":true,"scheduledTaskWhenAsleep":true,"scheduledTaskCheckChoice":true}"#.utf8))
    app.workspace.update(ShellState(projects: [Project(id: "p", name: "trail-map", path: "/sample/trail-map")],
      chats: [Chat(id: "a", projectID: "p", title: "New map", status: .idle, updatedAt: .now)]))
    app.workspace.open("a")
    return app
  }

  @Test func queue() throws {
    NativeStrings.choice = Self.language
    defer { NativeStrings.choice = nil }
    for (mode, tone, width) in [(Mode.light, "light", 1100.0), (.dark, "dark", 1100), (.light, "small", 700)] {
      func row(_ id: String, _ text: String, _ place: Int, held: String? = nil, joined: Bool = false) -> ChatMessage {
        var row = ChatMessage(id: id, role: .user, text: text, createdAt: .now, runID: "r" + id, state: .queued)
        row.queue = QueuedTurn(place: place, held: held != nil, heldReason: held, joined: joined, joinKey: "m")
        return row
      }
      let app = try Self.stage(mode, NSSize(width: width, height: 520), AnswerServer())
      let chat = try #require(app.workspace.focused)
      chat.acceptChatUpdate(.snapshot([row("a", "Update the labels in the legend. Then add a test for it.", 1, held: "stopped", joined: true),
        row("b", "Write down which label is used where.", 2), row("c", "Run the checks.", 3)]))
      app.workspace.layoutSubtreeIfNeeded()
      chat.queueList.subviews.compactMap { $0 as? QueueRow }[2].point(true)
      app.workspace.layoutSubtreeIfNeeded()
      try Self.save(app.workspace, "queue-" + tone)
    }
  }
}
