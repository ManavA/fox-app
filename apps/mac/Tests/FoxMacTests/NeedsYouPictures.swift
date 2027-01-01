import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["FOX_SEVEN_PICTURES"] != nil)) @MainActor struct NeedsYouPictures {
  @Test func list() async throws {
    let folder = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_SEVEN_PICTURES"]))
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let language = ProcessInfo.processInfo.environment["FOX_TOUR_LANGUAGE"]
    NativeStrings.choice = language
    defer { NativeStrings.choice = nil }
    for (mode, tone) in [(Mode.light, "light"), (.dark, "dark")] {
      var plan = ChatMessage(id: "m", role: .assistant, text: "# Price list\n\n1. Read the new prices.\n2. Change the list.\n3. Run the checks.", createdAt: .now)
      plan.proposedPlan = true
      plan.planID = "p1"
      let server = AnswerServer(["plan": [plan], "ask": [Answers.approval("one")]])
      let app = Application(server: server, live: false)
      app.main.setContentSize(NSSize(width: 1000, height: 640))
      var look = Preferences()
      look.mode = mode
      look.language = language
      app.workspace.apply(look)
      app.workspace.connected = true
      func chat(_ id: String, _ title: String, _ need: Need, parent: String? = nil, request: String? = nil, kind: String? = nil) -> Chat {
        var chat = Chat(id: id, projectID: "p", title: title, status: .needsYou, updatedAt: .now, parentID: parent)
        chat.need = need
        chat.requestID = request
        chat.pendingRequestKind = kind
        chat.pendingSummary = request == nil ? nil : "make check"
        chat.failed = need.reason == .failed || need.reason == .limit ? true : nil
        return chat
      }
      func ago(_ minutes: Double) -> Date { .now.addingTimeInterval(-60 * minutes) }
      app.workspace.update(ShellState(projects: [Project(id: "p", name: "trail-map", path: "/sample/trail-map")], chats: [
        Chat(id: "lead", projectID: "p", title: "New map", status: .working, updatedAt: .now),
        chat("plan", "Price list", Need(.plan, since: ago(190))),
        chat("ask", "Tests", Need(.permission, since: ago(42)), parent: "lead", request: "one", kind: "command"),
        chat("guest", "Help desk", Need(.guest, since: ago(12))),
        chat("away", "Release notes", Need(.permission, since: ago(9), detail: "Notes", computer: "Studio")),
        chat("failed", "Weekly report", Need(.failed, since: ago(5), detail: "The disk is full.")),
        chat("limit", "Translations", Need(.limit, since: ago(3)))]))
      for expanded in ["plan", "ask"] {
        let list = AlertsList(app.workspace, onlyNeeds: true) { _ in }
        list.appearance = app.workspace.s.appearance
        list.refresh()
        if expanded != "plan" { list.activate(expanded) }
        try await soon("card") { list.card.message != nil }
        list.frame.size = NSSize(width: AlertsList.width, height: list.fullHeight)
        list.layoutSubtreeIfNeeded()
        try shot(list, folder.appending(path: "needs-\(expanded)-\(tone)-\(language ?? "en").png"))
      }
      app.workspace.layoutSubtreeIfNeeded()
      try shot(app.workspace, folder.appending(path: "window-\(tone)-\(language ?? "en").png"))
    }
  }

  private func shot(_ view: NSView, _ file: URL) throws {
    let size = view.bounds.size
    let image = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width * 2), pixelsHigh: Int(size.height * 2),
      bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 32))
    image.size = size
    view.cacheDisplay(in: view.bounds, to: image)
    try #require(image.representation(using: .png, properties: [:])).write(to: file)
  }
}
