import AppKit
import FoxTerm
import Testing

@testable import FoxKit
@testable import FoxMac

/// Offscreen pictures, made only when a folder is named.
@Suite(.serialized) @MainActor struct ParityPictures {
  nonisolated static let folder = ProcessInfo.processInfo.environment["FOX_PARITY_PICTURES"]

  final class Screen: TerminalSession {
    let pair = AsyncThrowingStream<TerminalEvent, Error>.makeStream()
    init(_ text: String) {
      pair.continuation.yield(.snapshot(Data(text.replacingOccurrences(of: "\n", with: "\r\n").utf8)))
    }
    func events() -> AsyncThrowingStream<TerminalEvent, Error> { pair.stream }
    func write(_ bytes: Data) async throws {}
    func resize(_ size: TerminalSize) async throws {}
  }

  static let program = """
    \u{1b}[2m╭──────────────────────────────────────────────╮
    │\u{1b}[0m \u{1b}[1m>_ Codex\u{1b}[0m                                     \u{1b}[2m│
    │\u{1b}[0m model:     gpt-5.4 medium                    \u{1b}[2m│
    │\u{1b}[0m directory: /sample/trail-map                 \u{1b}[2m│
    ╰──────────────────────────────────────────────╯\u{1b}[0m

    \u{1b}[36m›\u{1b}[0m Fix the distance function

    \u{1b}[2m•\u{1b}[0m distance.ts now uses Math.abs(a - b), so swapping
      the inputs gives the same distance.

    \u{1b}[32m✓\u{1b}[0m 4 assertions passed

    \u{1b}[36m›\u{1b}[0m 
    """

  static func each(_ run: @MainActor (String, MessageBox, @MainActor (String) throws -> Void) async throws -> Void) async throws {
    let root = URL(filePath: try #require(folder))
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    for name in ["light", "dark", "strong"] {
      for width in [900, 1203, 1920] {
        var preferences = Preferences()
        preferences.mode = name == "light" ? .light : .dark
        if name == "strong" { preferences.chooseTheme(try #require(Look.allCases.first { $0.id == "fox-synthwave" }), for: .dark) }
        let box = try MessageBox(preferences, width: CGFloat(width), height: 760)
        defer { box.window.close() }
        try await run(name, box) { part in
          box.settle()
          let view = box.workspace
          let rep = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
          view.cacheDisplay(in: view.bounds, to: rep)
          if let terminal = box.chat.program?.terminal, let pixels = terminal.offscreenBitmap() {
            let context = NSGraphicsContext(bitmapImageRep: rep)
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = context
            NSImage(cgImage: pixels, size: terminal.bounds.size).draw(in: NSRect(x: terminal.convert(NSPoint.zero, to: view).x,
              y: view.bounds.height - terminal.convert(terminal.bounds, to: view).maxY, width: terminal.bounds.width, height: terminal.bounds.height))
            NSGraphicsContext.restoreGraphicsState()
          }
          try #require(rep.representation(using: .png, properties: [:])).write(to: root.appending(path: "\(part)-\(name)-\(width).png"))
        }
      }
    }
  }

  @Test(.enabled(if: folder != nil)) func chatInItsProgram() async throws {
    try await Self.each { _, box, shot in
      try ChatProgramTests.open(box)
      try shot("program-notice")
      box.chat.showProgram()
      let view = try #require(box.chat.program)
      view.terminal.connect(Screen(Self.program))
      try await Task.sleep(for: .milliseconds(400))
      try shot("program")
      view.end()
      try shot("program-ended")
    }
  }

  @Test(.enabled(if: folder != nil)) func marksOfALongChat() async throws {
    try await Self.each { _, box, shot in
      box.chat.acceptChatUpdate(.snapshot(TranscriptMarksTests.long(24)))
      box.settle()
      box.chat.transcript.scrollToStart()
      try shot("marks-rest")
      let marks = box.chat.transcript.turnNavigation
      marks.activate(marks.marks.firstIndex { $0.kind == .files })
      try shot("marks-files")
      marks.activate(9)
      try shot("marks-prompt")
    }
  }

  @Test(.enabled(if: folder != nil)) func commentsInTheReview() async throws {
    let root = URL(filePath: try #require(Self.folder))
    for name in ["light", "dark", "strong"] {
      for width in [900, 1203, 1920] {
        let (app, panel, _) = try await ChangesReviewTests.stage(width: CGFloat(width))
        defer { app.main.close() }
        let w = app.workspace
        var preferences = w.p
        preferences.mode = name == "light" ? .light : .dark
        if name == "strong" { preferences.chooseTheme(try #require(Look.allCases.first { $0.id == "fox-synthwave" }), for: .dark) }
        func shot(_ part: String) throws {
          w.layoutSubtreeIfNeeded()
          let rep = try #require(w.bitmapImageRepForCachingDisplay(in: w.bounds))
          w.cacheDisplay(in: w.bounds, to: rep)
          try #require(rep.representation(using: .png, properties: [:])).write(to: root.appending(path: "\(part)-\(name)-\(width).png"))
        }
        try ChangesReviewTests.comment(panel, 11...12, "Sort by name.")
        panel.addCommentsToReview()
        let page = try #require(w.page as? PullRequestsPage)
        let view = try #require(page.details.first?.view as? PullRequestView)
        try await ChangesBarTests.settle { view.state.detail != nil && view.diff != nil }
        w.apply(preferences)
        try await ChangesBarTests.settle {
          let pages = w.page as? PullRequestsPage
          return (pages?.details.first?.view as? PullRequestView)?.diff?.files.isEmpty == false
        }
        try shot("review")
      }
    }
  }
}
