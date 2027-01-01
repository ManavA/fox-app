import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_PROGRESS_PICTURES"] != nil))
@MainActor func captureTaskProgress() async throws {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let path = try #require(ProcessInfo.processInfo.environment["FOX_PROGRESS_PICTURES"])
  let root = URL(filePath: path)
  try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
  let decoded = try JSONDecoder().decode(WireItem.self, from: Data(#"""
    {"id":"route","runId":"trail","type":"todo_list","status":"completed","steps":[
      {"id":"read","text":"Read the trail notes","status":"completed","durationMs":42000},
      {"id":"sketch","text":"Sketch the new layout","status":"running"},
      {"id":"check","text":"Check the layout on a small screen","status":"pending"}
    ]}
    """#.utf8))
  let item = try #require(decoded.row)
  for (name, mode) in [("light", Mode.light), ("dark", Mode.dark)] {
    for width in [CGFloat(620), 360] {
      var preferences = Preferences()
      preferences.mode = mode
      let style = Style(preferences)
      let rect = NSRect(x: 0, y: 0, width: width, height: 215)
      let window = LookFixture.Window(contentRect: rect, styleMask: [.borderless], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      let panel = Surface(frame: rect)
      panel.paint(style.canvas)
      window.contentView = panel
      let line = TaskProgressLine(style) {}
      let composer = Surface()
      composer.paint(style.boxFill, style.corner(Measures.composerRadius), style.composerLine)
      let hint = style.label("Message", -1, style.muted)
      panel.put(composer, 12, 142, width - 24, 59)
      composer.put(hint, 10, 10, width - 44, 22)
      line.show(item)
      for expanded in [false, true] {
        let height = line.height(for: width - 24)
        panel.put(line, 12, 136 - height, width - 24, height)
        panel.layoutSubtreeIfNeeded()
        let rep = try #require(panel.bitmapImageRepForCachingDisplay(in: rect))
        panel.cacheDisplay(in: rect, to: rep)
        let file = root.appending(path: "\(name)-\(Int(width))\(expanded ? "-open" : "").png")
        try #require(rep.representation(using: .png, properties: [:])).write(to: file)
        line.toggle()
      }
      let sidebarRect = NSRect(x: 0, y: 0, width: width == 620 ? 1050 : 880, height: 440)
      let workspace = Workspace(FixtureServer(), preferences, Tabs(), live: false)
      window.contentView = workspace
      window.setContentSize(sidebarRect.size)
      workspace.frame = sidebarRect
      workspace.apply(preferences)
      var chat = Chat(id: "trail", projectID: "map", title: "Trail map", status: .working, updatedAt: .now)
      chat.todoProgress = SidebarTaskProgress(current: 2, total: 3)
      workspace.update(.init(projects: [Project(id: "map", name: "Trail map", path: "/sample/map")], chats: [chat]))
      workspace.open("trail")
      workspace.layoutSubtreeIfNeeded()
      try await Task.sleep(for: .milliseconds(350))
      workspace.layoutSubtreeIfNeeded()
      let sidebar = workspace.rail
      let workspaceRep = try #require(workspace.bitmapImageRepForCachingDisplay(in: workspace.bounds))
      workspace.cacheDisplay(in: workspace.bounds, to: workspaceRep)
      let scale = CGFloat(workspaceRep.pixelsWide) / workspace.bounds.width
      let rail = CGRect(x: 0, y: 0, width: sidebar.bounds.width * scale,
        height: workspace.bounds.height * scale)
      let image = try #require(workspaceRep.cgImage?.cropping(to: rail))
      let rep = NSBitmapImageRep(cgImage: image)
      let file = root.appending(path: "\(name)-\(Int(width))-sidebar.png")
      try #require(rep.representation(using: .png, properties: [:])).write(to: file)
      window.contentView = nil
    }
  }
}
