import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

extension SamplePlans {
  static func sampleRun() -> [String: Any] { SamplePlans.run("r1", [
    SamplePlans.result("shop", "Shop", "failed", before: [SamplePlans.check("npm test", "passed", "12 tests passed")],
      after: [SamplePlans.check("npm test", "failed", "total.test.js\n  an empty basket is free\n  expected 0, got NaN\n\n11 passed, 1 failed")]),
    SamplePlans.result("print", "Price list", "passed-tests-changed", tests: ["tests/total.test.js"])]) }
  static func samples() -> [[String: Any]] { [SamplePlans.plan(), SamplePlans.plan("on", id: "plan-2", title: "Shared colors", approved: 1, runs: [sampleRun()]),
    SamplePlans.plan("paused", id: "plan-3", title: "New form of the order number", approved: 1, runs: [sampleRun()]),
    SamplePlans.plan("on", id: "plan-4", title: "Weekly list of changes for everyone who works on the two projects", version: 2, approved: 1, look: ["problem": "moved", "misses": 1, "held": false])] }
}

@MainActor @Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["FOX_SEVEN_PICTURES"] != nil)) struct CommanderPictures {
  static func shot(_ w: Workspace, _ name: String) throws {
    let folder = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_SEVEN_PICTURES"]))
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    w.layoutSubtreeIfNeeded()
    let size = w.bounds.size
    let image = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width * 2), pixelsHigh: Int(size.height * 2),
      bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 32))
    image.size = size
    w.cacheDisplay(in: w.bounds, to: image)
    try #require(image.representation(using: .png, properties: [:])).write(to: folder.appending(path: name + ".png"))
  }

  /// The places that the review of 31 December changed.
  @Test func afterTheReview() async throws {
    let language = ProcessInfo.processInfo.environment["FOX_TOUR_LANGUAGE"]
    NativeStrings.choice = language
    defer { NativeStrings.choice = nil }
    for mode in [Mode.light, .dark] {
      let end = "-\(mode)-\(language ?? "en")"
      let (app, tour, server) = try TourPlanTests.stage(SamplePlans([SamplePlans.plan()]), size: NSSize(width: 500, height: 530))
      var look = app.workspace.p
      look.mode = mode
      app.workspace.apply(look)
      func page(_ name: String) throws {
        let page = try #require(tour.page)
        page.layoutSubtreeIfNeeded()
        let rep = try #require(page.bitmapImageRepForCachingDisplay(in: page.bounds))
        page.cacheDisplay(in: page.bounds, to: rep)
        let folder = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_SEVEN_PICTURES"]))
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try #require(rep.representation(using: .png, properties: [:])).write(to: folder.appending(path: name + end + ".png"))
      }
      tour.startWalk()
      try page("review-ask")
      tour.progress.walk = .ask
      tour.walkOn()
      try #require(tour.page?.example).changes.run?()
      try page("review-change")
      await server.wait(true)
      tour.openList()
      let card = try #require(tour.cards.first { $0.id == "commander" })
      tour.open(card)
      if let tile = pageViews(try #require(tour.page)).compactMap({ $0 as? TourTile }).first(where: { $0.card.id == "commander" }) { tile.scrollToVisible(tile.bounds) }
      try page("review-tile")
      await server.wait(false)
      try await settle { tour.guide != nil }
      app.main.setContentSize(NSSize(width: 1100, height: 760))
      tour.open(card, at: 3)
      tour.changePrices()
      try await settle { tour.guide?.notice != nil }
      for _ in 0..<3 { app.workspace.layoutSubtreeIfNeeded(); tour.guide?.tick(); tour.guide?.layoutSubtreeIfNeeded() }
      try Self.shot(app.workspace, "review-prices" + end)
      let box = try MessageBox()
      box.workspace.apply(look)
      let chat = try #require(box.workspace.focused)
      chat.planList = try JSONDecoder().decode(PlanList.self, from: JSONSerialization.data(withJSONObject: ["plans":
        [SamplePlans.plan("on", id: "b", title: "Weekly tidy", approved: 1), SamplePlans.plan()], "workflows": true, "mayApprove": true] as [String: Any]))
      chat.refreshNotice()
      try Self.shot(box.workspace, "review-line" + end)
    }
  }

  @Test func plans() async throws {
    let language = ProcessInfo.processInfo.environment["FOX_TOUR_LANGUAGE"]
    NativeStrings.choice = language
    defer { NativeStrings.choice = nil }
    for (mode, tone) in [(Mode.light, "light"), (.dark, "dark")] {
      for size in [NSSize(width: 1280, height: 800), NSSize(width: 700, height: 560)] {
        let name = "\(tone)-\(Int(size.width))-\(language ?? "en")"
        let stage = try await PlanStage(SamplePlans(SamplePlans.samples()), size: size)
        var preferences = stage.w.p
        preferences.mode = mode
        stage.w.apply(preferences)
        stage.w.openPage(.commander)
        try await settle { !stage.page.busy }
        try Self.shot(stage.w, "list-" + name)
        _ = try await stage.open()
        try Self.shot(stage.w, "draft-" + name)
        let view = try await stage.open("plan-2")
        for fold in pageViews(view).compactMap({ $0 as? PlanFold }) { fold.toggle() }
        stage.w.layoutSubtreeIfNeeded()
        pageViews(view).compactMap { $0 as? PlanFold }.filter { !$0.open }.last?.toggle()
        try Self.shot(stage.w, "results-" + name)
        _ = try await stage.open("plan-4")
        try Self.shot(stage.w, "moved-" + name)
        let asks = try await PlanStage(SamplePlans([SamplePlans.plan("paused", approved: 1, runs: [SamplePlans.sampleRun()])], workflows: false, mayApprove: false, ask: "possible",
          askers: [["sessionId": "s1", "label": "Browser", "address": "192.0.2.4"]]), size: size)
        asks.w.apply(preferences)
        _ = try await asks.open()
        try Self.shot(asks.w, "ask-" + name)
        let empty = try await PlanStage(SamplePlans([]), size: size)
        empty.w.apply(preferences)
        empty.w.openPage(.commander)
        try await settle { !empty.page.busy }
        try Self.shot(empty.w, "empty-" + name)
      }
    }
  }
}
