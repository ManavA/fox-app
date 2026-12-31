import AppKit
import FoxTerm
import QuartzCore
import SwiftUI
import Testing
import WebKit

@testable import FoxKit
@testable import FoxMac

@MainActor private final class CaptureWindow: NSWindow {
  var fixtureBackingScale: CGFloat?
  override var backingScaleFactor: CGFloat { fixtureBackingScale ?? super.backingScaleFactor }
  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }
}

@MainActor private final class MenuCapture: NSObject {
  let menu: NSMenu
  let read: () -> NSBitmapImageRep?
  private let deadline = Date().addingTimeInterval(2)
  var frame: NSBitmapImageRep?

  init(menu: NSMenu, read: @escaping () -> NSBitmapImageRep?) {
    self.menu = menu
    self.read = read
  }

  @objc func tick(_ timer: Timer) {
    frame = read()
    if frame != nil || Date() >= deadline || NSApp.isActive {
      timer.invalidate()
      menu.cancelTrackingWithoutAnimation()
    }
  }
}

@Suite(.serialized)
@MainActor
struct ThemePictures {
  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_SHARED_LOOK_PICTURES"] != nil))
  func captureSharedLook() async throws {
    let env = ProcessInfo.processInfo.environment
    let root = URL(filePath: try #require(env["FOX_SHARED_LOOK_PICTURES"]))
    let bitmap = env["FOX_THEME_BITMAP"] == "1"
    if !bitmap {
      try await waitForIdle()
      _ = NSApplication.shared.setActivationPolicy(.accessory)
      try #require(!NSApp.isActive)
    }
    let window = CaptureWindow(
      contentRect: NSRect(x: 30, y: 35, width: 1440, height: 900),
      styleMask: [.titled, .fullSizeContentView, .closable, .resizable], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    if bitmap { window.fixtureBackingScale = 2 }
    defer { window.close() }

    let fixture = FixtureServer()
    let app = Application(server: fixture, live: false, window: window)
    let workspace = app.workspace
    workspace.providers = try JSONDecoder().decode([Provider].self, from: Data("""
      [
        {"status":"ready","instanceId":"codex","driver":"codex","displayName":"Codex",
           "models":[{"slug":"gpt-5.4","name":"GPT-5.4","capabilities":{"optionDescriptors":[
            {"id":"reasoningEffort","label":"Reasoning","type":"select","role":"reasoning","currentValue":"medium",
             "options":[{"id":"low","label":"Low"},{"id":"medium","label":"Medium"},{"id":"high","label":"High"}]}]}}]},
        {"status":"ready","instanceId":"claudeAgent","driver":"claudeAgent","displayName":"Claude",
           "models":[{"slug":"claude-opus-4-6","name":"Claude Opus 4.6"}]}
      ]
      """.utf8))
    workspace.scratchRoot = "/sample/scratch"
    workspace.status.stringValue = ""
    workspace.hasShell = true
    let trail = Project(id: "trail", name: "trail-map", path: "/sample/trail-map")
    let notes = Project(id: "notes", name: "field-notes", path: "/sample/field-notes")
    let start = Date.now.addingTimeInterval(-14_400)
    let run = "distance"
    let chat = Chat(id: "distance", projectID: trail.id, title: "Fix the distance function",
      status: .idle, updatedAt: start, model: FoxModel(instanceId: "codex", model: "gpt-5.4"))
    let messages: [ChatMessage] = [
      .init(id: "prompt", role: .user, text: "Fix the distance function and check both argument orders.",
        createdAt: start, runID: run),
      .init(id: "failed", role: .tool, text: "node --input-type=module",
        createdAt: start.addingTimeInterval(1), isCommand: true, runID: run, state: .failed,
        detail: .tool(input: "node --input-type=module", output: """
          AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
          -5 !== 5
          {
            generatedMessage: true,
            code: 'ERR_ASSERTION',
            actual: -5,
            expected: 5,
            operator: 'strictEqual',
            diff: 'simple'
          }

          Node.js v26.15.1
          """, exitCode: 1)),
      .init(id: "edit", role: .diff, text: "trail-map/distance.ts",
        createdAt: start.addingTimeInterval(2), runID: run,
        detail: .diff(path: "trail-map/distance.ts", patch: "-return a - b\n+return Math.abs(a - b)")),
      .init(id: "diff", role: .tool, text: "git diff", createdAt: start.addingTimeInterval(3),
        isCommand: true, runID: run, detail: .tool(input: "git diff", output: "", exitCode: 0)),
      .init(id: "verify", role: .tool, text: "node --input-type=module",
        createdAt: start.addingTimeInterval(4), duration: 2, isCommand: true, runID: run,
        detail: .tool(input: #"node --input-type=module -e 'import assert from "node:assert/strict"; import {distance} from "./distance.ts"'"#,
          output: "", exitCode: 0)),
      .init(id: "answer", role: .assistant, text: """
        ## Distance fix

        - Updated `distance.ts:1` to use `Math.abs(a - b)`, so swapping the inputs gives the same non-negative distance.
        - Ran `git diff`. The whitespace check, TypeScript type check, and four runtime assertions passed.

        | Call | Result |
        | --- | ---: |
        | `distance(3, 8)` | 5 |
        | `distance(8, 3)` | 5 |

        ```typescript
        export function distance(a: number, b: number) {
          return Math.abs(a - b);
        }
        ```

        ```sh
        git diff
        git diff --check
        tsc --noEmit distance.ts
        ```
        """, createdAt: start.addingTimeInterval(5), runID: run),
    ]
    var frame = 0
    for mode in [Mode.light, .dark] {
      let folder = root.appending(path: mode.rawValue.lowercased())
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      func shot(_ name: String) async throws {
        frame += 1
        try await capture(window, name, style: workspace.s, frameNumber: frame, in: folder,
          bitmap: bitmap, menu: nil, anchor: nil, terminal: nil, scale: 2)
      }
      workspace.closeTabs(workspace.tabs.ids)
      workspace.tabs = Tabs()
      var preferences = Preferences()
      preferences.mode = mode
      preferences.agent = "codex"
      preferences.model = "gpt-5.4"
      preferences.boringSidebarEnabled = true
      preferences.sidebarAgentsByState = true
      workspace.apply(preferences)
      workspace.update(.init(projects: [trail]))
      workspace.newChat(trail.id)
      let draft = try #require(workspace.focused)
      draft.draftBranchName = "main"
      draft.refresh()
      try await shot("new-chat")

      workspace.closeTabs(workspace.tabs.ids)
      preferences.boringSidebarEnabled = true
      preferences.sidebarAgentsByState = false
      preferences.sidebarProjectSortOrder = .manual
      workspace.apply(preferences)
      if workspace.sidebar.s.sidebarAgentsByState {
        workspace.rail.subviews.compactMap { $0 as? ActionButton }
          .first { $0.accessibilityLabel() == "Show project folders" }?.invoke()
      }
      workspace.tabs.projectOrder = [notes.id, trail.id]
      workspace.update(.init(projects: [notes, trail], chats: [chat]))
      workspace.open(chat.id)
      if mode == .dark { _ = workspace.tabs.reopen { _ in false } }
      let conversation = try #require(workspace.focused)
      conversation.existingCheckout = try JSONDecoder().decode(ComposerCheckout.self,
        from: Data(#"{"branch":"main","runtimeMode":"full-access"}"#.utf8))
      conversation.checkoutStatus = try JSONDecoder().decode(Checkout.self, from: Data("""
        {"isRepo":true,"hasPrimaryRemote":true,"isDefaultRef":true,"refName":"main","workingTree":{"files":[
          {"path":"distance.ts","insertions":9,"deletions":1},
          {"path":"distance.test.ts","insertions":16,"deletions":0}
        ]}}
        """.utf8))
      workspace.chromeChangesCount = 2
      conversation.acceptChatUpdate(.snapshot(messages))
      conversation.refresh()
      let transcript = conversation.transcript
      workspace.layoutSubtreeIfNeeded()
      transcript.scrollToEnd()
      try await shot("main-one-chat")

      preferences.look = .oled
      preferences.boringSidebarEnabled = true
      preferences.sidebarAgentsByState = true
      workspace.apply(preferences)
      if !workspace.sidebar.s.sidebarAgentsByState {
        workspace.rail.subviews.compactMap { $0 as? ActionButton }
          .first { $0.accessibilityLabel() == "List agents by state" }?.invoke()
      }
      _ = workspace.tabs.reopen { _ in false }
      workspace.layoutSubtreeIfNeeded()
      let alternateChat = try #require(workspace.focused)
      alternateChat.checkoutStatus = conversation.checkoutStatus
      alternateChat.existingCheckout = conversation.existingCheckout
      alternateChat.acceptChatUpdate(.snapshot(messages))
      alternateChat.refresh()
      let alternate = alternateChat.transcript
      alternate.toggleRun(run)
      let failed = try #require(messages.first { $0.id == "failed" })
      let failedIndex = try #require(alternate.items.firstIndex { $0.id == failed.id })
      if !alternate.groupIsOpen(failedIndex) { alternate.toggleGroup(failed.id) }
      if !alternate.detailIsOpen(failed) { alternate.toggle(failed.id) }
      alternate.scrollToMessage("failed")
      let offset = alternate.contentView.bounds.minY
      alternate.contentView.scroll(to: NSPoint(x: 0, y: offset + 253))
      alternate.reflectScrolledClipView(alternate.contentView)
      try await shot("conversation-table-and-code")
    }
  }

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_CHANGES_PAGE"] != nil))
  func captureChangesPage() async throws {
    let environment = ProcessInfo.processInfo.environment
    let folder = URL(filePath: try #require(environment["FOX_CHANGES_PAGE"]))
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let bitmap = environment["FOX_THEME_BITMAP"] == "1"
    if !bitmap {
      try await waitForIdle()
      _ = NSApplication.shared.setActivationPolicy(.accessory)
      try #require(!NSApp.isActive)
    }
    #if FOX_STORE
      let edition = "store"
    #else
      let edition = "direct"
    #endif
    let window = CaptureWindow(contentRect: NSRect(x: 40, y: 40, width: 1440, height: 900),
      styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let server = WorkspacePictureServer(changesPage: true)
    let app = Application(server: server, live: false, window: window)
    let workspace = app.workspace
    workspace.status.stringValue = ""
    workspace.providers = [
      .init(status: "ready", instanceId: "codex", driver: "codex", displayName: "Codex",
        models: [.init(slug: "gpt-5.4", name: "GPT-5.4", capabilities: nil)]),
      .init(status: "ready", instanceId: "claude", driver: "claudeAgent", displayName: "Claude",
        models: [.init(slug: "claude-sonnet-4-6", name: "Sonnet 4.6", capabilities: nil)]),
    ]
    let trail = Project(id: "trail", name: "trail-map", path: "/sample/trail-map")
    let notes = Project(id: "notes", name: "field-notes", path: "/sample/field-notes")
    let date = Date.now.addingTimeInterval(-14_400)
    let chat = Chat(id: "distance", projectID: trail.id, title: "Fix the distance function",
      status: .idle, updatedAt: date, model: .init(instanceId: "codex", model: "gpt-5.4"))
    let review = Chat(id: "review", projectID: notes.id, title: "Review trail labels",
      status: .idle, updatedAt: date, model: .init(instanceId: "claude", model: "claude-sonnet-4-6"))
    workspace.update(.init(projects: [trail, notes], chats: [chat, review]))
    workspace.tabs = Tabs()
    _ = workspace.tabs.open(chat.id)
    workspace.displayTab()
    var messages = Self.comparisonChat(at: date)
    messages[1].text = messages[1].text.replacingOccurrences(of: "## What changed\n\n", with: "")
      .replacingOccurrences(of: "Sources/distance.ts", with: "distance.ts")
    messages[1].text = messages[1].text.split(separator: "\n", omittingEmptySubsequences: false)
      .filter { !$0.hasPrefix("printf ") }.joined(separator: "\n")
    workspace.inspectChanges()
    let inspector = try #require(workspace.inspector)
    var answer = messages[1]
    answer.runID = "distance-fix"
    let edit = ChatMessage(id: "distance-edit", role: .diff, text: "", createdAt: date,
      runID: "distance-fix", detail: .diff(path: "distance.ts", patch: "+return Math.abs(difference);"))
    await inspector.loadTask?.value
    await inspector.inlineTasks["distance.ts"]?.value
    await inspector.inlineTasks["preview.html"]?.value
    try #require(inspector.showingChanges)
    try #require(inspector.inlineDiff.patches.count == 2,
      "Scope \(inspector.changesScope), files \(inspector.inlineDiff.files.map(\.path)), status \(inspector.status.stringValue), root \(inspector.cwd)")
    for (index, entry) in [(Mode.light, "light"), (.dark, "dark")].enumerated() {
      var preferences = workspace.p
      preferences.mode = entry.0
      preferences.look = .fox
      preferences.diffLayout = .stacked
      preferences.sidebarAgentsByState = false
      preferences.sidebarWorkingShelfEnabled = false
      preferences.boringSidebarEnabled = true
      workspace.apply(preferences)
      window.appearance = NSAppearance(named: entry.0 == .dark ? .darkAqua : .aqua)
      workspace.layoutSubtreeIfNeeded()
      let current = try #require(workspace.primary)
      current.acceptChatUpdate(.snapshot([edit, answer]))
      current.checkoutStatus = try await server.checkout("/sample/trail-map")
      current.needsLayout = true
      workspace.layoutSubtreeIfNeeded()
      current.layoutSubtreeIfNeeded()
      current.transcript.flush()
      current.transcript.scrollToMessage("answer")
      try #require(current.transcript.mounted > 0 && !current.transcript.isHiddenOrHasHiddenAncestor,
        "Conversation \(current.frame), transcript \(current.transcript.frame), hero \(current.isHero)")
      workspace.sidebar.table.layoutSubtreeIfNeeded()
      for row in 0..<workspace.sidebar.table.numberOfRows {
        _ = workspace.sidebar.table.view(atColumn: 0, row: row, makeIfNecessary: true)
      }
      inspector.inlineDiff.scroll.contentView.scroll(to: .zero)
      inspector.inlineDiff.layoutSubtreeIfNeeded()
      let gutter = inspector.inlineDiff.doc.subviews.lazy.flatMap(\.subviews)
        .first { $0.identifier?.rawValue == "diff-comment:preview.html:+19" } as? ActionButton
      gutter?.interaction?(true, false)
      try await capture(window, "\(edition)-\(entry.1)-changes-panel", style: workspace.s,
        frameNumber: index + 1, in: folder, bitmap: bitmap, menu: nil, anchor: nil,
        terminal: nil, scale: 2)
    }
  }

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_WORKSPACE_PICTURES"] != nil
    || ProcessInfo.processInfo.environment["FOX_TERMINAL_PAGE_PICTURES"] != nil))
  func captureWorkspaceParity() async throws {
    let environment = ProcessInfo.processInfo.environment
    let terminalOnly = environment["FOX_TERMINAL_PAGE_PICTURES"]
    let folder = URL(filePath: try #require(terminalOnly ?? environment["FOX_WORKSPACE_PICTURES"]))
    let bitmap = environment["FOX_THEME_BITMAP"] == "1"
    if !bitmap {
      try await waitForIdle()
      _ = NSApplication.shared.setActivationPolicy(.accessory)
      try #require(!NSApp.isActive)
    }
    let bounds = NSRect(x: 40, y: 40, width: 1440, height: 900)
    let window = CaptureWindow(contentRect: bounds, styleMask: [.titled, .fullSizeContentView],
      backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let server = WorkspacePictureServer()
    let app = Application(server: server, live: false, window: window)
    let w = app.workspace
    w.status.stringValue = ""
    w.providers = [
      .init(status: "ready", instanceId: "codex", driver: "codex", displayName: "Codex",
        models: [.init(slug: "gpt-5.4", name: "GPT-5.4", capabilities: nil)]),
      .init(status: "ready", instanceId: "claude", driver: "claudeAgent", displayName: "Claude",
        models: [.init(slug: "claude-sonnet-4-6", name: "Sonnet 4.6", capabilities: nil)]),
    ]
    let trail = Project(id: "trail", name: "trail-map", path: "/sample/trail-map")
    let notes = Project(id: "notes", name: "field-notes", path: "/sample/field-notes")
    let date = Date.now.addingTimeInterval(-14_400)
    let chat = Chat(id: "distance", projectID: trail.id, title: "Fix the distance function",
      status: .idle, updatedAt: date, model: .init(instanceId: "codex", model: "gpt-5.4"))
    let review = Chat(id: "review", projectID: notes.id, title: "Review trail labels",
      status: .idle, updatedAt: date, model: .init(instanceId: "claude", model: "claude-sonnet-4-6"))
    w.update(.init(projects: [trail, notes], chats: [chat, review]))
    w.chromeChangesCount = 2
    let chatPane = Pane.chat(chat.id)
    let terminals = (1...3).map { Pane.terminal(chat.id, "terminal-\($0)") }
    let standalone = Pane.terminal("terminal-draft", "terminal-standalone")
    w.terminals = try JSONDecoder().decode([TerminalInfo].self, from: Data("""
      [
      {"threadId":"distance","terminalId":"terminal-1","cwd":"/sample/trail-map","label":"Terminal 1","status":"running"},
      {"threadId":"distance","terminalId":"terminal-2","cwd":"/sample/trail-map","label":"Terminal 2","status":"running"},
      {"threadId":"distance","terminalId":"terminal-3","cwd":"/sample/trail-map","label":"Terminal 3","status":"running"},
      {"threadId":"terminal-draft","terminalId":"terminal-standalone","cwd":"/sample/field-notes","label":"Terminal 1","status":"running"}
      ]
      """.utf8))
    var serial = 0
    for (mode, name) in [(Mode.light, "light"), (.dark, "dark")] {
      let target = folder.appending(path: name)
      try FileManager.default.createDirectory(at: target, withIntermediateDirectories: true)
      func shot(_ state: String) async throws {
        serial += 1
        w.layoutSubtreeIfNeeded()
        w.chromeChangesCount = 2
        w.layoutSubtreeIfNeeded()
        w.primary?.transcript.flush()
        if terminalOnly != nil { w.primary?.transcript.scrollToMessage("answer") }
        else { w.primary?.transcript.scrollToEnd() }
        w.sidebar.table.layoutSubtreeIfNeeded()
        for row in 0..<w.sidebar.table.numberOfRows {
          _ = w.sidebar.table.view(atColumn: 0, row: row, makeIfNecessary: true)
        }
        let visibleTerminal = w.selected.flatMap { w.panes[$0]?.content as? TerminalView }
        try await capture(window, state, style: w.s, frameNumber: serial, in: target, bitmap: bitmap,
          menu: nil, anchor: nil, terminal: visibleTerminal, scale: 2, overlay: w.workspaceMenu)
      }
      var p = w.p
      p.mode = mode
      p.look = .fox
      if terminalOnly != nil { p.terminalFontSize = 13 }
      w.apply(p)
      w.tabs = Tabs()
      let selected = w.tabs.open(chat.id)
      w.displayTab()
      var transcript = Self.comparisonChat(at: date)
      transcript[1].text = transcript[1].text.replacingOccurrences(of: "## What changed\n\n", with: "")
      transcript[1].text = transcript[1].text.replacingOccurrences(of: "./Sources/distance.ts", with: "distance.ts")
      transcript[1].text = transcript[1].text.split(separator: "\n", omittingEmptySubsequences: false)
        .filter { !$0.hasPrefix("printf ") }.joined(separator: "\n")
      for index in transcript.indices { transcript[index].runID = "route-check" }
      let message = ChatMessage(id: "command", role: .tool, text: "", createdAt: date,
        isCommand: true, runID: "route-check",
        detail: .tool(input: "git diff", output: " M distance.ts", exitCode: 0))
      let edit = ChatMessage(id: "patch", role: .diff, text: "", createdAt: date,
        runID: "route-check", detail: .diff(path: "distance.ts", patch: "+return Math.abs(difference);"))
      let conversation = try #require(w.primary)
      if terminalOnly != nil { transcript.removeFirst() }
      conversation.acceptChatUpdate(.snapshot((terminalOnly == nil ? [message, edit] : [edit]) + transcript))
      if terminalOnly != nil {
        let one = terminals[0]
        let two = terminals[1]
        let three = terminals[2]
        let listed = try JSONDecoder().decode([TerminalInfo].self, from: Data("""
          [
            {"threadId":"distance","terminalId":"terminal-1","cwd":"/sample/trail-map","label":"Terminal 6","status":"running"},
            {"threadId":"distance","terminalId":"terminal-2","cwd":"/sample/trail-map","label":"Terminal 7","status":"running"},
            {"threadId":"distance","terminalId":"terminal-3","cwd":"/sample/trail-map","label":"Terminal 8","status":"running"}
          ]
          """.utf8))
        func arrange(_ group: FoxMac.Layout, focus: Pane) {
          w.tabs.replace(selected, with: .split(UUID(), false, 704.0 / 1184.0, .pane(chatPane), group))
          w.tabs.remember(focus, in: selected)
          w.displayTab()
          w.focus(focus, takingResponder: false)
          w.layoutSubtreeIfNeeded()
        }
        func feed(_ pane: Pane, index: Int, command: Bool = false) async throws {
          let host = try #require(w.panes[pane])
          let terminal = try #require(host.content as? TerminalView)
          let onTitle = terminal.onTitle
          await withCheckedContinuation { continuation in
            terminal.onTitle = { _ in continuation.resume() }
            terminal.connect(WorkspacePictureTerminal(index, command: command, rows: terminal.terminalSize.rows))
          }
          terminal.onTitle = onTitle
          host.needsLayout = true
        }
        w.terminals = mode == .light ? Array(listed.prefix(2)).enumerated().map {
          $0.element.withLabel("Terminal \($0.offset + 3)")
        } : []
        arrange(.pane(mode == .light ? two : one), focus: mode == .light ? two : one)
        try await feed(mode == .light ? two : one, index: 4, command: true)
        try await shot("terminal-beside-chat")

        p.look = try #require(Look(rawValue: "classic"))
        w.apply(p)
        w.terminals = mode == .dark ? zip(listed, [6, 9, 10]).map {
          $0.withLabel("Terminal \($1)")
        } : listed
        let stack = Layout.split(UUID(), true, 0.5, .pane(one),
          .split(UUID(), true, 0.5, .pane(two), .pane(three)))
        arrange(stack, focus: three)
        try #require(w.primary).acceptChatUpdate(.snapshot([edit] + transcript))
        for (index, pane) in [one, two, three].enumerated() { try await feed(pane, index: index + 6) }
        try await shot("workspace-four-panes")
        continue
      }
      try await shot("tabs-1")
      let draftTitles = ["Trail distances", "Review map labels", "Check elevation",
        "Update route notes", "Validate coordinates", "Review trail markers", "Compare map scales",
        "Review test coverage", "Check boundary cases", "Update route summary", "Verify distance units"]
      for (index, title) in draftTitles.enumerated() {
        w.newChat(trail.id)
        if let id = w.selected?.chatID { w.setDraftTabTitle(title, chat: id) }
        if index == 2 || index == 10 {
          w.selectTab(selected)
          try #require(w.tabs.ids.count == index + 2)
          if index == 10 { window.setContentSize(NSSize(width: 2320, height: bounds.height)) }
          try await shot("tabs-\(w.tabs.ids.count)")
          if index == 10 { window.setContentSize(bounds.size) }
        }
      }
      for id in w.tabs.ids where id != selected { w.tabs.close(id) }
      w.tabs.active = selected
      w.displayTab()
      w.newChat(trail.id)
      let terminalTab = w.tabs.insert(.pane(standalone))
      w.selectTab(selected)
      w.updateSidebar()
      w.sidebar.table.reloadData()
      try await shot("tab-strip-three-tabs")

      p.look = .oled
      w.apply(p)
      w.tabs.close(terminalTab)
      for id in w.tabs.ids where id != selected { w.tabs.close(id) }
      w.tabs.active = selected
      w.displayTab()
      try #require(w.primary).acceptChatUpdate(.snapshot([message, edit] + transcript))
      w.inspectChanges()
      await w.inspector?.loadTask?.value
      await w.inspector?.previewTask?.value
      for task in w.inspector?.inlineTasks.values.map({ $0 }) ?? [] { await task.value }
      try await shot("changes-panel")
      w.inspector?.dismiss()
      let terminalOnlyTab = w.tabs.insert(.pane(standalone))
      w.displayTab()
      w.selectTab(terminalOnlyTab)
      let standaloneTerminal = try #require(w.panes[standalone]?.content as? TerminalView)
      await withCheckedContinuation { continuation in
        standaloneTerminal.onTitle = { _ in continuation.resume() }
        standaloneTerminal.connect(WorkspacePictureTerminal(1, command: true))
      }
      standaloneTerminal.onTitle = nil
      serial += 1
      try await capture(window, "terminal-pane", style: w.s, frameNumber: serial, in: target,
        bitmap: bitmap, menu: nil, anchor: nil, terminal: standaloneTerminal, scale: 2, verifyCanvas: false)
      w.close(terminalOnlyTab)
      w.selectTab(selected)
      w.showPanel(terminals[0], beside: chatPane)
      let sideTerminal = try #require(w.panes[terminals[0]]?.content as? TerminalView)
      await withCheckedContinuation { continuation in
        sideTerminal.onTitle = { _ in continuation.resume() }
        sideTerminal.connect(WorkspacePictureTerminal(1, command: true))
      }
      sideTerminal.onTitle = nil
      try await shot("workspace-two-panes")
      let quick = app.quickTerminal
      quick.open(from: w, showWindow: false)
      await quick.opening?.value
      let quickWindow = try #require(quick.window)
      let quickView = try #require(quick.terminal)
      await withCheckedContinuation { continuation in
        quickView.onTitle = { _ in continuation.resume() }
        quickView.connect(WorkspacePictureTerminal(1, command: true))
      }
      quickView.onTitle = nil
      serial += 1
      try await capture(quickWindow, "quick-terminal", style: w.s, frameNumber: serial, in: target,
        bitmap: bitmap, menu: nil, anchor: nil, terminal: quickView, scale: 2, verifyCanvas: false)
      quick.close()
      let stack = Layout.split(UUID(), true, 0.52, .pane(terminals[0]),
        .split(UUID(), true, 0.5, .pane(terminals[1]), .pane(terminals[2])))
      w.tabs.replace(selected, with: .split(UUID(), false, 704.0 / 1184.0, .pane(chatPane), stack))
      w.displayTab()
      w.layoutSubtreeIfNeeded()
      for (index, pane) in terminals.enumerated() {
        let host = try #require(w.panes[pane])
        let terminal = try #require(host.content as? TerminalView)
        host.name("Terminal \(index + 1)", folder: trail.name)
        await withCheckedContinuation { continuation in
          terminal.onTitle = { _ in continuation.resume() }
          terminal.connect(WorkspacePictureTerminal(index + 1))
        }
        terminal.onTitle = nil
      }
      w.focus(terminals[2], takingResponder: false)
      try await shot("workspace-four-panes")
      if mode == .dark {
        w.arrangePanes(.split(UUID(), false, 704.0 / 1184.0, .pane(chatPane), .pane(terminals[0])))
        let additional = try JSONDecoder().decode([TerminalInfo].self, from: Data("""
          [
          {"threadId":"distance","terminalId":"terminal-1","cwd":"/sample/trail-map","label":"Terminal 5","status":"running"},
          {"threadId":"distance","terminalId":"terminal-4","cwd":"/sample/trail-map","label":"Terminal 4","status":"running"},
          {"threadId":"distance","terminalId":"terminal-5","cwd":"/sample/trail-map","label":"Terminal 6","status":"running"}
          ]
          """.utf8))
        w.terminals = w.terminals.filter { $0.terminalId != "terminal-1" } + additional
      }
      w.focus(terminals[0], takingResponder: false)
      w.layoutSubtreeIfNeeded()
      let cell = try #require(w.tabCells[selected])
      w.showTabActions(selected, at: cell.convert(NSPoint(x: 77, y: 17), to: nil))
      try await shot("workspace-tab-menu")
      w.workspaceMenu?.dismiss()
      w.showWorkspaceSplitMenu()
      try await shot("workspace-split-menu")
      w.workspaceMenu?.dismiss()
    }
  }

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_COMPOSER_PICTURES"] != nil))
  func captureComposerParity() async throws {
    let environment = ProcessInfo.processInfo.environment
    let folder = URL(filePath: try #require(environment["FOX_COMPOSER_PICTURES"]))
    let bitmap = environment["FOX_THEME_BITMAP"] == "1"
    if !bitmap {
      try await waitForIdle()
      _ = NSApplication.shared.setActivationPolicy(.accessory)
      try #require(!NSApp.isActive)
    }
    let fixture = FixtureServer(sample: true)
    var stream = fixture.shell().makeAsyncIterator()
    let initial = try #require(try await stream.next())
    let window = CaptureWindow(contentRect: NSRect(x: 30, y: 35, width: 1440, height: 900),
      styleMask: [.titled, .fullSizeContentView, .closable, .resizable], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let app = Application(server: fixture, live: false, window: window)
    let workspace = app.workspace
    workspace.providers = try JSONDecoder().decode([Provider].self, from: Data("""
      [
        {"status":"ready","instanceId":"codex","driver":"codex","displayName":"Codex",
          "models":[{"slug":"gpt-5.4","name":"GPT-5.4","capabilities":{"optionDescriptors":[
            {"id":"reasoningEffort","label":"Reasoning","type":"select","role":"reasoning","currentValue":"medium",
              "options":[{"id":"low","label":"Low"},{"id":"medium","label":"Medium"},{"id":"high","label":"High"},
                {"id":"xhigh","label":"Extra High"},{"id":"max","label":"Max"}]},
            {"id":"ultracode","label":"Ultracode","type":"boolean","currentValue":false}]}},
            {"slug":"gpt-5.4-mini","name":"GPT-5.4 mini"}]},
        {"status":"ready","instanceId":"claudeAgent","driver":"claudeAgent","displayName":"Claude",
          "models":[{"slug":"claude-opus-4-6","name":"Claude Opus 4.6"}]},
        {"status":"ready","instanceId":"antigravity","driver":"antigravity","displayName":"Antigravity",
          "models":[{"slug":"gemini-3-pro","name":"Gemini 3 Pro"}]}
      ]
      """.utf8))
    workspace.scratchRoot = "/scratch"
    let sourceProject = try #require(initial.projects.first)
    let project = Project(id: sourceProject.id, name: "trail-map", path: sourceProject.path)
    var existing = try #require(initial.chats.first)
    existing.title = "Fix the distance function"
    existing.status = .idle
    existing.pendingSummary = nil
    existing.requestID = nil
    existing.updatedAt = .now.addingTimeInterval(-14_400)
    existing.model = FoxModel(instanceId: "codex", model: "gpt-5.4")
    let notes = Project(id: "notes", name: "field-notes", path: "/sample/field-notes")
    let messages = Self.comparisonChat(at: existing.updatedAt)
    var serial = 0
    for (mode, name) in [(Mode.light, "light"), (.dark, "dark")] {
      let target = folder.appending(path: name)
      try FileManager.default.createDirectory(at: target, withIntermediateDirectories: true)
      var p = workspace.p
      p.mode = mode
      workspace.apply(p)
      workspace.update(.init(projects: [project]))
      workspace.closeTabs(workspace.tabs.ids)
      workspace.newChat(project.id)
      func shot(_ name: String, menu: NSMenu? = nil, anchor: NSView? = nil) async throws {
        serial += 1
        try await capture(window, name, style: workspace.s, frameNumber: serial, in: target,
          bitmap: bitmap, menu: menu, anchor: anchor, terminal: nil)
      }
      let draft = try #require(workspace.focused)
      draft.draftBranchName = "main"
      draft.refresh()
      try await shot("new-chat")
      let model = NSHostingView(rootView: draft.modelPicker())
      model.appearance = draft.appearance
      draft.put(model, max(10, draft.bounds.width - 640), 28, 554, 392)
      try await shot("new-chat-agent-model-menu")
      try await shot("new-chat-effort-menu")
      model.removeFromSuperview()
      let picker = DraftProjectPicker(draft.s, rows: [
        .init(id: project.id, title: project.name, path: project.path, computer: "This computer", pinned: true),
        .init(id: notes.id, title: notes.name, path: notes.path, computer: "This computer", pinned: false),
      ], selected: project.id, select: { _ in }, pin: { _ in nil }, add: {}, scratch: {})
      picker.search("")
      draft.put(picker.view, max(0, draft.bounds.midX - 144), 310, 288, picker.preferredHeight)
      try await shot("new-chat-project-menu")
      picker.view.removeFromSuperview()
      if !bitmap {
        try await shot("new-chat-workspace-menu", menu: draft.draftCheckoutMenu(), anchor: draft.checkout)
        try await shot("new-chat-permissions-menu", menu: draft.permission.menu, anchor: draft.permission)
        try await shot("new-chat-branch-menu", menu: draft.draftBranchMenu(), anchor: draft.branch)
      }
      let choices = draft.draft.newChat
      draft.draft.newChat?.projectID = nil
      draft.draft.newChat?.scratch = true
      draft.refresh()
      try await shot("new-chat-no-project")
      draft.draft.newChat = choices
      draft.refresh()
      draft.showDraftFailure(.failed("The worktree could not be created.")) { [weak draft] in draft?.showDraftFailure(nil) }
      try await shot("draft-failure")
      draft.showDraftFailure(nil)
      draft.replaceComposerPrompt("Use these trail notes to sketch the distance labels. Keep miles and kilometers consistent.")
      draft.append([Attachment(name: "trail-notes.txt", text: "Distance between miles and kilometers")])
      try await shot("composer-with-attachment")
      workspace.closeTabs(workspace.tabs.ids)
      workspace.update(.init(projects: [notes, project], chats: [existing]))
      workspace.open(existing.id)
      let conversation = try #require(workspace.focused)
      conversation.checkoutStatus = try JSONDecoder().decode(Checkout.self, from: Data("""
        {"isRepo":true,"hasPrimaryRemote":true,"isDefaultRef":true,"refName":"main","workingTree":{"files":[
          {"path":"Sources/distance.ts","insertions":9,"deletions":1},
          {"path":"Tests/distance.test.ts","insertions":16,"deletions":0}
        ]}}
        """.utf8))
      workspace.layoutSubtreeIfNeeded()
      workspace.chromeChangesCount = 2
      conversation.existingCheckout = try JSONDecoder().decode(ComposerCheckout.self,
        from: Data(#"{"branch":"main","runtimeMode":"full-access"}"#.utf8))
      conversation.acceptChatUpdate(.snapshot(messages))
      conversation.refresh()
      try await shot("main-one-chat")
      conversation.working = true
      try await shot("composer-running")
      conversation.replaceComposerPrompt("Also check the labels on small screens.")
      try await shot("composer-running-alternate-send")
      if !bitmap {
        try await shot("composer-running-send-options", menu: conversation.sendActionMenu(), anchor: conversation.sendOptions)
      }
      conversation.replaceComposerPrompt("")
      conversation.working = false
      let question = Question(id: "units", text: "Which units should the trail map show by default?",
        choices: [.init(label: "Miles", value: "miles", description: "Use miles for all route labels."),
          .init(label: "Kilometers", value: "km", description: "Use kilometers for all route labels."),
          .init(label: "Follow device locale", value: "locale", description: "Use the device’s measurement preference.")],
        allowsText: true, multiple: false, required: true, header: "Distance units")
      let input = ChatMessage(id: "input", role: .question, text: question.text, createdAt: .now,
        requestID: "question", state: .waiting, detail: .questions([question]))
      conversation.acceptChatUpdate(.snapshot(messages + [input]))
      try await shot("question-card")
      var approval = ChatMessage(id: "test", role: .question, text: "Run tests", createdAt: .now,
        requestID: "approval", state: .waiting, detail: .approval(prompt: "Run tests",
          command: "npm test -- distance", choices: [
            .init(decision: .accept, label: "Approve", warning: nil, scope: nil),
            .init(decision: .decline, label: "Decline", warning: nil, scope: nil),
            .init(decision: .cancel, label: "Cancel", warning: nil, scope: nil),
          ], decision: nil))
      approval.reason = "Verify the new distance labels and unit conversions."
      approval.directory = "/trail-map"
      conversation.acceptChatUpdate(.snapshot(messages + [approval]))
      try await shot("approval-card")
      let plan = ChatMessage(id: "plan", role: .assistant,
        text: "1. Verify distance calculations in both directions.\n2. Format labels for miles and kilometers.\n3. Add tests for zero and negative coordinates.",
        createdAt: .now, proposedPlan: true)
      conversation.acceptChatUpdate(.snapshot(messages + [plan]))
      try await shot("plan-card")
      workspace.closeTabs(workspace.tabs.ids)
    }
  }

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_DAILY_PICTURES"] != nil))
  func captureDailyChat() async throws {
    let environment = ProcessInfo.processInfo.environment
    let folder = URL(filePath: try #require(environment["FOX_DAILY_PICTURES"]))
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let bitmap = environment["FOX_THEME_BITMAP"] == "1"
    if !bitmap {
      try await waitForIdle()
      _ = NSApplication.shared.setActivationPolicy(.accessory)
      try #require(!NSApp.isActive)
    }
    let fixture = FixtureServer(sample: true)
    var stream = fixture.shell().makeAsyncIterator()
    let state = try #require(try await stream.next())
    let window = CaptureWindow(
      contentRect: NSRect(x: 35, y: 45, width: 1120, height: 730),
      styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
    let app = Application(server: fixture, live: false, window: window)
    let workspace = app.workspace
    workspace.providers = await fixture.providers()
    workspace.update(state)
    app.installMenus()
    let settingsWindow = CaptureWindow(
      contentRect: NSRect(x: 40, y: 50, width: 720, height: 608),
      styleMask: [.titled, .closable], backing: .buffered, defer: false)
    settingsWindow.isReleasedWhenClosed = false
    settingsWindow.appearanceSource = window
    defer { settingsWindow.close(); window.close() }

    var frame = 0
    func shot(_ name: String, in target: NSWindow = window, menu: NSMenu? = nil, anchor: NSView? = nil, terminal: TerminalView? = nil) async throws {
      frame += 1
      try await capture(target, name, style: workspace.s, frameNumber: frame, in: folder,
        bitmap: bitmap, menu: menu, anchor: anchor, terminal: terminal)
    }
    func key(_ text: String, _ code: UInt16, _ modifiers: NSEvent.ModifierFlags) throws {
      let event = try pressKey(text, code: code, flags: modifiers, in: window)
      if workspace.route(event) != nil {
        try #require(NSApp.mainMenu?.performKeyEquivalent(with: event) == true)
      }
    }
    let chat = try #require(workspace.focused)
    let rows = [
      ChatMessage(id: "prompt", role: .user,
        text: "Check why the trail preview is blank before the release.", createdAt: .now),
      ChatMessage(id: "answer", role: .assistant,
        text: "## Preview repaired\nThe **trail preview** now loads when you open the map. I also added a check for an empty trail.",
        createdAt: .now),
    ]
    chat.transcript.accept(.snapshot(rows))
    try key("f", 3, .command)
    chat.findBar.field.stringValue = "trail"
    chat.findBar.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification))
    try key("g", 5, .command)
    try await shot("01-find")
    try key("\u{1b}", 53, [])
    func descendants(_ view: NSView) -> [NSView] {
      view.subviews + view.subviews.flatMap(descendants)
    }
    let message = try #require(descendants(chat.transcript).compactMap { $0 as? MessageRow }.last)
    let hover = try #require(NSEvent.enterExitEvent(
      with: .mouseEntered, location: .zero, modifierFlags: [], timestamp: 0,
      windowNumber: window.windowNumber, context: nil, eventNumber: 1, trackingNumber: 1,
      userData: nil))
    message.mouseEntered(with: hover)
    try await shot("02-copy")
    if !bitmap, environment["FOX_DAILY_MENUS"] == "1" {
      try await shot("03-copy-menu", menu: message.menu, anchor: message)
    }

    let exit = try #require(NSEvent.enterExitEvent(
      with: .mouseExited, location: .zero, modifierFlags: [], timestamp: 0,
      windowNumber: window.windowNumber, context: nil, eventNumber: 2, trackingNumber: 1,
      userData: nil))
    message.mouseExited(with: exit)
    try #require(message.subviews.compactMap { $0 as? ActionButton }
      .contains { $0.accessibilityLabel() == "Copy answer" && $0.alphaValue == 0 })

    chat.editor.string = "An unfinished draft"
    chat.editor.setSelectedRange(NSRange(location: 0, length: 0))
    chat.editor.didChangeText()
    let up = String(UnicodeScalar(NSUpArrowFunctionKey)!)
    let down = String(UnicodeScalar(NSDownArrowFunctionKey)!)
    chat.editor.keyDown(with: try pressKey(up, code: 126, flags: [], in: window))
    try await shot("04-prompt-history")
    chat.editor.keyDown(with: try pressKey(down, code: 125, flags: [], in: window))
    chat.editor.string = "/cl"
    chat.editor.setSelectedRange(NSRange(location: 3, length: 0))
    chat.editor.didChangeText()
    try await shot("05-suggestions")
    chat.editor.keyDown(with: try pressKey("\t", code: 48, flags: [], in: window))
    try await shot("06-fresh-session")

    chat.freshSessionButton.performClick(nil)
    chat.editor.string = "Use the shorter route and run the tests."
    chat.editor.didChangeText()
    chat.activeRunID = "running"
    chat.working = true
    try await shot("07-send-options")
    if !bitmap, environment["FOX_DAILY_MENUS"] == "1" {
      try await shot("08-send-menu", menu: chat.sendActionMenu(), anchor: chat.sendOptions)
    }
    chat.working = false
    chat.editor.string = ""
    chat.editor.didChangeText()
    chat.resumableRun = "interrupted"
    chat.refresh()
    try await shot("09-resume")

    try key("w", 13, .command)
    try #require(workspace.tabs.active == nil)
    try await shot("10-empty-window")
    try key("t", 17, [.command, .shift])
    try #require(workspace.focused?.id == chat.id)
    try await shot("11-reopened-tab")

    workspace.markUnread(chat.id)
    let unread = try #require(try await stream.next())
    workspace.update(unread)
    try await shot("12-unread")
    try key("d", 2, .command)
    let changes = try #require(workspace.inspector)
    await changes.loadTask?.value
    await changes.previewTask?.value
    try #require(changes.showingChanges)
    try await shot("19-changes-shortcut")
    try key("d", 2, .command)
    try #require(workspace.inspector == nil)
    let settings = Settings(workspace)
    settingsWindow.contentView = settings
    try await shot("13-notifications", in: settingsWindow)
    settings.select(.keyboard)
    try await shot("14-shortcuts", in: settingsWindow)

    settings.shortcutSearch.stringValue = "Terminal"
    settings.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification,
      object: settings.shortcutSearch))
    try await shot("20-shortcuts-search", in: settingsWindow)
    settings.page = .general
    settings.render()
    try await shot("21-language", in: settingsWindow)

    try key("j", 38, .command)
    try #require(workspace.leaves.count == 2)
    window.setContentSize(NSSize(width: 530, height: 640))
    workspace.layoutSubtreeIfNeeded()
    try #require(!workspace.switchPane.isHidden)
    let terminalPane = try #require(workspace.selected)
    let terminalView = try #require(workspace.panes[terminalPane]?.content as? TerminalView)
    if case .terminal(let chatID, let terminalID) = terminalPane {
      await withCheckedContinuation { (ready: CheckedContinuation<Void, Never>) in
        let title = terminalView.onTitle
        terminalView.onTitle = { name in
          terminalView.onTitle = title
          title?(name)
          ready.resume()
        }
        terminalView.connect(fixture.terminal(.init(chatID: chatID, terminalID: terminalID),
          size: terminalView.terminalSize))
      }
    }
    let original = terminalView.fontSize
    try key("=", 24, .command)
    try #require(terminalView.fontSize == original + 1)
    try await shot("22-compact-terminal", terminal: terminalView)
    try key("0", 29, .command)
    let selected = workspace.selected
    workspace.switchPane.performClick(nil)
    try #require(workspace.selected != selected)
    try await shot("23-compact-chat")
    window.setContentSize(NSSize(width: 1120, height: 730))
    workspace.layoutSubtreeIfNeeded()
    try #require(workspace.switchPane.isHidden)
    let terminal = try #require(workspace.leaves.first { if case .terminal = $0 { true } else { false } })
    workspace.closePane(terminal)

    let active = try #require(workspace.focused)
    active.editor.setPrompt("Please review " + Conversation.fileReference("Sources/MapCamera.swift"),
      style: workspace.s)
    active.editor.didChangeText()
    try await shot("24-file-mention")
    try #require(active.draft.text.hasSuffix("(./Sources/MapCamera.swift)"))
    workspace.inspectFiles(path: "Sources/MapCamera.swift", line: 4)
    let files = try #require(workspace.inspector?.files)
    await files.load?.value
    await files.preview?.value
    try #require(files.tree.numberOfRows == 3)
    try await shot("25-files")
    files.tree.selectRowIndexes(IndexSet(integer: 2), byExtendingSelection: false)
    await files.preview?.value
    try #require(files.image.image != nil && !files.image.isHidden)
    try await shot("33-file-image")
    workspace.inspector?.dismiss()

    try key("d", 2, .command)
    let comparison = try #require(workspace.inspector)
    await comparison.loadTask?.value
    comparison.diff("Sources/MapCamera.swift")
    await comparison.previewTask?.value
    comparison.setSideBySide(true)
    try await shot("26-side-by-side")
    comparison.dismiss()

    var shell = state
    let group = NamedChatGroup(id: "trail-work", name: "Trail work")
    if shell.chats.count > 1 {
      shell.chats[0].namedGroup = group
      shell.chats[1].namedGroup = group
    }
    if shell.chats.count > 2 { shell.chats[2].settledOverride = "settled" }
    workspace.update(shell)
    try await shot("27-sidebar-group")
    #if !FOX_STORE
      let browser = try #require(workspace.showBrowser())
      try await shot("28-browser-controls")
      let preview = WKWebView()
      browser.page = preview
      browser.empty.isHidden = true
      try key("f", 3, .command)
      try #require(browser.finding)
      try key("=", 24, .command)
      try #require(preview.pageZoom > 1)
      try await shot("34-browser-find")
      if let pane = workspace.selected { workspace.closePane(pane) }
    #endif

    var worker = try #require(shell.chats.first { $0.id != active.id })
    worker.title = "Camera Worker"
    worker.parentID = active.id
    worker.status = .needsYou
    let choices = [ApprovalChoice(decision: .accept, label: "Allow once", warning: nil, scope: nil)]
    let request = ChatMessage(id: "worker-request", role: .question, text: "Run camera tests?",
      createdAt: .now, requestID: "worker-approval", state: .waiting,
      detail: .approval(prompt: "Run camera tests?", command: "swift test --filter Camera",
        choices: choices, decision: nil))
    let parent = try #require(workspace.focused)
    parent.workerApprovals.observe([worker], live: false)
    parent.workerApprovals.accept(.upsert(request), worker: worker.id)
    try #require(parent.workerApprovals.count == 1)
    try await shot("29-worker-approval")
    parent.workerApprovals.accept(.remove(request.id), worker: worker.id)
    try #require(parent.workerApprovals.count == 0)

    workspace.performCommand("Add Project…")
    let folders = try #require(workspace.palette)
    await folders.searchTask?.value
    try #require(folders.choices.contains { $0.title == "trail-atlas/" })
    try await shot("30-server-folders")
    let folderIndex = try #require(folders.choices.firstIndex { $0.title == "trail-atlas/" })
    folders.select(folderIndex)
    folders.performSelection()
    let nested = try #require(workspace.palette)
    await nested.searchTask?.value
    try #require(nested.choices.contains { $0.title == "Sources/" })
    try await shot("31-server-subfolder")


  }

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_THEME_PICTURES"] != nil))
  func captureThemes() async throws {
    let environment = ProcessInfo.processInfo.environment
    let folder = URL(filePath: try #require(environment["FOX_THEME_PICTURES"]))
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let bitmap = environment["FOX_THEME_BITMAP"] == "1"
    if !bitmap { try await waitForIdle() }
    let application = NSApplication.shared
    if !bitmap {
      _ = application.setActivationPolicy(.accessory)
      try #require(!application.isActive)
    }

    let fixture = FixtureServer(sample: true)
    let fullSize = NSSize(width: 1440, height: 900)
    let window = CaptureWindow(
      contentRect: NSRect(x: 40, y: 40, width: fullSize.width, height: fullSize.height),
      styleMask: [.titled, .closable, .resizable, .miniaturizable],
      backing: .buffered, defer: false)
    let settingsWindow = CaptureWindow(
      contentRect: NSRect(x: 40, y: 40, width: 720, height: 608),
      styleMask: [.titled, .closable], backing: .buffered, defer: false)
    settingsWindow.isReleasedWhenClosed = false
    let app = Application(server: fixture, live: false, window: window)
    app.preferences = settingsWindow
    let menus = !bitmap && environment["FOX_THEME_MENUS"] == "1"
    if menus { app.installMenus() }
    defer {
      settingsWindow.close()
      window.close()
    }
    let workspace = app.workspace
    let replay = try #require(await fixture.providers().first?.models.first)
    let catalog: [(String, String, String?, String, String, String)] = [
      ("codex", "codex", nil, "Codex", "gpt-6.2-sol", "GPT-6.2 Sol"),
      ("claude", "claudeAgent", nil, "Claude", "claude-sonnet-4-6", "Claude Sonnet 4.6"),
      ("antigravity", "antigravity", nil, "Antigravity", "gemini-3.1-pro", "Gemini 3.1 Pro"),
      ("deepseek", "claudeAgent", "deepseek", "DeepSeek", "deepseek-v4", "DeepSeek V4"),
      ("opencode", "opencode", nil, "OpenCode", "opencode/zen", "Zen"),
    ]
    workspace.providers = catalog.map { id, driver, vendor, title, slug, model in
      Provider(
        vendor: vendor, status: "ready", instanceId: id, driver: driver, displayName: title,
        models: [.init(slug: slug, name: model, capabilities: id == "codex" ? replay.capabilities : nil)]
          + (id == "codex" ? [
            .init(slug: "gpt-6.1-luna", name: "GPT-6.1 Luna", capabilities: nil),
            .init(slug: "gpt-6.1-mini", name: "GPT-6.1 Mini", capabilities: nil),
          ] : []))
    }
    let timestamp = Date()
    let titles = [
      "Fix the distance function", "Check the README", "Review route labels",
      "Inspect elevation data", "Verify offline tiles",
    ]
    workspace.update(
      ShellState(
        projects: [.init(id: "trail", name: "Trail Map", path: "/sample/trail-atlas")],
        chats: workspace.providers.enumerated().map { i, provider in
          .init(
            id: "chat-\(i)", projectID: "trail", title: titles[i],
            status: i == 1 ? .done : .idle, updatedAt: timestamp.addingTimeInterval(-Double(i)),
            model: FoxModel(instanceId: provider.instanceId, model: provider.models[0].slug))
        }))
    workspace.tabs.sideWidth = 256
    workspace.open("chat-1")
    workspace.open("chat-0")
    workspace.status.stringValue = "This Mac (Connected)"
    let settings = Settings(workspace)
    settings.page = .appearance
    settings.render()
    settingsWindow.contentView = settings

    var frameNumber = 0
    let themes = environment["FOX_THEME_ONLY"]?.split(separator: ",").map {
      $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }
    for look in Look.allCases where themes.map({
      $0.contains(look.id.lowercased()) || $0.contains(look.label.lowercased())
    }) ?? true {
      for (name, mode): (String, Mode) in [("light", .light), ("dark", .dark)]
      where environment["FOX_THEME_MODE"].map({ $0 == name }) ?? true {
        let prefix = "\(look.label)-\(name)"
        func shot(
          _ state: String, on target: NSWindow = window, menu: NSMenu? = nil, anchor: NSView? = nil,
          terminal: TerminalView? = nil
        )
          async throws
        {
          frameNumber += 1
          try await capture(
            target, prefix + "-" + state, style: workspace.s, frameNumber: frameNumber,
            in: folder, bitmap: bitmap, menu: menu, anchor: anchor, terminal: terminal)
        }
        var p = workspace.p
        p.look = look
        p.mode = mode
        workspace.apply(p)
        workspace.layoutSubtreeIfNeeded()
        let appearance: NSAppearance.Name = workspace.s.dark ? .darkAqua : .aqua
        #expect(window.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == appearance)
        #expect(
          settingsWindow.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == appearance)
        #expect(workspace.bar.contentInsets.top == 0)
        #expect(workspace.bar.contentView.bounds.minY == 0)
        for button in [
          workspace.toggle, workspace.newTab, workspace.split,
          workspace.split,
        ] {
          #expect(button.image != nil && button.contentTintColor == workspace.s.text)
          #expect(!button.frame.isEmpty)
        }
        #expect(workspace.sidebarFilter.image != nil)
        #expect(workspace.sidebarQuery.superview === workspace.rail)
        let id = try #require(workspace.tabs.active)
        let active = try #require(workspace.tabCells[id])
        #expect(active.layer?.borderWidth == 1)
        #expect(active.layer?.backgroundColor == workspace.s.activeTab.cgColor)
        if environment["FOX_THEME_REAL_RUN_ONLY"] == "1" {
          try await captureRealRun(in: workspace, shot: shot)
          continue
        }
        if environment["FOX_THEME_TABS_ONLY"] == "1" {
          try await captureRealRun(in: workspace, shot: shot)
          try await captureTabs(in: workspace, fixture: fixture, shot: shot)
          continue
        }
        let transcript = try #require(workspace.primary?.transcript)
        transcript.accept(.snapshot(Self.comparisonChat(at: timestamp)))
        transcript.flush()
        transcript.scrollToEnd()
        try await shot("chat")
        try await shot("settings", on: settingsWindow)
        settings.page = .agents
        settings.render()
        try await shot("agents", on: settingsWindow)
        settings.page = .appearance
        settings.render()

        let conversation = try #require(workspace.primary)
        #expect(conversation.modelControl.title == "6.2 Sol Low")
        conversation.showModelMenu()
        try await shot("models")
        conversation.modelPopover?.close()

        let panel = try #require(workspace.inspector("Changes"))
        panel.render(await fixture.checkout("/sample/trail-atlas"))
        panel.diff("Sources/MapCamera.swift")
        await panel.previewTask?.value
        try await shot("changes")
        panel.dismiss()

        let pane = Pane.terminal("chat-0", "sample-terminal")
        let original = try #require(workspace.tabs.layout)
        workspace.tabs.layouts[id] = original.adding(
          pane, beside: .chat("chat-0"), down: false)
        workspace.displayTab()
        let terminal = try #require(workspace.panes[pane]?.content as? TerminalView)
        await withCheckedContinuation { continuation in
          terminal.onTitle = { _ in continuation.resume() }
          terminal.connect(
            fixture.terminal(
              .init(chatID: "chat-0", terminalID: "sample-terminal"),
              size: terminal.terminalSize))
        }
        terminal.onTitle = nil
        try await shot("terminal", terminal: terminal)
        terminal.disconnect()
        workspace.tabs.layouts[id] = original
        workspace.displayTab()

        try await captureRealRun(in: workspace, shot: shot)
        try await captureTabs(in: workspace, fixture: fixture, shot: shot)

        if environment["FOX_THEME_CORE_ONLY"] != "1" {
          let tab = try #require(workspace.strip.subviews.first?.subviews.first as? TabButton)
          let hover = try #require(
            NSEvent.enterExitEvent(
              with: .mouseEntered, location: .zero, modifierFlags: [], timestamp: 0,
              windowNumber: window.windowNumber, context: nil, eventNumber: 0,
              trackingNumber: 0, userData: nil))
          tab.mouseEntered(with: hover)
          try await shot("tab-hover")
          tab.mouseExited(with: hover)
          if menus {
            let menu = try #require(NSApp.mainMenu?.items.first { $0.title == "View" }?.submenu)
            func themePicker(_ view: NSView) -> ThemePicker? {
              (view as? ThemePicker) ?? view.subviews.lazy.compactMap(themePicker).first
            }
            let picker = try #require(themePicker(settings))
            let themeMenu = try #require(picker.menu)
            try await shot("menu", menu: menu, anchor: workspace.toggle)
            try await shot("theme-picker", on: settingsWindow, menu: themeMenu, anchor: picker)
          }
          workspace.showPalette()
          try await shot("command-palette")
          workspace.hidePalette()

          let welcome = CaptureWindow(
            contentRect: NSRect(x: 40, y: 40, width: 760, height: 600),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
          welcome.isReleasedWhenClosed = false
          welcome.appearance = workspace.s.appearance
          welcome.contentView = Welcome(workspace.s, iconFile: environment["FOX_THEME_ICON"])
          do {
            defer { welcome.close() }
            try await shot("welcome", on: welcome)
          }
          let liveTranscript = try #require(workspace.primary?.transcript)
          liveTranscript.accept(.snapshot(Self.comparisonChat(at: timestamp)))
          liveTranscript.flush()
          window.setContentSize(NSSize(width: 700, height: 860))
          window.contentView?.layoutSubtreeIfNeeded()
          #expect(workspace.bounds.width == 700)
          liveTranscript.scrollToEnd()
          try await shot("narrow")
          window.setContentSize(fullSize)
        }
      }
    }
  }

  @Test func terminalCaptureRejectsAFlatPane() throws {
    let size = NSSize(width: 48, height: 36)
    let rep = try #require(
      NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: 96, pixelsHigh: 72, bitsPerSample: 8,
        samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0))
    var background = [30, 27, 36, 255]
    var foreground = [220, 218, 235, 255]
    for y in 0..<rep.pixelsHigh {
      for x in 0..<rep.pixelsWide { rep.setPixel(&background, atX: x, y: y) }
    }
    let area = NSRect(x: 6, y: 6, width: 36, height: 24)
    rep.setPixel(&foreground, atX: 4, y: 4)
    #expect(!hasPixelVariation(rep, in: area, size: size))
    rep.setPixel(&foreground, atX: 28, y: 22)
    #expect(hasPixelVariation(rep, in: area, size: size))
  }

  static func comparisonChat(at date: Date) -> [ChatMessage] {
    [
      .init(
        id: "prompt", role: .user,
        text: "Fix the distance function and check both argument orders.", createdAt: date),
      .init(
        id: "answer", role: .assistant,
        text: """
          # Distance fix

          ## What changed

          - Updated [distance.ts](Sources/distance.ts) to use `Math.abs(a - b)`, so swapping the inputs gives the same non-negative distance.
          - Ran `git diff`. The whitespace check, TypeScript type check, and four runtime assertions passed.

          | Call | Result |
          | --- | --- |
          | `distance(3, 8)` | 5 |
          | `distance(8, 3)` | 5 |

          ```typescript
          export function distance(a: number, b: number) {
            return Math.abs(a - b);
          }
          ```

          ```sh
          git diff
          git diff --check
          tsc --noEmit ./Sources/distance.ts
          printf "%s\\n" "$PWD" | head -n 1 # working directory
          ```
          """, createdAt: date),
    ]
  }

  private func captureTabs(
    in w: Workspace, fixture: FixtureServer,
    shot: @MainActor (String, NSWindow, NSMenu?, NSView?, TerminalView?) async throws -> Void
  ) async throws {
    let window = try #require(w.window)
    let saved = w.tabs
    let shell = w.shell
    let first = Pane.chat("chat-0")
    let second = Pane.chat("chat-1")
    let terminalPane = Pane.terminal("chat-0", "sample-terminal")
    let selected = try #require(saved.active)
    var expanded = shell
    let titles = [
      "Update the map legend", "Review trail segments", "Investigate a failing test",
      "Check accessibility", "Compare route profiles", "Draft the release notes",
      "Tune map rendering", "Verify the offline tiles", "Clean up waypoints",
      "Inspect the elevation data", "Organize recent routes", "Check the build",
    ]
    for (index, title) in titles.enumerated() {
      let status: ChatStatus = index == 1 ? .working : index == 3 ? .needsYou : .done
      expanded.chats.append(
        .init(
          id: "sample-\(index)", projectID: "trail", title: title,
          status: status, updatedAt: .distantPast, unread: index == 5,
          failed: index == 2 ? true : nil))
      w.tabs.open("sample-\(index)")
    }
    w.tabs.active = selected
    w.update(expanded)
    if let transcript = w.primary?.transcript {
      transcript.accept(.snapshot(Self.comparisonChat(at: .distantPast)))
      transcript.scrollToEnd()
    }
    defer {
      w.cancelDrag()
      w.tabs = saved
      w.update(shell)
      w.layoutSubtreeIfNeeded()
    }
    try await shot("tabs-many", window, nil, nil, nil)
    let cell = try #require(w.tabCells[selected])
    let button = cell.button
    let start = NSPoint(x: 37, y: 13)
    let end = NSPoint(x: w.tabWidth + 58, y: 13)
    button.mouseDown(with: try workspaceMouse(.leftMouseDown, start, in: button))
    button.mouseDragged(with: try workspaceMouse(.leftMouseDragged, end, in: button))
    try await shot("tab-dragging", window, nil, nil, nil)
    w.cancelDrag()

    let source = try #require(w.tabs.containing(second))
    let sourceButton = try #require(w.tabCells[source]?.button)
    let target = try #require(w.panes[first])
    sourceButton.mouseDown(with: try workspaceMouse(.leftMouseDown, start, in: sourceButton))
    sourceButton.mouseDragged(
      with: try workspaceMouse(
        .leftMouseDragged,
        NSPoint(x: target.bounds.maxX - 25, y: target.bounds.midY), in: target))
    try #require(w.dragSession?.drop == .pane(selected, first, .right))
    try await shot("tab-drop-right", window, nil, nil, nil)
    w.cancelDrag()

    w.tabs = saved
    w.update(shell)
    w.showPanel(terminalPane)
    w.focus(first)
    w.layoutSubtreeIfNeeded()
    let terminal = try #require(w.panes[terminalPane]?.content as? TerminalView)
    await withCheckedContinuation { continuation in
      terminal.onTitle = { _ in continuation.resume() }
      terminal.connect(
        fixture.terminal(
          .init(chatID: "chat-0", terminalID: "sample-terminal"), size: terminal.terminalSize))
    }
    terminal.onTitle = nil
    defer { terminal.disconnect() }
    try await shot("panes-2", window, nil, nil, terminal)
    w.tabs.close(source)
    let left = Layout.split(UUID(), true, 0.5, .pane(first), .pane(second))
    let right = Layout.split(UUID(), true, 0.5, .pane(terminalPane), .pane(.web))
    w.tabs.replace(selected, with: .split(UUID(), false, 0.5, left, right))
    w.displayTab()
    if let chat = w.panes[second]?.content as? Conversation {
      chat.transcript.accept(
        .snapshot([
          .init(id: "readme-user", role: .user, text: "Check the README.", createdAt: .distantPast),
          .init(
            id: "readme-result", role: .assistant,
            text: "The setup steps and sample trail names match the current build.",
            createdAt: .distantPast.addingTimeInterval(1)),
        ]))
    }
    try await shot("panes-4", window, nil, nil, terminal)
    w.focus(terminalPane)
    try await shot("panes-focus-terminal", window, nil, nil, terminal)
  }

  private func captureRealRun(
    in workspace: Workspace,
    shot: @MainActor (String, NSWindow, NSMenu?, NSView?, TerminalView?) async throws -> Void
  ) async throws {
    let transcript = try #require(workspace.primary?.transcript)
    var cursor = Cursor()
    let fixture = try JSONDecoder().decode(WireChat.self, from: Data(Self.realRun.utf8))
    let projected = cursor.apply(fixture)
    let update = try #require(projected)
    transcript.accept(update)
    transcript.scrollToStart()
    let window = try #require(workspace.window)
    try await shot("real-run", window, nil, nil, nil)
    transcript.toggleGroup("thinking")
    transcript.toggleGroup("search")
    transcript.scrollToStart()
    try await shot("real-run-open", window, nil, nil, nil)
    transcript.toggleGroup("thinking")
    transcript.toggleGroup("search")

    var activityCursor = Cursor()
    let activityFixture = try JSONDecoder().decode(WireChat.self, from: Data(Self.activity.utf8))
    let activityUpdate = activityCursor.apply(activityFixture)
    transcript.accept(try #require(activityUpdate))
    try #require(transcript.items.contains { $0.id == "test-live" && $0.state == .running })
    try #require(transcript.items.contains { $0.id == "approval-live" && !$0.responses.isEmpty })
    transcript.toggle("thinking-live")
    transcript.scrollToStart()
    try await shot("activity", window, nil, nil, nil)
    transcript.toggle("thinking-live")
  }

  private static let activity = #"""
    {"kind":"snapshot","snapshotSequence":5,"projection":{
      "runs":[{"id":"live","status":"running","userMessageId":"user"}],
      "messages":[
        {"id":"user","runId":"live","role":"user","text":"Check why the trail preview is blank.","streaming":false,"createdAt":"2026-04-01T10:00:00Z"}
      ],
      "turnItems":[
        {"id":"thinking-live","runId":"live","type":"reasoning","text":"The preview has route data. I’ll check where the renderer chooses which tiles to draw.","status":"completed","startedAt":"2026-04-01T10:00:02Z","completedAt":"2026-04-01T10:00:04Z"},
        {"id":"test-live","runId":"live","type":"command_execution","input":"swift test --filter TrailPreviewTests","status":"running","startedAt":"2026-04-01T10:00:05Z"},
        {"id":"approval-live","runId":"live","type":"approval_request","status":"waiting","requestId":"preview-request","requestKind":"command-execution","prompt":"Allow the preview check to start?","command":{"text":"swift run TrailPreviewCheck"},"startedAt":"2026-04-01T10:00:06Z"}
      ]
    }}
    """#

  private static let realRun = #"""
    {"kind":"snapshot","snapshotSequence":15,"projection":{
      "runs":[{"id":"run","status":"completed","userMessageId":"user"}],
      "messages":[
        {"id":"user","runId":"run","role":"user","text":"Fix the trail distance calculation and verify the result.","streaming":false,"createdAt":"2026-04-01T10:00:00Z"},
        {"id":"answer","runId":"run","role":"assistant","text":"**Fixed the trail distance calculation.**\n\nThe function now returns the same distance in either direction. The regression test failed before the edit and passed afterward. `git diff --check` passed as well.","streaming":false,"createdAt":"2026-04-01T10:00:38Z"}
      ],
      "turnItems":[
        {"id":"prepare","runId":"run","type":"command_execution","input":"Preparing workspace","status":"completed","startedAt":"2026-04-01T10:00:01Z","completedAt":"2026-04-01T10:00:02Z","exitCode":0},
        {"id":"thinking","runId":"run","type":"reasoning","text":"Check where the distance function is used and reproduce the reversed-coordinate case.","status":"completed","startedAt":"2026-04-01T10:00:02Z","completedAt":"2026-04-01T10:00:04Z"},
        {"id":"read","runId":"run","type":"dynamic_tool","toolName":"read_file","input":{"file_path":"Sources/TrailAtlas/Distance.swift"},"output":"return end - start","status":"completed","startedAt":"2026-04-01T10:00:04Z"},
        {"id":"check","runId":"run","type":"command_execution","input":"git status --short","status":"completed","exitCode":0,"startedAt":"2026-04-01T10:00:05Z"},
        {"id":"failed","runId":"run","type":"command_execution","input":"swift test --package-path Tools/TrailAtlas --filter DistanceTests.testReversedCoordinatesReturnTheSameDistance","status":"failed","exitCode":1,"output":"Expected 5, got -5.","startedAt":"2026-04-01T10:00:06Z","completedAt":"2026-04-01T10:00:10Z"},
        {"id":"edit","runId":"run","type":"file_change","fileName":"Sources/TrailAtlas/Distance.swift","diffStr":"-return end - start\n+return abs(end - start)","additions":1,"deletions":1,"status":"completed","startedAt":"2026-04-01T10:00:12Z"},
        {"id":"search","runId":"run","type":"file_search","pattern":"distance(","status":"completed","startedAt":"2026-04-01T10:00:15Z"},
        {"id":"mcp","runId":"run","type":"dynamic_tool","toolName":"mcp__maps__lookup_route","title":"Lookup route","toolSource":{"key":"maps","name":"Maps","kind":"integration"},"input":{"route":"Ridge Loop"},"output":{"status":"ok"},"status":"completed","startedAt":"2026-04-01T10:00:17Z","completedAt":"2026-04-01T10:00:19Z"},
        {"id":"test","runId":"run","type":"command_execution","input":"swift test --package-path Tools/TrailAtlas --filter DistanceTests.testReversedCoordinatesReturnTheSameDistance","status":"completed","exitCode":0,"startedAt":"2026-04-01T10:00:20Z","completedAt":"2026-04-01T10:00:27Z"},
        {"id":"diff","runId":"run","type":"command_execution","input":"git diff --check","status":"completed","exitCode":0,"startedAt":"2026-04-01T10:00:28Z"},
        {"id":"web","runId":"run","type":"web_search","patterns":["Swift abs integer distance"],"status":"completed","startedAt":"2026-04-01T10:00:29Z"},
        {"id":"subagent","runId":"run","type":"subagent","title":"Subagent: /root/check_distance_callers","origin":"provider_native","prompt":"Review the callers of the distance function.","result":"All callers expect a nonnegative distance.","status":"completed","startedAt":"2026-04-01T10:00:30Z","completedAt":"2026-04-01T10:00:34Z"},
        {"id":"checkpoint","runId":"run","type":"checkpoint","scopeId":"scope","checkpointId":"checkpoint","status":"completed","startedAt":"2026-04-01T10:00:30Z"}
      ]
    }}
    """#

  private func waitForIdle() async throws {
    if ProcessInfo.processInfo.environment["FOX_THEME_NO_IDLE"] == "1" { return }
    for _ in 0..<120 {
      let task = Process()
      task.executableURL = URL(filePath: "/usr/sbin/ioreg")
      task.arguments = ["-c", "IOHIDSystem"]
      let pipe = Pipe()
      task.standardOutput = pipe
      try task.run()
      let data = pipe.fileHandleForReading.readDataToEndOfFile()
      task.waitUntilExit()
      let output = String(decoding: data, as: UTF8.self)
      let match = output.firstMatch(of: /"HIDIdleTime" = ([0-9]+)/)
      let idle = try #require(match.flatMap { UInt64($0.1) })
      if idle >= 60_000_000_000 { return }
      try await Task.sleep(for: .seconds(2))
    }
    throw CaptureFailure.idleTimeout
  }

  private enum CaptureFailure: Error {
    case idleTimeout, windowImageUnavailable
    case staleFrame(String, expected: String, actual: String)
    case menuUnavailable(String)
    case blankTerminal(String)
  }

  private func capture(
    _ window: NSWindow, _ name: String, style: Style, frameNumber: Int, in folder: URL,
    bitmap: Bool,
    menu: NSMenu?, anchor: NSView?, terminal: TerminalView?, scale: CGFloat? = nil,
    overlay: NSView? = nil, verifyCanvas: Bool = true
  ) async throws {
    let view = try #require(window.contentView)
    view.layoutSubtreeIfNeeded()
    let workspace = view as? Workspace
    // The centered palette shades the whole canvas, including the verification pixel.
    let expectedCanvas: NSColor
    if workspace?.palette?.centered == true, let rgb = style.canvas.usingColorSpace(.sRGB) {
      let transmission: CGFloat = style.dark ? 0.62 : 0.85
      expectedCanvas = NSColor(srgbRed: rgb.redComponent * transmission,
        green: rgb.greenComponent * transmission, blue: rgb.blueComponent * transmission, alpha: 1)
    } else {
      expectedCanvas = style.canvas
    }
    let sample = NSPoint(
      x: (workspace?.canvas.frame.minX ?? view.bounds.maxX - 19) + 6, y: view.bounds.maxY - 7)
    func hasTerminalText(_ rep: NSBitmapImageRep, real: Bool) -> Bool {
      guard let terminal else { return true }
      guard terminal.window === window, !terminal.isHiddenOrHasHiddenAncestor else { return false }
      let rect = terminal.convert(terminal.bounds, to: real ? nil : view)
      let size = real ? window.frame.size : view.bounds.size
      let area = NSRect(
        x: rect.minX, y: real ? size.height - rect.maxY : rect.minY,
        width: rect.width, height: rect.height
      ).insetBy(dx: 6, dy: 6)
      return hasPixelVariation(rep, in: area, size: size)
    }
    let rep: NSBitmapImageRep
    if bitmap {
      if let scale {
        rep = try #require(NSBitmapImageRep(bitmapDataPlanes: nil,
          pixelsWide: Int(view.bounds.width * scale), pixelsHigh: Int(view.bounds.height * scale),
          bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
          bytesPerRow: 0, bitsPerPixel: 0))
        rep.size = view.bounds.size
      } else {
        rep = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
      }
      view.cacheDisplay(in: view.bounds, to: rep)
      let terminals = workspace?.panes.values.compactMap { $0.content as? TerminalView } ?? terminal.map { [$0] } ?? []
      for terminal in terminals where !terminal.isHiddenOrHasHiddenAncestor {
        guard let image = terminal.offscreenBitmap() else { continue }
        var rect = terminal.convert(terminal.bounds, to: view)
        rect.origin.y = view.bounds.height - rect.maxY
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        if let overlay, let context = NSGraphicsContext.current?.cgContext {
          var covered = overlay.convert(overlay.bounds, to: view)
          covered.origin.y = view.bounds.height - covered.maxY
          context.beginPath()
          context.addRect(view.bounds)
          context.addRect(covered)
          context.clip(using: .evenOdd)
        }
        if let scroll = terminal.superview?.subviews.compactMap({ $0 as? TerminalHistoryScroller }).first,
          !scroll.isHidden, !scroll.thumbFrame.isEmpty
        {
          let thumb = scroll.convert(scroll.thumbFrame, to: view)
          let mask = NSBezierPath(rect: view.bounds)
          mask.appendRoundedRect(NSRect(x: thumb.minX, y: view.bounds.height - thumb.maxY,
            width: thumb.width, height: thumb.height), xRadius: 1.5, yRadius: 1.5)
          mask.windingRule = .evenOdd
          mask.addClip()
        }
        NSImage(cgImage: image, size: rect.size).draw(in: rect)
        NSGraphicsContext.restoreGraphicsState()
      }
      let pixel = view.isFlipped ? sample : NSPoint(x: sample.x, y: view.bounds.height - sample.y)
      let color = pixelColor(rep, at: pixel, size: view.bounds.size)
      guard !verifyCanvas || matches(color, expectedCanvas) else {
        throw CaptureFailure.staleFrame(
          name, expected: "\(expectedCanvas)", actual: "\(String(describing: color))")
      }
    } else {
      try await waitForIdle()
      window.hidesOnDeactivate = false
      window.orderBack(nil)
      if let workspace {
        for case let term as TerminalView in workspace.panes.values.map(\.content)
        where !term.isHiddenOrHasHiddenAncestor { term.viewDidUnhide() }
      }
      defer { window.orderOut(nil) }

      // A unique color verifies the compositor has committed this state, even within the same theme.
      func channel(_ shift: Int) -> Int { 64 + ((frameNumber >> shift) & 7) * 16 }
      let nonce = NSColor(rgb: channel(0) << 16 | channel(3) << 8 | channel(6))
      let marker = Surface()
      marker.paint(nonce)
      view.put(marker, sample.x + 4, sample.y - 2, 4, 4)
      defer { marker.removeFromSuperview() }
      view.needsDisplay = true
      window.display()
      CATransaction.flush()
      let point = view.convert(sample, to: nil)
      let canvas = NSPoint(x: point.x, y: window.frame.height - point.y)
      let center = marker.convert(NSPoint(x: 2, y: 2), to: nil)
      let stamp = NSPoint(x: center.x, y: window.frame.height - center.y)

      if let menu, let anchor {
        rep = try captureOpenMenu(menu, anchor: anchor, window: window, name: name) {
          matches(pixelColor($0, at: stamp, size: window.frame.size), nonce, within: 7)
        }
      } else {
        var frame: NSBitmapImageRep?
        var lastColor: NSColor?
        var blankTerminal = false
        for _ in 0..<40 {
          try #require(!NSApp.isActive && !window.isKeyWindow)
          if let candidate = windowImage(window) {
            lastColor = pixelColor(candidate, at: canvas, size: window.frame.size)
            if (!verifyCanvas || matches(lastColor, expectedCanvas)),
              matches(pixelColor(candidate, at: stamp, size: window.frame.size), nonce, within: 7)
            {
              blankTerminal = !hasTerminalText(candidate, real: true)
              if !blankTerminal {
                frame = candidate
                break
              }
            }
          }
          try await Task.sleep(for: .milliseconds(50))
        }
        guard let frame else {
          if blankTerminal {
            throw CaptureFailure.blankTerminal(name)
          }
          if lastColor == nil { throw CaptureFailure.windowImageUnavailable }
          throw CaptureFailure.staleFrame(
            name, expected: "\(expectedCanvas)", actual: "\(String(describing: lastColor))")
        }
        rep = frame
      }
      let sampled = pixelColor(rep, at: canvas, size: window.frame.size)
      guard !verifyCanvas || matches(sampled, expectedCanvas) else {
        throw CaptureFailure.staleFrame(
          name, expected: "\(expectedCanvas)", actual: "\(String(describing: sampled))")
      }
      let sx = CGFloat(rep.pixelsWide) / window.frame.width
      let sy = CGFloat(rep.pixelsHigh) / window.frame.height
      var pixel = [Int](repeating: 0, count: rep.samplesPerPixel)
      rep.getPixel(&pixel, atX: Int(canvas.x * sx), y: Int(canvas.y * sy))
      for y in Int((stamp.y - 2) * sy)..<Int(ceil((stamp.y + 2) * sy)) {
        for x in Int((stamp.x - 2) * sx)..<Int(ceil((stamp.x + 2) * sx)) {
          rep.setPixel(&pixel, atX: x, y: y)
        }
      }
    }
    if bitmap && !hasTerminalText(rep, real: false) { throw CaptureFailure.blankTerminal(name) }
    let png = try #require(rep.representation(using: .png, properties: [:]))
    try png.write(to: folder.appending(path: "\(name).png"))
  }

  private func hasPixelVariation(_ rep: NSBitmapImageRep, in rect: NSRect, size: NSSize) -> Bool {
    let sx = CGFloat(rep.pixelsWide) / size.width
    let sy = CGFloat(rep.pixelsHigh) / size.height
    let x = max(0, Int(ceil(rect.minX * sx)))
    let y = max(0, Int(ceil(rect.minY * sy)))
    let right = min(rep.pixelsWide, Int(floor(rect.maxX * sx)))
    let bottom = min(rep.pixelsHigh, Int(floor(rect.maxY * sy)))
    guard x < right, y < bottom else { return false }
    var background = [Int](repeating: 0, count: rep.samplesPerPixel)
    var pixel = background
    rep.getPixel(&background, atX: x, y: y)
    for row in y..<bottom {
      for column in x..<right {
        rep.getPixel(&pixel, atX: column, y: row)
        if abs(pixel[0] - background[0]) > 8 || abs(pixel[1] - background[1]) > 8
          || abs(pixel[2] - background[2]) > 8
        {
          return true
        }
      }
    }
    return false
  }

  private func pixelColor(_ rep: NSBitmapImageRep, at point: NSPoint, size: NSSize) -> NSColor? {
    let x = Int(point.x * CGFloat(rep.pixelsWide) / size.width)
    let y = Int(point.y * CGFloat(rep.pixelsHigh) / size.height)
    guard (0..<rep.pixelsWide).contains(x), (0..<rep.pixelsHigh).contains(y) else { return nil }
    guard let color = rep.colorAt(x: x, y: y) else { return nil }
    // colorAt returns calibrated RGB components even when the bitmap has a different ICC profile.
    let components = [
      color.redComponent, color.greenComponent, color.blueComponent, color.alphaComponent,
    ]
    return NSColor(colorSpace: rep.colorSpace, components: components, count: components.count)
      .usingColorSpace(.sRGB)
  }

  private func matches(_ color: NSColor?, _ expected: NSColor, within steps: Double = 3) -> Bool {
    let tolerance = steps / 255.0
    guard let color, color.alphaComponent >= 0.99, let expected = expected.usingColorSpace(.sRGB)
    else { return false }
    return abs(color.redComponent - expected.redComponent) <= tolerance
      && abs(color.greenComponent - expected.greenComponent) <= tolerance
      && abs(color.blueComponent - expected.blueComponent) <= tolerance
  }

  private func windowImage(_ window: NSWindow) -> NSBitmapImageRep? {
    // New SDKs no longer expose this declaration.
    typealias CopyImage = @convention(c) (CGRect, UInt32, CGWindowID, UInt32) -> Unmanaged<CGImage>?
    guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGWindowListCreateImage"),
      let image = unsafeBitCast(symbol, to: CopyImage.self)(
        .null, CGWindowListOption.optionIncludingWindow.rawValue, CGWindowID(window.windowNumber),
        CGWindowImageOption.boundsIgnoreFraming.rawValue)?.takeRetainedValue()
    else { return nil }
    return NSBitmapImageRep(cgImage: image)
  }

  private func ownedWindows() -> [[String: Any]] {
    let entries =
      CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] ?? []
    return entries.filter {
      $0[kCGWindowOwnerPID as String] as? Int32 == ProcessInfo.processInfo.processIdentifier
    }
  }

  private func captureOpenMenu(
    _ menu: NSMenu, anchor: NSView, window: NSWindow, name: String,
    valid: @escaping (NSBitmapImageRep) -> Bool
  ) throws -> NSBitmapImageRep {
    let baseline = Set(ownedWindows().compactMap { $0[kCGWindowNumber as String] as? Int })
    let capture = MenuCapture(menu: menu) {
      guard !NSApp.isActive && !window.isKeyWindow,
        let candidate = menuImage(window, baseline: baseline), valid(candidate)
      else { return nil }
      return candidate
    }
    let timer = Timer(
      timeInterval: 0.05, target: capture, selector: #selector(MenuCapture.tick),
      userInfo: nil, repeats: true)
    RunLoop.current.add(timer, forMode: .eventTracking)
    defer { timer.invalidate() }
    menu.popUp(positioning: nil, at: NSPoint(x: 0, y: anchor.bounds.maxY), in: anchor)
    guard let frame = capture.frame else { throw CaptureFailure.menuUnavailable(name) }
    return frame
  }

  private func menuImage(_ window: NSWindow, baseline: Set<Int>) -> NSBitmapImageRep? {
    let windows = ownedWindows()
    let menus = windows.compactMap { entry -> Int? in
      guard let id = entry[kCGWindowNumber as String] as? Int, !baseline.contains(id),
        let layer = entry[kCGWindowLayer as String] as? Int,
        layer >= CGWindowLevelForKey(.popUpMenuWindow)
      else { return nil }
      return id
    }
    guard !menus.isEmpty,
      let own = windows.first(where: {
        $0[kCGWindowNumber as String] as? Int == window.windowNumber
      }),
      let bounds = own[kCGWindowBounds as String] as? NSDictionary,
      let rect = CGRect(dictionaryRepresentation: bounds),
      let symbol = dlsym(
        UnsafeMutableRawPointer(bitPattern: -2), "CGWindowListCreateImageFromArray")
    else { return nil }
    typealias CopyImage = @convention(c) (CGRect, CFArray, UInt32) -> Unmanaged<CGImage>?
    let ids = (menus + [window.windowNumber]).map { NSNumber(value: $0) } as CFArray
    guard
      let image = unsafeBitCast(symbol, to: CopyImage.self)(
        rect, ids, CGWindowImageOption.boundsIgnoreFraming.rawValue)?.takeRetainedValue()
    else { return nil }
    return NSBitmapImageRep(cgImage: image)
  }
}

extension ThemePictures {
  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_CONVERSATION_PICTURES"] != nil))
  func captureConversationParity() async throws {
    let env = ProcessInfo.processInfo.environment
    let root = URL(filePath: try #require(env["FOX_CONVERSATION_PICTURES"]))
    let bitmap = env["FOX_THEME_BITMAP"] == "1"
    if !bitmap {
      try await waitForIdle()
      _ = NSApplication.shared.setActivationPolicy(.accessory)
      try #require(!NSApp.isActive)
    }
    let fixture = FixtureServer(sample: true)
    var shell = fixture.shell().makeAsyncIterator()
    let state = try #require(try await shell.next())
    let window = CaptureWindow(contentRect: NSRect(x: 40, y: 40, width: 1440, height: 900),
      styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered,
      defer: false)
    let app = Application(server: fixture, live: false, window: window)
    defer { window.close() }
    let workspace = app.workspace
    workspace.providers = await fixture.providers()
    workspace.update(state)
    let started = Date().addingTimeInterval(-39)
    let run = "route-check"
    let prompt = ChatMessage(id: "prompt", role: .user,
      text: "Fix the distance result so it stays nonnegative, run git diff, then explain the result in Markdown with a table and a code example.",
      createdAt: started, runID: run)
    let failedOutput = (["AssertionError: values do not match", "-5 !== 5", "",
      "    at checkDistance (Tests/DistanceTests.swift:14)", ""] +
      (1...26).map { "Fixture case \($0): expected a nonnegative result" }).joined(separator: "\n")
    let commands = ["git status --short", "git status --short", "cat Sources/Distance.swift",
      "cat Tests/DistanceTests.swift README.md", "swift test --filter DistanceTests",
      "git diff --check", "swift test --filter DistanceTests"].enumerated().map { index, command in
      ChatMessage(id: "command-\(index)", role: .tool, text: command,
        createdAt: started.addingTimeInterval(Double(index) * 4 + 2), duration: 2, isCommand: true,
        runID: run, state: index == 4 ? .failed : .completed,
        detail: .tool(input: command, output: index == 4 ? failedOutput : index == 6
          ? "Tests: 4 passed, 0 failed" : "", exitCode: index == 4 ? 1 : 0))
    }
    let edit = ChatMessage(id: "edit", role: .diff, text: "Sources/Distance.swift",
      createdAt: started.addingTimeInterval(23), additions: 1, deletions: 1, runID: run,
      detail: .diff(path: "Sources/Distance.swift",
        patch: "@@ -1,3 +1,3 @@\n func distance(_ a: Int, _ b: Int) -> Int {\n-  return a - b\n+  return abs(a - b)\n }"))
    let work = (commands + [edit]).sorted { $0.createdAt < $1.createdAt }
    let answer = ChatMessage(id: "answer", role: .assistant, text: """
      ## Distance fix
      - Updated `Sources/Distance.swift:1` to use `abs(a - b)`, so swapping the inputs gives the same nonnegative distance.
      - Ran `git diff --check`. The test suite passed all four fixture cases.

      | Call | Result |
      | --- | ---: |
      | `distance(3, 8)` | 5 |
      | `distance(8, 3)` | 5 |

      ```swift
      func distance(_ a: Int, _ b: Int) -> Int {
        return abs(a - b)
      }
      ```

      ```bash
      git diff --check
      ```
      """, createdAt: started.addingTimeInterval(39), runID: run)
    var frame = 0
    for mode in [Mode.light, .dark] {
      let folder = root.appending(path: mode.rawValue.lowercased())
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      var preferences = Preferences()
      preferences.mode = mode
      preferences.look = .fox
      workspace.apply(preferences)
      window.setContentSize(NSSize(width: 1440, height: 900))
      workspace.layoutSubtreeIfNeeded()
      let chat = try #require(workspace.focused)
      let transcript = chat.transcript
      func views(_ view: NSView) -> [NSView] {
        view.subviews + view.subviews.flatMap(views)
      }
      func shot(_ name: String) async throws {
        frame += 1
        try await capture(window, name, style: workspace.s, frameNumber: frame, in: folder,
          bitmap: bitmap, menu: nil, anchor: nil, terminal: nil)
      }
      var thinking = ChatMessage(id: "thinking", role: .tool,
        text: "I’ll check both directions and the zero-distance case.",
        createdAt: .now, runID: run, state: .running, detail: .thinking)
      transcript.accept(.snapshot([prompt] + work + [thinking]))
      transcript.toggle("thinking")
      chat.working = true
      chat.activeRunID = run
      transcript.scrollToEnd()
      try await shot("conversation-running")
      var running = try #require(commands.last)
      running.state = .running
      running.detail = .tool(input: "swift test --filter DistanceTests", output: nil, exitCode: nil)
      transcript.accept(.upsert(running))
      transcript.flush()
      try await shot("composer-running")
      chat.working = false
      chat.activeRunID = nil
      thinking.state = .completed
      thinking.duration = 3
      transcript.accept(.snapshot([prompt] + work + [answer]))
      transcript.scrollToStart()
      try await shot("conversation-finished-collapsed")
      transcript.toggleRun(run)
      transcript.toggleGroup(try #require(work.first?.id))
      transcript.scrollToStart()
      try await shot("conversation-finished-expanded")
      transcript.scrollToMessage("command-4")
      try await shot("conversation-long-command-output")
      transcript.toggle("edit")
      transcript.scrollToMessage("edit")
      try await shot("conversation-diff-expanded")
      transcript.scrollToEnd()
      try await shot("conversation-table-and-code")
      if let event = NSEvent.enterExitEvent(with: .mouseEntered, location: .zero, modifierFlags: [],
        timestamp: 0, windowNumber: window.windowNumber, context: nil, eventNumber: 1,
        trackingNumber: 1, userData: nil) {
        transcript.sheet.subviews.compactMap { $0 as? MessageRow }.first { row in
          views(row).contains { $0.accessibilityLabel() == "Copy answer" }
        }?.mouseEntered(with: event)
      }
      try await shot("conversation-message-actions-hover")
      chat.showFind()
      chat.findBar.field.stringValue = "distance"
      chat.findBar.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification))
      try await shot("conversation-find-in-chat")
      chat.hideFind()
      var worker = ChatMessage(id: "worker", role: .tool, text: "Review fixtures", createdAt: started,
        duration: 4, runID: "worker-run", state: .completed,
        detail: .tool(input: "Review the fixture coverage.", output: "Both directions are covered.", exitCode: nil),
        activityVerb: "Subagent", activitySubject: "Fixture review", targetChatID: "worker-fixture",
        activityDriver: "codex")
      let activeWorker = ChatMessage(id: "worker-active", role: .tool, text: "Review route labels",
        createdAt: Date().addingTimeInterval(-2), runID: "worker-run", state: .running,
        detail: .tool(input: "Review route labels", output: nil, exitCode: nil),
        activityVerb: "Subagent", activitySubject: "Route labels", activityDriver: "claudeAgent")
      transcript.accept(.snapshot([prompt, answer, worker, activeWorker]))
      transcript.scrollToEnd()
      try await shot("conversation-subagents")
      worker.state = .failed
      worker.text = "Usage limit reached"
      worker.activityVerb = nil
      worker.activitySubject = nil
      worker.failureClass = "usage_limit"
      worker.retryAt = Date().addingTimeInterval(1800)
      worker.detail = .tool(input: nil, output: "Retry after 4:30 PM.", exitCode: nil)
      transcript.accept(.snapshot([prompt, answer, worker]))
      transcript.scrollToEnd()
      try await shot("conversation-error")
      var attachment = prompt
      attachment.attachments = [
        .init(type: .file, id: "field-report", name: "route-notes.txt", mimeType: "text/plain", sizeBytes: 128),
        .init(type: .image, id: "sample-route", name: "route-preview.png", mimeType: "image/png", sizeBytes: 128),
      ]
      transcript.accept(.snapshot([attachment] + work + [answer]))
      transcript.toggle("prompt")
      transcript.scrollToStart()
      let preview = try #require(views(transcript).compactMap { $0 as? PreviewButton }
        .first(where: { $0.accessibilityLabel() == "Preview route-preview.png" }))
      preview.show(SampleProject.mapPreview)
      try await shot("conversation-attachment")
      let request = ChatMessage(id: "question", role: .question, text: "Which checks should run?",
        createdAt: .now, requestID: "question-request", state: .waiting, detail: .questions([
          .init(id: "checks", text: "Which checks should run?", choices: [
            .init(label: "Unit tests", value: "unit", description: "Validate the distance function."),
            .init(label: "UI tests", value: "ui", description: "Open the route preview."),
          ], allowsText: true, multiple: true),
        ]))
      transcript.accept(.snapshot([prompt, answer, request]))
      transcript.scrollToEnd()
      try await shot("question-card")
      let approval = ChatMessage(id: "approval", role: .question, text: "Run tests?",
        createdAt: .now, requestKind: "command-execution", requestID: "approval-request", state: .waiting,
        detail: .approval(prompt: "Run tests?", command: "swift test --filter DistanceTests", choices: [
          .init(decision: .accept, label: "Allow once", warning: nil, scope: nil),
          .init(decision: .acceptForSession, label: "Allow for this chat", warning: nil, scope: nil),
          .init(decision: .decline, label: "Decline", warning: nil, scope: nil),
        ], decision: nil))
      transcript.accept(.snapshot([prompt, answer, approval]))
      transcript.scrollToEnd()
      try await shot("approval-card")
      let plan = ChatMessage(id: "plan", role: .assistant,
        text: "## Proposed plan\n\n1. Reproduce the reversed coordinates.\n2. Update the distance function.\n3. Run the fixture tests.",
        createdAt: .now, proposedPlan: true)
      transcript.accept(.snapshot([prompt, answer, plan]))
      transcript.toggle("plan")
      transcript.scrollToEnd()
      try await shot("plan-card")
      transcript.toggle("plan")
      try await shot("plan-card-collapsed")
      let history = (0..<16).flatMap { index in
        [ChatMessage(id: "prompt-\(index)", role: .user,
          text: "Check fixture case \(index + 1).", createdAt: started),
          ChatMessage(id: "answer-\(index)", role: .assistant,
            text: "The route preview passed fixture case \(index + 1).", createdAt: .now)]
      }
      transcript.accept(.snapshot(history))
      transcript.scrollToStart()
      transcript.setTurnPreview(true)
      try await shot("conversation-minimap")
      transcript.setTurnPreview(false)
      transcript.accept(.snapshot([prompt] + work + [answer]))
      transcript.scrollToStart()
      try await shot("conversation-scroll-to-end")
      for width in [700, 900] {
        window.setContentSize(NSSize(width: width, height: 700))
        workspace.layoutSubtreeIfNeeded()
        transcript.scrollToStart()
        try await shot("workspace-\(width)x700")
      }
    }
  }
}

extension ThemePictures {
  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_WINDOW_FRAME_PICTURES"] != nil))
  func captureWindowFrame() async throws {
    let env = ProcessInfo.processInfo.environment
    let folder = URL(filePath: try #require(env["FOX_WINDOW_FRAME_PICTURES"]))
    let bitmap = env["FOX_THEME_BITMAP"] == "1"
    if !bitmap {
      try await waitForIdle()
      _ = NSApplication.shared.setActivationPolicy(.accessory)
      try #require(!NSApp.isActive)
    }
    #if FOX_STORE
      let edition = "store"
    #else
      let edition = "direct"
    #endif
    let fixture = FixtureServer()
    let trail = Project(id: "trail", name: "trail-map", path: "/sample/trail-map",
      projectIcon: .object(["kind": .string("monogram"), "color": .string("fuchsia"), "text": .string("TM")]))
    let notes = Project(id: "notes", name: "field-notes", path: "/sample/field-notes",
      projectIcon: .object(["kind": .string("monogram"), "color": .string("pink"), "text": .string("FN")]))
    let start = Date.now.addingTimeInterval(-14_400)
    let chat = Chat(id: "distance", projectID: trail.id, title: "Fix the distance function",
      status: .idle, updatedAt: start, model: FoxModel(instanceId: "codex", model: "gpt-5.4"),
      resultID: "distance-check", resultAt: start)
    let messages: [ChatMessage] = [
      .init(id: "prompt", role: .user, text: "Fix the distance function and check both argument orders.", createdAt: start),
      .init(id: "change", role: .diff, text: "", createdAt: start.addingTimeInterval(4),
        runID: "distance-check", detail: .diff(path: "distance.ts", patch: nil)),
      .init(id: "answer", role: .assistant, text: """
        ## Distance fix

        - Updated `distance.ts:1` to use `Math.abs(a - b)`, so swapping the inputs gives the same non-negative distance.
        - Ran `git diff`. The whitespace check, TypeScript check, and four runtime assertions passed.

        | Call | Result |
        | --- | ---: |
        | distance(3, 8) | 5 |
        | distance(8, 3) | 5 |

        ```typescript
        export function distance(a: number, b: number) {
          return Math.abs(a - b);
        }
        ```

        ```sh
        git diff
        git diff --check
        tsc --noEmit distance.ts
        ```
        """, createdAt: start.addingTimeInterval(12), runID: "distance-check"),
    ]
    let fakeTerminal = WindowFrameTerminal()
    var frame = 0
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    for mode in [Mode.light, .dark] {
      let window = CaptureWindow(
        contentRect: NSRect(x: 30, y: 35, width: 1440, height: 900),
        styleMask: [.titled, .fullSizeContentView, .closable, .resizable],
        backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      if bitmap { window.fixtureBackingScale = 2 }
      defer { window.close() }
      let app = Application(server: fixture, live: false, window: window)
      let workspace = app.workspace
      workspace.scratchRoot = "/sample/scratch"
      workspace.status.stringValue = ""
      workspace.serverInfo = .init(name: "Sample Mac", version: "2", environmentID: "sample-mac")
      workspace.providers = try JSONDecoder().decode([Provider].self, from: Data("""
        [
          {"status":"ready","instanceId":"codex","driver":"codex","displayName":"Codex",
           "models":[{"slug":"gpt-5.4","name":"GPT-5.4"}]},
          {"status":"ready","instanceId":"claudeAgent","driver":"claudeAgent","displayName":"Claude",
           "models":[{"slug":"claude-opus-4-6","name":"Claude Opus 4.6"}]}
        ]
        """.utf8))
      var preferences = Preferences()
      preferences.mode = mode
      preferences.boringSidebarEnabled = true
      preferences.sidebarProjectSortOrder = .manual
      workspace.tabs.projectOrder = [notes.id, trail.id]
      workspace.apply(preferences)
      workspace.sidebar.hasRegenerateTitle = true
      workspace.sidebar.canSaveSkills = true
      workspace.sidebar.canMoveChats = true
      workspace.sidebar.canGroupChats = false
      workspace.sidebar.canHandOffChats = true
      workspace.sidebar.popOut = nil
      workspace.sidebarProjectPin = { _, _ in }
      let issues = try JSONDecoder().decode(SidebarIssues.self,
        from: Data(#"{"entries":[],"errors":[],"nextCursors":{}}"#.utf8))
      workspace.sidebarIssueFetch = { _, _, _ in issues }

      func shot(_ name: String, menu: NSMenu? = nil, anchor: NSView? = nil,
        terminal: TerminalView? = nil) async throws
      {
        frame += 1
        let prefix = "\(edition)-\(mode.rawValue.lowercased())"
        workspace.layoutSubtreeIfNeeded()
        if workspace.current != nil {
          let count = mode == .dark && name == "sidebar-many-chats" ? 0 : 2
          workspace.chromeChangesCount = count
          workspace.layoutSubtreeIfNeeded()
        }
        var snapshotMenu: WindowFrameMenu?
        if bitmap, let menu, let anchor {
          let isFilter = name == "sidebar-filter-menu"
          let width: CGFloat
          switch name {
          case "sidebar-filter-menu": width = 288
          case "sidebar-chat-menu": width = 228
          case "sidebar-project-menu": width = 152
          case "workspace-tab-menu": width = 128
          default: width = 164
          }
          let view = WindowFrameMenu(menu, style: workspace.s, width: width, searchProjects: isFilter)
          let rect = anchor.convert(anchor.bounds, to: workspace)
          let x: CGFloat
          let y: CGFloat
          switch name {
          case "sidebar-filter-menu":
            x = rect.minX
            y = rect.maxY + 5
          case "sidebar-chat-menu", "sidebar-project-menu":
            x = rect.midX
            y = rect.midY
          case "workspace-tab-menu":
            x = rect.midX - 14
            y = rect.midY
          default:
            x = workspace.bounds.width - width - 8
            y = rect.maxY + 2
          }
          workspace.put(view, x, y, width, view.bounds.height)
          snapshotMenu = view
        }
        defer { snapshotMenu?.removeFromSuperview() }
        try await capture(window, "\(prefix)-\(name)", style: workspace.s, frameNumber: frame,
          in: folder, bitmap: bitmap, menu: menu, anchor: anchor, terminal: terminal, scale: 2, overlay: snapshotMenu)
      }

      workspace.update(.init())
      try await shot("main-empty")
      workspace.sidebarListSwitch.invoke()
      workspace.update(.init(projects: [notes, trail], chats: [chat]))
      workspace.open(chat.id)
      if mode == .light {
        workspace.newChat(trail.id)
        if let draftTab = workspace.tabs.active { workspace.close(draftTab) }
        workspace.open(chat.id)
      }
      let conversation = try #require(workspace.focused)
      conversation.acceptChatUpdate(.snapshot(messages))
      conversation.existingCheckout = try JSONDecoder().decode(ComposerCheckout.self,
        from: Data(#"{"branch":"main","runtimeMode":"full-access"}"#.utf8))
      workspace.chromeChangesCount = 2
      conversation.refresh()
      workspace.layoutSubtreeIfNeeded()
      conversation.transcript.scrollToEnd()
      try await shot("main-one-chat")

      do {
        let row = try #require(workspace.sidebar.entries.firstIndex { $0.chat?.id == chat.id })
        let project = try #require(workspace.sidebar.entries.firstIndex { $0.project?.id == trail.id })
        let chatAnchor = try #require(workspace.sidebar.table.view(atColumn: 0, row: row, makeIfNecessary: true))
        let projectAnchor = try #require(workspace.sidebar.table.view(atColumn: 0, row: project, makeIfNecessary: true))
        try await shot("sidebar-filter-menu", menu: workspace.sidebarFilterMenu(), anchor: workspace.sidebarFilter)
        try await shot("sidebar-chat-menu", menu: workspace.sidebar.contextMenu(row), anchor: chatAnchor)
        try await shot("sidebar-project-menu", menu: workspace.sidebar.contextMenu(project), anchor: projectAnchor)
      }

      _ = workspace.tabs.reopen { _ in false }
      preferences.look = mode == .dark ? .oled : Look(rawValue: "classic")!
      workspace.apply(preferences)
      workspace.chromeChangesCount = 2
      workspace.focused?.acceptChatUpdate(.snapshot(messages))
      workspace.focused?.transcript.scrollToEnd()
      workspace.sidebarListSwitch.invoke()
      var rows = [chat]
      func row(_ title: String, _ status: ChatStatus, summary: String? = nil,
        settled: Bool = false, snoozed: Bool = false, pinned: Bool = false, request: String? = nil) {
        let index = rows.count
        let id = "chat-\(index)"
        rows.append(Chat(id: id, projectID: index.isMultiple(of: 2) ? notes.id : trail.id,
          title: title, status: status, updatedAt: .now.addingTimeInterval(-Double(index + 4) * 60),
          model: FoxModel(instanceId: index.isMultiple(of: 2) ? "claudeAgent" : "codex",
            model: index.isMultiple(of: 2) ? "claude-opus-4-6" : "gpt-5.4"),
          pendingSummary: summary, unread: status == .done && !settled,
          snoozedUntil: snoozed ? .now.addingTimeInterval(10_800) : nil,
          settledOverride: settled ? "settled" : nil, pendingRequestKind: request))
        if pinned { workspace.sidebar.pins.insert(id) }
      }
      row("Map release checklist", .done, pinned: true)
      row("Field notes index", .done, pinned: true)
      row("Choose the map legend", .needsYou, summary: "Which distance units?", request: "user_input")
      row("Approve the map tile update", .needsYou, summary: "git diff --stat", request: "command")
      row("Document trail markers", .done)
      row("Review trail map", .done)
      row("Draft campground notes", .done)
      row("Prepare ranger index", .done)
      row("Check elevation labels", .working)
      row("Check offline route tiles", .working)
      row("Review weekend trails", .idle, snoozed: true)
      row("Update sample coordinates", .idle, snoozed: true)
      row("Clean up route labels", .idle, settled: true)
      row("Consolidate map fixtures", .idle, settled: true)
      row("Fix distance labels", .idle, settled: true)
      workspace.update(.init(projects: [notes, trail], chats: rows))
      workspace.sidebar.expandedShelves = mode == .dark ? ["Settled"] : []
      workspace.updateSidebar()
      try await shot("sidebar-many-chats")
      workspace.sidebar.expandedShelves = mode == .light ? ["Settled"] : []
      workspace.updateSidebar()
      try await shot("sidebar-settled-chats")
      workspace.sidebar.expandedShelves = ["Snoozed"]
      workspace.updateSidebar()
      try await shot("sidebar-snoozed-chats")

      workspace.sidebar.expandedShelves = []
      preferences.look = .fox
      workspace.apply(preferences)
      workspace.focused?.acceptChatUpdate(.snapshot(messages))
      workspace.chromeChangesCount = 2
      workspace.sidebar.pins = []
      workspace.update(.init(projects: [trail], chats: [chat]))
      _ = workspace.tabs.reopen { _ in false }
      let chatTab = try #require(workspace.tabs.containing(.chat(chat.id)))
      workspace.newChat(trail.id)
      let pane = Pane.terminal(chat.id, "frame-terminal")
      let terminalTab = workspace.tabs.insert(.pane(pane))
      workspace.displayTab()
      workspace.panes[pane]?.terminalTitle("Terminal 1")
      #if FOX_STORE
        let terminal = try #require(workspace.panes[pane]?.content as? TerminalView)
        await withCheckedContinuation { continuation in
          terminal.onTitle = { _ in continuation.resume() }
          terminal.connect(fakeTerminal)
        }
        terminal.onTitle = nil
        try await shot("terminal-pane", terminal: terminal)
        terminal.disconnect()
      #endif
      workspace.selectTab(chatTab)
      workspace.releaseTabWidths()
      try await shot("tab-strip-three-tabs")
      workspace.closeTabs(workspace.tabs.ids.filter { $0 != chatTab })
      _ = workspace.tabs.reopen { _ in false }
      do {
        preferences.look = mode == .dark ? .oled : Look(rawValue: "classic")!
        workspace.apply(preferences)
        workspace.tabs.layouts[chatTab] = .split(UUID(), false, 0.595, .pane(.chat(chat.id)), .pane(pane))
        workspace.displayTab()
        if let focused = workspace.focused {
          focused.acceptChatUpdate(.snapshot(messages))
          workspace.layoutSubtreeIfNeeded()
          focused.transcript.scrollToEnd()
        }
        let terminal = try #require(workspace.panes[pane]?.content as? TerminalView)
        #expect(workspace.tabs.layouts[terminalTab] == nil)
        await withCheckedContinuation { continuation in
          terminal.onTitle = { _ in continuation.resume() }
          terminal.connect(fakeTerminal)
        }
        terminal.onTitle = nil
        workspace.focused?.acceptChatUpdate(.upsert(.init(id: "check", role: .tool, text: "git diff --stat",
          createdAt: .now, isCommand: true, state: .running,
          detail: .tool(input: "git diff --stat", output: " distance.ts | 2 +-", exitCode: nil))))
        let tab = try #require(workspace.tabCells[chatTab]?.button)
        #if FOX_STORE
          try await shot("two-panes", terminal: terminal)
        #endif
        try await shot("workspace-tab-menu", menu: workspace.tabMenu(chatTab), anchor: tab, terminal: terminal)
        try await shot("workspace-split-menu", menu: workspace.splitMenu(), anchor: workspace.split, terminal: terminal)
        terminal.disconnect()
      }
    }
  }
}

private struct WindowFrameTerminal: TerminalSession {
  func events() -> AsyncThrowingStream<TerminalEvent, Error> {
    AsyncThrowingStream { continuation in
      continuation.yield(.snapshot(Data("trail-map % git diff --stat\r\n distance.ts | 2 +-\r\n trail-map % ".utf8)))
      continuation.yield(.title("Terminal 1"))
      continuation.finish()
    }
  }
  func write(_ bytes: Data) async throws {}
  func resize(_ size: TerminalSize) async throws {}
}

extension ThemePictures {
  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_NEW_CHAT_PICTURES"] != nil))
  func captureNewChatPage() async throws {
    let env = ProcessInfo.processInfo.environment
    let output = URL(filePath: try #require(env["FOX_NEW_CHAT_PICTURES"]))
    let bitmap = env["FOX_THEME_BITMAP"] == "1"
    if !bitmap {
      try await waitForIdle()
      _ = NSApplication.shared.setActivationPolicy(.accessory)
      try #require(!NSApp.isActive)
    }
    #if FOX_STORE
      let edition = "store"
    #else
      let edition = "direct"
    #endif
    let trail = Project(id: "trail", name: "trail-map", path: "/sample/trail-map",
      projectIcon: .object(["kind": .string("monogram"), "color": .string("fuchsia"), "text": .string("TM")]))
    let notes = Project(id: "notes", name: "field-notes", path: "/sample/field-notes",
      projectIcon: .object(["kind": .string("monogram"), "color": .string("pink"), "text": .string("FN")]))
    let providers = try JSONDecoder().decode([FoxKit.Provider].self, from: Data("""
      [
        {"instanceId":"codex","driver":"codex","displayName":"Codex","status":"ready","models":[
          {"slug":"gpt-5.4","name":"GPT-5.4","capabilities":{"optionDescriptors":[
            {"id":"reasoningEffort","label":"Reasoning","type":"select","role":"reasoning","currentValue":"medium",
              "options":[{"id":"low","label":"Low"},{"id":"medium","label":"Medium"},{"id":"high","label":"High"},
                {"id":"xhigh","label":"Extra High"},{"id":"max","label":"Max"}]},
            {"id":"ultracode","label":"Ultracode","type":"boolean","currentValue":false}]}},
          {"slug":"gpt-5.4-mini","name":"GPT-5.4 mini"}]},
        {"instanceId":"claudeAgent","driver":"claudeAgent","displayName":"Claude","status":"ready",
          "models":[{"slug":"claude-opus-4-6","name":"Claude Opus 4.6"}]},
        {"instanceId":"antigravity","driver":"antigravity","displayName":"Antigravity","status":"ready",
          "models":[{"slug":"gemini-3-pro","name":"Gemini 3 Pro"}]}
      ]
      """.utf8))
    let refs = try JSONDecoder().decode([Branch].self, from: Data("""
      [{"name":"main","current":true},{"name":"map-preview","current":false}]
      """.utf8))
    let existing = Chat(id: "distance", projectID: trail.id, title: "Fix the distance function",
      status: .idle, updatedAt: .now.addingTimeInterval(-14400), model: .init(instanceId: "codex", model: "gpt-5.4"))
    let window = CaptureWindow(contentRect: NSRect(x: 30, y: 35, width: 1440, height: 900),
      styleMask: [.titled, .fullSizeContentView, .closable, .resizable], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let app = Application(server: FixtureServer(), live: false, window: window)
    let workspace = app.workspace
    workspace.providers = providers
    workspace.status.stringValue = ""
    workspace.scratchRoot = "/sample/no-project"
    try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
    var serial = 0
    for (mode, appearance) in [(Mode.light, "light"), (.dark, "dark")] {
      var preferences = Preferences()
      preferences.mode = mode
      workspace.apply(preferences)
      workspace.closeTabs(workspace.tabs.ids)
      _ = workspace.tabs.reopen { _ in false }
      workspace.update(.init(projects: [trail, notes]))
      workspace.newChat(trail.id)
      let draft = try #require(workspace.focused)
      draft.draftBranchName = "main"
      draft.draftBranches = .ready(refs)
      draft.refresh()

      func shot(_ name: String, verifyCanvas: Bool = true) async throws {
        serial += 1
        try await capture(window, "\(edition)-\(appearance)-\(name)", style: workspace.s,
          frameNumber: serial, in: output, bitmap: bitmap, menu: nil, anchor: nil, terminal: nil, scale: 2, verifyCanvas: verifyCanvas)
      }
      func shown(_ name: String, _ controller: NSViewController,
        anchor: NSView, placement: DraftFloatingMenu.Placement
      ) async throws {
        draft.showDraftFloatingMenu(controller, anchor: anchor, placement: placement)
        defer { draft.closeDraftFloatingMenu() }
        try await shot(name)
      }

      try await shot("new-chat")
      let picker = DraftProjectPicker(draft.s, rows: [trail, notes].map { project in
        .init(id: project.id, title: project.name, path: project.path, computer: "This computer",
          pinned: project.id == trail.id, image: ProjectMark.image(project, style: draft.s))
      }, selected: trail.id, select: { _ in }, pin: { _ in nil }, add: {}, scratch: nil)
      try await shown("new-chat-project-menu", picker, anchor: draft.heroProject, placement: .project)
      let workspaceMenu = NSViewController()
      workspaceMenu.view = draft.makeDraftWorkspaceMenu()
      try await shown("new-chat-workspace-menu", workspaceMenu, anchor: draft.checkout, placement: .workspace)
      draft.draftBranchName = "main"
      draft.draftBranches = .ready(refs)
      try await shown("new-chat-branch-menu", draft.makeDraftBranchPicker(), anchor: draft.branch, placement: .trailing)
      let permissions = NSViewController()
      permissions.view = draft.makeDraftPermissions()
      try await shown("new-chat-permissions-menu", permissions, anchor: draft.permission, placement: .trailing)
      draft.showModelMenu()
      try await shot("new-chat-agent-model-menu")
      draft.modelPopover?.close()
      draft.showModelMenu(focusThinking: true)
      try await shot("new-chat-effort-menu")
      draft.modelPopover?.close()
      draft.draft.newChat?.projectID = nil
      draft.draft.newChat?.scratch = true
      draft.refresh()
      workspace.needsLayout = true
      try await shot("new-chat-no-project")

      workspace.closeTabs(workspace.tabs.ids)
      _ = workspace.tabs.reopen { _ in false }
      workspace.update(.init(projects: [trail, notes], chats: [existing]))
      workspace.open(existing.id)
      let conversation = try #require(workspace.focused)
      conversation.acceptChatUpdate(.snapshot(Self.comparisonChat(at: existing.updatedAt)))
      workspace.layoutSubtreeIfNeeded()
      conversation.transcript.scrollToEnd()
      let dialog = DraftProjectDialog(style: workspace.s, actions: .init(root: { "/sample/projects" },
        create: { _ in (trail, nil) }, clone: { _, _, _ in trail }, pick: { _, _ in }, folder: {}),
        root: "/sample/projects")
      workspace.put(dialog, 0, 0, workspace.bounds.width, workspace.bounds.height)
      try await shot("new-project-dialog", verifyCanvas: false)
      dialog.open(.repository, input: "https://github.com/studio-mac/trail-map.git")
      window.makeFirstResponder(nil)
      try await shot("clone-dialog", verifyCanvas: false)
      dialog.removeFromSuperview()
    }
  }
}
private actor WorkspacePictureTerminal: TerminalSession {
  private let stream = AsyncThrowingStream<TerminalEvent, Error>.makeStream()
  init(_ index: Int, command: Bool = false, rows: Int = 0) {
    let prompt = command || index >= 6 ? "sample-mac:trail-map % " : "fixture:trail-map % "
    let history = command && rows > 0 ? String(repeating: "\r\n", count: rows + 4) + "\u{1b}[H" : ""
    let firstLine = command
      ? "\u{1b}]133;A\u{7}\(prompt)\u{1b}]133;B\u{7}\u{1b}[34mgit \u{1b}[35mstatus \u{1b}[33m--short\u{1b}[0m\u{1b}]133;C\u{7}\r\n" : ""
    stream.continuation.yield(.snapshot(Data(
      (history + firstLine + "\u{1b}[31m M\u{1b}[0m distance.ts\r\n\u{1b}[31m??\u{1b}[0m preview.html\r\n"
        + (command ? "\u{1b}]133;D;0\u{7}\u{1b}]133;A\u{7}\u{1b}[?25l" : "") + prompt).utf8)))
    stream.continuation.yield(.title("Terminal \(index)"))
  }
  nonisolated func events() -> AsyncThrowingStream<TerminalEvent, Error> { stream.stream }
  func write(_ bytes: Data) async throws {}
  func resize(_ size: TerminalSize) async throws {}
}

final class WorkspacePictureServer: FoxServer, ProjectFilesReader {
  private let changesPage: Bool

  private let patches: [String: String]?

  init(changesPage: Bool = false, patches: [String: String]? = nil) {
    self.changesPage = changesPage
    self.patches = patches
  }

  let fixture = FixtureServer(sample: true)
  func connection() -> AsyncStream<ConnectionState> { fixture.connection() }
  func shell() -> AsyncThrowingStream<ShellState, Error> { fixture.shell() }
  func chat(_ id: ChatID) -> AsyncThrowingStream<ChatUpdate, Error> { fixture.chat(id) }
  func send(_ command: FoxCommand) async throws { try await fixture.send(command) }
  func providers() async throws -> [Provider] { [] }
  func folders(_ partialPath: String) async throws -> [ServerFolder] { [] }
  func terminals() -> AsyncThrowingStream<[TerminalInfo], Error> { fixture.terminals() }
  func terminal(_ ref: TerminalRef, size: TerminalSize) -> any TerminalSession { WorkspacePictureTerminal(1) }
  func directory(_ id: String) async -> String? { "/sample/trail-map" }
  func checkout(_ cwd: String) async throws -> Checkout {
    if let patches {
      let files = patches.keys.sorted().map { path in
        let lines = (patches[path] ?? "").split(separator: "\n").drop { !$0.hasPrefix("@@") }
        return ["path": path, "insertions": lines.filter { $0.hasPrefix("+") }.count,
          "deletions": lines.filter { $0.hasPrefix("-") }.count] as [String: Any]
      }
      return try JSONDecoder().decode(Checkout.self, from: JSONSerialization.data(withJSONObject: [
        "isRepo": true, "hasPrimaryRemote": true, "isDefaultRef": true, "refName": "main", "workingTree": ["files": files],
      ]))
    }
    return try JSONDecoder().decode(Checkout.self, from: Data("""
      {"isRepo":true,"hasPrimaryRemote":true,"isDefaultRef":true,"refName":"main","workingTree":{"files":[
      {"path":"distance.ts","insertions":2,"deletions":1},
      {"path":"preview.html","insertions":23,"deletions":0}]}}
      """.utf8))
  }
  func patch(_ cwd: String, path: String) async throws -> String {
    if let patches { return patches[path] ?? "" }
    if changesPage, path == "preview.html" {
      let html = """
        <!doctype html>
        <html lang="en">
        <meta charset="utf-8">
        <title>Trail map</title>
        <style>
        body{margin:0;padding:42px 28px;background:#e9efdf;color:#213826;font:15px system-ui}
        h1{font-size:30px;margin:0 0 6px}
        p{margin:0 0 28px;color:#526b52}
        figure{margin:0;background:#fafbf6;border:1px solid #c5d5bd;border-radius:16px;overflow:hidden}
        svg{display:block;width:100%;height:auto;background:#dae8d0}
        figcaption{padding:18px}
        strong{display:block;font-size:18px;margin-bottom:9px}
        </style>
        <h1>Trail map</h1><p>Routes around Cedar Ridge</p>
        <figure>
        <svg viewBox="0 0 480 300" role="img" aria-label="Cedar Ridge loop map">
        <path fill="#bad5b8" d="M0 220 90 60 145 155 218 50 311 170 380 80 480 245 480 300H0Z"/>
        <path fill="#afc3b3" d="M270 0 375 35 410 115 480 130V0Z"/>
        <path fill="none" stroke="#407851" stroke-width="7" stroke-linecap="round" stroke-dasharray="8 9" d="M95 223 C145 195 150 113 225 112 S290 183 340 150 400 170 385 216 314 253 245 226 162 229 95 223Z"/>
        <circle cx="95" cy="223" r="9" fill="#1e6d35"/>
        </svg>
        <figcaption><strong>Cedar Ridge loop</strong>Distance, elevation and route notes.</figcaption>
        </figure>
        """
      return "diff --git a/preview.html b/preview.html\nnew file mode 100644\n--- /dev/null\n+++ b/preview.html\n@@ -0,0 +1,23 @@\n"
        + html.split(separator: "\n").map { "+" + $0 }.joined(separator: "\n")
    }
    return switch path {
    case "distance.ts":
      """
      diff --git a/distance.ts b/distance.ts
      --- a/distance.ts
      +++ b/distance.ts
      @@ -1,3 +1,4 @@
       export function distance(a: number, b: number) {
      -  return Math.abs(a - b);
      +  const difference = a - b;
      +  return Math.abs(difference);
       }
      """
    default:
      """
      diff --git a/preview.html b/preview.html
      --- /dev/null
      +++ b/preview.html
      @@ -0,0 +1,23 @@
      +<!doctype html>
      +<html lang="en">
      +<meta charset="UTF-8">
      +<title>Trail map</title>
      +<style>
      +body { margin: 0; padding: 36px 24px; font-family: system-ui; }
      +main { max-width: 720px; margin: 0 auto; }
      +h1 { margin: 0 0 12px; font-size: 28px; }
      +figure { margin: 18px 0; padding: 18px; border-radius: 12px; }
      +svg { display: block; width: 100%; height: auto; }
      +figcaption { padding-top: 8px; font-size: 14px; }
      +</style>
      +<main>
      +<h1>Trail map</h1><p>Routes around Cedar Ridge</p>
      +<figure>
      +<svg viewBox="0 0 480 300" role="img" aria-label="Cedar Ridge loop">
      +<path d="M25 210 L105 110 L190 180 L260 60 L380 125 L455 77"/>
      +<circle cx="25" cy="210" r="5"/>
      +</svg>
      +<figcaption>Cedar Ridge loop</figcaption>
      +</figure>
      +</main>
      +</html>
      """
    }
  }
  func projectEntries(cwd: String, directory: String?, query: String) async throws -> ProjectFileEntries {
    try JSONDecoder().decode(ProjectFileEntries.self, from: Data("""
      {"entries":[{"path":"distance.ts","kind":"file"},{"path":"preview.html","kind":"file"}],"truncated":false}
      """.utf8))
  }
  func projectFile(_ path: String, chat: String) async throws -> (text: String, truncated: Bool) {
    ("export function distance(a: number, b: number) { return Math.abs(a - b); }", false)
  }
  func openProjectFile(cwd: String, path: String, line: Int?) async throws {}
  func readiness(_ project: String, _ chat: String) async throws -> Readiness { throw FoxClientError.rejected("Sample data unavailable.") }
  func modules(_ project: String, _ chat: String) async throws -> ModuleMap { throw FoxClientError.rejected("Sample data unavailable.") }
  func decisions(_ project: String, query: String, cursor: Int?, reference: String?) async throws -> Decisions {
    throw FoxClientError.rejected("Sample data unavailable.")
  }
  func asset(_ resource: [String: String]) async throws -> Data { throw FoxClientError.rejected("Sample data unavailable.") }
}

extension ThemePictures {
  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_TALK_PICTURES"] != nil))
  func captureTalkFixtures() async throws {
    let root = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_TALK_PICTURES"]))
    _ = NSApplication.shared
    let window = CaptureWindow(contentRect: NSRect(x: 0, y: 0, width: 1203, height: 807),
      styleMask: [.titled, .fullSizeContentView, .closable, .resizable], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.fixtureBackingScale = 2
    defer { window.close() }
    let app = Application(server: FixtureServer(), live: false, window: window)
    let workspace = app.workspace
    let project = Project(id: "sample", name: "Sample", path: "/sample")
    let selection = FoxModel(instanceId: "codex", model: "sol",
      options: [.init("reasoningEffort", .choice("low"))])
    let providers = try JSONDecoder().decode([Provider].self, from: Data("""
      [{"status":"ready","instanceId":"codex","driver":"codex","displayName":"Codex",
      "models":[{"slug":"sol","name":"6.2 Sol","capabilities":{"optionDescriptors":[
      {"id":"reasoningEffort","label":"Thinking","type":"select","role":"reasoning","currentValue":"low",
      "options":[{"id":"low","label":"Low"},{"id":"high","label":"High"}]},
      {"id":"serviceTier","label":"Speed","type":"select","role":"speed","currentValue":"standard",
      "options":[{"id":"standard","label":"Standard"},{"id":"fast","label":"Fast"}]},
      {"id":"verbosity","label":"Verbosity","type":"select","currentValue":"normal",
      "options":[{"id":"normal","label":"Normal"},{"id":"short","label":"Short"}]}
      ]}}]}]
      """.utf8))
    let chats = ["Total calculation tests", "Repository checks", "Stop a waiting command"].enumerated().map {
      Chat(id: "chat-\($0.offset)", projectID: project.id, title: $0.element,
        status: .idle, updatedAt: Date.now.addingTimeInterval(-3600 + Double($0.offset) * 120), model: selection)
    }
    workspace.providers = providers
    workspace.hasShell = true
    let checkout = try JSONDecoder().decode(ComposerCheckout.self,
      from: Data(#"{"branch":"main","runtimeMode":"approval-required"}"#.utf8))
    let diff = try JSONDecoder().decode(Checkout.self,
      from: Data(#"{"isRepo":true,"hasPrimaryRemote":true,"isDefaultRef":true,"refName":"main","workingTree":{"files":[{"path":"totals.test.js","insertions":20,"deletions":0}]}}"#.utf8))
    let all = ProcessInfo.processInfo.environment["FOX_TALK_ALL_THEMES"] == "1"
    for look in all ? Look.allCases : [.fox] {
      for mode in [Mode.dark, .light] {
        let folder = root.appending(path: mode.rawValue)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var preferences = Preferences()
        preferences.look = look
        preferences.mode = mode
        preferences.sidebarAgentsByState = true
        preferences.boringSidebarEnabled = true
        workspace.apply(preferences)
        workspace.update(.init(projects: [project], chats: chats))
        if workspace.tabs.ids.isEmpty { workspace.newChat(project.id) }
        for chat in chats { workspace.open(chat.id) }
        for index in look == .fox ? Array(chats.indices) : [0] {
          workspace.open(chats[index].id)
          let conversation = try #require(workspace.focused)
          conversation.configureModels(providers, selection)
          conversation.existingCheckout = checkout
          conversation.checkoutStatus = diff
          conversation.acceptChatUpdate(.snapshot(talkFixture(index)))
          conversation.refresh()
          workspace.layoutSubtreeIfNeeded()
          await Task.yield()
          workspace.sidebar.table.reloadData()
          workspace.layoutSubtreeIfNeeded()
          conversation.transcript.scrollToEnd()
          if look == .fox {
            try await capture(window, "native-c\(index + 1)", style: workspace.s, frameNumber: index,
              in: folder, bitmap: true, menu: nil, anchor: nil, terminal: nil, scale: 2, verifyCanvas: false)
          }
          if all && index == 0 {
            conversation.showModelMenu()
            await Task.yield()
            try await capture(window, "theme-\(look.id)", style: workspace.s, frameNumber: index,
              in: folder, bitmap: true, menu: nil, anchor: nil, terminal: nil, scale: 2,
              overlay: conversation.modelPopover, verifyCanvas: false)
            conversation.modelPopover?.close()
          }
        }
      }
    }
  }
}
