import AppKit
import Darwin
@testable import FoxKit
import Testing

@testable import FoxMac

@MainActor
struct SourceControlSettingsPictures {
  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_SOURCE_PICTURES"] != nil))
  func captureSourceControl() async throws {
    let environment = ProcessInfo.processInfo.environment
    let folder = URL(filePath: try #require(environment["FOX_SOURCE_PICTURES"]))
    let real = environment["FOX_SOURCE_REAL"] == "1"
    if real {
      let check = Process()
      check.executableURL = URL(filePath: "/usr/sbin/ioreg")
      check.arguments = ["-c", "IOHIDSystem"]
      let output = Pipe()
      check.standardOutput = output
      try check.run()
      let data = output.fileHandleForReading.readDataToEndOfFile()
      check.waitUntilExit()
      let idle = String(decoding: data, as: UTF8.self).split(separator: "\n")
        .first { $0.contains("\"HIDIdleTime\"") }?.split(separator: " ").last.flatMap { UInt64($0) }
      try #require((idle ?? 0) >= 60_000_000_000, "Real-window capture requires an idle Mac.")
    }
    NSApplication.shared.setActivationPolicy(real ? .accessory : .prohibited)
    try #require(!NSApp.isActive)
    let frame = NSRect(x: 0, y: 0, width: 1440, height: 900)
    let window = NSWindow(contentRect: frame, styleMask: [.titled, .closable, .fullSizeContentView],
      backing: .buffered, defer: false)
    let fixture = try SourceSettingsFixture()
    let application = Application(server: fixture.host, live: false, window: window)
    let workspace = application.workspace
    workspace.providers = fixture.providers
    workspace.update(fixture.shell)
    workspace.connected = true
    workspace.permissions = ["settings:write", "orchestration:operate"]
    let scene = Surface(frame: frame), shadow = Surface(), border = Surface()
    window.contentView = scene
    window.setContentSize(frame.size)
    defer { window.close() }
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    #if FOX_STORE
      let edition = "store"
    #else
      let edition = "direct"
    #endif
    for mode in [Mode.light, .dark] {
      var preferences = Preferences()
      preferences.mode = mode
      preferences.look = .classic
      preferences.language = "en"
      workspace.apply(preferences)
      workspace.status.stringValue = ""
      let style = workspace.s
      window.appearance = style.appearance
      scene.put(workspace, 0, 0, 1440, 900)
      let chat = try #require(workspace.focused)
      chat.transcript.accept(.snapshot([
        ChatMessage(id: "answer", role: .assistant,
          text: "I corrected the distance calculation in trail-map and checked it against the routes in field-notes.",
          createdAt: .now),
      ]))
      scene.put(shadow, 180, 96, 1080, 760)
      shadow.paint(style.canvas, 12)
      shadow.layer?.shadowColor = NSColor.black.cgColor
      shadow.layer?.shadowOpacity = style.dark ? 0.5 : 0.22
      shadow.layer?.shadowRadius = 14
      shadow.layer?.shadowOffset = CGSize(width: 0, height: -10)
      shadow.put(border, 0, 0, 1080, 760)
      border.paint(style.canvas, 12, style.line.withAlphaComponent(0.65))
      border.layer?.masksToBounds = true
      let settings = Settings(workspace)
      border.subviews = []
      border.put(settings, 1, 1, 1078, 758)
      settings.advancedExpanded = true
      settings.select(.sourceControl)
      scene.layoutSubtreeIfNeeded()
      await settings.hostTask?.value
      settings.navigation.contentView.scroll(to: NSPoint(x: 0, y: 250))
      settings.navigation.reflectScrolledClipView(settings.navigation.contentView)
      let rows = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
      rows.layoutSubtreeIfNeeded()
      let providers = try #require(rows.scrollOffset(for: "Source control providers"))
      let end = (rows.documentView?.frame.height ?? 0) - rows.contentSize.height
      for (name, offset) in [("settings-source-control", 0), ("settings-source-control-2", providers + 3),
        ("settings-source-control-3", end)] {
        rows.contentView.scroll(to: NSPoint(x: 0, y: offset))
        rows.reflectScrolledClipView(rows.contentView)
        scene.layoutSubtreeIfNeeded()
        let bitmap: NSBitmapImageRep
        if real {
          window.orderBack(nil)
          window.displayIfNeeded()
          if let image = captureWindow(window), image.width == 2880, image.height == 1800 {
            bitmap = NSBitmapImageRep(cgImage: image)
          } else {
            print("Real-window capture unavailable for \(edition)-\(mode.rawValue)-\(name). Using AppKit bitmap.")
            bitmap = try makeBitmap(scene, frame)
          }
          window.orderOut(nil)
        } else {
          bitmap = try makeBitmap(scene, frame)
        }
        #expect(!window.isKeyWindow && !NSApp.isActive)
        let filename = "\(edition)-\(mode.rawValue.lowercased())-\(name).png"
        try #require(bitmap.representation(using: .png, properties: [:])).write(to: folder.appending(path: filename))
      }
    }
  }

  private func makeBitmap(_ scene: NSView, _ frame: NSRect) throws -> NSBitmapImageRep {
    let bitmap = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 2880,
      pixelsHigh: 1800, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
      colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 32))
    bitmap.size = frame.size
    scene.cacheDisplay(in: frame, to: bitmap)
    return bitmap
  }

  private func captureWindow(_ window: NSWindow) -> CGImage? {
    typealias Capture = @convention(c) (CGRect, UInt32, CGWindowID, UInt32) -> Unmanaged<CGImage>?
    guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGWindowListCreateImage") else { return nil }
    return unsafeBitCast(symbol, to: Capture.self)(.null,
      CGWindowListOption.optionIncludingWindow.rawValue, CGWindowID(window.windowNumber),
      CGWindowImageOption.boundsIgnoreFraming.rawValue)?.takeRetainedValue()
  }
}

@MainActor
struct SourceSettingsFixture {
  let shell: ShellState
  let providers: [Provider]
  let host: ProjectSettingsTestHost

  init() throws {
    let decoder = JSONDecoder()
    shell = try decoder.decode(ShellState.self, from: Data("""
      {"projects":[{"id":"trail-map","name":"trail-map","path":"/sample/trail-map","repositoryKey":"github.com/sample/trail-map"},
      {"id":"field-notes","name":"field-notes","path":"/sample/field-notes"}],
      "chats":[{"id":"distance","projectID":"trail-map","title":"Fix the distance function","status":"idle","updatedAt":0,
      "unread":false,"model":{"instanceId":"codex","model":"gpt-5.4"}},
      {"id":"write","projectID":"field-notes","title":"Summarize the field notes","status":"idle","updatedAt":-120,
      "unread":false,"model":{"instanceId":"claude","model":"claude-sonnet"}}],"groups":[],"stale":false}
      """.utf8))
    providers = try decoder.decode([Provider].self, from: Data("""
      [{"instanceId":"codex","displayName":"Codex","driver":"codex","models":[{"slug":"gpt-5.4","name":"GPT-5.4"}]},
      {"instanceId":"claude","displayName":"Claude","driver":"claudeAgent","models":[{"slug":"claude-sonnet","name":"Claude Sonnet"}]}]
      """.utf8))
    let settings: [String: JSONValue] = ["defaultAutoPull": .bool(false), "removeAgentCreditsOnMerge": .bool(false),
      "pullRequestMergeMethod": .null]
    let systems: [JSONValue] = [
      .object(["kind": .string("git"), "label": .string("Git"), "version": .string("git version 2.98.0"),
        "status": .string("available"), "implemented": .bool(true)]),
      .object(["kind": .string("jj"), "label": .string("Jujutsu"), "status": .string("missing"), "implemented": .bool(false)]),
    ]
    func provider(_ kind: String, _ label: String, hint: String = "", available: Bool = false,
      executable: String? = nil, version: String? = nil) -> JSONValue {
      var value: [String: JSONValue] = ["kind": .string(kind), "label": .string(label), "installHint": .string(hint),
        "status": .string(available ? "available" : "missing"), "auth": .object(["status": .string("unauthenticated")])]
      value["executable"] = executable.map(JSONValue.string)
      value["version"] = version.map(JSONValue.string)
      return .object(value)
    }
    let integrations = [
      provider("github", "GitHub", available: true, executable: "gh", version: "gh version 2.108.0 (2026-12-16)"),
      provider("cursor-origin", "Cursor Origin", hint: "Install the Origin CLI with `curl -fsSL https://downloads.cursor.com/origin/install.sh | sh`, then run `origin auth login`."),
      provider("gitlab", "GitLab", hint: "Install the GitLab command-line tool (`glab`) from https://gitlab.com/gitlab-org/cli or your package manager (for example `brew install glab`)."),
      provider("gitcafe", "GitCafe", hint: "Install the GitCafe CLI with `bun install -g @gitcafe/cli`, then run `cafe auth login --host https://git.cafe/api`, save a token in Settings, or set CAFE_TOKEN on the server."),
      provider("tanstack-source", "TanStack Source", hint: "Install the TanStack Source CLI with `curl -fsSL https://source.tanstack.com/install | sh`, then run `src auth login --web --hostname source.tanstack.com`, save a token in Settings, or set SRC_TOKEN on the server."),
      provider("forgejo", "Forgejo / Gitea", hint: "Install `fj` 0.6 or later from https://codeberg.org/forgejo-contrib/forgejo-cli and run `fj --host <server-url> auth add-token`, or install `gt` 2.0 or later from https://gitea.com/gitea/cli and run `gt auth login --host <server-url>` for each Forgejo or Gitea server."),
      provider("bitbucket", "Bitbucket", hint: "Add a Bitbucket token in Settings → Source control & issues.", available: true),
      provider("bitbucket-data-center", "Bitbucket Data Center", hint: "Add your Bitbucket server URL and an HTTP access token in Settings → Source control & issues.", available: true),
      provider("azure-devops", "Azure DevOps", available: true, executable: "az", version: "azure-cli: 2.90.0"),
    ]
    let trackers: [JSONValue] = [
      .object(["tracker": .string("linear"), "displayName": .string("Linear"), "connected": .bool(false),
        "credential": .object(["label": .string("Personal API key")])]),
      .object(["tracker": .string("jira"), "displayName": .string("Jira"), "connected": .bool(false),
        "credential": .object(["label": .string("API token")])]),
    ]
    host = ProjectSettingsTestHost(settings: settings, configuration: [
      "settings": .object(settings),
      "server.discoverSourceControl": .object(["versionControlSystems": .array(systems), "sourceControlProviders": .array(integrations)]),
      "issueTrackers.list": .object(["trackers": .array(trackers)]),
    ])
  }
}
