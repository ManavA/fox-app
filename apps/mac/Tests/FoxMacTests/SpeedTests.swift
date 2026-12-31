import AppKit
import Foundation
@testable import FoxKit
import Testing

@testable import FoxMac

/// Prints how long the sidebar and the composer take. Run it with FOX_SPEED set to a number of computers.
@Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["FOX_SPEED"] != nil)) struct SpeedTests {
  @MainActor @Test func openSettingsPages() throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let settings = Settings(Workspace(FixtureServer(), Preferences(), Tabs(), live: false))
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1080, height: 760), styleMask: [.titled], backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    window.contentView = settings
    settings.frame.size = NSSize(width: 1080, height: 760)
    let bitmap = try #require(settings.bitmapImageRepForCachingDisplay(in: settings.bounds))
    for page in [Settings.Page.general, .appearance, .keyboard, .chat] {
      let samples = (0..<9).map { _ in
        settings.select(.about)
        settings.layoutSubtreeIfNeeded()
        let start = ContinuousClock.now
        settings.select(page)
        settings.layoutSubtreeIfNeeded()
        let open = (ContinuousClock.now - start) / .milliseconds(1)
        settings.cacheDisplay(in: settings.bounds, to: bitmap)
        return (open: open, picture: (ContinuousClock.now - start) / .milliseconds(1))
      }
      print("speed settings \(page.rawValue) open \(samples.map(\.open).sorted()[4]) with picture \(samples.map(\.picture).sorted()[4])")
    }
  }

  @MainActor @Test func measure() throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let count = Int(ProcessInfo.processInfo.environment["FOX_SPEED"] ?? "") ?? 1
    var state = ShellState()
    for computer in 0..<count {
      let mark = computer == 0 ? "" : "\u{1e}computer-\(computer)\u{1f}"
      for index in 0..<10 {
        state.projects.append(Project(id: mark + "project-" + String(index), name: "Trail " + String(index), path: "/sample/trail"))
      }
      for index in 0..<200 {
        var status = ChatStatus.idle
        if index % 40 == 0 { status = .working } else if index % 50 == 1 { status = .needsYou }
        let date = Date(timeIntervalSince1970: 1_790_000_000 - Double(index * 60 + computer))
        state.chats.append(Chat(id: mark + "chat-" + String(index), projectID: mark + "project-" + String(index % 10),
          title: "Route note " + String(index), status: status, updatedAt: date))
      }
    }
    func time(_ name: String, _ rounds: Int, _ work: () -> Void) {
      let samples = (0..<rounds).map { _ in
        let start = ContinuousClock.now
        work()
        let spent = (ContinuousClock.now - start).components
        return Double(spent.seconds) * 1000 + Double(spent.attoseconds) / 1e15
      }.sorted()
      print("speed \(count) \(name) median \(samples[rounds / 2]) worst \(samples[rounds - 1])")
    }
    time("start", 5) {
      let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
      workspace.frame = NSRect(x: 0, y: 0, width: 1280, height: 820)
      workspace.update(state)
      workspace.layoutSubtreeIfNeeded()
    }
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    workspace.frame = NSRect(x: 0, y: 0, width: 1280, height: 820)
    workspace.update(state)
    workspace.layoutSubtreeIfNeeded()
    var next = state
    time("one chat changes", 40) {
      next.chats[7].title += "."
      workspace.update(next)
      workspace.layoutSubtreeIfNeeded()
    }
    let list = workspace.sidebar
    time("sidebar only", 20) {
      next.chats[7].title += "."
      list.update(next, nil)
    }
    time("tree", 20) { _ = next.agentTree }
    time("display", 20) { workspace.displayTab() }
    time("scroll 40 rows", 20) {
      for row in 0..<min(40, list.entries.count) { _ = list.tableView(list.table, viewFor: list.table.tableColumns.first, row: row) }
    }
    workspace.newChat(state.projects[0].id)
    let chat = try #require(workspace.focused)
    var text = ""
    time("type a letter", 40) {
      text += "a"
      chat.replaceComposerPrompt(text)
      workspace.layoutSubtreeIfNeeded()
    }
  }
}
