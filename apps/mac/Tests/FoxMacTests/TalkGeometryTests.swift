import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor
func talkViews(_ view: NSView) -> [NSView] {
  view.subviews + view.subviews.flatMap(talkViews)
}

func talkFixture(_ chat: Int) -> [ChatMessage] {
  let start = Date(timeIntervalSince1970: 10_000)
  let run = "fixture-\(chat)"
  func row(_ id: String, _ role: ChatMessage.Role, _ text: String, _ time: Double) -> ChatMessage {
    ChatMessage(id: id, role: role, text: text, createdAt: start.addingTimeInterval(time), runID: run)
  }
  let prompt = row("prompt", .user, [
    "Read totals.js, then add a small test file for sum() and run it. Finish with a short table of the cases.",
    "ls -la && git log --oneline && node --test",
    "Run sleep 45 in the shell, then say done.",
  ][chat], 0)
  var first = row("first", .assistant, [
    "I’ll use `node:test` to add a small suite for `sum()` and run it.",
    "I’ll run the commands in order, using `--oneline` for the Git flag.",
    "I’ll run `sleep 45` in the shell and wait for it to finish.",
  ][chat], 1)
  if chat != 2 { first.assistantPhase = "commentary" }
  var command = row("command", .tool, "Command", chat == 0 ? 12 : 2)
  command.isCommand = true
  command.state = chat == 2 ? .cancelled : .completed
  command.duration = chat == 2 ? 17 : 0
  let input = ["node --test totals.test.js", "ls -la", "sleep 45"][chat]
  command.detail = .tool(input: "/bin/zsh -lc '\(input)'",
    output: chat == 0 ? "ℹ tests 3\nℹ pass 3\nℹ fail 0" : nil, exitCode: chat == 2 ? nil : 0)
  var finish = row("answer", .assistant, [
    """
    Added [totals.test.js](./totals.test.js). All three cases passed with `node --test totals.test.js`.

    | Case | Expected total |
    | --- | ---: |
    | Empty input | 0 |
    | One line with three units | 21 |
    | Multiple lines including one with zero units | 17 |
    """,
    """
    All commands exited successfully after correcting `--oneline`.

    - `ls -la` showed `.git`, `README.md`, `totals.js` and `totals.test.js`.
    - `git log --oneline` showed one commit.
    - `node --test` passed all three tests.
    """,
    "ready",
  ][chat], [19, 9, 22][chat])
  finish.contextTokens = 2100
  if chat == 2 {
    var approval = row("approval", .question, "Command approval", 2)
    approval.detail = .approval(prompt: "Command approval", command: input, choices: [], decision: .accept)
    var interrupt = row("interrupt", .tool, "Run interrupted", 20)
    interrupt.activitySubject = "Stopped by user"
    var next = row("next", .user, "Do not run it again. Say only the word ready.", 21)
    next.runID = "follow-up"
    finish.runID = next.runID
    return [prompt, first, command, approval, interrupt, next, finish]
  }
  var edit = row("edit", .diff, "totals.test.js", 5)
  edit.state = .completed
  edit.createdFile = true
  edit.detail = .diff(path: "totals.test.js", patch: "+test")
  if chat == 0 {
    var commands = (0..<4).map { index in
      var preceding = row("command-\(index)", .tool, "Command", Double(index + 2))
      preceding.isCommand = true
      preceding.state = .completed
      preceding.detail = .tool(input: "cat fixture-\(index).txt", output: nil, exitCode: 0)
      return preceding
    }
    commands += [edit, command]
    return [prompt, first] + commands + [finish]
  }
  return [prompt, first, command, finish]
}

@Suite(.serialized)
@MainActor
struct TalkGeometryTests {
  @Test(arguments: [500, 778, 1203, 1800])
  func conversationGeometry(_ width: Int) throws {
    let expected: [Int: (rail: CGFloat, x: CGFloat, width: CGFloat)] = [
      500: (0, 12, 476), 778: (256, 268, 498), 1203: (256, 280, 899), 1800: (256, 328, 1400),
    ]
    let shipped = try #require(expected[width])
    for look in Look.allCases {
      for mode in [Mode.light, .dark] {
        var preferences = Preferences()
        preferences.look = look
        preferences.mode = mode
        preferences.chatWidth = .wide
        for chat in 0..<3 {
          let view = Conversation("fixture", Draft(preferences), preferences, FixtureServer(), live: false)
          view.frame = NSRect(x: 0, y: 0, width: CGFloat(width) - shipped.rail, height: 763)
          view.layout()
          view.transcript.accept(.snapshot(talkFixture(chat)))
          for run in Set(view.transcript.items.compactMap(\.runID)) { view.transcript.toggleRun(run) }
          let context = "\(look.label) \(mode) at \(width) pt, fixture \(chat)"
          #expect(abs(view.composer.frame.minX + shipped.rail - shipped.x) <= 1, "\(context)")
          #expect(abs(view.composer.frame.width - shipped.width) <= 1, "\(context)")
          #expect(abs(view.composer.frame.height - 112) <= 2, "\(context)")
          let composer = view.composer.frame
          #expect(abs(composer.maxY - 715) <= 2, "\(context)")
          #expect(abs(view.hint.frame.minX - 16) <= 1, "\(context)")
          #expect(view.send.frame.size == NSSize(width: 32, height: 32), "\(context)")
          let elements = talkViews(view.transcript).filter { !$0.isHiddenOrHasHiddenAncestor }
          let prompt = elements.compactMap { $0 as? NSTextField }.first { $0.accessibilityLabel() == "You" }
          if let prompt, prompt.attributedStringValue.length > 0 {
            let ink = try #require(prompt.attributedStringValue.attribute(.font, at: 0, effectiveRange: nil) as? NSFont)
            #expect(ink.pointSize == 14, "\(context)")
          }
          let header = elements.compactMap { $0 as? ActivityRow }.first {
            let text = $0.verb.stringValue
            return text.hasPrefix("Worked for") || text.hasPrefix("You stopped after")
          }
          let commentary = elements.compactMap { $0 as? TranscriptText }.first { $0.string.hasPrefix("I’ll") }
          let steps = elements.compactMap { $0 as? ActivityRow }.first { $0.verb.stringValue.contains(" step") }
          #expect(header != nil, "\(context)")
          #expect(commentary != nil, "\(context)")
          #expect(steps != nil, "\(context)")
          #expect(!elements.contains { ($0 as? NSTextField)?.stringValue == "Answer" }, "\(context)")
          let contextLabel = elements.compactMap { $0 as? NSTextField }.first { $0.stringValue.contains("tokens") }
          #expect(contextLabel == nil, "\(context)")
          if let header, let commentary, let steps {
            let sheet = view.transcript.sheet
            let headerFrame = header.convert(header.bounds, to: sheet)
            let proseFrame = commentary.convert(commentary.bounds, to: sheet)
            let stepsFrame = steps.convert(steps.bounds, to: sheet)
            let firstTextGap = 13.25
            #expect(abs(proseFrame.minY - headerFrame.maxY - firstTextGap) <= 2, "\(context)")
            #expect(abs(headerFrame.minX + shipped.rail - shipped.x) <= 1, "\(context)")
            #expect(abs(headerFrame.width - shipped.width) <= 1, "\(context)")
            #expect(abs(stepsFrame.minX - headerFrame.minX - 16) <= 1, "\(context)")
            #expect(abs(stepsFrame.width - headerFrame.width + 16) <= 1, "\(context)")
            #expect(abs(proseFrame.minX - headerFrame.minX) <= 1, "\(context)")
            for (field, size) in [(header.verb, 14.0), (steps.verb, 12.0)] {
              let font = try #require(field.font)
              #expect(Int((font.pointSize * 1000).rounded()) == Int(size * 1000), "\(context)")
              let traits = font.fontDescriptor.object(forKey: .traits) as? [NSFontDescriptor.TraitKey: CGFloat]
              #expect(abs(traits?[.weight] ?? 0) < 0.05, "\(context)")
            }
            if let storage = commentary.textStorage, storage.length > 0 {
              let body = try #require(storage.attribute(.font, at: 0, effectiveRange: nil) as? NSFont)
              #expect(body.pointSize == 15, "\(context)")
              let text = NSRange(location: 0, length: storage.length)
              storage.enumerateAttribute(.transcriptChip, in: text) { chip, range, _ in
                guard chip != nil, let font = storage.attribute(.font, at: range.location, effectiveRange: nil) as? NSFont
                else { return }
                #expect(abs(font.pointSize - 13.35) < 0.001, "\(context)")
              }
            }
            #expect(proseFrame.maxY < stepsFrame.minY, "\(context)")
            #expect(abs(headerFrame.height - 35.75) <= 2, "\(context)")
            #expect(abs(stepsFrame.height - 24) <= 2, "\(context)")
            let fields = elements.compactMap { $0 as? NSTextField }.map(\.stringValue)
            if chat == 0 { #expect(fields.contains("Tests passed"), "\(context)") }
            if chat == 2 {
              #expect(header.verb.stringValue == "You stopped after 20s", "\(context)")
              #expect(fields.contains("Approved") && fields.contains("17s"), "\(context)")
              #expect(fields.contains("You stopped it") && !fields.contains("Stopped by user"), "\(context)")
            }
          }
        }
      }
    }
  }
}

extension TalkGeometryTests {
  @Test(arguments: [Mode.light, .dark])
  func transcriptThemeContrast(_ mode: Mode) {
    for look in Look.allCases {
      var preferences = Preferences()
      preferences.look = look
      preferences.mode = mode
      let style = Style(preferences, offscreen: true)
      let name = "\(look.label), \(mode)"
      for (role, ink, background) in [
        ("steps text", style.stepText, style.stepSurface),
        ("steps metadata", style.stepMuted, style.stepSurface),
        ("steps errors", style.stepError, style.stepSurface),
        ("prompt", style.text, style.message),
        ("file link", style.fileInk, style.canvas),
        ("inline code", style.inlineCode, style.inlineCodeSurface),
        ("sidebar title", style.sidebarChatText, style.sidebar),
        ("active tab title", style.text, style.activeTab),
        ("selected sidebar title", style.sidebarText, style.sidebarSelected),
        ("added count", style.codeAdded, style.canvas),
        ("removed count", style.codeRemoved, style.canvas),
      ] {
        #expect(ink.contrast(with: background) >= 4.5, "\(name), \(role)")
      }
      for (role, ink, background) in [
        ("focus", style.accent, style.sidebarSelected),
        ("composer logo", style.logoInk, style.composerSurface),
        ("file badge", style.red.readable(on: [style.canvas.mixed(toward: style.red, amount: 0.18)]),
          style.canvas.mixed(toward: style.red, amount: 0.18)),
      ] {
        #expect(ink.contrast(with: background) >= 3, "\(name), \(role)")
      }
      guard let colors = style.dark ? look.dark : look.light else { continue }
      let shipped = NSColor(rgb: colors.active)
      if [style.canvas, style.sidebar, style.titlebarSurface].allSatisfy({ shipped.contrast(with: $0) >= 1.19 }) {
        #expect(style.activeTab == shipped && style.sidebarSelected == shipped, "\(name), own selection")
      }
      #expect(style.stepRule == style.line, "\(name), quiet rule")
      #expect(style.activeTab != style.titlebarSurface, "\(name), neighbouring tab")
      #expect(style.sidebarSelected != style.sidebar, "\(name), neighbouring row")
      #expect(!style.terminal && style.monospaced == (look.id == "fox-hacker"), "\(name), interface font")
      let fill = NSColor(rgb: colors.raised).mixed(toward: style.canvas, amount: style.dark ? 0.12 : 0.25)
      #expect(style.composerSurface.contrast(with: fill) < 1.001, "\(name), composer surface")
    }
  }

  @Test func finishedRunStartsWithTheAnswerAndOpens() throws {
    let view = Conversation("fold", Draft(Preferences()), Preferences(), FixtureServer(), live: false)
    view.frame = NSRect(x: 0, y: 0, width: 947, height: 763)
    view.layout()
    view.transcript.accept(.snapshot(talkFixture(0)))
    func texts() -> [String] {
      talkViews(view.transcript).filter { !$0.isHiddenOrHasHiddenAncestor }.compactMap {
        ($0 as? NSTextField)?.stringValue ?? ($0 as? NSTextView)?.string
      }
    }
    let commentary = "I’ll use"
    #expect(!texts().contains { $0.hasPrefix(commentary) })
    #expect(texts().contains { $0.hasPrefix("Worked for") })
    #expect(texts().contains { $0.hasPrefix("Added ") })
    view.transcript.toggleRun("fixture-0")
    #expect(texts().contains { $0.hasPrefix(commentary) })
  }

  @Test func proseSitsInTheMiddleOfItsLine() throws {
    let view = Conversation("line", Draft(Preferences()), Preferences(), FixtureServer(), live: false)
    view.frame = NSRect(x: 0, y: 0, width: 947, height: 763)
    view.layout()
    view.transcript.accept(.snapshot(talkFixture(0)))
    for run in Set(view.transcript.items.compactMap(\.runID)) { view.transcript.toggleRun(run) }
    let text = try #require(talkViews(view.transcript).compactMap { $0 as? TranscriptText }
      .first { $0.string.hasPrefix("I’ll") })
    let manager = try #require(text.layoutManager)
    let font = try #require(text.textStorage?.attribute(.font, at: 0, effectiveRange: nil) as? NSFont)
    let natural = manager.defaultLineHeight(for: font)
    let baseline = manager.location(forGlyphAt: 0).y
    #expect(abs(baseline - ((24.75 - natural) / 2 + font.ascender)) <= 1)
  }

  @Test func commandPresentationKeepsTextSymbolsAndCounts() throws {
    let style = Style(Preferences())
    let output = "ℹ️ tests 3\nℹ️ pass 3\nℹ️ fail 0"
    let styled = style.highlight(output, language: "text").string
    #expect(styled == "ℹ\u{FE0E} tests 3\nℹ\u{FE0E} pass 3\nℹ\u{FE0E} fail 0")
    let counts = try #require(TranscriptTestCounts.parse(command: "node --test totals.test.js", output: styled))
    #expect(counts.passed == 3 && counts.failed == 0)
  }
}

extension TalkGeometryTests {
  @Test func commandStepsShareTheBaselineOfTheirNeighbours() throws {
    let style = Style(Preferences())
    func baseline(command: Bool) -> CGFloat {
      let row = ActivityRow()
      _ = row.bind(width: 600, style: style, title: command ? "$" : "Created", value: "node totals.test.js",
        command: command, open: false, step: true, toggle: {})
      return row.subject.frame.minY + row.subject.firstBaselineOffsetFromTop
    }
    #expect(abs(baseline(command: true) - baseline(command: false)) <= 0.5)
  }

  @Test(arguments: [500, 778, 1203])
  func composerToolsKeepTheirDistance(_ width: Int) {
    let view = Conversation("fixture", Draft(Preferences()), Preferences(), FixtureServer(), live: false)
    view.frame = NSRect(x: 0, y: 0, width: width, height: 763)
    view.layout()
    let tools = view.composer.subviews.filter {
      !$0.isHidden && $0 is NSButton && $0.frame.minY >= view.attach.frame.minY - 3 && $0.frame.width > 0
    }.sorted { $0.frame.minX < $1.frame.minX }
    for (left, right) in zip(tools, tools.dropFirst()) {
      #expect(right.frame.minX - left.frame.maxX >= 4, "\(left) \(right)")
    }
  }

  @Test(arguments: [Look.fox.id, "fox-hacker", "fox-amber"])
  func splitLabelIsWhole(_ id: String) throws {
    _ = NSApplication.shared
    var preferences = Preferences()
    preferences.look = try #require(Look.allCases.first { $0.id == id })
    preferences.mode = .dark
    let project = Project(id: "sample", name: "Sample", path: "/sample")
    let workspace = Workspace(FixtureServer(), preferences, Tabs(), live: false)
    workspace.frame.size = NSSize(width: 1203, height: 807)
    workspace.update(.init(projects: [project],
      chats: [Chat(id: "chat", projectID: project.id, title: "Sample", status: .idle, updatedAt: .now)]))
    workspace.open("chat")
    workspace.layoutSubtreeIfNeeded()
    let label = workspace.split.label
    label.superview?.layoutSubtreeIfNeeded()
    #expect(!label.isHidden)
    #expect(label.cell?.expansionFrame(withFrame: label.bounds, in: label).isEmpty == true)
    #expect(label.font?.isFixedPitch == false)
    let chat = Conversation("fixture", Draft(preferences), preferences, FixtureServer(), live: false)
    #expect(chat.hint.font?.isFixedPitch == false)
    preferences.appLook = .monospace
    let chosen = Conversation("fixture", Draft(preferences), preferences, FixtureServer(), live: false)
    #expect(chosen.hint.font?.isFixedPitch == true)
  }

  @Test func aPersonWhoNeverChoseAWidthGetsTheWideOneUnlessTheWindowIsSmall() throws {
    _ = NSApplication.shared
    func workspace(_ change: (inout Preferences) -> Void = { _ in }) throws -> (Workspace, Conversation) {
      var preferences = Preferences()
      change(&preferences)
      let workspace = Workspace(FixtureServer(), preferences, Tabs(), live: false)
      workspace.update(.init(projects: [Project(id: "sample", name: "Sample", path: "/sample")],
        chats: [Chat(id: "chat", projectID: "sample", title: "Sample", status: .idle, updatedAt: .now)]))
      workspace.open("chat")
      let chat = try #require(workspace.focused)
      chat.acceptChatUpdate(.snapshot(talkFixture(1)))
      return (workspace, chat)
    }
    func column(_ made: (Workspace, Conversation), _ width: CGFloat) -> CGFloat {
      made.0.frame.size = NSSize(width: width, height: 807)
      made.0.layoutSubtreeIfNeeded()
      #expect(made.1.transcript.style.column == made.1.s.column)
      return made.1.composer.frame.width
    }
    let unchosen = try workspace()
    #expect(column(unchosen, 1800) == 1400)
    #expect(column(unchosen, 1280) == 736)
    #expect(column(unchosen, 1440) > 1000)
    #expect(column(try workspace { $0.chatWidth = .wide }, 1280) > 900)
    #expect(column(try workspace { $0.chatWidth = .comfortable }, 1800) == 736)
    #expect(column(try workspace { $0.wide = false }, 1800) == 736)
  }

  @Test(arguments: [500, 778, 1203, 1800])
  func workspaceColumnAndTabs(_ width: Int) throws {
    _ = NSApplication.shared
    let project = Project(id: "sample", name: "Sample", path: "/sample")
    let chats = (0..<3).map {
      Chat(id: "chat-\($0)", projectID: project.id, title: "Sample conversation \($0)",
        status: .idle, updatedAt: .now)
    }
    var preferences = Preferences()
    preferences.chatWidth = .wide
    let workspace = Workspace(FixtureServer(), preferences, Tabs(), live: false)
    workspace.frame.size = NSSize(width: width, height: 807)
    workspace.update(.init(projects: [project], chats: chats))
    for chat in chats { workspace.open(chat.id) }
    let conversation = try #require(workspace.focused)
    conversation.acceptChatUpdate(.snapshot(talkFixture(1)))
    workspace.layoutSubtreeIfNeeded()
    let title = try #require(workspace.header.layer?.backgroundColor.flatMap(NSColor.init(cgColor:)))
    #expect(title == workspace.s.titlebarSurface)
    #expect(workspace.strip.layer?.backgroundColor?.alpha == 0)
    #expect(workspace.rightPanel.imagePosition != .imageLeading)
    let composer = conversation.composer.convert(conversation.composer.bounds, to: workspace)
    let shipped: [Int: (CGFloat, CGFloat)] = [500: (12, 476), 778: (268, 498), 1203: (280, 899), 1800: (328, 1400)]
    let (x, measuredWidth) = try #require(shipped[width])
    #expect(abs(composer.minX - x) <= 1)
    #expect(abs(composer.width - measuredWidth) <= 1)
    if width == 500 {
      #expect(workspace.bar.isHidden && workspace.newTab.isHidden)
      #expect(workspace.compactTabs.title.hasSuffix("(3)"))
      #expect(workspace.projectMenu.isHidden || workspace.projectMenu.frame.minX >= workspace.compactTabs.frame.maxX)
      #expect(workspace.compactTabs.frame.maxY <= Measures.toolbarHeight)
      #expect(workspace.compactTabMenu().item(withTitle: "New tab")?.submenu != nil)
    } else {
      #expect(!workspace.bar.isHidden)
      let active = try #require(workspace.tabs.active.flatMap { workspace.tabCells[$0]?.frame })
      #expect(workspace.bar.contentView.bounds.contains(active))
      if width >= 1203 {
        for cell in workspace.tabCells.values {
          #expect(cell.layer?.borderWidth == 0)
          #expect(cell.title.frame.width >= cell.title.intrinsicContentSize.width)
        }
      }
    }
  }
}
