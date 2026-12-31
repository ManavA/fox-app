import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor private final class LandingWindow: NSWindow {
  override var backingScaleFactor: CGFloat { 2 }
  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }
}

/// Draws Changes and Files into files. No window is shown.
@Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["FOX_LANDING_PICTURES"] != nil))
@MainActor struct LandingPictures {
  private func save(_ view: NSView, _ name: String) throws {
    let folder = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_LANDING_PICTURES"]))
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    view.layoutSubtreeIfNeeded()
    let size = view.bounds.size
    let image = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width * 2),
      pixelsHigh: Int(size.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
      colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 32))
    image.size = size
    view.cacheDisplay(in: view.bounds, to: image)
    try #require(image.representation(using: .png, properties: [:])).write(to: folder.appending(path: name + ".png"))
  }

  @Test(.timeLimit(.minutes(8)), arguments: [("light", 1203.0), ("dark", 900.0), ("terminal", 1203.0), ("mono", 1203.0),
    ("light", 520.0), ("mono", 520.0), ("light", 1920.0), ("mono", 1920.0)])
  func changes(_ look: String, _ width: Double) async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let server = LandingServer(ChangesBarTests.samples)
    let window = LandingWindow(contentRect: NSRect(x: 0, y: 0, width: width, height: 760), styleMask: .borderless,
      backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let (app, panel) = try await ChangesBarTests.open(server, window: window)
    defer { window.close() }
    let w = app.workspace
    try LandingLook.use(look, app)
    func shot(_ name: String) async throws {
      try await Task.sleep(for: .milliseconds(150))
      try save(w, "changes-\(look)-\(Int(width))-\(name)")
    }
    func ready() async throws {
      panel.landingState.task?.cancel()
      try await ChangesBarTests.settle { panel.landingState.task == nil }
      panel.landingState.fade?.cancel()
      panel.landingState.fade = nil
      panel.landingState.failure = nil
      await panel.refreshQuietly()
      panel.updateBar()
    }
    try await ready()
    try await shot("1-commit")
    panel.bar.setWriting(true)
    try await shot("2-writing")
    panel.bar.setWriting(false)
    server.play = { _, sink in sink.yield(.phase(.push)); sink.yield(.output("Writing objects:  62% (18/29), 1.2 MiB")) }
    panel.bar.act?()
    try await shot("3-running")
    try await ready()
    server.play = { _, sink in
      sink.finish(throwing: GitFailure(message: "git commit failed", hook: "pre-commit",
        output: ["Checking 2 files", "src/legend.ts:12:9 'shown' is never used", "1 problem, commit stopped"]))
    }
    panel.bar.act?()
    try await ChangesBarTests.settle { panel.bar.failure != nil }
    try await shot("4-failed")
    try await ready()
    panel.celebrate(.init(text: "Pull request #2965", open: {}))
    try await shot("5-done")
    try await ready()
    let lines = ChangesInlineDiff.numberedLines(ChangesBarTests.samples["src/legend.ts"] ?? "", hideWhitespace: false)
    for number in 11...13 {
      if let note = ChangesInlineDiff.commentAttachment(path: "src/legend.ts", oldSide: false, range: number...number,
        text: ["Sort by name.", "Keep the color of the trail.", "Is this still needed?"][number - 11],
        lines: lines.filter { $0.new == number }, section: ("unstaged", "Uncommitted")) { _ = panel.inlineDiff.addComment?(note) }
    }
    panel.updateBar()
    panel.inlineDiff.needsLayout = true
    try await shot("6-comments")
    w.chatDraft("distance").files = []
    w.chatDraft("distance").visible?.refresh()
    panel.inlineDiff.needsLayout = true
    server.fields.merge(["isDefaultRef": true, "refName": "main"]) { $1 }
    try await ready()
    panel.bar.act?()
    try await shot("7-question")
    panel.bar.present(.ready(writes: false, note: "", step: "", enabled: false))
    server.fields.merge(["isDefaultRef": false, "refName": "map-legend", "hasWorkingTreeChanges": false, "aheadCount": 2]) { $1 }
    try await ready()
    try await shot("8-push")
    server.fields.merge(["aheadCount": 0, "behindCount": 3]) { $1 }
    try await ready()
    try await shot("9-pull")
    server.fields.merge(["behindCount": 0, "pr": ["url": "https://github.com/ridge/trail-map/pull/2965", "state": "open", "number": 2965]]) { $1 }
    try await ready()
    #expect(panel.bar.isHidden)
    try await shot("10-nothing")
    server.patches["src/old-legend.ts"] = "diff --git a/src/old-legend.ts b/src/old-legend.ts\ndeleted file mode 100644\n--- a/src/old-legend.ts\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-export const legend = [];\n-\n"
    server.fields["hasWorkingTreeChanges"] = true
    if width > 1000 {
      w.tabs.dockWidths["Changes"] = 360
      w.inspectorWidth = 360
      w.needsLayout = true
    }
    try await ready()
    await panel.previewTask?.value
    try await shot("11-deleted")
    if width > 1000 { #expect(panel.frame.width <= 360) }
  }

  @Test(.timeLimit(.minutes(4)), arguments: ["light", "dark", "terminal", "mono"])
  func editing(_ look: String) async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let style = LandingLook.style(look)
    func stage(_ view: NSView, _ width: CGFloat, _ height: CGFloat) -> NSWindow {
      let window = LandingWindow(contentRect: NSRect(x: 0, y: 0, width: width, height: height), styleMask: .borderless,
        backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      window.appearance = NSAppearance(named: look == "dark" ? .darkAqua : .aqua)
      window.contentView = view
      return window
    }
    let source = (1...60).map { $0 % 7 == 0 ? "" : "const trail\($0) = \"Ridge \($0)\"; // meters" }.joined(separator: "\n")
    let disk = FileDisk(["src/legend.ts": source, "Guide.md": "# Trail map\n\nPick **Ridge** first.\n"])
    for width in [360.0, 900.0] {
      let view = ProjectFilesView(LandingServer([:]), chat: UUID().uuidString, style: style, local: true, writer: disk)
      let window = stage(view, width, 560)
      defer { window.close() }
      view.paint(style.panel)
      disk.files["src/legend.ts"] = source
      view.reload(path: "src/legend.ts", line: 3)
      await view.load?.value
      await view.preview?.value
      try save(view, "edit-\(look)-\(Int(width))-open")
      disk.files["src/legend.ts"] = "const other = 1;"
      view.source.insertText("// mine\n", replacementRange: NSRange(location: 0, length: 0))
      view.edit?.save()
      await view.edit?.work?.value
      try save(view, "edit-\(look)-\(Int(width))-conflict")
      view.edit?.keepMine()
      await view.edit?.work?.value
    }
    let diff = ChangesInlineDiff(style)
    let window = stage(diff, 520, 420)
    defer { window.close() }
    diff.paint(style.canvas)
    let lines = (0..<40).map { $0 == 5 || $0 == 6 || $0 == 30 ? "+  const added\($0) = map.trails[\($0)];" : $0 == 4 ? "-  const old = map;" : "   const kept\($0) = \($0);" }
    let patch = "--- a/x\n+++ b/x\n@@ -20,37 +20,39 @@\n" + lines.joined(separator: "\n")
    diff.patches = ["src/map/legend.ts": patch, "src/trail.ts": patch]
    diff.loadContext = { _ in }
    diff.files = [.init(path: "src/map/legend.ts", added: 3, removed: 1), .init(path: "src/trail.ts", added: 3, removed: 1)]
    diff.layoutSubtreeIfNeeded()
    diff.moveChange(1)
    diff.moveChange(1)
    try save(diff, "keys-\(look)-second")
    diff.scroll.contentView.scroll(to: NSPoint(x: 0, y: 834))
    try save(diff, "keys-\(look)-push")
  }

  @Test(.timeLimit(.minutes(4)), arguments: ["light", "dark", "terminal", "mono"])
  func cleaning(_ look: String) async throws {
    let stage = try await PageStage()
    defer { stage.end() }
    try LandingLook.use(look, stage.app)
    stage.w.sidebarShelfRequest = { _, _, _ in }
    let index = try #require(stage.w.shell.chats.firstIndex { $0.parentID == nil && $0.status != .working })
    stage.w.shell.chats[index].branch = "map-legend"
    stage.w.shell.chats[index].sidebarPullRequests = [.init(number: 3000, url: "https://github.com/sample/trail-map/pull/3000", source: nil)]
    stage.w.openPage(.pulls)
    let page = try #require(stage.w.page as? PullRequestsPage)
    try await settle { !page.busy }
    page.open(page.itemID(0))
    let view = try #require(page.details.first?.view as? PullRequestView)
    try await settle { view.state.detail != nil && view.state.activity != nil }
    view.state.detail?.state = "merged"
    view.state.detail?.checks = try JSONDecoder().decode([PullRequestCheck].self, from: Data("""
      [{"name":"Map tests on every phone","status":"failure","description":"Failed in 3m","url":"https://example.test/2"},
      {"name":"Build","status":"success","description":"Passed in 2m","url":"https://example.test/1"}]
      """.utf8))
    view.rebuild()
    stage.w.layoutSubtreeIfNeeded()
    try save(stage.w, "clean-\(look)-1")
    view.body.contentView.scroll(to: NSPoint(x: 0, y: 330))
    try save(stage.w, "clean-\(look)-2")
    await stage.host.keep("local")
    view.cleanUp()
    try await settle { view.state.cleaned != nil }
    view.body.contentView.scroll(to: NSPoint(x: 0, y: -view.body.contentInsets.top))
    try save(stage.w, "clean-\(look)-local")
    await stage.host.keep(nil)
    view.cleanUp(deleting: view.state.cleaned?.localFiles)
    try await settle { !view.busy }
    view.body.contentView.scroll(to: NSPoint(x: 0, y: -view.body.contentInsets.top))
    try save(stage.w, "clean-\(look)-3")
    stage.w.openPage(.issues)
    let issues = try #require(stage.w.page as? IssuesPage)
    try await settle { !issues.busy }
    stage.w.layoutSubtreeIfNeeded()
    try save(stage.w, "issues-\(look)")
  }

  #if !FOX_STORE
    @Test(.timeLimit(.minutes(4)), arguments: [("light", 900.0), ("dark", 460.0)])
    func files(_ look: String, _ width: Double) async throws {
      NSApplication.shared.setActivationPolicy(.prohibited)
      let folder = try FileViewerTests.folder()
      defer { try? FileManager.default.removeItem(at: folder) }
      let style = LandingLook.style(look)
      let view = ProjectFilesView(LandingServer(ChangesBarTests.samples), chat: "distance", style: style, local: true)
      let window = LandingWindow(contentRect: NSRect(x: 0, y: 0, width: width, height: 700), styleMask: .borderless,
        backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      window.appearance = NSAppearance(named: look == "dark" ? .darkAqua : .aqua)
      window.contentView = view
      defer { window.close() }
      view.paint(style.panel)
      view.reload()
      await view.load?.value
      try save(view, "files-\(look)-list")
      view.viewer.isHidden = false
      view.reload(path: "map.pdf")
      await view.load?.value
      view.viewer.open("map.pdf", cwd: folder.path, chat: "distance", local: true, from: LandingServer([:]))
      try await Task.sleep(for: .seconds(3))
      try save(view, "files-\(look)-pdf")
    }
  #endif
}

@MainActor enum LandingLook {
  static func preferences(_ look: String) -> Preferences {
    var value = Preferences()
    value.mode = look == "dark" ? .dark : .light
    value.appLook = look == "terminal" ? .terminal : look == "mono" ? .monospace : .standard
    return value
  }
  static func style(_ look: String) -> Style { Style(preferences(look), offscreen: true) }
  static func use(_ look: String, _ app: Application) throws {
    app.main.appearance = NSAppearance(named: look == "dark" ? .darkAqua : .aqua)
    app.workspace.apply(preferences(look))
    app.workspace.layoutSubtreeIfNeeded()
  }
}
