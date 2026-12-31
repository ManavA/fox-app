import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

/// FOX_ANSWER_PICTURES names the folder. Nothing opens on the screen.
@Suite(.serialized) struct AnswerPictures {
  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_ANSWER_PICTURES"] != nil))
  @MainActor func capture() async throws {
    let env = ProcessInfo.processInfo.environment
    let root = URL(filePath: try #require(env["FOX_ANSWER_PICTURES"]))
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let styles = (env["FOX_ANSWER_STYLES"] ?? "dark,light,mono,terminal,terminallight").split(separator: ",").map(String.init)
    let widths = (env["FOX_ANSWER_WIDTHS"] ?? "520,900,1203").split(separator: ",").compactMap { Double($0) }
    for name in styles {
      var preferences = Preferences()
      preferences.boringSidebarEnabled = false
      preferences.mode = name.hasSuffix("light") ? .light : .dark
      preferences.appLook = name.hasPrefix("terminal") ? .terminal : name == "mono" ? .monospace : .standard
      let window = LookFixture.Window(contentRect: NSRect(x: 0, y: 0, width: 1203, height: 860),
        styleMask: [.titled, .fullSizeContentView, .closable, .resizable], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      defer { window.close() }
      let workspace = try LookFixture.workspace(window, preferences)
      let chat = try #require(workspace.focused), style = workspace.s
      func shot(_ what: String, _ view: NSView) throws {
        view.layoutSubtreeIfNeeded()
        let rep = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(view.bounds.width * 2),
          pixelsHigh: Int(view.bounds.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
          isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        rep.size = view.bounds.size
        view.cacheDisplay(in: view.bounds, to: rep)
        try #require(rep.representation(using: .png, properties: [:])).write(to: root.appending(path: "\(name)-\(what).png"))
      }
      func alone(_ what: String, _ view: Surface, _ width: CGFloat, _ height: CGFloat) throws {
        let host = Surface(frame: NSRect(x: 0, y: 0, width: width + 24, height: height + 24))
        host.appearance = style.appearance
        host.paint(style.canvas)
        host.put(view, 12, 12, width, height)
        try shot(what, host)
        view.removeFromSuperview()
      }
      let long = Question(id: "long", text: "Which way should the route editor save a change that two people made at the same time?", choices: [
        .init(label: "Keep the newest change", value: "a", description: "The older one stays in the history, and both people see a short note about it."),
        .init(label: "Ask the second person", value: "b", description: "Nothing is lost, but the editor stops until somebody has answered."),
        .init(label: "Merge both by section, and mark every place where the two texts do not fit together", value: "c", description: nil),
        .init(label: "Let the agent decide", value: "d", description: nil),
      ], allowsText: true, multiple: false)
      let plan = ChatMessage(id: "plan", role: .assistant,
        text: "## Fix the distance function\n\n1. Reproduce the reversed coordinates.\n2. Update the function.\n3. Run the tests.",
        createdAt: .now, proposedPlan: true)
      for width in widths {
        window.setContentSize(NSSize(width: width, height: 860))
        workspace.layoutSubtreeIfNeeded()
        for (what, row) in [
          ("approval", Answers.approval("one", "pnpm test distance --run && git diff --stat")),
          ("warning", Answers.approval("two", "rm -rf build", warning: "This deletes files outside the project.")),
          ("question", Answers.question("three", [long])), ("plan", plan),
        ] {
          chat.acceptChatUpdate(.snapshot(LookFixture.short() + [row]))
          chat.refresh()
          workspace.layoutSubtreeIfNeeded()
          chat.transcript.scrollToEnd()
          if what == "question" { chat.composerRequest.toggleChoice("b") }
          try shot("\(what)-\(Int(width))", workspace)
        }
      }
      let view = WorkerApprovals(style, server: AnswerServer())
      view.observe(["Fix the map export", "Check the huts"].enumerated().map {
        Chat(id: "w\($0.offset)", projectID: "p", title: $0.element, status: .needsYou, updatedAt: .now)
      }, live: false)
      view.accept(.upsert(Answers.approval("a", at: 1)), worker: "w0")
      view.accept(.upsert(Answers.question("b", [long], at: 2)), worker: "w1")
      try alone("worker-approval", view, 640, view.card.height(for: 640))
      view.showNext()
      try alone("worker-question", view, 640, view.card.height(for: 640))

      let server = AnswerServer(["a": [Answers.approval("one", "pnpm test distance --run")]])
      let app = Application(server: server, live: false)
      defer { app.main.close() }
      app.workspace.apply(preferences)
      app.workspace.connected = true
      func item(_ id: String, _ title: String, _ status: ChatStatus, _ minutes: Double) -> Chat {
        var chat = Chat(id: id, projectID: "p", title: title, status: status, updatedAt: .now.addingTimeInterval(-minutes * 60))
        if status == .needsYou { chat.requestID = "one"; chat.requestAt = chat.updatedAt }
        return chat
      }
      app.workspace.update(ShellState(projects: [Project(id: "p", name: "trail-map", path: "/sample/trail-map")], chats: [
        item("a", "Fix the distance function", .needsYou, 12), item("b", "Check the hut list", .needsYou, 3),
        item("c", "Name the summit photos", .done, 40), item("d", "Plan the river route", .working, 1),
      ]))
      let list = AlertsList(app.workspace) { _ in }
      list.refresh()
      try await soon("request shown") { list.card.message != nil }
      list.appearance = style.appearance
      try shot("alerts", list)

      let work = QuitWork(agents: ["Fix the distance function", "Check the hut list", "Plan the river route"], terminals: ["Server"])
      for (what, stopping) in [("quit", false), ("quit-stop", true)] {
        let dialog = quitDialog(style, work: work, stopping: stopping) { _, _ in }
        try shot(what, try #require(dialog.panel.contentView))
      }
    }
  }
}
