import AppKit
import Testing
import WebKit

@testable import FoxKit
@testable import FoxMac

@Test @MainActor func compactListsHaveLowerRows() throws {
  var preferences = Preferences()
  func height() throws -> CGFloat {
    let w = Workspace(FixtureServer(), preferences, Tabs(), live: false)
    w.frame = NSRect(x: 0, y: 0, width: 1000, height: 700)
    w.update(.init(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")],
      chats: [Chat(id: "one", projectID: "trail", title: "One", status: .idle, updatedAt: .now)]))
    w.layoutSubtreeIfNeeded()
    let row = try #require(w.sidebar.entries.firstIndex { $0.chat != nil })
    return w.sidebar.table.rect(ofRow: row).height
  }
  let usual = try height()
  preferences.density = .compact
  #expect(try height() == 24 && usual == 28)
}

@Test @MainActor func theSideListIsLighterThanThePanesInDarkLooks() {
  for look in Look.allCases where look.dark != nil {
    var preferences = Preferences()
    preferences.look = look
    preferences.mode = .dark
    let s = Style(preferences)
    #expect(s.sidebar.contrast(with: NSColor(rgb: 0)) > s.canvas.contrast(with: NSColor(rgb: 0)), "\(look.id)")
    #expect(s.sidebarText.contrast(with: s.sidebar) >= 4.5, "\(look.id)")
    #expect(s.sidebarMuted.contrast(with: s.sidebar) >= 4.5, "\(look.id)")
  }
}

/// Draws the side list, the peek and the browser into files. No window is shown.
@Suite(.serialized) struct SidebarPictures {
  private static func chat(_ id: String, _ project: String, _ title: String, _ status: ChatStatus, _ minutes: Double,
    ask: String? = nil) -> Chat {
    var chat = Chat(id: id, projectID: project, title: title, status: status, updatedAt: .now.addingTimeInterval(-60 * minutes),
      model: FoxModel(instanceId: "codex", model: "gpt-5.4"), pendingSummary: ask, unread: status == .done,
      pendingRequestKind: ask == nil ? nil : "command")
    if ask != nil { chat.requestAt = chat.updatedAt }
    return chat
  }

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_SIDEBAR_PICTURES"] != nil))
  @MainActor func capture() async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let root = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_SIDEBAR_PICTURES"]))
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let projects = [Project(id: "invoices", name: "invoices", path: "/work/invoices"),
      Project(id: "website", name: "website", path: "/work/website"), Project(id: "backend", name: "backend", path: "/work/backend")]
    var failed = Self.chat("failed", "backend", "Retry failed payments", .needsYou, 20)
    failed.failed = true
    let chats = [
      Self.chat("total", "invoices", "Correct the invoice total", .needsYou, 12, ask: "git commit"),
      Self.chat("mail", "website", "Shorten the reminder mail", .needsYou, 40, ask: "pnpm test mail"), failed,
      Self.chat("export", "website", "Export bookings as CSV", .done, 14),
      Self.chat("dates", "invoices", "Add due dates to the PDF", .working, 3),
      Self.chat("rates", "backend", "Read tax rates per country", .idle, 65),
      Self.chat("texts", "website", "Write the page about prices", .idle, 180),
      Self.chat("login", "backend", "Speed up the login query", .idle, 300),
    ]
    let folder = FileManager.default.temporaryDirectory.appending(path: "fox-side-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let file = folder.appending(path: "note.txt")
    try Data("n".utf8).write(to: file)
    defer { try? FileManager.default.removeItem(at: folder) }

    for (style, dark, terminal) in [("dark", true, false), ("light", false, false), ("terminal", true, true)] {
      for width in [900.0, 1203] {
        let name = { (part: String) in root.appending(path: "\(style)-\(part)-\(Int(width)).png") }
        func stage(compact: Bool = false) throws -> (Workspace, NSWindow) {
          var preferences = Preferences()
          preferences.sidebarAgentsByState = true
          preferences.mode = dark ? .dark : .light
          if terminal { preferences.appLook = .terminal }
          if compact { preferences.density = .compact }
          let w = Workspace(FixtureServer(), preferences, Tabs(), live: false)
          let window = LookFixture.Window(contentRect: NSRect(x: 0, y: 0, width: width, height: 760),
            styleMask: [.titled, .fullSizeContentView, .closable, .resizable], backing: .buffered, defer: false)
          window.isReleasedWhenClosed = false
          window.contentView = w
          w.apply(preferences)
          w.update(ShellState(projects: projects, chats: chats))
          w.open("rates")
          try show(w.focused, Self.answer)
          return (w, window)
        }
        func show(_ chat: Conversation?, _ rows: [ChatMessage]) throws {
          let chat = try #require(chat)
          chat.acceptChatUpdate(.snapshot(rows))
          chat.refresh()
        }
        func shot(_ part: String, _ view: NSView) async throws {
          view.layoutSubtreeIfNeeded()
          try await Task.sleep(for: .milliseconds(350))
          view.layoutSubtreeIfNeeded()
          let rep = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(view.bounds.width * 2),
            pixelsHigh: Int(view.bounds.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
          rep.size = view.bounds.size
          view.cacheDisplay(in: view.bounds, to: rep)
          try #require(rep.representation(using: .png, properties: [:])).write(to: name(part))
        }

        let (w, window) = try stage()
        try await shot("list", w)
        var withNew = w.shell
        withNew.projects += (1...7).map { index in
          var project = Project(id: "new\(index)", name: ["shop", "newsletter", "field-notes", "map", "tickets", "archive", "a-new-project-with-a-long-name"][index - 1], path: "/work/new\(index)")
          project.createdAt = .now.addingTimeInterval(Double(index))
          return project
        }
        let before = w.shell
        w.update(withNew)
        try await shot("projects", w)
        w.flipProjects()
        w.update(withNew)
        try await shot("by-project", w)
        w.flipProjects()
        w.update(before)
        let choices = WindowFrameMenu(w.sidebarViewMenu(), style: w.s, width: w.sidebarViewWidth)
        try await shot("view-menu", choices)
        for organize in [SidebarOrganization.project, .date, .list] {
          w.changeList { $0 = SidebarView(); $0.organize = organize }
          try await shot("view-" + organize.rawValue, w)
        }
        w.changeList { $0.organize = .date; $0.sort = .name; $0.oneLine = true; $0.hidesFinished = true }
        try await shot("view-short", w)
        try await shot("view-menu-changed", WindowFrameMenu(w.sidebarViewMenu(), style: w.s, width: w.sidebarViewWidth))
        w.changeList { $0 = SidebarView() }
        let drop = try #require(w.sidebarDrop)
        _ = drop.hold([folder], at: NSPoint(x: 60, y: 300))
        try await shot("folder", w)
        let row = try #require(w.sidebar.entries.firstIndex { $0.chat?.id == "export" })
        let rect = w.sidebar.table.convert(w.sidebar.table.rect(ofRow: row), to: w.rail)
        _ = drop.hold([file], at: NSPoint(x: rect.midX, y: rect.midY))
        try await shot("file", w)
        drop.leave()
        w.interrupted = try ["dates", "texts", "login", "export"].map {
          try JSONDecoder().decode(InterruptedWork.self, from: Data(#"{"kind":"chat","threadId":"\#($0)","runId":"r","title":"Speed up the login query"}"#.utf8))
        }
        #if !FOX_STORE
          w.readyUpdate = true
          w.layoutSubtreeIfNeeded()
        #endif
        try await shot("notices", w)
        #if !FOX_STORE
          try await shot("restart", try #require(w.updateQuestion(1).panel.contentView))
        #endif
        try await shot("choose", try #require(w.interruptedChooser().panel.contentView))
        w.interrupted = []
        #if !FOX_STORE
          w.readyUpdate = false
        #endif
        w.sidebar.beginRename("texts")
        try await shot("rename", w)
        w.window?.makeFirstResponder(w.sidebar.table)
        w.answerAccepted(in: try #require(w.focused))
        try await shot("next", w)
        w.focused?.showComposerLine(nil)
        try await shot("background", w.backgroundList())
        w.sidebar.setSearch("page")
        w.sidebar.archivedHits = [SavedChat(id: "o1", title: "Old price page"), SavedChat(id: "o2", title: "Landing page for the spring")]
        w.sidebar.update(w.shell, w.sidebar.active)
        try await shot("archived", w)
        w.sidebar.archivedHits = []
        w.sidebar.setSearch("")
        w.peek("dates", glance: true)
        try show(w.peek?.view, Self.answer)
        try await shot("glance", w)
        w.closePeek()
        var copy = Self.chat("copy", "invoices", "Add due dates to the PDF", .idle, 9)
        copy.worktreePath = "/work/copies/due-dates"
        for unsaved in [0, 4] {
          w.folderCopies = PictureCopies(files: unsaved)
          let folder = await w.doomedFolder(copy)
          let question = w.folderCopyQuestion(try #require(folder)) { _ in }
          try await shot("delete\(unsaved)", try #require(question.panel.contentView))
        }
        #if !FOX_STORE
          w.readyUpdate = false
        #endif
        w.peek("total")
        try show(w.peek?.view, Self.request)
        w.peek?.refresh()
        try await shot("peek", w)
        w.closePeek()

        if let browser = w.showBrowser() {
          w.layoutSubtreeIfNeeded()
          browser.receiveServers([])
          try await shot("browser-none", w)
          browser.receiveServers(try [("5173", "vite"), ("8080", "node"), ("6006", "storybook")].map {
            try JSONDecoder().decode(TerminalDiscoveredServer.self, from: Data(#"{"url":"http://localhost:\#($0.0)","port":\#($0.0),"processName":"\#($0.1)"}"#.utf8))
          })
          try await shot("browser-three", w)
          #if !FOX_STORE
            browser.address.stringValue = "http://127.0.0.1:9/"
            browser.loadPage()
            for _ in 0..<100 where browser.page?.isHidden != true { try await Task.sleep(for: .milliseconds(30)) }
            try await shot("browser-away", w)
          #endif
        }
        window.close()

        let (dense, second) = try stage(compact: true)
        try await shot("compact", dense)
        second.close()

        let empty = Workspace(FixtureServer(), w.p, Tabs(), live: false)
        empty.frame = NSRect(x: 0, y: 0, width: width, height: 760)
        empty.update(ShellState())
        empty.layoutSubtreeIfNeeded()
        _ = empty.pageDrop?.hold([folder], at: NSPoint(x: empty.canvas.bounds.midX, y: empty.canvas.bounds.midY))
        try await shot("no-projects", empty)
      }
      #if !FOX_STORE
        let s = Style({ var p = Preferences(); p.mode = dark ? .dark : .light; if terminal { p.appLook = .terminal }; return p }())
        let form = PageCommentForm(s, target: "button “Save route”")
        form.input.stringValue = "Make this button larger"
        form.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification))
        let rep = try #require(form.bitmapImageRepForCachingDisplay(in: form.bounds))
        form.cacheDisplay(in: form.bounds, to: rep)
        try #require(rep.representation(using: .png, properties: [:])).write(to: root.appending(path: "\(style)-comment.png"))
      #endif
    }
  }

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_SIDEBAR_PICTURES"] != nil))
  @MainActor func captureComputersWorkersAndUndo() async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let root = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_SIDEBAR_PICTURES"]))
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let projects = [Project(id: "invoices", name: "invoices", path: "/work/invoices"),
      Project(id: "website", name: "website", path: "/work/website")]
    for (style, dark, terminal) in [("dark", true, false), ("light", false, false), ("terminal", true, true)] {
      for width in [520.0, 900, 1203] {
        var preferences = Preferences()
        if terminal { preferences.appLook = .terminal }
        preferences.sidebarAgentsByState = true
        preferences.mode = dark ? .dark : .light
        let window = LookFixture.Window(contentRect: NSRect(x: 0, y: 0, width: width, height: 760),
          styleMask: [.titled, .fullSizeContentView, .closable, .resizable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        let app = Application(server: FixtureServer(), live: false, window: window)
        let w = app.workspace
        w.serverInfo = .init(name: "Studio", version: "2", environmentID: "studio")
        w.connected = true
        w.permissions = ["orchestration:operate"]
        w.apply(preferences)
        let workers = (1...16).map { index in
          var chat = Self.chat("worker\(index)", "invoices", "Check invoice \(index)", .idle, Double(20 + index))
          chat.parentID = "dates"
          return chat
        }
        app.homeShell = ShellState(projects: projects, chats: [
          Self.chat("total", "invoices", "Correct the invoice total", .needsYou, 12, ask: "git commit"),
          Self.chat("dates", "invoices", "Add due dates to the PDF", .working, 3),
          Self.chat("texts", "website", "Write the page about prices", .idle, 180),
        ] + workers)
        app.homeShell?.groups = [.init(id: "dates", title: "Add due dates to the PDF", workerIDs: workers.map(\.id))]
        let peer = Computer(Destination(base: URL(string: "https://laptop.example")!, environmentID: "laptop", local: false), name: "Laptop")
        peer.facts.connected = false
        peer.receivedShell = true
        peer.shell = ShellState(projects: [projects[1]],
          chats: [Self.chat("mail", "website", "Shorten the reminder mail", .needsYou, 40, ask: "pnpm test mail")]).marked("laptop")
        app.computers = [peer]
        app.changeRecord("studio") { $0.name = "Studio" }
        app.refreshComputerMarks()
        app.mergeComputers()
        w.tabs = Tabs()
        w.open("texts")
        func shot(_ part: String) async throws {
          w.layoutSubtreeIfNeeded()
          try await Task.sleep(for: .milliseconds(400))
          w.layoutSubtreeIfNeeded()
          let rep = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(width * 2),
            pixelsHigh: Int(w.bounds.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
          rep.size = w.bounds.size
          w.cacheDisplay(in: w.bounds, to: rep)
          try #require(rep.representation(using: .png, properties: [:]))
            .write(to: root.appending(path: "\(style)-\(part)-\(Int(width)).png"))
        }
        try await shot("computers")
        w.presentSidebarUndo(.done, operations: [{}])
        try await shot("undo-open")
        w.toggleSidebar()
        try await shot("undo-closed")
        w.presentSidebarUndo(.removed("invoice-demo"), operations: [{}])
        try await shot("removed-closed")
        w.toggleSidebar()
        try await shot("removed-open")
        NativeStrings.choice = "de"
        w.update(w.shell)
        w.needsLayout = true
        try await shot("removed-german")
        if width == 900 {
          let before = w.shell
          var hidden = ShellState(projects: before.projects, chats: [])
          for index in hidden.projects.indices { hidden.projects[index].archivedAt = .now }
          w.sidebarUndo = nil
          w.sidebar.update(hidden, nil)
          try await shot("no-projects")
          w.sidebar.entries.first { $0.quickAction != nil }?.quickAction?()
          try await shot("removed-projects")
          w.sidebar.update(before, w.sidebar.active)
        }
        NativeStrings.choice = nil
        w.sidebarUndo = nil
        app.homeShell?.chats += (1...9).map { Self.chat("more\($0)", "website", "Check page \($0) of the site", .idle, Double(200 + $0)) }
        app.mergeComputers()
        #if !FOX_STORE
          app.crashNote = CrashNote(since: .now)
        #endif
        w.needsLayout = true
        window.setContentSize(NSSize(width: width, height: 520))
        try await shot("crowded")
        window.close()
      }
    }
  }

  @MainActor private static let answer = [
    LookFixture.user("u", "Where do the tax rates come from?"),
    ChatMessage(id: "a", role: .assistant, text: "The rates come from one table, `tax_rates`. Each country has one row for each year.",
      createdAt: LookFixture.start.addingTimeInterval(9)),
  ]
  @MainActor private static let request = [
    LookFixture.user("u", "The invoice shows 0.67 and the PDF shows 0.68. Please correct it."),
    ChatMessage(id: "a", role: .assistant, text: "Each line is now rounded before the sum, so the page and the PDF show **0.68**.",
      createdAt: LookFixture.start.addingTimeInterval(9)),
    LookFixture.approval("ask", "git commit -am \"Round each invoice line before the sum\"", at: 12, run: "r"),
  ]
}

private struct PictureCopies: FolderCopyKeeper {
  let files: Int
  func checkout(_ cwd: String) -> Checkout {
    Checkout(sourceControlProvider: nil, isRepo: true, hasPrimaryRemote: false, isDefaultRef: false, refName: "due-dates",
      workingTree: .init(files: (0..<files).map { .init(path: "f\($0)", insertions: 1, deletions: 0) },
        filesOmitted: false, rootPath: nil), pr: nil)
  }
  func chatsInFolder(_ path: String) -> [ChatID] { ["copy"] }
  func removesFolderCopies() -> Bool { false }
  func removeFolderCopy(_ path: String, of project: String) {}
}

@Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_SIDEBAR_COMPUTER_PICTURES"] != nil))
@MainActor func sidebarComputerPictures() async throws {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let root = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_SIDEBAR_COMPUTER_PICTURES"]))
  try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
  let chats = [
    sideChat("42", "Review the invoice", .needsYou),
    sideChat("43", "Update the customer portal", .working),
    sideChat(ComputerID.join("studio", "42"), "Check the login form", .done),
    sideChat(ComputerID.join("studio", "43"), "Draft release notes"),
  ]
  for (look, mode, width) in [("light", Mode.light, 1000.0), ("dark-compact", .dark, 800.0)] {
    let (w, window) = sideStage(chats, width: width)
    defer { window.close() }
    var appearance = w.p
    appearance.mode = mode
    if look == "dark-compact" { appearance.density = .compact }
    w.apply(appearance)
    w.sidebar.computerRows = {
      [
        .init(id: "", name: "MacBook", connected: true),
        .init(id: "studio", name: "Studio · studio.local", connected: false, lastSeen: .now.addingTimeInterval(-3600)),
      ]
    }
    w.sidebar.isReachable = { ComputerID.computer($0) == nil }
    w.sidebar.reconnectComputer = { _ in }
    w.sidebar.addComputer = {}
    func capture(_ name: String, view: NSView? = nil) async throws {
      let view = view ?? w.rail
      w.layoutSubtreeIfNeeded()
      view.layoutSubtreeIfNeeded()
      try await Task.sleep(for: .milliseconds(350))
      w.layoutSubtreeIfNeeded()
      view.layoutSubtreeIfNeeded()
      let rep = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
      view.cacheDisplay(in: view.bounds, to: rep)
      let data = try #require(rep.representation(using: .png, properties: [:]))
      try data.write(to: root.appending(path: look + "-" + name + ".png"))
    }
    w.updateSidebar()
    try await capture("computers")
    let menu = NSMenu()
    menu.chatAction("New chat here", enabled: false) {}
    menu.chatAction("Details") {}
    menu.chatAction("Reconnect") {}
    menu.chatAction("Remove…") {}
    menu.addItem(.separator())
    menu.chatAction("Move up") {}
    try await capture("computer-menu", view: WindowFrameMenu(menu, style: w.s, width: 220))
    w.sidebar.toggleComputer("studio")
    try await capture("computer-folded")
    w.changeList { $0.groupsByComputer = false }
    try await capture("computers-one-list")
  }
}

@Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_ONELIST_REVIEW_PICTURES"] != nil))
@MainActor func oneListReviewPictures() async throws {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let folder = try #require(ProcessInfo.processInfo.environment["FOX_ONELIST_REVIEW_PICTURES"])
  let root = URL(filePath: folder, directoryHint: .isDirectory)
  try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
  let names = ["Laptop", "Studio", "Desktop", "Office", "Workshop", "Notebook"]
  let titles = ["Review the invoice", "Check the login form", "Update the guide",
    "Draft release notes", "Review the charts", "Check the links"]

  func save(_ view: NSView, as name: String) throws {
    view.layoutSubtreeIfNeeded()
    let rep = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
    view.cacheDisplay(in: view.bounds, to: rep)
    try #require(rep.representation(using: .png, properties: [:]))
      .write(to: root.appending(path: name + ".png"))
  }

  for count in [1, 2, 6] {
    let computers = names.prefix(count).enumerated().map { index, name in
      SidebarComputerRow(id: index == 0 ? "" : "peer-\(index)", name: name,
        connected: index != 1 && index != 4, lastSeen: .now.addingTimeInterval(-3600))
    }
    let chats = computers.enumerated().map { index, computer in
      sideChat(ComputerID.join(computer.id.isEmpty ? nil : computer.id, "42"), titles[index],
        index == 0 ? .needsYou : .idle)
    }
    let (w, window) = sideStage(chats, width: 760)
    defer { window.close() }
    window.setContentSize(NSSize(width: 760, height: 940))
    w.tabs.sidebar = true
    w.overlay = w.compact
    w.needsLayout = true
    for (name, mode, look) in [("light", Mode.light, AppLook.standard), ("dark", .dark, .standard), ("terminal", .dark, .terminal)] {
      var preferences = w.p
      preferences.mode = mode
      preferences.appLook = look
      if count == 6 { preferences.density = .compact }
      w.apply(preferences)
      w.sidebar.computerRows = { computers }
      w.sidebar.isReachable = { id in
        computers.first { $0.id == (ComputerID.computer(id) ?? "") }?.connected == true
      }
      w.sidebar.reconnectComputer = { _ in }
      w.sidebar.addComputer = {}
      w.updateSidebar()
      try await Task.sleep(for: .milliseconds(250))
      #expect(!w.rail.isHidden)
      #expect(w.sidebar.entries.compactMap(\.computer).count == count)
      try save(w, as: "sidebar-\(name)-\(count)")
      let form = PairingForm(w.s, language: "en") { _, _ in }
      form.render()
      form.accept(names.prefix(count).enumerated().map { index, computer in
        NearbyComputer(id: "peer-\(index)", name: index == 1 ? names[0] : computer,
          address: "computer-\(index + 1).local:4010")
      })
      try save(try #require(form.dialog.panel.contentView), as: "add-\(name)-\(count)")
    }
  }
}
