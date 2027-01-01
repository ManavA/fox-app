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
      let rect = NSRect(x: 0, y: 0, width: width, height: 322)
      let window = LookFixture.Window(contentRect: rect, styleMask: [.borderless], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      let panel = Surface(frame: rect)
      panel.paint(style.canvas)
      window.contentView = panel
      let conversation = Conversation("trail", Draft(preferences), preferences, FixtureServer(), live: false)
      conversation.online = true
      conversation.acceptChatUpdate(.snapshot(LookFixture.queued()))
      let line = conversation.taskProgressLine
      let composer = Surface()
      composer.paint(style.boxFill, style.corner(Measures.composerRadius), style.composerLine)
      let hint = style.label("Message", -1, style.muted)
      panel.put(composer, 12, 246, width - 24, 59)
      composer.put(hint, 10, 10, width - 44, 22)
      let race = RaceCard(try RaceFixture.group("running"), style: style)
      let swarm = RaceCard(try JSONDecoder().decode(WorkGroups.Group.self, from: Data(#"""
        {"swarmId":"map-workers","title":"Read the maps","leadThreadId":"trail","environmentId":"sample",
          "workers":[{"workerId":"reader","title":"Reader","environmentId":"sample","state":"working"}]}
        """#.utf8)), style: style)
      let plan = try runningProgressPlan()
      line.show(item, queue: conversation.queueList, groups: [race, swarm],
        workflow: ["Print the map", "Step 1 of 3, Choose a scale", "Next: Add a legend"], commander: [plan])
      for expanded in [false, true] {
        let height = line.height(for: width - 24)
        panel.put(line, 12, 240 - height, width - 24, height)
        panel.layoutSubtreeIfNeeded()
        let rep = try #require(panel.bitmapImageRepForCachingDisplay(in: rect))
        panel.cacheDisplay(in: rect, to: rep)
        let file = root.appending(path: "\(name)-\(Int(width))\(expanded ? "-open" : "").png")
        try #require(rep.representation(using: .png, properties: [:])).write(to: file)
        if expanded, let scroll = line.subviews.compactMap({ $0 as? NSScrollView }).first,
           let document = scroll.documentView {
          scroll.contentView.scroll(to: NSPoint(x: 0, y: max(0, document.frame.height - scroll.contentView.bounds.height)))
          scroll.reflectScrolledClipView(scroll.contentView)
          panel.cacheDisplay(in: rect, to: rep)
          let more = root.appending(path: "\(name)-\(Int(width))-more.png")
          try #require(rep.representation(using: .png, properties: [:])).write(to: more)
        }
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

@Test @MainActor func sidebarTaskCountYieldsBeforeTitleTruncates() throws {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  workspace.frame = NSRect(x: 0, y: 0, width: 1050, height: 440)
  var chat = Chat(id: "trail", projectID: "map", title: "A project title long enough to fill the sidebar row",
    status: .working, updatedAt: .now)
  chat.todoProgress = SidebarTaskProgress(current: 2, total: 3)
  workspace.update(.init(projects: [Project(id: "map", name: "Map", path: "/sample/map")], chats: [chat]))
  workspace.layoutSubtreeIfNeeded()
  let count = try #require(lookViews(workspace.rail).compactMap { $0 as? NSTextField }.first { $0.stringValue == "2/3" })
  #expect(count.isHidden)
}

@Test @MainActor func customSidebarProgressKeepsTheTitleBaselineAndRoom() throws {
  func labels(for title: String) -> [NSTextField] {
    var preferences = Preferences()
    preferences.sidebarRowLayout = ["top": ["title"], "middle": [], "bottom": []]
    let workspace = Workspace(FixtureServer(), preferences, Tabs(), live: false)
    workspace.frame = NSRect(x: 0, y: 0, width: 1050, height: 440)
    let project = Project(id: "map", name: "Map", path: "/sample/map")
    var chat = Chat(id: "trail", projectID: "map", title: title, status: .working, updatedAt: .now)
    chat.todoProgress = SidebarTaskProgress(current: 2, total: 3)
    workspace.update(.init(projects: [project], chats: [chat]))
    workspace.layoutSubtreeIfNeeded()
    return lookViews(workspace.rail).compactMap { $0 as? NSTextField }
  }
  let short = labels(for: "Trail map")
  let name = try #require(short.first { $0.stringValue == "Trail map" })
  let count = try #require(short.first { $0.stringValue == "2/3" })
  #expect(name.frame.minY == count.frame.minY)
  #expect(name.font?.pointSize == count.font?.pointSize)
  let longTitle = "A project title long enough to fill the sidebar row"
  let long = labels(for: longTitle)
  #expect(long.contains { $0.stringValue == longTitle })
  #expect(!long.contains { $0.stringValue == "2/3" })
}

@Test @MainActor func progressBelongsToEachChatAndEndsWithTheAgent() throws {
  let p = Preferences()
  let first = Conversation("north", Draft(p), p, FixtureServer(), live: false)
  let second = Conversation("south", Draft(p), p, FixtureServer(), live: false)
  let wire = try JSONDecoder().decode(WireItem.self, from: Data(#"""
    {"id":"route","runId":"trail","type":"todo_list","status":"completed",
      "steps":[{"id":"read","text":"Read the map","status":"running"}]}
    """#.utf8))
  let item = try #require(wire.row)
  let frame = NSRect(x: 0, y: 0, width: 900, height: 380)
  let window = LookFixture.Window(contentRect: frame, styleMask: [.borderless], backing: .buffered, defer: false)
  window.isReleasedWhenClosed = false
  defer { window.close() }
  let panes = Surface(frame: frame)
  window.contentView = panes
  panes.put(first, 0, 0, 450, 380)
  panes.put(second, 450, 0, 450, 380)
  for chat in [first, second] {
    chat.working = true
    chat.activeRunID = "trail"
  }
  first.acceptChatUpdate(.snapshot([item]))
  first.layoutSubtreeIfNeeded()
  second.layoutSubtreeIfNeeded()
  #expect(first.taskProgressLine.summary == "Read the map, 1 of 1")
  #expect(second.taskProgressLine.summary.isEmpty)
  first.taskProgressLine.toggle()
  first.working = false
  first.layoutSubtreeIfNeeded()
  #expect(first.taskProgressLine.isHidden)
  #expect(!first.taskProgressLine.expanded)
  first.working = true
  first.activeRunID = "different"
  first.layoutSubtreeIfNeeded()
  #expect(first.taskProgressLine.isHidden)
}

@Test @MainActor func workflowProgressUsesMatchingPlannedSteps() throws {
  let data = Data(#"""
    {"run":{
      "runId":"flow","workflow":"report","title":"Build the report","status":"running",
      "retired":false,"startedAt":"start","updatedAt":"now","plannedSteps":["Read","Write"],
      "progress":{"done":0,"failed":0,"step":{"name":"Read","kind":"agent","status":"running","startedAt":"start"}}
    },"steps":[{"name":"Read","kind":"agent","status":"running","attempts":1,"startedAt":"start"}],"references":[]}
    """#.utf8)
  let detail = try JSONDecoder().decode(WorkflowDetail.self, from: data)
  #expect(Conversation.workflowWords(detail.run, detail: detail) == ["Build the report", "Step 1 of 2, Read", "Next: Write"])
  let other = try JSONDecoder().decode(WorkflowDetail.self, from: Data(String(decoding: data, as: UTF8.self)
    .replacingOccurrences(of: #"["Read","Write"]"#, with: #"["Find","Write"]"#).utf8))
  #expect(Conversation.workflowWords(other.run, detail: other) == ["Build the report", "Read"])
}

@MainActor private func runningProgressPlan() throws -> Plan {
  let plan = SamplePlans.plan("on", title: "Check map updates", approved: 1,
    runs: [SamplePlans.run("map-run", state: "running", [SamplePlans.result("map", "Trail map", "checking")])])
  return try JSONDecoder().decode(Plan.self, from: JSONSerialization.data(withJSONObject: plan))
}

@Test @MainActor func racesAndCommanderDisappearWhenTheyEnd() throws {
  let p = Preferences()
  let first = Conversation("trail", Draft(p), p, FixtureServer(), live: false)
  let other = Conversation("another", Draft(p), p, FixtureServer(), live: false)
  for chat in [first, other] { chat.frame = NSRect(x: 0, y: 0, width: 620, height: 380) }
  let plan = try runningProgressPlan()
  first.planList = try JSONDecoder().decode(PlanList.self, from: JSONSerialization.data(withJSONObject: [
    "plans": [SamplePlans.plan("on", title: plan.body.title, approved: 1,
      runs: [SamplePlans.run("map-run", state: "running", [])])],
    "workflows": true, "mayApprove": true,
  ]))
  first.showRaces([try RaceFixture.group("running")])
  first.layoutSubtreeIfNeeded()
  other.layoutSubtreeIfNeeded()
  #expect(first.taskProgressLine.summary == "2 agents work, 1 waits  ·  Commander · Check map updates")
  #expect(first.taskProgressLine.subviews.compactMap { $0 as? ActionButton }.count == 1)
  #expect(other.taskProgressLine.isHidden)
  first.showRaces([try RaceFixture.group("kept")])
  first.planList = nil
  first.needsLayout = true
  first.layoutSubtreeIfNeeded()
  #expect(first.taskProgressLine.isHidden)
}
