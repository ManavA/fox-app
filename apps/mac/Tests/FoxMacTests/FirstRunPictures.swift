import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

/// Draws every page of the first start into files. No window is shown.
@Suite(.serialized) struct FirstRunPictures {
  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_FIRST_RUN_PAGES"] != nil))
  @MainActor func pages() async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let env = ProcessInfo.processInfo.environment
    let root = URL(filePath: try #require(env["FOX_FIRST_RUN_PAGES"]))
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let styles = (env["FOX_FIRST_RUN_STYLES"] ?? "dark,light").split(separator: ",").map(String.init)
    let sizes = (env["FOX_FIRST_RUN_SIZES"] ?? "1203x807").split(separator: ",").map { size in
      let parts = size.split(separator: "x").compactMap { Double($0) }
      return NSSize(width: parts[0], height: parts[1])
    }
    for style in styles {
      var preferences = Preferences()
      preferences.mode = style == "light" || style == "paper" ? .light : .dark
      let named = ["paper": "Paper", "hacker": "Hacker", "oled": "OLED"]
      if let label = named[style] { preferences.look = try #require(Look.allCases.first { $0.label == label }) }
      if style == "terminal" { preferences.appLook = .terminal }
      for size in sizes {
        let window = NSWindow(contentRect: NSRect(origin: .zero, size: size),
          styleMask: [.titled, .fullSizeContentView, .closable, .resizable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        let app = Application(server: FixtureServer(), live: false, window: window)
        defer { window.close() }
        app.workspace.apply(preferences)
        func page(_ step: FirstRunProgress.Step) throws -> FirstRunPage {
          let progress = FirstRunProgress(try #require(UserDefaults(suiteName: UUID().uuidString)))
          progress.move(to: step)
          return FirstRunPage(app, progress: progress, step: step, preview: true)
        }
        func shot(_ name: String, _ view: NSView) async throws {
          window.contentView = view
          window.setContentSize(size)
          view.frame = NSRect(origin: .zero, size: size)
          for _ in 0..<3 {
            view.layoutSubtreeIfNeeded()
            try await Task.sleep(for: .milliseconds(80))
          }
          let rep = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width * 2),
            pixelsHigh: Int(size.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
            isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
          rep.size = size
          view.cacheDisplay(in: view.bounds, to: rep)
          try #require(rep.representation(using: .png, properties: [:]))
            .write(to: root.appending(path: "\(style)-\(Int(size.width))-\(name).png"))
        }
        try await shot("1-welcome", page(.welcome))
        let look = try page(.look)
        try await shot("2-look", look)
        let all = try #require(views(look).compactMap { $0 as? SoftButton }.first { $0.title == "All themes" })
        all.performClick(nil)
        try await shot("2-look-all", look)
        #if !FOX_STORE
          let agents = try page(.agents)
          agents.showAgentPreview(try setups(ready: 2))
          try await shot("3-agents", agents)
          agents.showAgentPreview(try setups(ready: 0))
          try await shot("3-agents-none", agents)
          let more = try page(.agents)
          more.showAgentPreview(try setups(ready: 2), more: true)
          try await shot("3-agents-more", more)
          let system = OperatingSystemVersion(majorVersion: 27, minorVersion: 3, patchVersion: 1)
          let permissions = try page(.permissions)
          permissions.showPermissionPreview(system: system)
          try await shot("4-permissions", permissions)
          permissions.showPermissionPreview(system: system, granted: ["accessibility", "notifications"])
          try await shot("4-permissions-some", permissions)
          permissions.showPermissionPreview(system: system,
            granted: ["accessibility", "screen-recording", "notifications", "microphone"])
          try await shot("4-permissions-all", permissions)
        #endif
        try await shot("5-work", page(.work))
      }
    }
  }

  @MainActor private func views(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(views) }

  #if !FOX_STORE
    private func setups(ready: Int) throws -> [SetupAgent] {
      let agents = [("claudeAgent", "Claude"), ("codex", "Codex"), ("antigravity", "Antigravity"),
        ("cursor", "Grok Build"), ("opencode", "OpenCode"), ("kiro", "Kiro"),
        ("githubCopilot", "GitHub Copilot"), ("pi", "Pi"), ("muse", "Muse Code"), ("fx", "fx")]
      let json = agents.enumerated().map { index, agent in
        ["instanceId": agent.0, "driver": agent.0, "displayName": agent.1,
          "enabled": index < 4, "installed": index < ready,
          "auth": ["status": index < ready ? "authenticated" : "unauthenticated"]] as [String: Any]
      }
      return try JSONDecoder().decode([SetupAgent].self, from: JSONSerialization.data(withJSONObject: json))
    }
  #endif
}
