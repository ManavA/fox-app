import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac
@testable import FoxTerm

@Suite(.serialized) struct PanelPictures {
  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_PANELS_PICTURES"] != nil))
  @MainActor func capture() async throws {
    let root = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_PANELS_PICTURES"]))
    defer { NativeStrings.choice = nil }
    for look in ["light", "dark", "terminal"] {
      for (size, width) in [("wide", CGFloat(1280)), ("small", 720)] {
        for language in size == "small" ? ["de"] : ["en"] {
          NativeStrings.choice = language
          var preferences = Preferences()
          preferences.language = language
          preferences.mode = look == "light" ? .light : .dark
          if look == "terminal" { preferences.appLook = .terminal }
          let stage = PanelStage(size: NSSize(width: width, height: 620), preferences, patches: ["a.swift": "+one"])
          defer { stage.window.close() }
          let w = stage.w
          func shot(_ name: String, _ view: NSView? = nil) throws {
            let view = view ?? w
            view.layoutSubtreeIfNeeded()
            view.layoutSubtreeIfNeeded()
            let rep = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
            view.cacheDisplay(in: view.bounds, to: rep)
            try #require(rep.representation(using: .png, properties: [:])).write(to: root.appending(path: "\(name)-\(look)-\(size).png"))
          }
          w.showLinkedItems()
          try shot("linked-empty")
          try stage.update { $0[0].sidebarPullRequests = [try PanelStage.request(12), try PanelStage.request(13, "Fix the scale bar on small screens", state: "merged"),
            try PanelStage.request(9, "Use one colour for water", state: "closed")] }
          try shot("linked-list")
          w.closePane(.dock(.linked, "map"))
          stage.update { $0.append(Chat(id: "side", projectID: "trail-map", title: "Side chat", status: .idle, updatedAt: .now, sideChatParentID: "map")) }
          w.showPanel(.chat("side"), beside: .chat("map"))
          try shot("side-chat")
          w.closePane(.chat("side"))
          w.inspectFiles(path: "distance.ts")
          try await Task.sleep(for: .milliseconds(300))
          try shot("files")
          let pages = SamplePages(pulls: 3)
          w.pages[.pulls] = PullRequestsPage(w.s, workspace: w, sources: { [PageSource(id: nil, name: "Studio", host: pages)] }, cache: nil)
          w.showPullRequest()
          try await Task.sleep(for: .milliseconds(200))
          try shot("pull-request")
          let request = try #require(stage.inspector(.pullRequest)?.customContent as? PullRequestView)
          #expect(request.head.frame.minY == 0, "The title starts out of sight")
          w.closePane(.dock(.pullRequest, "map"))
          let terminal = Pane.terminal("map", "term-1")
          w.showPanel(terminal)
          w.layoutSubtreeIfNeeded()
          (w.panes[terminal]?.content as? TerminalView)?.onGridConflict?(true)
          try shot("terminal-size")
          w.closePane(terminal)
        }
      }
    }
  }
}
