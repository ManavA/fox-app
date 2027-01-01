import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor struct LiveRepairsTests {
  @Test(arguments: [Mode.light, .dark]) func unlabelledGitStatusUsesOutputColours(_ mode: Mode) {
    var preferences = Preferences()
    preferences.mode = mode
    let style = Style(preferences, offscreen: true)
    let source = "On branch main\nChanges not staged for commit:\n\tmodified:   price.swift"
    let result = style.highlight(source, language: "")
    let mark = (source as NSString).range(of: "modified:").location
    let plain = result.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? NSColor
    #expect(result.attribute(.foregroundColor, at: mark, effectiveRange: nil) as? NSColor != plain)
    let sentence = "On branch choice we have several options."
    let prose = style.highlight(sentence, language: "")
    #expect(prose == style.highlight(sentence, language: "text"))
  }

  @Test(arguments: [Mode.light, .dark]) func aChatCanCloseAnUnassignedNewTab(_ mode: Mode) throws {
    var preferences = Preferences()
    preferences.mode = mode
    let workspace = Workspace(FixtureServer(), preferences, Tabs(), live: false)
    workspace.update(.init(projects: [.init(id: "shop", name: "Shop", path: "/sample/shop")],
      chats: [.init(id: "chat", projectID: "shop", title: "Prices", status: .idle, updatedAt: .now)]))
    workspace.open("chat")
    let tab = try #require(workspace.tabs.containing(.chat("chat")))
    workspace.newChat()
    workspace.focused?.draft.newChat?.projectID = nil
    #expect(workspace.tabs.ids.count == 2)
    #expect(workspace.canPerform(.closeOthers, on: tab))
  }

  @Test(arguments: [Mode.light, .dark]) func aDetachedTabOpensBesideItsWindow(_ mode: Mode) throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let app = Application(server: FixtureServer(), live: false)
    var preferences = Preferences()
    preferences.mode = mode
    app.workspace.apply(preferences)
    app.main.center()
    app.workspace.newChat()
    let tab = try #require(app.workspace.tabs.active)
    defer { app.children.forEach { $0.main.close() }; app.main.close() }
    app.detach(tab, nil)
    let child = try #require(app.children.first)
    #expect(child.main.frame.minX > app.main.frame.minX)
    #expect(child.main.frame.maxY < app.main.frame.maxY)
  }
}

extension LiveRepairsTests {
  @Test(arguments: [Mode.light, .dark]) func anEmptyProjectNameDoesNotAcceptAPlace(_ mode: Mode) {
    var preferences = Preferences()
    preferences.mode = mode
    let project = Project(id: "shop", name: "Shop", path: "/sample/shop")
    let actions = DraftProjectDialogActions(root: { "/sample" }, create: { _ in (project, nil) },
      clone: { _, _, _ in project }, pick: { _, _ in }, makeFolder: { _, _, _ in (project, nil) })
    let dialog = DraftProjectDialog(style: Style(preferences), actions: actions, root: "/sample")
    dialog.open(.newProject, input: "")
    _ = dialog.control(dialog.field, textView: NSTextView(), doCommandBy: #selector(NSResponder.insertNewline(_:)))
    #expect(dialog.step == .newProject)
  }

  @Test(arguments: [Mode.light, .dark]) func switchingTranscriptStyleKeepsTheTail(_ mode: Mode) throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let app = Application(server: FixtureServer(), live: false)
    defer { app.main.close() }
    let workspace = app.workspace
    app.main.setContentSize(NSSize(width: 780, height: 590))
    var preferences = Preferences()
    preferences.mode = mode
    preferences.appLook = .standard
    preferences.openChatAtLastMessage = true
    workspace.apply(preferences)
    let project = Project(id: "shop", name: "Shop", path: "/sample/shop")
    workspace.update(.init(projects: [project], chats: [
      .init(id: "prices", projectID: project.id, title: "Prices", status: .idle, updatedAt: .now)
    ]))
    workspace.open("prices")
    let chat = try #require(workspace.focused)
    let rows = TranscriptMarksTests.long(20)
    chat.acceptChatUpdate(.snapshot(rows))
    workspace.layoutSubtreeIfNeeded()
    chat.transcript.scrollToEnd()
    #expect(chat.transcript.following && chat.transcript.fillsView)
    preferences.appLook = .terminal
    workspace.apply(preferences)
    workspace.layoutSubtreeIfNeeded()
    let restored = try #require(workspace.focused?.transcript)
    #expect(restored.items.last?.id == rows.last?.id)
    #expect(restored.following && restored.fillsView)
  }

  @Test(arguments: [Mode.light, .dark]) func commanderOpensWithAnEmptySupervisedDraft(_ mode: Mode) throws {
    var preferences = Preferences()
    preferences.mode = mode
    preferences.lastDraftPermission = "full-access"
    let workspace = Workspace(FixtureServer(), preferences, Tabs(), live: false)
    workspace.openCommander(on: nil)
    let chat = try #require(workspace.focused)
    #expect(chat.draft.text.isEmpty)
    #expect(chat.draft.newChat?.permission == "approval-required")
    #expect(chat.heroHeading.stringValue == "What should Commander plan?")
    #expect(!chat.hint.stringValue.isEmpty)
  }

  @Test(arguments: [Mode.light, .dark]) func anEmptyPageHasAColourTile(_ mode: Mode) {
    var preferences = Preferences()
    preferences.mode = mode
    let page = PageEmpty(Style(preferences, offscreen: true), symbol: "point.3.connected.trianglepath.dotted", "No plans yet", "")
    #expect(page.subviews.contains { $0 is SoftTile })
  }
}


extension LiveRepairsTests {
  @Test(arguments: [Mode.light, .dark]) func aRunningTurnHasNoProofOrAnswerButtons(_ mode: Mode) throws {
    var preferences = Preferences()
    preferences.mode = mode
    let workspace = Workspace(FixtureServer(), preferences, Tabs(), live: false)
    let project = Project(id: "shop", name: "Shop", path: "/sample/shop")
    workspace.update(.init(projects: [project], chats: [
      .init(id: "chat", projectID: project.id, title: "Prices", status: .idle, updatedAt: .now)
    ]))
    workspace.frame.size = NSSize(width: 1000, height: 720)
    workspace.open("chat")
    let chat = try #require(workspace.focused)
    let transcript = chat.transcript
    transcript.setChatDetail(.normal)
    transcript.root = project.path
    var note = ChatMessage(id: "note", role: .assistant, text: "The tests passed.", createdAt: .now, runID: "turn")
    var edit = ChatMessage(id: "edit", role: .diff, text: "Edited prices", createdAt: .now, runID: "turn",
      detail: .diff(path: "/sample/shop/price.swift", patch: nil))
    edit.changedFiles = ["/sample/shop/price.swift", "/sample/scratch/notes.md"]
    let test = LookFixture.command("test", "swift test", at: 1, run: "turn", exit: 0)
    let later = LookFixture.command("later", "git status", at: 2, run: "turn", exit: nil, state: .running)
    func proofRows(_ view: NSView) -> [ProofRow] {
      view.subviews.flatMap { ($0 as? ProofRow).map { [$0] } ?? proofRows($0) }
    }
    func answerButtons(_ view: NSView) -> [NSView] {
      view.subviews.flatMap { $0.accessibilityLabel() == "Copy answer" ? [$0] : answerButtons($0) }
    }
    chat.working = true
    chat.acceptChatUpdate(.snapshot([edit, test, note, later]))
    workspace.layoutSubtreeIfNeeded()
    transcript.scrollToEnd()
    #expect(proofRows(transcript).isEmpty)
    #expect(answerButtons(transcript).isEmpty)
    note.runState = "completed"
    note.runCompletedAt = .now
    chat.working = false
    var finalStep = LookFixture.command("later", "git status", at: 2, run: "turn", exit: 0)
    finalStep.runState = "completed"
    finalStep.runCompletedAt = .now
    chat.acceptChatUpdate(.snapshot([edit, test, note, finalStep]))
    transcript.scrollToEnd()
    let proof = try #require(proofRows(transcript).first)
    #expect(proof.accessibilityLabel()?.contains("1 file") == true)
    let stepPosition = try #require(transcript.screenPosition(of: finalStep.id))
    let proofPosition = proof.convert(proof.bounds, to: transcript.documentView).minY - transcript.contentView.bounds.minY
    #expect(proofPosition > stepPosition)
    #expect(answerButtons(transcript).count == 1)
  }

  @Test(arguments: [Mode.light, .dark]) func aWalkthroughNoticeExpires(_ mode: Mode) async {
    let defaults = UserDefaults(suiteName: "fox-live19-\(UUID())")!
    NSApplication.shared.setActivationPolicy(.prohibited)
    let app = Application(server: FixtureServer(), live: false)
    defer { app.main.close() }
    var preferences = Preferences()
    preferences.mode = mode
    app.workspace.apply(preferences)
    app.workspace.noticeLifetime = .milliseconds(20)
    Tour(app, defaults).skip()
    #expect(app.workspace.warning.contains("Walkthrough skipped"))
    try? await Task.sleep(for: .milliseconds(85))
    #expect(app.workspace.warning.isEmpty)
  }
}


extension LiveRepairsTests {
  @Test(arguments: [Mode.light, .dark]) func wideProseCanUseTheComposerWidth(_ mode: Mode) {
    var preferences = Preferences()
    preferences.mode = mode
    preferences.chatWidth = .wide
    let style = Style(preferences, offscreen: true)
    let lane = Measures.chatColumn(in: 974, maximum: style.column)
    #expect(lane.width == 878)
    #expect(style.readingMeasure >= lane.width)
  }

  @Test(arguments: [Mode.light, .dark]) func themePreviewWaitsForMouseMotion(_ mode: Mode) async throws {
    let window = KeyFixtureWindow(contentRect: NSRect(x: 0, y: 0, width: 200, height: 200),
      styleMask: .borderless, backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    var preferences = Preferences()
    preferences.mode = mode
    let card = AppearanceCard(label: "Fox", selected: false, style: Style(preferences), previewHeight: 60,
      preview: { _ in }, action: {})
    window.contentView = card
    var preview = false
    card.previewFocus = { preview = $0 }
    let event = try #require(NSEvent.enterExitEvent(with: .mouseEntered, location: NSPoint(x: 15, y: 16),
      modifierFlags: [], timestamp: 0, windowNumber: window.windowNumber, context: nil,
      eventNumber: 0, trackingNumber: 0, userData: nil))
    card.mouseEntered(with: event)
    try await Task.sleep(for: .milliseconds(175))
    #expect(!preview)
    let move = try #require(NSEvent.mouseEvent(with: .mouseMoved, location: NSPoint(x: 18, y: 16),
      modifierFlags: [], timestamp: 1, windowNumber: window.windowNumber, context: nil,
      eventNumber: 1, clickCount: 0, pressure: 0))
    card.mouseMoved(with: move)
    try await Task.sleep(for: .milliseconds(175))
    #expect(preview)
    card.mouseExited(with: event)
    #expect(!preview)
  }

  @Test(arguments: [Mode.light, .dark]) func changesReloadOnReconnectAndShowAReadableFailure(_ mode: Mode) async throws {
    let server = LandingServer(ChangesBarTests.samples)
    let (app, panel) = try await ChangesBarTests.open(server)
    defer { app.main.close() }
    var preferences = app.workspace.p
    preferences.mode = mode
    app.workspace.apply(preferences)
    let failure = "The repository cannot be read. Check the folder permission and reconnect to the computer before trying again."
    server.reviewFailure = .rejected(failure)
    panel.connectionArrived()
    await panel.previewTask?.value
    panel.layoutSubtreeIfNeeded()
    let retry = try #require(lookViews(panel).compactMap { $0 as? PageControl }.first {
      $0.accessibilityLabel() == "Try again"
    })
    #expect(lookViews(panel).compactMap { $0 as? NSTextField }.contains { $0.stringValue == failure })
    server.reviewFailure = nil
    retry.invoke()
    await panel.previewTask?.value
    #expect(panel.problem == nil)
    server.patches = ["price.swift": "@@ -1 +1 @@\n-old\n+new"]
    panel.connectionArrived()
    await panel.previewTask?.value
    #expect(panel.inlineDiff.files.map(\.path) == ["price.swift"])
    #expect(panel.problem == nil)
  }
}

private final class KeyFixtureWindow: NSWindow {
  override var isKeyWindow: Bool { true }
}

extension LiveRepairsTests {
  @Test(arguments: [Mode.light, .dark], [CGFloat(1000), CGFloat(650)])
  func codeAndTheNextStepHaveRoom(_ mode: Mode, _ width: CGFloat) throws {
    var preferences = Preferences()
    preferences.mode = mode
    let workspace = Workspace(FixtureServer(), preferences, Tabs(), live: false)
    let project = Project(id: "shop", name: "Shop", path: "/sample/shop")
    workspace.update(.init(projects: [project], chats: [
      .init(id: "chat", projectID: project.id, title: "Prices", status: .idle, updatedAt: .now)
    ]))
    workspace.frame.size = NSSize(width: width, height: 720)
    workspace.open("chat")
    let chat = try #require(workspace.focused)
    let transcript = chat.transcript
    transcript.setChatDetail(.brief)
    var note = ChatMessage(id: "note", role: .assistant,
      text: "Check the output.\n\n```text\nXXXXX\nXXXXX\n```", createdAt: LookFixture.start.addingTimeInterval(2), runID: "turn")
    note.streaming = true
    let later = LookFixture.command("later", "git status", at: 3, run: "turn", exit: nil, state: .running)
    let prompt = LookFixture.user("prompt", "Check the prices and show the repository status.", run: "turn")
    let check = LookFixture.command("check", "swift test", at: 1, run: "turn")
    chat.working = true
    chat.acceptChatUpdate(.snapshot([prompt, check, note, later]))
    workspace.layoutSubtreeIfNeeded()
    transcript.scrollToEnd()

    func checkGap(grouped: Bool = true) throws -> NSView {
      let views = lookViews(transcript).filter { !$0.isHiddenOrHasHiddenAncestor }
      let code = try #require(views.compactMap { $0 as? NSTextView }.first { $0.string.hasPrefix("XXXXX") })
      let card = try #require(code.enclosingScrollView?.superview)
      let step = try #require(views.compactMap { $0 as? ActivityRow }
        .first { grouped ? $0.verb.stringValue.contains("Waiting on 1 command") : $0.subject.stringValue == "git status" })
      let cardFrame = card.convert(card.bounds, to: transcript.sheet)
      let stepFrame = step.convert(step.bounds, to: transcript.sheet)
      let gap = stepFrame.minY - cardFrame.maxY
      #expect(abs(gap - Measures.stepParagraphGap) <= 1, "Gap: \(gap)")
      return card
    }
    let card = try checkGap()

    let bitmap = try #require(card.bitmapImageRepForCachingDisplay(in: card.bounds))
    card.cacheDisplay(in: card.bounds, to: bitmap)
    func brightness(_ color: NSColor?) -> CGFloat {
      color?.usingColorSpace(.deviceRGB).map { ($0.redComponent + $0.greenComponent + $0.blueComponent) / 3 } ?? 0
    }
    let scale = CGFloat(bitmap.pixelsHigh) / card.bounds.height
    let background = brightness(bitmap.colorAt(x: Int(9 * scale), y: bitmap.pixelsHigh / 2))
    let ink = (0..<bitmap.pixelsHigh).filter { y in
      (Int(14 * scale)..<Int(45 * scale)).contains { x in
        abs(brightness(bitmap.colorAt(x: x, y: y)) - background) > 0.3
      }
    }
    let first = try #require(ink.first)
    let last = try #require(ink.last)
    #expect(abs(first - (bitmap.pixelsHigh - last - 1)) <= Int(2 * scale))

    note.streaming = false
    chat.acceptChatUpdate(.upsert(note))
    transcript.flush()
    _ = try checkGap()

    note.assistantPhase = "commentary"
    chat.acceptChatUpdate(.upsert(note))
    transcript.flush()
    _ = try checkGap()

    note.assistantPhase = nil
    chat.acceptChatUpdate(.snapshot([prompt, check, note]))
    workspace.layoutSubtreeIfNeeded()
    transcript.scrollToEnd()
    var standalone = later
    standalone.runID = nil
    chat.acceptChatUpdate(.upsert(standalone))
    transcript.flush()
    _ = try checkGap(grouped: false)

    note.streaming = true
    chat.acceptChatUpdate(.upsert(note))
    transcript.flush()
    _ = try checkGap(grouped: false)

    note.streaming = false
    chat.acceptChatUpdate(.upsert(note))
    transcript.flush()
    _ = try checkGap(grouped: false)

    note.assistantPhase = "commentary"
    chat.acceptChatUpdate(.upsert(note))
    transcript.flush()
    _ = try checkGap(grouped: false)
  }
}
