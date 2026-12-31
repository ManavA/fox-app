import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) @MainActor struct LookTests {
  private func make(_ width: CGFloat = 1280, _ height: CGFloat = 860, terminal: Bool = false)
    throws -> (window: NSWindow, workspace: Workspace, chat: Conversation) {
    var preferences = Preferences()
    preferences.boringSidebarEnabled = false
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
    let folder = try #require(fields(card).first { $0.stringValue == "…/trail-map" })
    let header = try #require(lookViews(card).first {
      ($0 as? NSTextField)?.stringValue == "Command approval" || ($0 as? NSButton)?.title == "Command approval"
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
    #expect(words(chat).contains { $0.contains("2 steps") && $0.contains("Ran 1 command and declined 1 command") })
  }

  @Test func answerHeadingOnlySeparatesStepsFromTheResult() throws {
    let (window, _, chat) = try make(1280, 2400)
    defer { window.close() }
    load(chat, LookFixture.short())
    #expect(words(chat).filter { $0 == "Answer" }.count == 1)
    load(chat, LookFixture.full())
    #expect(words(chat).filter { $0 == "Answer" }.count == 1)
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
    #expect(shown.contains("Super agent mode"))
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
    let shown = fields(chat.composer).map(\.stringValue)
    #expect(shown.contains("Then update the route labels in the legend."))
    let labels = lookViews(chat.composer).compactMap { ($0 as? NSButton)?.accessibilityLabel() }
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
    let buttons = quitAlert(style).buttons
    #expect(buttons.map(\.title) == ["Keep working", "Stop everything", "Cancel"])
    #expect(buttons.map(\.keyEquivalent) == ["\r", "", "\u{1b}"])
    let inks = buttons.map { $0.attributedTitle.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? NSColor }
    #expect(inks == [style.onAccent, style.red, style.muted])
    #expect(buttons[0].layer?.backgroundColor == style.accent.cgColor)
    #expect(!buttons[2].isBordered)
  }

  @Test func requestRowsNameOnlyRealCommandsAsRuns() {
    func detail(_ text: String) -> String? {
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
    let size = Measures.codeHeaderBadge
    #expect(size == 16)
    let image = style.badge(text, tint: style.blue, on: style.codeBackground, size: size)
    let face = NSFont.systemFont(ofSize: Measures.codeBadgeType * size / Measures.codeBadgeSize, weight: .medium)
    #expect(image.size.height == 16)
    #expect(image.size.width >= (text as NSString).size(withAttributes: [.font: face]).width + 3)
  }
}
