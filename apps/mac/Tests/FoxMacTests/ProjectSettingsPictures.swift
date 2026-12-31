import AppKit
import Darwin
@testable import FoxKit
import Testing

@testable import FoxMac

@MainActor
struct ProjectSettingsPictures {
  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_PROJECTS_PICTURES"] != nil))
  func captureProjectSettings() async throws {
    let environment = ProcessInfo.processInfo.environment
    let folder = URL(filePath: try #require(environment["FOX_PROJECTS_PICTURES"]))
    let real = environment["FOX_PROJECTS_REAL"] == "1"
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
    let size = NSSize(width: 1440, height: 900)
    let frame = NSRect(origin: .zero, size: size)
    let window = NSWindow(contentRect: frame,
      styleMask: [.titled, .closable, .fullSizeContentView], backing: .buffered, defer: false)
    let application = Application(server: ProjectSettingsTestHost(), live: false, window: window)
    let workspace = application.workspace
    let decoder = JSONDecoder()
    workspace.providers = try decoder.decode([Provider].self, from: Data(
      #"[{"instanceId":"codex","displayName":"Codex","driver":"codex","models":[{"slug":"gpt-5.4","name":"GPT-5.4","capabilities":{"optionDescriptors":[{"id":"reasoningEffort","label":"Reasoning","type":"enum","role":"effort","currentValue":"medium","options":[{"id":"low","label":"Low"},{"id":"medium","label":"Medium"},{"id":"high","label":"High"}]}]}}]},{"instanceId":"claude","displayName":"Claude","driver":"claudeAgent","models":[{"slug":"claude-sonnet","name":"Claude Sonnet"}]}]"#.utf8))
    let shell = try decoder.decode(ShellState.self, from: Data(
      """
      {"projects":[{"id":"trail-map","name":"trail-map","path":"/sample/trail-map","repositoryKey":"sample/trail-map"},
      {"id":"field-notes","name":"field-notes","path":"/sample/field-notes"},
      {"id":"scratch","name":"No project","path":"/sample/home/scratch"}],
      "chats":[{"id":"distance","projectID":"trail-map","title":"Fix the distance function",
      "status":"idle","updatedAt":0,"unread":false,"model":{"instanceId":"codex","model":"gpt-5.4"}},
      {"id":"write","projectID":"field-notes","title":"Summarize the field notes",
      "status":"idle","updatedAt":-120,"unread":false,"model":{"instanceId":"claude","model":"claude-sonnet"}}],
      "groups":[],"stale":false}
      """.utf8))
    let projectCheckouts = try decoder.decode([Project].self, from: Data("""
      [{"id":"trail-map","name":"trail-map","path":"/sample/projects/field-notes/workspaces/trail-map","repositoryKey":"sample/trail-map"},
       {"id":"trail-map-checkout","name":"trail-map","path":"/sample/projects/field-notes/workspaces/second/route-checkout/integration/changes/trail-map","repositoryKey":"sample/trail-map"}]
      """.utf8))
    let diagnostic = try decoder.decode(JSONValue.self, from: Data("""
      {"version":{"state":"ok","path":"/sample/.foxdb/bin/fox","version":"0.5.0"},
      "daemon":"stopped","projectIndex":"unindexed","claudeMcp":"automatic","codexMcp":"automatic",
      "foxDev":"enabled","codexFoxDev":"not-installed"}
      """.utf8))
    workspace.update(shell)
    workspace.connected = true
    workspace.permissions = ["settings:write", "orchestration:operate"]
    let scene = Surface(frame: frame), shadow = Surface(), border = Surface()
    window.contentView = scene
    window.setContentSize(size)
    defer { window.close() }
    for mode in [Mode.light, Mode.dark] {
      var preferences = Preferences()
      preferences.mode = mode
      preferences.look = .classic
      preferences.language = "en"
      preferences.sidebarAgentsByState = true
      workspace.apply(preferences)
      workspace.status.stringValue = ""
      let style = workspace.s
      window.appearance = style.appearance
      scene.put(workspace, 0, 0, 1440, 900)
      let chat = try #require(workspace.focused)
      chat.transcript.accept(.snapshot([
        ChatMessage(id: "answer", role: .assistant, text: """
          # Distance fix

          I checked the route in trail-map and corrected the distance calculation.

          | Route | Expected | Result |
          | --- | ---: | ---: |
          | North ridge | 5 | 5 |
          | Field loop | 5 | 5 |

          ```typescript
          export function distance(dx: number, dy: number) {
            return Math.hypot(dx, dy);
          }
          ```

          ```sh
          vpr test run src/distance.test.ts
          ```

          **Proof** · 2 checks passed
          """, createdAt: .now),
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
      #if FOX_STORE
        let edition = "store"
      #else
        let edition = "direct"
      #endif
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      for (name, offset, detail): (String, CGFloat, Bool) in [
        ("settings-projects", 0, false), ("settings-project-scope-menu", 0, false),
        ("settings-projects-2", 43, false), ("project-settings", 0, true),
        ("project-settings-checkouts", 0, true),
      ] {
        let checkouts = name == "project-settings-checkouts"
        workspace.shell.projects = checkouts ? shell.projects.filter { $0.id != "trail-map" } + projectCheckouts : shell.projects
        workspace.permissions = ["settings:write", "orchestration:operate", "filesystem:read"]
        if checkouts { workspace.permissions.insert("terminal:operate") }
        let settings = Settings(workspace)
        settings.projectSettings.settings = ["current": [:]]
        settings.projectSettings.loaded = true
        if checkouts {
          for id in ["trail-map", "trail-map-checkout"] {
            settings.projectSettings.details["current:" + id] = ["foxdb.diagnostics": diagnostic]
          }
        }
        border.subviews = []
        border.put(settings, 1, 1, 1078, 758)
        settings.advancedExpanded = !detail
        settings.projectSettings.group = nil
        if detail { settings.selectProjectSettings("trail-map") }
        settings.select(.projects)
        scene.layoutSubtreeIfNeeded()
        let sidebarOffset: CGFloat = detail ? 0 : 218
        settings.navigation.contentView.scroll(to: NSPoint(x: 0, y: sidebarOffset))
        settings.navigation.reflectScrolledClipView(settings.navigation.contentView)
        let rows = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
        let scroll = checkouts ? (rows.scrollOffset(for: "Checkouts") ?? 0) - (mode == .dark ? 4 : -8) : offset
        rows.contentView.scroll(to: NSPoint(x: 0, y: scroll))
        rows.reflectScrolledClipView(rows.contentView)
        scene.layoutSubtreeIfNeeded()
        let scopeMenu: NSView?
        if name == "settings-project-scope-menu" {
          func projectPicker(in view: NSView) -> ProjectScopeChoice? {
            if let picker = view as? ProjectScopeChoice, picker.accessibilityLabel() == "Project" { return picker }
            return view.subviews.lazy.compactMap { projectPicker(in: $0) }.first
          }
          let picker = try #require(projectPicker(in: rows))
          let menu = picker.choicesView()
          let anchor = scene.convert(picker.bounds, from: picker)
          scene.put(menu, anchor.minX, anchor.maxY + 4, menu.frame.width, menu.frame.height)
          menu.layoutSubtreeIfNeeded()
          scopeMenu = menu
        } else {
          scopeMenu = nil
        }
        defer { scopeMenu?.removeFromSuperview() }
        scene.displayIfNeeded()
        let bitmap: NSBitmapImageRep
        if real {
          window.orderBack(nil)
          window.displayIfNeeded()
          try await Task.sleep(for: .milliseconds(200))
          if let image = captureWindow(window), image.width == 2880, image.height == 1800 {
            bitmap = NSBitmapImageRep(cgImage: image)
          } else {
            print("Projects real-window capture unavailable. Using AppKit bitmap.")
            bitmap = try makeBitmap(scene, frame)
          }
          window.orderOut(nil)
        } else {
          bitmap = try makeBitmap(scene, frame)
        }
        #expect(!window.isKeyWindow && !NSApp.isActive)
        let filename = "\(edition)-\(mode.rawValue.lowercased())-\(name).png"
        try #require(bitmap.representation(using: .png, properties: [:]))
          .write(to: folder.appending(path: filename))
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
