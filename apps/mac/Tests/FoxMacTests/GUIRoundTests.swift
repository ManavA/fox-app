import AppKit
import FoxTerm
import SwiftUI
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor
private func descendants(_ view: NSView) -> [NSView] {
  [view] + view.subviews.flatMap { descendants($0) }
}

@MainActor
private func visible(_ view: NSView) -> Bool {
  !view.isHiddenOrHasHiddenAncestor && !view.frame.isEmpty
}

@Test @MainActor func guiRoundRegression() throws {
  _ = NSApplication.shared
  let app = Application(server: FixtureServer(), live: false)
  defer { app.main.close() }
  let workspace = app.workspace
  let name = "A long title with several words and more to show"
  let project = Project(id: "project", name: name, path: "/project")
  let first = Chat(id: "first", projectID: project.id, title: name, status: .idle, updatedAt: .now)
  let second = Chat(id: "second", projectID: project.id, title: name, status: .idle, updatedAt: .now)
  workspace.update(.init(projects: [project], chats: [first, second]))
  workspace.open(first.id)
  workspace.open(second.id)
  workspace.status.stringValue = name
  let chat = try #require(workspace.focused)
  let start = Date.now.addingTimeInterval(-30)
  let rows: [ChatMessage] = [
    .init(id: "first-user", role: .user, text: name, createdAt: start, runID: "first-run"),
    .init(id: "second-user", role: .user, text: name, createdAt: start, runID: "run"),
    .init(id: "command", role: .tool, text: "sleep 45", createdAt: start, isCommand: true,
      runID: "run", state: .interrupted, runState: "interrupted", runStartedAt: start,
      runCompletedAt: start.addingTimeInterval(24)),
  ]
  chat.transcript.accept(.snapshot(rows))
  for width: CGFloat in [500, 640, 778, 1000, 1230, 1800] {
    app.main.setContentSize(NSSize(width: width, height: 760))
    workspace.overlay = workspace.compact
    workspace.needsLayout = true
    workspace.layoutSubtreeIfNeeded()
    let footer = try #require(workspace.footerButtons.last)
    #expect(workspace.status.frame.minX >= footer.frame.maxX + 6, "Footer at \(width)")
    #expect(footer.frame.width == 28, "Footer cell at \(width)")
    if visible(workspace.projectMenu), visible(workspace.newTab) {
      #expect(workspace.projectMenu.frame.minX - workspace.newTab.frame.maxX >= 8, "Title bar at \(width)")
    }
    if Measures.chatInset(for: chat.bounds.width) < Measures.mediumChatGutter && chat.bounds.width < chat.s.column {
      #expect(!descendants(chat.transcript).contains { $0 is TranscriptNavigation && visible($0) }, "Navigation gutter at \(width)")
    }
  }
  #expect(descendants(chat.transcript).contains { $0.accessibilityLabel()?.hasPrefix("You stopped after 24s") == true })
  #expect(!chat.editor.isAutomaticDashSubstitutionEnabled)
  #expect(!chat.editor.isAutomaticQuoteSubstitutionEnabled)
  #expect(!chat.editor.isAutomaticTextReplacementEnabled)
  chat.showFind()
  #expect(chat.findBar.field.currentEditor() != nil)
}

@Test @MainActor func guiRoundApprovalRegression() throws {
  _ = NSApplication.shared
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  workspace.frame.size = NSSize(width: 640, height: 620)
  let project = Project(id: "project", name: "Project", path: "/project")
  let info = Chat(id: "chat", projectID: project.id, title: "Chat", status: .needsYou, updatedAt: .now)
  workspace.update(.init(projects: [project], chats: [info]))
  workspace.open(info.id)
  let chat = try #require(workspace.focused)
  let request = ChatMessage(id: "approval", role: .question, text: "Approve command?", createdAt: .now,
    options: ["Decline"], requestID: "request", state: .waiting,
    detail: .approval(prompt: "Approve command?", command: "sleep 45",
      choices: [.init(decision: .decline, label: "Decline", warning: nil, scope: nil)], decision: nil))
  chat.acceptChatUpdate(.snapshot([request]))
  chat.draft.text = "Please use the short check."
  chat.refresh()
  workspace.layoutSubtreeIfNeeded()
  #expect(chat.send.isEnabled)
  #expect(chat.composerRequest.frame.width == chat.composer.frame.width)
  let decline = try #require(descendants(chat.composerRequest).compactMap { $0 as? ActionButton }
    .first { $0.title == "Decline" })
  #expect(decline.acceptsFirstMouse(for: nil))
  chat.submit()
  #expect(chat.draft.answers[request.id] == "Decline")
}

@Test @MainActor func guiRoundTerminalRefresh() throws {
  _ = NSApplication.shared
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  let project = Project(id: "project", name: "Project", path: "/project")
  let chat = Chat(id: "chat", projectID: project.id, title: "Chat", status: .idle, updatedAt: .now)
  let shell = ShellState(projects: [project], chats: [chat])
  workspace.update(shell)
  workspace.open(chat.id)
  let addTerminal = try #require(workspace.tabLaunchMenu().item(withTitle: "Terminal") as? ChatMenuItem)
  addTerminal.run?()
  let terminal = try #require(workspace.selected)
  workspace.open(chat.id)
  workspace.update(shell)
  #expect(workspace.tabs.containing(terminal) != nil)
}

@Test @MainActor func guiRoundFindTyping() throws {
  _ = NSApplication.shared
  let app = Application(server: FixtureServer(), live: false)
  defer { app.main.close() }
  let workspace = app.workspace
  let project = Project(id: "project", name: "Project", path: "/project")
  let info = Chat(id: "chat", projectID: project.id, title: "Chat", status: .idle, updatedAt: .now)
  workspace.update(.init(projects: [project], chats: [info]))
  workspace.open(info.id)
  let chat = try #require(workspace.focused)
  chat.acceptChatUpdate(.snapshot([.init(id: "prompt", role: .user, text: "alpha--beta",
    createdAt: .now)]))
  workspace.layoutSubtreeIfNeeded()
  workspace.showCommandPalette()
  let palette = try #require(workspace.palette)
  palette.field.stringValue = "Find in current chat"
  palette.search?(palette.field.stringValue)
  let find = try #require(palette.choices.firstIndex { $0.title == "Find in current chat" })
  #expect(!chat.finding)
  palette.select(find)
  palette.performSelection()
  #expect(chat.finding)
  workspace.focus(workspace.selected)
  let editor = try #require(chat.findBar.field.currentEditor() as? NSTextView)
  #expect(!editor.isAutomaticTextReplacementEnabled)
  #expect(!editor.isAutomaticDashSubstitutionEnabled)
  editor.insertText("alpha--beta", replacementRange: NSRange(location: NSNotFound, length: 0))
  #expect(editor.string == "alpha--beta")
  #expect(chat.findBar.count.stringValue == "1 of 1")
}

@Test @MainActor func guiRoundTranscriptPresentation() throws {
  _ = NSApplication.shared
  let start = Date.now
  let wrapped = "/bin/zsh -lc 'swift test'"
  let waiting = ChatMessage(id: "command", role: .tool, text: wrapped, createdAt: start,
    isCommand: true, state: .waiting, detail: .tool(input: wrapped, output: nil, exitCode: nil))
  #expect(waiting.activityTitle.subject == "swift test")
  #expect(ChatMessage.workSummary([waiting][...]) == "1 step · Waiting on 1 command")
  let approved = ChatMessage(id: "approval", role: .question, text: "Allow this?", createdAt: start,
    detail: .approval(prompt: "Allow this?", command: wrapped,
      choices: [.init(decision: .accept, label: "Allow once", warning: nil, scope: nil)], decision: .accept))
  #expect(approved.displayText == "swift test · Allow once")
  let row = MessageRow()
  let style = Style(Preferences())
  let height = row.bind(approved, width: 480, style: style, open: false, answer: nil, agent: "Agent",
    root: nil, proposal: nil, groupCount: nil, showGroup: false, toggleGroup: {}, failure: nil,
    toggle: {}, respond: { _ in })
  #expect(height <= 32)
  row.extraActions = [
    ("Reply", "arrowshape.turn.up.left", {}), ("Branch", "arrow.triangle.branch", {}),
    ("Speak", "speaker.wave.2", {}),
  ]
  let answer = ChatMessage(id: "answer", role: .assistant, text: "Before `--dry-run` after.",
    createdAt: start, contextTokens: 120)
  _ = row.bind(answer, width: 480, style: style, open: false, answer: nil, agent: "Agent",
    root: nil, proposal: nil, groupCount: nil, showGroup: false, toggleGroup: {}, failure: nil,
    toggle: {}, respond: { _ in })
  let actions = row.subviews.compactMap { $0 as? ActionButton }
  let edge = 480 - Measures.chatInset(for: 480)
  #expect(actions.count == 4)
  #expect(actions.allSatisfy { $0.frame.maxX <= edge })
  #expect(style.rich(answer).string.contains("\u{202F}--dry-run\u{202F}"))
  let patch = """
    diff --git a/sample.txt b/sample.txt
    index 1234567..abcdef0 100644
    --- a/sample.txt
    +++ b/sample.txt
    @@ -6,1 +7,1 @@
    -before
    +after
    """
  let file = InspectorDiffFile(path: "sample.txt", sourcePatch: patch)
  file.expanded = true
  file.show(patch, sideBySide: false, style: style)
  _ = file.layoutPatch(width: 380)
  let diff = try #require(descendants(file).compactMap { $0 as? NSTextField }.first { visible($0) })
  #expect(diff.stringValue.trimmingCharacters(in: .whitespacesAndNewlines) == "6  before\n   7  after")
  #expect(diff.attributedStringValue.attribute(.backgroundColor, at: 0, effectiveRange: nil) != nil)
  let commentPatch = "@@ -6,2 +7,2 @@\n--- before\n+++ after\n context"
  let numbered = style.transcriptPatch(commentPatch).string
  #expect(numbered.contains("6  -- before"))
  #expect(numbered.contains("7  ++ after"))
  #expect(numbered.contains("7  context"))
  var proof = TranscriptProof()
  proof.record(.init(id: "check", role: .tool, text: wrapped, createdAt: start,
    isCommand: true, state: .completed, detail: .tool(input: wrapped, output: "Passed", exitCode: 0)))
  proof.record(.init(id: "file", role: .diff, text: "sample.txt", createdAt: start,
    state: .completed, detail: .diff(path: "sample.txt", patch: patch)))
  #expect(proof.checks == ["swift test": 0])
}

@MainActor
private func chromeIssues(_ views: [NSView], in root: NSView, gap: CGFloat = 6) -> [String] {
  let frames = views.filter(visible).map { view in
    (view, view.convert(view.bounds, to: root), view.accessibilityLabel() ?? String(describing: type(of: view)))
  }
  var issues = [String]()
  for (index, entry) in frames.enumerated() {
    let (view, rect, name) = entry
    if !root.bounds.insetBy(dx: -0.5, dy: -0.5).contains(rect) { issues.append("Outside window: " + name) }
    if let label = view as? NSTextField, label.maximumNumberOfLines == 1,
      label.intrinsicContentSize.width > rect.width + 2 && label.lineBreakMode == .byClipping {
      issues.append("Clipped text: " + label.stringValue)
    }
    for (_, peer, peerName) in frames.dropFirst(index + 1) {
      let horizontal = min(rect.maxX, peer.maxX) - max(rect.minX, peer.minX)
      let vertical = min(rect.maxY, peer.maxY) - max(rect.minY, peer.minY)
      if horizontal > 0.5 && vertical > 0.5 {
        issues.append("Overlap: " + name + " / " + peerName)
      } else if horizontal > 4 && vertical > -gap + 0.5 || vertical > 4 && horizontal > -gap + 0.5 {
        issues.append("Gap below \(gap): " + name + " / " + peerName)
      }
    }
  }
  return issues
}

@MainActor
private func saveWindow(_ window: NSWindow, named name: String, to directory: URL,
  terminal: TerminalView? = nil
) throws {
  let view = try #require(window.contentView?.superview ?? window.contentView)
  view.layoutSubtreeIfNeeded()
  let rep = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
  view.cacheDisplay(in: view.bounds, to: rep)
  if let terminal, let bitmap = terminal.offscreenBitmap() {
    var rect = terminal.convert(terminal.bounds, to: view)
    if view.isFlipped { rect.origin.y = view.bounds.height - rect.maxY }
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    NSImage(cgImage: bitmap, size: rect.size).draw(in: rect)
    NSGraphicsContext.restoreGraphicsState()
  }
  let png = try #require(rep.representation(using: .png, properties: [:]))
  try png.write(to: directory.appending(path: name + ".png"))
}

@Test @MainActor func guiRoundLayoutMatrix() async throws {
  _ = NSApplication.shared
  let app = Application(server: FixtureServer(), live: false)
  let workspace = app.workspace
  let settings = SettingsWindow(workspace)
  defer { settings.close(); app.main.close() }
  let directory = ProcessInfo.processInfo.environment["FOX_GUI_LAYOUT_PICTURES"].map { URL(filePath: $0) }
  if let directory { try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true) }
  let close = "A very long title for checking widths and text"
  let project = Project(id: "project", name: "Project with a long name for width testing", path: "/project")
  let start = Date.now.addingTimeInterval(-30)
  let model = FoxModel(instanceId: "agent", model: "model")
  let first = Chat(id: "first", projectID: project.id, title: close, status: .idle, updatedAt: start, model: model)
  let second = Chat(id: "second", projectID: project.id, title: close + " again", status: .idle, updatedAt: start, model: model)
  let request = ChatMessage(id: "approval", role: .question, text: "Allow this command?", createdAt: start,
    options: ["Allow once", "Decline"], requestID: "request", state: .waiting,
    detail: .approval(prompt: "Allow this command?", command: "sleep 45",
      choices: [
        .init(decision: .accept, label: "Allow once", warning: nil, scope: nil),
        .init(decision: .decline, label: "Decline", warning: nil, scope: nil),
      ], decision: nil))
  let rows: [ChatMessage] = [
    .init(id: "first-message", role: .user, text: "Check the release notes and verify the updated sample.", createdAt: start),
    .init(id: "answer", role: .assistant, text: "The results are ready. The sample includes `--dry-run` and a short checklist.", createdAt: start),
    .init(id: "second-message", role: .user, text: "Run the last check.", createdAt: start, runID: "run"),
  ]
  let stopped = ChatMessage(id: "stopped", role: .tool, text: "sleep 45", createdAt: start,
    isCommand: true, runID: "run", state: .interrupted, runState: "interrupted", runStartedAt: start,
    runCompletedAt: start.addingTimeInterval(24))
  workspace.providers = try JSONDecoder().decode([Provider].self, from: Data("""
    [{"status":"ready","instanceId":"agent","driver":"test","displayName":"Agent",
      "models":[{"slug":"model","name":"Model with a long name for width testing"}]}]
    """.utf8))
  workspace.update(.init(projects: [project], chats: [first, second]))
  workspace.open(first.id)
  workspace.open(second.id)
  let firstTab = try #require(workspace.tabs.containing(.chat(first.id)))
  let secondTab = try #require(workspace.tabs.containing(.chat(second.id)))
  workspace.newChat(project.id)
  let draftTab = try #require(workspace.tabs.active)
  let terminal = Pane.terminal("terminal", "term-1")
  workspace.tabs.insert(.pane(terminal))
  let terminalTab = try #require(workspace.tabs.active)
  workspace.displayTab()
  let terminalView = try #require(workspace.panes[terminal]?.content as? TerminalView)
  await withCheckedContinuation { (ready: CheckedContinuation<Void, Never>) in
    terminalView.onTitle = { _ in
      terminalView.onTitle = nil
      ready.resume()
    }
    terminalView.connect(LayoutTerminal())
  }
  defer { terminalView.disconnect() }
  workspace.status.stringValue = "Computer with a long name for width testing"
  var settingsIssues = [String]()
  var issues = [String]()
  for mode in [Mode.light, .dark] {
    for size: CGFloat in [15, 19] {
      var preferences = Preferences()
      preferences.mode = mode
      preferences.size = Int(size)
      workspace.apply(preferences)
      app.applyChromeAppearance(refreshSettings: false)
      settings.appearance = workspace.appearance
      settings.settings.render()
      for width: CGFloat in [500, 640, 778, 1000, 1230, 1800] {
        let height: CGFloat = width == 500 ? 530 : 760
        app.main.setContentSize(NSSize(width: width, height: height))
        settings.setContentSize(NSSize(width: width, height: height))
        for sidebar in [false, true] {
          workspace.tabs.sidebar = sidebar
          workspace.overlay = workspace.compact && sidebar
          for scene in ["main", "new", "approval", "stopped", "split", "terminal", "settings"] {
            workspace.tabs.replace(firstTab, with: scene == "split"
              ? Layout.pane(.chat(first.id)).adding(.chat(second.id), beside: .chat(first.id), down: false)
              : .pane(.chat(first.id)))
            workspace.selectTab(scene == "new" ? draftTab : scene == "terminal" ? terminalTab
              : scene == "approval" ? secondTab : firstTab)
            workspace.displayTab()
            workspace.overlay = workspace.compact && sidebar
            for host in workspace.panes.values {
              guard let chat = host.content as? Conversation else { continue }
              chat.draftBranchName = "branch-with-a-long-name-for-width-testing"
              chat.resumableRun = scene == "stopped" ? "run" : nil
              if scene != "new" {
                let messages = scene == "main" || scene == "split" ? Array(rows.prefix(2)) : rows
                chat.acceptChatUpdate(.snapshot(messages + (scene == "approval" ? [request] : scene == "stopped" ? [stopped] : [])))
              }
              chat.refresh()
            }
            workspace.needsLayout = true
            workspace.layoutSubtreeIfNeeded()
            let context = "\(scene) \(Int(width)) \(Int(size)) sidebar \(sidebar)"
            if scene == "settings" {
              settings.settings.needsLayout = true
              settings.settings.layoutSubtreeIfNeeded()
              let root = settings.settings
              settingsIssues += chromeIssues([root.search, root.searchHint, root.clearSearch], in: root)
                .map { context + " " + $0 }
              settingsIssues += chromeIssues(root.header.subviews.filter { $0 is NSControl }, in: root)
                .map { context + " " + $0 }
            } else {
              let titleControls = workspace.subviews.filter {
                ($0 is ActionButton || $0 === workspace.bar)
                  && $0.frame.minY < 40 && $0 !== workspace.shade
              }
              issues += chromeIssues(titleControls, in: workspace, gap: Measures.toolbarGap).map { context + " " + $0 }
              if visible(workspace.rail) {
                let footer = workspace.rail.subviews.filter { $0.frame.minY >= workspace.rail.bounds.height - 34 }
                issues += chromeIssues(footer, in: workspace).map { context + " " + $0 }
              }
              let panes = workspace.panes.values.filter(visible)
              if scene == "split", panes.count != (workspace.canvas.bounds.width < Measures.splitContentMinimum ? 1 : 2) {
                issues.append(context + " split shows \(panes.count) panes")
              }
              for field in descendants(workspace.bar).compactMap({ $0 as? NSTextField })
              where visible(field) && field.intrinsicContentSize.width > field.frame.width + 2
                && field.lineBreakMode == .byClipping {
                issues.append(context + " clipped tab: " + field.stringValue)
              }
              issues += chromeIssues(Array(panes), in: workspace, gap: 0).map { context + " " + $0 }
              for host in panes {
                guard let chat = host.content as? Conversation else { continue }
                let actions = chat.composer.subviews.filter { $0 is ActionButton && visible($0) }
                issues += chromeIssues(actions, in: workspace).map { context + " " + $0 }
                for field in descendants(chat).compactMap({ $0 as? NSTextField })
                where visible(field) && field.lineBreakMode == .byClipping && field.maximumNumberOfLines == 1
                  && field.intrinsicContentSize.width > field.frame.width + 2 {
                  issues.append(context + " clipped label: " + field.stringValue)
                }
              }
            }
            if let directory, size == 15, sidebar == (width >= 1000),
              scene == "approval" || width == 778 {
              try saveWindow(scene == "settings" ? settings : app.main,
                named: "\(mode.rawValue.lowercased())-\(Int(width))-\(scene)", to: directory,
                terminal: scene == "terminal" ? terminalView : nil)
            } else if let directory, size == 15, width == 500, sidebar, scene == "approval" {
              try saveWindow(app.main, named: "\(mode.rawValue.lowercased())-500-sidebar", to: directory)
            }
          }
        }
      }
    }
  }
  let unique = Set(issues + settingsIssues).sorted()
  if !unique.isEmpty {
    Issue.record(Comment(rawValue: "\(unique.count) layout faults:\n" + unique.prefix(100).joined(separator: "\n")))
  }
}

@Test @MainActor func aFullDayOfWorkFitsTheSmallestWindow() async throws {
  _ = NSApplication.shared
  let app = Application(server: FixtureServer(), live: false)
  defer { app.main.close() }
  let w = app.workspace, now = Date.now
  let projects = (0..<8).map { Project(id: "project-\($0)", name: "Project \($0) with a long name", path: "/project-\($0)") }
  w.update(.init(projects: projects, chats: (0..<80).map {
    Chat(id: "chat-\($0)", projectID: "project-\($0 % 8)", title: "Chat \($0) about a long piece of work that needs a long title",
      status: $0 % 9 == 0 ? .working : .idle, updatedAt: now.addingTimeInterval(Double(-$0 * 60)))
  }))
  w.open("chat-0")
  let chat = try #require(w.focused)
  let build = (1...4000).map { "[\($0)/4000] Compiling Module\($0).swift with a path that is far wider than the window" }.joined(separator: "\n")
  let patch = "@@ -1 +1 @@\n-old\n+" + String(repeating: "new ", count: 90) + "\n"
  chat.acceptChatUpdate(.snapshot([
    .init(id: "ask", role: .user, text: "Build it and fix what fails.", createdAt: now),
    .init(id: "build", role: .tool, text: "swift build", createdAt: now, isCommand: true, state: .completed,
      detail: .tool(input: "swift build", output: build, exitCode: 0)),
  ] + (0..<30).map {
    .init(id: "file-\($0)", role: .diff, text: "Sources/Deep/Folder/With/A/Long/Path/File\($0).swift", createdAt: now, state: .completed,
      detail: .diff(path: "Sources/Deep/Folder/With/A/Long/Path/File\($0).swift", patch: patch))
  } + [.init(id: "answer", role: .assistant, text: String(repeating: "All thirty files are changed and the build passes. ", count: 120), createdAt: now)]))
  var issues = [String]()
  for size in [NSSize(width: 500, height: 530), NSSize(width: 700, height: 480)] {
    app.main.setContentSize(size)
    for sidebar in [false, true] {
      w.tabs.sidebar = sidebar
      w.overlay = w.compact && sidebar
      w.displayTab()
      w.layoutSubtreeIfNeeded()
      let context = "\(Int(size.width)) sidebar \(sidebar) "
      issues += chromeIssues(chat.composer.subviews.filter { $0 is ActionButton && visible($0) }, in: w).map { context + $0 }
      #expect(chat.composer.frame.maxY <= chat.bounds.height + 0.5 && chat.composer.frame.height < chat.bounds.height / 2, "\(context)composer")
      #expect(chat.transcript.frame.width <= chat.bounds.width && chat.transcript.contentView.documentRect.width <= chat.transcript.frame.width + 1, "\(context)transcript")
      if sidebar {
        #expect(w.sidebar.entries.count { $0.chat?.status == .working } == 6, "\(context)working chats")
        #expect(w.sidebar.entries.contains { $0.fold != nil && $0.name.contains("3") }, "\(context)the other three are named")
        #expect(w.sidebar.frame.width <= w.rail.bounds.width + 0.5, "\(context)list")
      }
    }
  }
  #expect(issues.isEmpty, Comment(rawValue: issues.joined(separator: "\n")))
}

private struct LayoutTerminal: TerminalSession {
  func events() -> AsyncThrowingStream<TerminalEvent, Error> {
    AsyncThrowingStream { events in
      events.yield(.snapshot(Data("project % ls\r\nREADME.md  Sources  Tests\r\nproject % ".utf8)))
      events.yield(.title("Terminal"))
      events.finish()
    }
  }

  func write(_ bytes: Data) async throws {}
  func resize(_ size: TerminalSize) async throws {}
}

@Test @MainActor func guiRoundWorkingAndStopNotice() async throws {
  _ = NSApplication.shared
  let app = Application(server: FixtureServer(), live: false)
  defer { app.main.close() }
  let workspace = app.workspace
  let project = Project(id: "project", name: "Project", path: "/project")
  let running = Chat(id: "chat", projectID: project.id, title: "Running", status: .working,
    updatedAt: .now, activeRunID: "run")
  workspace.update(.init(projects: [project], chats: [running]))
  let chat = try #require(workspace.focused)
  chat.acceptChatUpdate(.snapshot([.init(id: "prompt", role: .user, text: "Run a check.",
    createdAt: .now, runID: "run")]))
  workspace.layoutSubtreeIfNeeded()
  #expect(visible(chat.runStatus))
  #expect(chat.runStatus.stringValue.hasPrefix("Working for "))
  let stop: Any = chat.stopRun() as Any
  if let task = stop as? Task<Void, Never> { await task.value }
  workspace.layoutSubtreeIfNeeded()
  #expect(visible(chat.runStatus))
  #expect(chat.runStatus.stringValue.contains("Shell commands may still be running"))
}

@Test @MainActor func guiRoundEmptyProjectAndFolderRows() throws {
  _ = NSApplication.shared
  let app = Application(server: FixtureServer(), live: false)
  defer { app.main.close() }
  let workspace = app.workspace
  app.main.setContentSize(NSSize(width: 500, height: 530))
  workspace.update(.init())
  workspace.overlay = true
  workspace.newChat()
  let chat = try #require(workspace.focused)
  workspace.overlay = true
  workspace.needsLayout = true
  workspace.layoutSubtreeIfNeeded()
  #expect(visible(workspace.add))
  #expect(visible(chat.draftStart.open) && !visible(chat.composer) && !visible(chat.permission))
  #expect(chat.draftStart.frame.minY >= 0 && chat.draftStart.frame.maxY <= chat.bounds.height)
  let palette = Palette(workspace.s, [
    Command("Folders", "Add existing folder", icon: "folder", subtitle: "Open a folder on this computer"),
  ], "Add Project")
  palette.frame.size = NSSize(width: 350, height: 180)
  palette.layoutSubtreeIfNeeded()
  let row = try #require(palette.tableView(palette.table, viewFor: palette.table.tableColumns.first, row: 0))
  row.frame.size = NSSize(width: 420, height: 54)
  row.layoutSubtreeIfNeeded()
  let labels = descendants(row).compactMap { $0 as? NSTextField }
  let title = try #require(labels.first(where: { $0.stringValue == "Add existing folder" }))
  let detail = try #require(labels.first(where: { $0.stringValue == "Open a folder on this computer" }))
  #expect(detail.frame.minX >= title.frame.maxX)
  #expect(detail.frame.minY >= title.frame.minY && detail.frame.maxY <= title.frame.maxY)
}

@Test @MainActor func guiRoundSetupButtonInsets() throws {
  _ = NSApplication.shared
  #if FOX_STORE
    let (step, name) = (FirstRunProgress.Step.look, "Continue")
  #else
    let (step, name) = (FirstRunProgress.Step.work, "Open")
  #endif
  let app = Application(server: FixtureServer(), live: false)
  defer { app.main.close() }
  let page = FirstRunPage(app, progress: FirstRunProgress(.standard), step: step, preview: true)
  app.main.contentView = page
  app.main.setContentSize(NSSize(width: 500, height: 530))
  page.layoutSubtreeIfNeeded()
  let button = try #require(descendants(page).compactMap { $0 as? ActionButton }.first { $0.title == name })
  let text = (button.title as NSString).size(withAttributes: [.font: try #require(button.font)])
  #expect(button.frame.width >= text.width + 24)
  let settings = Settings(app.workspace)
  settings.navigation.scrollerStyle = .legacy
  #expect(settings.navigation.scrollerStyle == .overlay)
  #if !FOX_STORE
    let agents = FirstRunPage(app, progress: FirstRunProgress(.standard), step: .agents, preview: true)
    agents.showAgentPreview([], more: true)
    app.main.contentView = agents
    agents.layoutSubtreeIfNeeded()
    let card = try #require(descendants(agents).compactMap { $0 as? SoftCard }.first)
    #expect(card.frame.width > 300 && card.layer?.borderWidth == 0)
  #endif
}

@Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_GUI_LAYOUT_PICTURES"] != nil))
@MainActor func guiRoundSupportingPictures() async throws {
  _ = NSApplication.shared
  let path = try #require(ProcessInfo.processInfo.environment["FOX_GUI_LAYOUT_PICTURES"])
  let directory = URL(filePath: path)
  try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
  let fixture = FixtureServer()
  let app = Application(server: fixture, live: false)
  defer { app.main.close() }
  let workspace = app.workspace
  let defaults = try #require(UserDefaults(suiteName: UUID().uuidString))
  let progress = FirstRunProgress(defaults)
  let project = Project(id: "project", name: "Example project", path: "/project")
  let info = Chat(id: "chat", projectID: project.id, title: "Review file changes", status: .working,
    updatedAt: .now, activeRunID: "run")
  let needs = Chat(id: "needs", projectID: project.id, title: "Check the full release checklist",
    status: .needsYou, updatedAt: .now, pendingSummary: "swift test", pendingRequestKind: "command")
  let model = FoxModel(instanceId: "local", model: "model")
  let providers = try JSONDecoder().decode([Provider].self, from: Data("""
    [{"status":"ready","instanceId":"local","driver":"local","displayName":"Agent",
      "models":[{"slug":"model","name":"A model with a very long display name",
      "capabilities":{"optionDescriptors":[{"id":"access","label":"Cyber Access","type":"select",
        "options":[{"id":"ask","label":"Ask first"},{"id":"off","label":"Off"}]}]}}]}]
    """.utf8))
  workspace.providers = providers
  workspace.update(.init(projects: [project], chats: [info, needs]))
  workspace.open(info.id)
  workspace.status.stringValue = "Computer with a long display name"
  app.main.setContentSize(NSSize(width: 778, height: 700))
  for mode in [Mode.light, .dark] {
    var preferences = Preferences()
    preferences.mode = mode
    workspace.apply(preferences)
    app.applyChromeAppearance(refreshSettings: false)
    let prefix = mode.rawValue.lowercased() + "-778-"
    let chat = try #require(workspace.focused)
    chat.acceptChatUpdate(.snapshot([.init(id: "prompt", role: .user, text: "Review the release notes.",
      createdAt: .now, runID: "run")]))
    chat.showFind()
    if let field = chat.findBar.field.currentEditor() as? NSTextView {
      field.insertText("notes", replacementRange: NSRange(location: NSNotFound, length: 0))
    }
    try saveWindow(app.main, named: prefix + "find-and-working", to: directory)
    chat.hideFind()
    let panel = try #require(workspace.inspector("Changes"))
    panel.showingChanges = true
    panel.addReviewFiles(ChatReviewFile.read("""
      diff --git a/sample.txt b/sample.txt
      --- a/sample.txt
      +++ b/sample.txt
      @@ -6,1 +7,1 @@
      -Draft release notes
      +Release notes ready
      """), expanded: true)
    panel.status.stringValue = "main (1 changed file)"
    workspace.needsLayout = true
    workspace.layoutSubtreeIfNeeded()
    try saveWindow(app.main, named: prefix + "changes", to: directory)
    panel.dismiss()

    chat.configureModels(providers, model)
    chat.showModelMenu()
    workspace.layoutSubtreeIfNeeded()
    try saveWindow(app.main, named: prefix + "model-permissions", to: directory)
    chat.modelPopover?.close()

    let folder = Palette(workspace.s, [
      Command("Folders", "Add an existing folder", icon: "folder",
        subtitle: "Choose a folder on this computer"),
      Command("Folders", "Create a project", icon: "folder.badge.plus",
        subtitle: "Start in a new folder"),
    ], "Add Project")
    folder.place(in: workspace, width: 500, leading: 139)
    try saveWindow(app.main, named: prefix + "project-folder-rows", to: directory)
    folder.removeFromSuperview()

    let work = FirstRunPage(app, progress: progress, step: .work, preview: true)
    app.main.contentView = work
    try saveWindow(app.main, named: prefix + "setup-work", to: directory)
    #if !FOX_STORE
      let agents = FirstRunPage(app, progress: progress, step: .agents, preview: true)
      let entries = try JSONDecoder().decode([SetupAgent].self, from: Data("""
        [{"instanceId":"local","driver":"local","displayName":"Agent","enabled":true,"installed":true,
          "auth":{"status":"authenticated"}},
         {"instanceId":"remote","driver":"remote","displayName":"Second agent","enabled":false,"installed":false,
          "auth":{"status":"unauthenticated"}}]
        """.utf8))
      agents.showAgentPreview(entries, more: true)
      app.main.contentView = agents
      try saveWindow(app.main, named: prefix + "setup-agents", to: directory)
    #endif
    app.main.contentView = workspace
  }
}

@Test @MainActor func guiRoundNeedsYouReasonUsesOneLine() throws {
  _ = NSApplication.shared
  var preferences = Preferences()
  preferences.sidebarAgentsByState = true
  let sidebar = SourceList(Style(preferences))
  sidebar.dockShelves = true
  sidebar.frame.size = NSSize(width: 200, height: 500)
  let project = Project(id: "project", name: "Project", path: "/project")
  let title = "Check the full release checklist"
  let chat = Chat(id: "chat", projectID: project.id, title: title, status: .needsYou, updatedAt: .now,
    pendingSummary: "swift test", pendingRequestKind: "command")
  sidebar.update(.init(projects: [project], chats: [chat]), chat.id)
  sidebar.layoutSubtreeIfNeeded()
  let index = try #require(sidebar.entries.firstIndex { $0.chat?.id == chat.id })
  let row = try #require(sidebar.tableView(sidebar.table, viewFor: sidebar.table.tableColumns.first, row: index))
  let labels = descendants(row).compactMap { ($0 as? NSTextField)?.stringValue }.filter { !$0.isEmpty }
  #expect(labels == [title, "now", "Wants to run swift test"])
}
