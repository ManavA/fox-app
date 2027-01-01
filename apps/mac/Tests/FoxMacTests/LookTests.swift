import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) @MainActor struct LookTests {
  private func make(_ width: CGFloat = 1280, _ height: CGFloat = 860, terminal: Bool = false, byProject: Bool = false)
    throws -> (window: NSWindow, workspace: Workspace, chat: Conversation) {
    var preferences = Preferences()
    preferences.boringSidebarEnabled = byProject
    preferences.mode = .dark
    if terminal { preferences.appLook = .terminal }
    let window = LookFixture.Window(contentRect: NSRect(x: 0, y: 0, width: width, height: height),
      styleMask: [.titled, .fullSizeContentView, .closable, .resizable], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let workspace = try LookFixture.workspace(window, preferences)
    window.setContentSize(NSSize(width: width, height: height))
    workspace.layoutSubtreeIfNeeded()
    return (window, workspace, try #require(workspace.focused))
  }

  private func load(_ chat: Conversation, _ rows: [ChatMessage], working: Bool = false) {
    chat.working = working
    chat.activeRunID = working ? rows.last?.runID : nil
    chat.acceptChatUpdate(.snapshot(rows))
    chat.refresh()
    chat.window?.contentView?.layoutSubtreeIfNeeded()
  }

  private func fields(_ view: NSView) -> [NSTextField] {
    lookViews(view).compactMap { $0 as? NSTextField }.filter { !$0.isHiddenOrHasHiddenAncestor }
  }

  private func words(_ view: NSView) -> [String] {
    fields(view).map(\.stringValue)
      + lookViews(view).compactMap { $0 as? NSButton }.filter { !$0.isHiddenOrHasHiddenAncestor }.map(\.title)
  }

  @Test func shellWrapperIsNeverShown() {
    #expect(ChatMessage.shellCommand(LookFixture.quoted) == #"printf '%s\n' trail ridge | sort && test ! -e notes.txt"#)
    #expect(ChatMessage.shellCommand("/bin/zsh -lc pwd") == "pwd")
    #expect(ChatMessage.shellCommand(#"/bin/bash -lc "git commit -m \"Add notes\"""#) == #"git commit -m "Add notes""#)
    #expect(ChatMessage.shellCommand("git status --short") == "git status --short")
  }

  @Test func waitingRunNamesThePersonAndShowsTheRequestOnce() throws {
    let (window, _, chat) = try make()
    defer { window.close() }
    load(chat, LookFixture.running(), working: true)
    let shown = words(chat)
    #expect(shown.contains("Waiting for you"))
    #expect(!shown.contains { $0.hasPrefix("Working for") || $0.contains("Approval requested") || $0.contains("/bin/zsh") })
    #expect(shown.filter { $0.contains("Trail notes") }.count == 1)
  }

  @Test func approvalShowsColouredCommandAboveTheQuietFolder() throws {
    let (window, _, chat) = try make()
    defer { window.close() }
    load(chat, LookFixture.running(), working: true)
    let card = chat.composerRequest
    let command = try #require(fields(card).first { $0.stringValue.hasPrefix("printf") })
    let folder = try #require(fields(card).first { $0.stringValue == "in trail-map" })
    let header = try #require(lookViews(card).first {
      ($0 as? NSTextField)?.stringValue.hasSuffix(" wants to run a command") == true
    })
    let top = command.convert(command.bounds, to: card)
    let below = folder.convert(folder.bounds, to: card)
    #expect(top.maxY <= below.minY)
    #expect(abs(top.minX - below.minX) <= 1)
    #expect(abs(header.convert(header.bounds, to: card).minX - top.minX) <= 1)
    var colours = Set<NSColor>()
    let text = command.attributedStringValue
    text.enumerateAttribute(.foregroundColor, in: NSRange(location: 0, length: text.length)) { value, _, _ in
      if let colour = value as? NSColor { colours.insert(colour) }
    }
    #expect(colours.count > 2)
  }

  @Test func longApprovalCommandStaysReadableInFull() throws {
    let (window, _, chat) = try make(900)
    defer { window.close() }
    let long = "printf '" + String(repeating: "trail ridge ", count: 160) + "'"
    load(chat, [LookFixture.approval("ask", long, at: 1, run: "run")], working: true)
    let command = try #require(fields(chat.composerRequest).first { $0.stringValue.hasPrefix("printf") })
    let needed = try #require(command.cell).cellSize(forBounds: NSRect(x: 0, y: 0, width: command.frame.width, height: 100_000))
    #expect(command.frame.height >= needed.height - 1)
    #expect(command.enclosingScrollView != nil)
  }

  @Test func declinedCommandsAreNotCountedAsRun() throws {
    let (window, _, chat) = try make()
    defer { window.close() }
    load(chat, LookFixture.short())
    chat.transcript.scrollToEnd()
    chat.transcript.scrollToMessage("e1")
    #expect(words(chat).contains { $0.contains("2 steps") && $0.contains("Ran 1 command and declined 1 command") })
  }

  @Test func onlyOpenStepsPutALineAboveTheAnswer() throws {
    let (window, _, chat) = try make(1280, 2400)
    defer { window.close() }
    func rules() -> Int {
      lookViews(chat.transcript).filter { !$0.isHiddenOrHasHiddenAncestor && $0.identifier?.rawValue == "answer-rule" }.count
    }
    for detail in ChatDetail.allCases {
      chat.transcript.setChatDetail(detail)
      load(chat, LookFixture.full())
      chat.transcript.scrollToMessage("c1")
      #expect(!words(chat).contains("Answer"), "\(detail)")
      #expect(rules() == (detail == .brief ? 0 : 1), "\(detail)")
    }
  }

  @Test func userMessagesHaveEqualSpaceAndStayWhole() throws {
    let (window, _, chat) = try make(1280, 2400)
    defer { window.close() }
    load(chat, LookFixture.short())
    let all = lookViews(chat.transcript).filter { !$0.isHiddenOrHasHiddenAncestor }
    func string(_ view: NSView) -> String {
      (view as? NSTextField)?.stringValue ?? (view as? NSTextView)?.string ?? ""
    }
    func field(_ start: String) throws -> NSView {
      try #require(all.first { string($0).hasPrefix(start) }, "\(start) in \(all.map(string).filter { !$0.isEmpty })")
    }
    func rect(_ view: NSView) -> NSRect { view.convert(view.bounds, to: chat) }
    let two = try field("Which unit")
    #expect(string(two).contains("Keep the answer short."))
    #expect(two.frame.height >= 40)
    #expect(words(chat).filter { $0 == "Show full message" }.count == 1)
    let bubble = rect(try #require(try field("Remove the old").superview))
    let above = bubble.minY - rect(try field("All 30")).maxY
    let firstBubble = rect(try #require(two.superview))
    let below = rect(try field("Kilometers")).minY - firstBubble.maxY
    #expect(abs(above - below) <= 4, "\(above) \(below)")
    #expect((20...32).contains(above) && (20...32).contains(below), "\(above) \(below)")
  }

  @Test func shellBlocksAndTablesInAnswers() throws {
    let (window, workspace, chat) = try make(1280, 2400)
    defer { window.close() }
    load(chat, LookFixture.full())
    let all = lookViews(chat.transcript)
    func text(_ view: NSView) -> NSAttributedString? {
      (view as? NSTextField)?.attributedStringValue ?? (view as? NSTextView)?.textStorage
    }
    let shell = try #require(all.compactMap(text).first { $0.string.hasPrefix("pwd") })
    let place = (shell.string as NSString).range(of: "ls").location
    let colour = shell.attribute(.foregroundColor, at: place, effectiveRange: nil) as? NSColor
    #expect(colour != nil && colour != workspace.s.text && colour != workspace.s.code["foreground"])
    let table = try #require(all.first { text($0)?.string.contains("distance(3, 8)") == true })
    #expect(table.frame.width < 260)
    #expect(table.frame.height < 130)
  }

  @Test func findStandsOverTheTextInOneGroup() throws {
    let (window, _, chat) = try make()
    defer { window.close() }
    load(chat, LookFixture.full())
    let before = chat.transcript.frame
    chat.showFind()
    chat.layoutSubtreeIfNeeded()
    #expect(chat.transcript.frame == before)
    #expect(chat.findBar.frame.width <= 360)
    #expect(chat.bounds.maxX - chat.findBar.frame.maxX <= 16)
    #expect(chat.findBar.frame.minY >= 8)
  }

  @Test func permissionsNameEveryModeAndFollowTheKeyboard() throws {
    let (window, _, chat) = try make()
    defer { window.close() }
    chat.existingCheckout = try JSONDecoder().decode(ComposerCheckout.self,
      from: Data(#"{"branch":"main","runtimeMode":"full-access"}"#.utf8))
    chat.draftPermissionIndex = 3
    let card = chat.makeDraftPermissions()
    card.layoutSubtreeIfNeeded()
    let shown = words(card)
    for name in NewChatChoices.permissionNames { #expect(shown.contains(name)) }
    #if FOX_STORE_ENGINE
      #expect(!shown.contains("Super agent mode"))
    #else
      #expect(shown.contains("Super agent mode"))
    #endif
    let list = try #require(lookViews(card).first { String(describing: type(of: $0)) == "PermissionList" })
    let up = try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0,
      windowNumber: 0, context: nil, characters: "", charactersIgnoringModifiers: "", isARepeat: false, keyCode: 126))
    let position = Mirror(reflecting: list).children.first { $0.label == "position" }?.value as? Int
    list.keyDown(with: up)
    let moved = Mirror(reflecting: list).children.first { $0.label == "position" }?.value as? Int
    #expect(position == 3 && moved == 2, "\(String(describing: position)) \(String(describing: moved))")
  }

  @Test func tabNamesUseTheWholeTab() throws {
    let (window, workspace, _) = try make()
    defer { window.close() }
    for row in LookFixture.chats().chats.dropFirst() { workspace.open(row.id) }
    workspace.open("look-3")
    workspace.releaseTabWidths()
    workspace.layoutSubtreeIfNeeded()
    for (id, tab) in workspace.tabCells {
      #expect(tab.frame.width <= 220)
      guard id != workspace.tabs.active else { continue }
      let title = tab.title.convert(tab.title.bounds, to: tab)
      #expect(tab.bounds.maxX - title.maxX <= 14, "\(tab.title.stringValue)")
    }
  }

  @Test(arguments: [520.0, 640, 760]) func narrowWindowNamesTheChatOnce(_ width: Double) throws {
    let (window, workspace, chat) = try make(width)
    defer { window.close() }
    load(chat, LookFixture.short())
    let shown = lookViews(workspace).filter { view in
      guard !view.isHiddenOrHasHiddenAncestor, view.frame.width > 0, !view.isDescendant(of: workspace.sidebar) else { return false }
      let title = (view as? NSTextField)?.stringValue ?? (view as? NSButton)?.title ?? ""
      return title.contains("Fix the distance function")
    }
    #expect(shown.count == 1)
  }

  @Test func sidebarShowsTheAttentionLineOnlyOutOfView() throws {
    let (window, workspace, _) = try make()
    defer { window.close() }
    #expect(workspace.needsAttention.isHidden)
    #expect(!workspace.sidebar.entries.contains { $0.name == "Settled" })
    let list = workspace.sidebar.frame.minY
    window.setContentSize(NSSize(width: 1280, height: 330))
    workspace.layoutSubtreeIfNeeded()
    let clip = workspace.sidebar.contentView
    clip.scroll(to: NSPoint(x: 0, y: workspace.sidebar.table.frame.height - clip.bounds.height))
    workspace.sidebar.reflectScrolledClipView(clip)
    #expect(!workspace.needsAttention.isHidden)
    #expect(workspace.sidebar.frame.minY == list)
  }

  @Test func terminalLookHasPromptSigns() throws {
    let (window, _, chat) = try make(terminal: true)
    defer { window.close() }
    load(chat, LookFixture.running())
    #expect(fields(chat.composer).filter { $0.stringValue == ">" }.count == 1)
    #expect(fields(chat.transcript).contains { $0.stringValue == ">" })
  }

  @Test func queuedMessagesShowTheirTextAndControls() throws {
    let (window, _, chat) = try make()
    defer { window.close() }
    load(chat, LookFixture.queued(), working: true)
    let progress = chat.taskProgressLine
    try #require(progress.subviews.compactMap { $0 as? ActionButton }.first).performClick(nil)
    chat.layoutSubtreeIfNeeded()
    let shown = fields(progress).map(\.stringValue)
    #expect(shown.contains("Then update the route labels in the legend."))
    let labels = lookViews(progress).compactMap { ($0 as? NSButton)?.accessibilityLabel() }
    for name in ["Send now", "Edit queued message", "Remove queued message"] {
      #expect(labels.filter { $0 == name }.count == 2)
    }
    #expect(!fields(chat.transcript).contains { $0.stringValue.contains("Then update the route labels") })
  }

  @Test(arguments: ["Kanagawa", "Solarized"]) func lightThemeTextIsReadable(_ name: String) throws {
    var preferences = Preferences()
    preferences.mode = .light
    preferences.look = try #require(Look.allCases.first { $0.label.hasPrefix(name) }, "\(Look.allCases.map(\.label))")
    let s = Style(preferences)
    let inks = ["text": s.text, "muted": s.muted, "accent": s.accent, "green": s.green, "red": s.red, "amber": s.amber]
    let grounds = ["canvas": s.canvas, "panel": s.panel, "sidebar": s.sidebar, "message": s.message, "raised": s.raised]
    for (ink, colour) in inks {
      for (ground, back) in grounds {
        #expect(colour.contrast(with: back) >= 4.5, "\(ink) on \(ground)")
      }
    }
  }

  private func ground(_ view: NSView) -> NSColor? {
    var layers = [NSColor]()
    var next: NSView? = view
    while let current = next {
      if let fill = current.layer?.backgroundColor.flatMap(NSColor.init(cgColor:)), fill.alphaComponent > 0 {
        layers.append(fill)
        if fill.alphaComponent >= 0.99 { break }
      }
      next = current.superview
    }
    guard var result = layers.popLast() else { return nil }
    for layer in layers.reversed() {
      result = result.mixed(toward: layer.withAlphaComponent(1), amount: layer.alphaComponent)
    }
    return result
  }

  @Test(arguments: ["Kanagawa", "Solarized"]) func lightThemeScreensAreReadable(_ name: String) throws {
    var preferences = Preferences()
    preferences.boringSidebarEnabled = false
    preferences.mode = .light
    preferences.look = try #require(Look.allCases.first { $0.label.hasPrefix(name) })
    let window = LookFixture.Window(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 2400),
      styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let workspace = try LookFixture.workspace(window, preferences)
    window.setContentSize(NSSize(width: 1280, height: 2400))
    let chat = try #require(workspace.focused)
    var weak = Set<String>()
    var seen = 0
    for (rows, working) in [(LookFixture.full(), false), (LookFixture.short(), false), (LookFixture.running(), true),
      (LookFixture.queued(), true)] {
      load(chat, rows, working: working)
      for view in lookViews(workspace) where !view.isHiddenOrHasHiddenAncestor {
        guard let text = (view as? NSTextField)?.attributedStringValue ?? (view as? NSTextView)?.textStorage,
          text.length > 0, let back = ground(view) else { continue }
        text.enumerateAttributes(in: NSRange(location: 0, length: text.length)) { values, range, _ in
          guard let ink = values[.foregroundColor] as? NSColor ?? (view as? NSTextField)?.textColor else { return }
          let words = (text.string as NSString).substring(with: range).trimmingCharacters(in: .whitespacesAndNewlines)
          guard !words.isEmpty, words != "\u{FFFC}" else { return }
          seen += 1
          let under = (values[.backgroundColor] as? NSColor).map {
            back.mixed(toward: $0.withAlphaComponent(1), amount: $0.alphaComponent)
          } ?? back
          let shown = under.mixed(toward: ink.withAlphaComponent(1), amount: ink.alphaComponent)
          let ratio = shown.contrast(with: under)
          if ratio < 4.5 { weak.insert(String(format: "%.2f ", ratio) + String(words.prefix(24))) }
        }
      }
      for case let button as NSButton in lookViews(workspace) where !button.isHiddenOrHasHiddenAncestor && button.isEnabled
        && button.accessibilityLabel() != "Search chats" {
        guard let ink = button.contentTintColor, let back = ground(button) else { continue }
        let shown = back.mixed(toward: ink.withAlphaComponent(1), amount: ink.alphaComponent)
        let needed = button.title.isEmpty || button.imagePosition == .imageOnly ? 3 : 4.5
        let ratio = shown.contrast(with: back)
        if ratio < needed { weak.insert(String(format: "%.2f ", ratio) + (button.accessibilityLabel() ?? button.title)) }
      }
    }
    #expect(seen > 60)
    #expect(weak.isEmpty, "\(weak.sorted())")
  }

  @Test func quitChoicesLookDifferent() throws {
    let style = Style(Preferences())
    var answers = [QuitChoice]()
    let dialog = quitDialog(style) { choice, _ in answers.append(choice) }
    let buttons = pageViews(try #require(dialog.panel.contentView)).compactMap { $0 as? ActionButton }
      .filter { $0.accessibilityRole() != .checkBox }
    #expect(buttons.map(\.title) == ["Cancel", "Stop everything", "Keep working"])
    #expect(buttons.map(\.keyEquivalent) == ["\u{1b}", "", "\r"])
    #expect(buttons[1] is DangerButton)
    buttons.forEach { $0.invoke() }
    #expect(answers == [.cancel, .stop, .keep])
  }

  @Test func requestRowsNameOnlyRealCommandsAsRuns() {
    @MainActor func detail(_ text: String) -> String? {
      Chat(id: "a", projectID: "p", title: "Trail", status: .needsYou, updatedAt: .now, pendingSummary: text,
        pendingRequestKind: "command").sidebarRequestDetail
    }
    #expect(detail("Run the route tests") == "Run the route tests")
    #expect(detail("git diff --stat") == "Wants to run git diff --stat")
    #expect(detail("/bin/zsh -lc 'npm test'") == "Wants to run npm test")
    #expect(detail("Rscript trails.R") == "Wants to run Rscript trails.R")
    #expect(detail("make") == "Wants to run make")
  }

  @Test func closedAttentionSectionBringsTheLineBack() throws {
    let (window, workspace, _) = try make()
    defer { window.close() }
    #expect(workspace.needsAttention.isHidden)
    workspace.sidebar.expandedShelves.insert("Needs you")
    workspace.update(workspace.shell)
    workspace.layoutSubtreeIfNeeded()
    #expect(!workspace.needsAttention.isHidden)
  }

  @Test(arguments: ["TS", "$", "JSON"]) func languageMarkHoldsItsText(_ text: String) {
    let style = Style(Preferences())
    let size = Measures.codeBadgeSize
    #expect(size == 12)
    let image = style.badge(text, tint: style.blue, on: style.codeBackground, size: size)
    let face = NSFont.systemFont(ofSize: Measures.codeBadgeType * size / Measures.codeBadgeSize, weight: .medium)
    #expect(image.size.height == 12)
    #expect(image.size.width >= (text as NSString).size(withAttributes: [.font: face]).width + 3)
  }

  private func place(_ view: NSView, in other: NSView) -> NSRect { view.convert(view.bounds, to: other) }

  private func button(_ label: String, in view: NSView) throws -> NSButton {
    try #require(lookViews(view).compactMap { $0 as? NSButton }.first { $0.accessibilityLabel() == label })
  }

  private func question() -> ChatMessage {
    ChatMessage(id: "question", role: .question, text: "Which checks should run?", createdAt: .now,
      requestID: "question-request", state: .waiting, detail: .questions([
        .init(id: "checks", text: "Which checks should run?", choices: [
          .init(label: "Unit tests", value: "unit", description: "Validate the distance function."),
          .init(label: "UI tests", value: "ui", description: "Open the route preview."),
        ], allowsText: true, multiple: true),
      ]))
  }

  @Test func scrollButtonStandsBesideTheText() throws {
    let (window, _, chat) = try make()
    defer { window.close() }
    load(chat, LookFixture.full())
    chat.transcript.scrollToStart()
    let jump = try button("Scroll to end", in: chat.transcript)
    let lane = Measures.chatColumn(in: chat.transcript.contentSize.width, maximum: chat.s.column)
    #expect(!jump.isHidden)
    #expect(place(jump, in: chat.transcript).minX == lane.maxX + 4)
  }

  @Test func scrollButtonHasItsOwnStripInANarrowPane() throws {
    let (window, _, chat) = try make(520)
    defer { window.close() }
    load(chat, LookFixture.full())
    chat.transcript.scrollToStart()
    let jump = try button("Scroll to end", in: chat.transcript)
    let strip = try #require(jump.superview)
    #expect(!jump.isHiddenOrHasHiddenAncestor)
    #expect(abs(place(jump, in: chat.transcript).midX - chat.transcript.bounds.midX) <= 1)
    #expect(strip !== chat.transcript)
    #expect(place(strip, in: chat).maxY == place(chat.transcript, in: chat).maxY)
    #expect(place(strip, in: chat).minY < place(jump, in: chat).minY)
    #expect(strip.layer?.backgroundColor?.alpha == 1)
    chat.transcript.scrollToEnd()
    #expect(jump.isHiddenOrHasHiddenAncestor)
  }

  @Test func roundingToAPixelKeepsTheEndOfTheChat() throws {
    let (window, _, chat) = try make(520)
    defer { window.close() }
    load(chat, LookFixture.full())
    let transcript = chat.transcript
    transcript.scrollToEnd()
    let clip = transcript.contentView, end = clip.bounds.minY
    try #require(transcript.fillsView)
    clip.setBoundsOrigin(NSPoint(x: 0, y: end - 0.25))
    #expect(transcript.following)
    #expect(try button("Scroll to end", in: transcript).isHiddenOrHasHiddenAncestor)
    clip.setBoundsOrigin(NSPoint(x: 0, y: end - 3))
    #expect(!transcript.following)
  }

  @Test(arguments: [480.0, 1280]) func findLeavesRoomAtTheTop(_ width: Double) throws {
    let (window, _, chat) = try make(width)
    defer { window.close() }
    load(chat, LookFixture.full())
    chat.transcript.scrollToStart()
    chat.showFind()
    chat.transcript.scrollToStart()
    let first = try #require(fields(chat.transcript).first { $0.stringValue.hasPrefix("Fix the distance") })
    #expect(place(first, in: chat).minY >= chat.findBar.frame.maxY)
    chat.hideFind()
    chat.transcript.scrollToStart()
    let again = try #require(fields(chat.transcript).first { $0.stringValue.hasPrefix("Fix the distance") })
    #expect(place(again, in: chat).minY < 50)
  }

  @Test func questionAndApprovalHaveOnePlace() throws {
    let (window, _, chat) = try make()
    defer { window.close() }
    load(chat, LookFixture.running())
    let approval = chat.composerRequest.frame
    let distance = chat.composer.frame.minY - approval.maxY
    load(chat, LookFixture.full() + [question()])
    let card = chat.composerRequest
    #expect(card.questionActive)
    #expect(card.frame.minX == approval.minX)
    #expect(card.frame.width == approval.width)
    #expect(chat.composer.frame.minY - card.frame.maxY == distance)
    let title = try #require(fields(card).first { $0.stringValue == "Question" })
    let text = try #require(fields(card).first { $0.stringValue == "Which checks should run?" })
    #expect(place(title, in: card).minX == place(text, in: card).minX)
    let hint = try #require(card.answerField.placeholderAttributedString)
    #expect(hint.attribute(.font, at: 0, effectiveRange: nil) as? NSFont == chat.s.hintFont())
    #expect(card.answerField.frame.origin == chat.hint.frame.origin)
    let fill = chat.s.composerSurface.mixed(toward: chat.s.text, amount: 0.12)
    #expect(!card.next.isEnabled)
    #expect(card.next.layer?.backgroundColor == fill.cgColor)
    let ink = try #require(card.next.attributedTitle.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? NSColor)
    #expect(ink == ink.readable(on: [fill], minimum: 4.5))
    card.toggleChoice("unit")
    #expect(card.next.isEnabled)
    #expect(card.next.layer?.backgroundColor == chat.s.accent.cgColor)
  }

  @Test func codeKeepsItsVerticalRoomAndItsToolsRest() throws {
    let (window, _, chat) = try make()
    defer { window.close() }
    load(chat, LookFixture.full())
    chat.transcript.scrollToEnd()
    let copies = lookViews(chat.transcript).compactMap { $0 as? NSButton }.filter { $0.accessibilityLabel() == "Copy code" }
    #expect(!copies.isEmpty)
    for copy in copies {
      let tools = try #require(copy.superview)
      let card = try #require(tools.superview)
      #expect(tools.alphaValue == (Quiet.rests ? 0 : 1))
      #expect(card.bounds.contains(tools.frame))
      let text = try #require(lookViews(card).compactMap { $0 as? NSTextView }.first)
      let manager = try #require(text.layoutManager)
      let used = manager.usedRect(for: try #require(text.textContainer))
      func edge(_ y: CGFloat) -> CGFloat { text.convert(NSPoint(x: 0, y: y + text.textContainerOrigin.y), to: card).y }
      let top = edge(used.minY)
      let bottom = card.bounds.maxY - edge(used.maxY)
      #expect(top > 0 && bottom > 0)
      #expect(abs(top + bottom - 2 * Measures.codeEdge) <= 1)
    }
  }

  @Test func terminalLookHasSquareCorners() throws {
    let (window, _, chat) = try make(terminal: true)
    defer { window.close() }
    func round() -> [String] {
      lookViews(chat).filter { !$0.isHiddenOrHasHiddenAncestor && ($0.layer?.cornerRadius ?? 0) > 1 }
        .map { "\(type(of: $0)) \($0.accessibilityLabel() ?? "") \($0.frame)" }
        + lookViews(chat).compactMap { $0 as? TranscriptText }.filter { $0.chipRadius > 0 }.map { _ in "inline code" }
    }
    load(chat, LookFixture.full())
    chat.transcript.toggle("edit")
    chat.transcript.scrollToMessage("edit")
    #expect(round() == [])
    chat.transcript.scrollToEnd()
    #expect(round() == [])
    chat.transcript.scrollToStart()
    #expect(round() == [])
    load(chat, LookFixture.running(), working: true)
    #expect(round() == [])
    load(chat, LookFixture.full() + [question()])
    #expect(round() == [])
  }

  @Test func theEndOfATurnIsOneSoftLine() throws {
    let (window, _, chat) = try make()
    defer { window.close() }
    load(chat, LookFixture.full())
    chat.transcript.scrollToEnd()
    let proof = try #require(lookViews(chat.transcript).compactMap { $0 as? NSButton }
      .first { $0.accessibilityLabel()?.hasPrefix("Tests failed, 1 file") == true }?.superview)
    #expect(proof.layer?.borderWidth == 0)
  }

  @Test func exitCodeIsNamedOnce() throws {
    let (window, _, chat) = try make()
    defer { window.close() }
    load(chat, LookFixture.full())
    chat.transcript.scrollToMessage("c3")
    #expect(lookViews(chat.transcript).contains { ($0 as? NSTextView)?.string.contains("AssertionError") == true })
    #expect(words(chat.transcript).filter { $0.hasPrefix("exit 1") }.count == 1)
  }

  @Test(arguments: [false, true]) func sidebarNamesStartAtOneEdge(_ byProject: Bool) throws {
    let (window, workspace, _) = try make(byProject: byProject)
    defer { window.close() }
    if byProject { workspace.flipProjects() }
    let names = Dictionary(uniqueKeysWithValues: LookFixture.chats().chats.map { ($0.title, $0) })
    let table = workspace.sidebar.table
    var edges = Set<CGFloat>()
    var seen = 0
    for row in 0..<table.numberOfRows {
      guard let cell = table.view(atColumn: 0, row: row, makeIfNecessary: true),
        let name = fields(cell).first(where: { names[$0.stringValue] != nil }),
        let chat = names[name.stringValue] else { continue }
      seen += 1
      let start = place(name, in: cell)
      edges.insert(start.minX)
      let byProject = byProject && !chat.needsYou
      let marks = lookViews(cell).compactMap { $0 as? NSImageView }.filter { !$0.isHiddenOrHasHiddenAncestor }
      let left = marks.filter { place($0, in: cell).maxX <= start.minX }
      let right = marks.filter { place($0, in: cell).minX >= start.maxX }
      let time = fields(cell).filter { abs(place($0, in: cell).midY - start.midY) < 6 && place($0, in: cell).minX >= start.maxX && !$0.stringValue.isEmpty }
      #expect(left.count == (byProject && chat.status == .idle ? 0 : 1), "\(chat.title)")
      #expect(right.count == (byProject || chat.status == .idle ? 0 : 1), "\(chat.title)")
      #expect(time.count == (byProject || chat.status == .idle ? 1 : 0), "\(chat.title)")
      let event = try #require(NSEvent.enterExitEvent(with: .mouseEntered, location: .zero, modifierFlags: [],
        timestamp: 0, windowNumber: window.windowNumber, context: nil, eventNumber: 0, trackingNumber: 0, userData: nil))
      cell.mouseEntered(with: event)
      #expect(place(name, in: cell).minX == start.minX)
      #expect(!right.contains { !$0.isHidden })
      cell.mouseExited(with: event)
    }
    #expect(seen == names.count)
    #expect(edges.count == 1)
  }

  @Test func superAgentLineSaysWhatIsPossibleHere() throws {
    let cannot = "You can turn it on only in the Fox desktop app, on the computer it is for."
    #expect(SuperAgentState().hint == cannot)
    #expect(SuperAgentState(available: true).hint == nil)
    #expect(SuperAgentState(on: true).hint == nil)
    #expect(SuperAgentState(managed: true).hint == "Your organization does not allow Full access.")
    #expect(SuperAgentState(here: true).hint == "Quit Fox, choose Stop everything, then open it again.")
    #expect(SuperAgentState(available: true, waiting: true).hint == "Waiting for you in System Settings")
    #expect(SuperAgentState(on: true, untilQuit: true, message: "No connection").hint == "No connection")
    #expect(SuperAgentState(available: true, asking: true).hint == "Answer the question that Fox shows on this computer.")
    #if !FOX_STORE_ENGINE
    let (window, _, chat) = try make()
    defer { window.close() }
    #expect(words(chat.makeDraftPermissions()).contains(cannot))
    chat.superAgent = SuperAgentState(available: true)
    let shown = words(chat.makeDraftPermissions())
    #expect(shown.contains(SuperAgentState.summary))
    #expect(!shown.contains(cannot))
    #endif
  }

  @Test func currentMatchIsNeverUnderTheFindField() throws {
    let (window, _, chat) = try make(480)
    defer { window.close() }
    load(chat, LookFixture.full())
    chat.transcript.scrollToStart()
    chat.showFind()
    chat.findBar.field.stringValue = "distance"
    chat.findBar.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification))
    var checked = 0
    for _ in 0..<12 {
      for case let row as MessageRow in lookViews(chat.transcript) {
        guard let match = row.searchMatchFrame(in: chat) else { continue }
        checked += 1
        #expect(match.minY >= chat.findBar.frame.maxY)
        #expect(match.maxY <= chat.transcript.frame.maxY)
      }
      chat.transcript.stepMatch(1)
    }
    #expect(checked >= 10)
  }

  @Test func attentionLineNeverCoversTheFirstRow() throws {
    let (window, workspace, _) = try make(byProject: true)
    defer { window.close() }
    workspace.flipProjects()
    workspace.layoutSubtreeIfNeeded()
    #expect(workspace.needsAttention.isHidden)
    workspace.flipProjects()
    workspace.sidebar.expandedShelves.insert("Needs you")
    workspace.update(workspace.shell)
    workspace.layoutSubtreeIfNeeded()
    #expect(!workspace.needsAttention.isHidden)
    let table = workspace.sidebar.table
    let first = table.convert(table.rect(ofRow: 0), to: workspace)
    #expect(first.minY >= workspace.needsAttention.convert(workspace.needsAttention.bounds, to: workspace).maxY)
    workspace.sidebar.expandedShelves.remove("Needs you")
    workspace.update(workspace.shell)
    workspace.layoutSubtreeIfNeeded()
    #expect(workspace.needsAttention.isHidden)
    #expect(workspace.sidebar.contentView.bounds.minY == 0)
  }
}
