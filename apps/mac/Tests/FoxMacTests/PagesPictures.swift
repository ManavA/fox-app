import AppKit
import FoxKit
import Testing

@testable import FoxMac

@MainActor @Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["FOX_PAGES_PICTURES"] != nil)) struct PagesPictures {
  @Test func pages() async throws {
    let folder = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_PAGES_PICTURES"]))
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let sample: [String: Any] = ["pullRequests.list": SamplePages.pulls(60), "pullRequests.detail": SamplePages.pull(.number(2964)),
      "pullRequests.activity": SamplePages.activity(), "pullRequests.diff": ["patch": SamplePages.patch(12), "truncated": false, "nextCursor": NSNull()],
      "issues.list": SamplePages.issues(60), "issues.detail": SamplePages.issue(), "server.getUsageSummary": SamplePages.usage(asking: false)]
    try JSONSerialization.data(withJSONObject: sample).write(to: folder.appending(path: "sample.json"))
    for (theme, name, mode) in [("fox-default", "dark", Mode.dark), ("fox-default", "light", .light), ("fox-nord", "nord", .dark),
      ("fox-hacker", "hacker", .dark), ("fox-paper", "paper", .light), ("fox-default", "terminal", .dark)] {
      for width in [900, 1203, 1920] {
        let stage = try await PageStage(size: NSSize(width: width, height: width == 1920 ? 1080 : 800))
        defer { stage.end() }
        let w = stage.w
        var preferences = w.p
        preferences.look = try #require(Look(rawValue: theme))
        preferences.mode = mode
        if name == "terminal" { preferences.appLook = .terminal }
        w.apply(preferences)
        func shot(_ page: String) throws {
          w.layoutSubtreeIfNeeded()
          let size = w.bounds.size
          let image = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width * 2), pixelsHigh: Int(size.height * 2),
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 32))
          image.size = size
          w.cacheDisplay(in: w.bounds, to: image)
          try #require(image.representation(using: .png, properties: [:])).write(to: folder.appending(path: "\(page)-\(name)-\(width).png"))
        }
        w.openPage(.pulls)
        let pulls = try #require(w.page as? PullRequestsPage)
        try await settle { !pulls.busy }
        try shot("pulls")
        pulls.open(pulls.itemID(1))
        let view = try #require(pulls.details.first?.view as? PullRequestView)
        try await settle { view.state.detail != nil && view.state.activity != nil }
        try shot("pull")
        view.choose("Code")
        try await settle { view.diff != nil && view.state.viewed != nil }
        w.layoutSubtreeIfNeeded()
        try shot("code")
        view.choose("Summary")
        view.state.reviewing = true
        view.rebuild()
        try shot("review")
        w.openPage(.issues)
        let issues = try #require(w.page as? IssuesPage)
        try await settle { !issues.busy }
        try shot("issues")
        issues.open(issues.itemID(0))
        let issue = try #require(issues.details.first?.view as? IssueView)
        try await settle { issue.issue != nil }
        try shot("issue")
        w.closePage()
        w.openUsage(places: try stage.places(), cache: stage.cache)
        let sheet = try #require(w.usageSheet)
        try await settle { sheet.asking }
        try shot("usage-question")
        await stage.host.allow()
        sheet.answer(true)
        try await settle { !sheet.asking && sheet.answers.first?.report.buckets.isEmpty == false }
        for metric in ["cost", "tokens", "limits"] {
          sheet.metric = metric
          try shot("usage-" + metric)
        }
        sheet.close()
        if width == 1203 {
          let empty = try await PageStage(SamplePages(pulls: 0, issues: 0), size: NSSize(width: width, height: 800))
          empty.w.apply(preferences)
          empty.w.openPage(.pulls)
          let page = try #require(empty.w.page)
          try await settle { !page.busy }
          empty.w.layoutSubtreeIfNeeded()
          let image = try #require(empty.w.bitmapImageRepForCachingDisplay(in: empty.w.bounds))
          empty.w.cacheDisplay(in: empty.w.bounds, to: image)
          try #require(image.representation(using: .png, properties: [:])).write(to: folder.appending(path: "empty-\(name).png"))
          empty.end()
        }
        w.showCommandPalette()
        w.palette?.field.stringValue = "settings"
        w.palette?.filter()
        w.palette?.paint(w.s.panel, 14, w.s.line)
        try shot("palette")
        w.hidePalette()
        for id in w.tabs.ids { w.close(id) }
        try shot("no-tabs")
        let menu = WindowFrameMenu(w.sidebarFilterMenu(), style: w.s, width: 280, searchProjects: true)
        w.addSubview(menu)
        menu.setFrameOrigin(NSPoint(x: 120, y: 80))
        try shot("project-filter")
      }
    }
  }
}
