import AppKit
import FoxTerm
import Testing

@testable import FoxKit
@testable import FoxMac

private struct WorkTerminal: TerminalSession {
  let title: String, text: String
  func events() -> AsyncThrowingStream<TerminalEvent, Error> {
    AsyncThrowingStream { continuation in
      continuation.yield(.snapshot(Data(text.replacingOccurrences(of: "\n", with: "\r\n").utf8)))
      continuation.yield(.title(title))
      continuation.finish()
    }
  }
  func write(_ bytes: Data) async throws {}
  func resize(_ size: TerminalSize) async throws {}

  static let tests = WorkTerminal(title: "Tests", text: """
    \u{1b}[34minvoices\u{1b}[0m % pnpm test total

     \u{1b}[32m✓\u{1b}[0m total.test.ts (6)
       \u{1b}[32m✓\u{1b}[0m adds the lines of an invoice
       \u{1b}[32m✓\u{1b}[0m takes the discount off before tax
       \u{1b}[32m✓\u{1b}[0m rounds each line to two digits
       \u{1b}[32m✓\u{1b}[0m keeps a credit note below zero
       \u{1b}[32m✓\u{1b}[0m reads the tax rate of the customer
       \u{1b}[32m✓\u{1b}[0m returns zero for an empty invoice

     Test Files  \u{1b}[32m1 passed\u{1b}[0m (1)
          Tests  \u{1b}[32m6 passed\u{1b}[0m (6)
       Duration  412ms

    \u{1b}[34minvoices\u{1b}[0m % 
    """)
  static let log = WorkTerminal(title: "Git log", text: """
    \u{1b}[34minvoices\u{1b}[0m % git log --oneline -7
    \u{1b}[33m4f1c2ab\u{1b}[0m Round each invoice line before the sum
    \u{1b}[33m9d03e71\u{1b}[0m Read the tax rate from the customer
    \u{1b}[33mb82a5c4\u{1b}[0m Show the due date on the invoice page
    \u{1b}[33m17e90fd\u{1b}[0m Send a reminder after fourteen days
    \u{1b}[33mc6640b8\u{1b}[0m Move the PDF footer into one file
    \u{1b}[33m0ae7d35\u{1b}[0m Test invoices without lines
    \u{1b}[33me219f60\u{1b}[0m Add the credit note number
    \u{1b}[34minvoices\u{1b}[0m % 
    """)
}

@MainActor private struct Work {
  static let start = Date.now.addingTimeInterval(-300)
  static let folder = "/work/invoices"
  static let run = "total-run"
  static let changes = [
    "src/total.ts": """
      diff --git a/src/total.ts b/src/total.ts
      --- a/src/total.ts
      +++ b/src/total.ts
      @@ -1,7 +1,8 @@
       import type { Invoice } from "./invoice";
       
       export function total(invoice: Invoice): number {
      -  const sum = invoice.lines.reduce((all, line) => all + line.price * line.count, 0);
      -  return Math.round(sum * (1 + invoice.taxRate) * 100) / 100;
      +  const cents = invoice.lines.map((line) => Math.round(line.price * line.count * 100));
      +  const sum = cents.reduce((all, line) => all + line, 0);
      +  return Math.round(sum * (1 + invoice.taxRate)) / 100;
       }
      """,
    "test/total.test.ts": """
      diff --git a/test/total.test.ts b/test/total.test.ts
      --- a/test/total.test.ts
      +++ b/test/total.test.ts
      @@ -12,3 +12,8 @@
       test("adds the lines of an invoice", () => {
         expect(total(invoice)).toBe(119);
       });
      +
      +test("rounds each line to two digits", () => {
      +  const lines = [{ price: 0.335, count: 1 }, { price: 0.335, count: 1 }];
      +  expect(total({ lines, taxRate: 0 })).toBe(0.68);
      +});
      """,
  ]

  static func text(_ id: String, _ text: String, at seconds: Double, commentary: Bool = false) -> ChatMessage {
    ChatMessage(id: id, role: .assistant, text: text, createdAt: start.addingTimeInterval(seconds), runID: run,
      assistantPhase: commentary ? "commentary" : nil)
  }
  static func edit(_ id: String, _ path: String, _ added: Int, _ removed: Int, at seconds: Double) -> ChatMessage {
    ChatMessage(id: id, role: .diff, text: path, createdAt: start.addingTimeInterval(seconds), additions: added,
      deletions: removed, runID: run, detail: .diff(path: folder + "/" + path, patch: changes[path] ?? ""))
  }
  static func approval(_ command: String, at seconds: Double) -> ChatMessage {
    ChatMessage(id: "ask", role: .question, text: "Run the command?", createdAt: start.addingTimeInterval(seconds),
      requestKind: "command", directory: folder, requestID: "ask", runID: run, state: .waiting,
      detail: .approval(prompt: "Run the command?", command: command, choices: [
        .init(decision: .accept, label: "Approve", warning: nil, scope: nil),
        .init(decision: .acceptForSession, label: "Allow for this chat", warning: nil, scope: nil),
        .init(decision: .decline, label: "Decline", warning: nil, scope: nil),
      ], decision: nil))
  }

  static func steps() -> [ChatMessage] {
    [
      LookFixture.user("prompt", "An invoice with two lines of 0.335 shows 0.67 and not 0.68. Find out why and correct it.", run: run),
      text("plan", "The sum is rounded once at the end. I round each line first, as the PDF does.", at: 2, commentary: true),
      LookFixture.command("c1", "rg \"total(\" src", at: 4, run: run, output: "src/total.ts\nsrc/pdf.ts"),
      LookFixture.command("c2", "pnpm test total", at: 7, run: run, output: "expected 0.67 to be 0.68", exit: 1, state: .failed, duration: 3),
      edit("e1", "src/total.ts", 3, 2, at: 12),
      edit("e2", "test/total.test.ts", 5, 0, at: 15),
      LookFixture.command("c3", "pnpm test total", at: 18, run: run, output: "6 passed", duration: 3),
    ]
  }
  static func request() -> [ChatMessage] {
    steps() + [
      text("answer", "Each line is now rounded before the sum, so the page and the PDF show **0.68**. All six tests pass.", at: 23),
      approval("git commit -am \"Round each invoice line before the sum\"", at: 25),
    ]
  }
  static func answer() -> [ChatMessage] {
    steps() + [text("answer", """
      ## The total now matches the PDF

      `total.ts` rounded only the sum. The PDF rounds every line, so two lines of 0.335 differed by one cent.

      - Each line is rounded to cents before the sum.
      - The tax is added once, to the sum of the lines.

      | Invoice | Before | Now |
      | --- | ---: | ---: |
      | Two lines of 0.335 | 0.67 | 0.68 |
      | Ten lines of 1.005 | 10.05 | 10.10 |
      | Credit note of 40.00 | -40.00 | -40.00 |

      ```typescript
      export function total(invoice: Invoice): number {
        const cents = invoice.lines.map((line) => Math.round(line.price * line.count * 100));
        const sum = cents.reduce((all, line) => all + line, 0);
        return Math.round(sum * (1 + invoice.taxRate)) / 100;
      }
      ```

      The six tests of `total.test.ts` pass. Older invoices keep their saved total.
      """, at: 24)]
  }
  static func question() -> ChatMessage {
    ChatMessage(id: "question", role: .question, text: "Which invoices should change?", createdAt: .now, requestID: "which",
      state: .waiting, detail: .questions([.init(id: "which", text: "Which invoices should change?", choices: [
        .init(label: "Only new invoices", value: "new", description: "Sent invoices keep the total that the customer saw."),
        .init(label: "Open and new invoices", value: "open", description: "Drafts and unpaid invoices get the new total."),
      ], allowsText: true, multiple: false)]))
  }
  static func laptop() -> [ChatMessage] {
    let run = "retry-run"
    return [
      LookFixture.user("l1", "The webhook of the payment provider sometimes arrives twice. Can we book it only once?", run: run),
      LookFixture.command("l2", "rg \"payment.succeeded\" src", at: 3, run: run, output: "src/webhooks/payment.ts"),
      LookFixture.command("l3", "pnpm test webhooks", at: 9, run: run, output: "14 passed", duration: 4),
      ChatMessage(id: "l4", role: .assistant, text: """
        Yes. The handler now saves the event number with the booking, in one transaction. A second delivery finds the number and answers with 200 without a new booking.

        I added a test that sends the same event twice. All 14 webhook tests pass.
        """, createdAt: start.addingTimeInterval(16), runID: run),
    ]
  }

  static func projects() -> [Project] {
    func icon(_ color: String, _ text: String) -> JSONValue {
      .object(["kind": .string("monogram"), "color": .string(color), "text": .string(text)])
    }
    return [Project(id: "invoices", name: "invoices", path: folder, projectIcon: icon("blue", "IN")),
      Project(id: "billing", name: "billing-api", path: "/work/billing-api", projectIcon: icon("amber", "BA"))]
  }
  static func chat(_ id: String, _ project: String, _ title: String, _ status: ChatStatus, _ minutes: Double,
    ask: String? = nil, claude: Bool = false) -> Chat {
    Chat(id: id, projectID: project, title: title, status: status, updatedAt: Date.now.addingTimeInterval(-60 * minutes),
      model: FoxModel(instanceId: claude ? "claudeAgent" : "codex", model: claude ? "claude-opus-4-6" : "gpt-5.4"),
      pendingSummary: ask, unread: status == .done, pendingRequestKind: ask.map { $0.hasSuffix("?") ? "user_input" : "command" })
  }
  static func studio(asking: Bool) -> [Chat] {
    [
      chat("total", "invoices", "Correct the invoice total", asking ? .needsYou : .idle, 1, ask: asking ? "git commit" : nil),
      chat("dates", "invoices", "Add due dates to the PDF", .working, 3, claude: true),
      chat("export", "billing", "Export bookings as CSV", .done, 14),
      chat("rates", "billing", "Read tax rates per country", .idle, 65, claude: true),
      chat("texts", "invoices", "Shorten the reminder mail", .idle, 180),
    ]
  }
  static let laptopChats = [
    chat("webhook", "billing", "Book each payment once", .done, 6, claude: true),
    chat("login", "billing", "Speed up the login query", .working, 9),
  ]
}

/// Draws whole windows with sample company work into files. No window is shown.
@Suite(.serialized) struct WindowPictures {
  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_WINDOW_PICTURES"] != nil))
  @MainActor func capture() async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let env = ProcessInfo.processInfo.environment
    let root = URL(filePath: try #require(env["FOX_WINDOW_PICTURES"]))
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    func list(_ key: String, _ standard: String) -> [String] { (env[key] ?? standard).split(separator: ",").map(String.init) }
    let only = env["FOX_WINDOW_ONLY"].map { Set($0.split(separator: ",").map(String.init)) }
    let widths = list("FOX_WINDOW_WIDTHS", "1203").compactMap { Double($0) }
    func wants(_ name: String) -> Bool { only?.contains(name) ?? true }
    let providers = try JSONDecoder().decode([Provider].self, from: Data("""
      [{"status":"ready","instanceId":"codex","driver":"codex","displayName":"Codex","models":[{"slug":"gpt-5.4","name":"GPT-5.4"}],
        "usageLimits":{"windows":[{"label":"5 hours","usedPercent":38},{"label":"Week","usedPercent":61}]}},
       {"status":"ready","instanceId":"claudeAgent","driver":"claudeAgent","displayName":"Claude",
        "models":[{"slug":"claude-opus-4-6","name":"Claude Opus 4.6"}],
        "usageLimits":{"windows":[{"label":"5 hours","usedPercent":22},{"label":"Week","usedPercent":47}]}}]
      """.utf8))

    for style in list("FOX_WINDOW_STYLES", "dark,light") {
      var preferences = Preferences()
      preferences.boringSidebarEnabled = false
      preferences.sidebarAgentsByState = true
      preferences.mode = style.hasSuffix("light") || style == "paper" ? .light : .dark
      if let label = ["paper": "Paper", "hacker": "Hacker", "nord": "Nord"][style] {
        preferences.look = try #require(Look.allCases.first { $0.label == label }, "\(Look.allCases.map(\.label))")
      }
      if style.hasPrefix("terminal") { preferences.appLook = .terminal }

      for width in widths {
        let height: Double = width > 1600 ? 1080 : width < 600 ? 760 : 780
        func stage(asking: Bool = false, laptop: Bool = false, empty: Bool = false) throws -> (Application, NSWindow) {
          let window = LookFixture.Window(contentRect: NSRect(x: 0, y: 0, width: width, height: height),
            styleMask: [.titled, .fullSizeContentView, .closable, .resizable], backing: .buffered, defer: false)
          window.isReleasedWhenClosed = false
          let app = Application(server: WorkspacePictureServer(patches: Work.changes), live: false, window: window)
          let w = app.workspace
          w.serverInfo = .init(name: "Studio", version: "2", environmentID: "studio")
          w.providers = providers
          w.connected = true
          w.permissions = ["orchestration:operate", "filesystem:read", "terminal:operate", "preview:operate", "settings:write"]
          w.apply(preferences)
          if empty { w.update(ShellState()); return (app, window) }
          app.homeShell = ShellState(projects: Work.projects(), chats: Work.studio(asking: asking))
          if laptop {
            let peer = Computer(Destination(base: URL(string: "https://laptop.example")!, environmentID: "laptop", local: false), name: "Laptop")
            peer.facts.connected = true
            peer.facts.providers = providers
            peer.facts.permissions = w.permissions
            peer.state = .ready(.init(name: "Laptop", version: "2", environmentID: "laptop"))
            peer.receivedShell = true
            peer.shell = ShellState(projects: [Work.projects()[1]], chats: Work.laptopChats).marked("laptop")
            app.computers = [peer]
            app.changeRecord("studio") { $0.name = "Studio" }
            app.refreshComputerMarks()
          }
          app.mergeComputers()
          w.tabs = Tabs()
          return (app, window)
        }
        func shot(_ name: String, _ w: NSView) async throws {
          w.layoutSubtreeIfNeeded()
          try await Task.sleep(for: .milliseconds(350))
          w.layoutSubtreeIfNeeded()
          let rep = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(w.bounds.width * 2),
            pixelsHigh: Int(w.bounds.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
            isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
          rep.size = w.bounds.size
          w.cacheDisplay(in: w.bounds, to: rep)
          NSGraphicsContext.saveGraphicsState()
          NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
          for case let terminal as TerminalView in lookViews(w) where !terminal.isHiddenOrHasHiddenAncestor {
            guard let image = terminal.offscreenBitmap() else { continue }
            var rect = terminal.convert(terminal.bounds, to: w)
            if w.isFlipped { rect.origin.y = w.bounds.height - rect.maxY }
            NSImage(cgImage: image, size: rect.size).draw(in: rect)
          }
          NSGraphicsContext.restoreGraphicsState()
          try #require(rep.representation(using: .png, properties: [:]))
            .write(to: root.appending(path: "\(style)-\(name)-\(Int(width)).png"))
        }
        func open(_ app: Application, _ id: String, _ rows: [ChatMessage], working: Bool = false,
          permission: String = "approval-required") throws {
          let w = app.workspace
          if w.tabs.containing(.chat(id)) == nil {
            w.tabs.active = w.tabs.open(id)
            w.displayTab()
          }
          try show(app, id, rows, working: working, permission: permission)
        }
        func show(_ app: Application, _ id: String, _ rows: [ChatMessage], working: Bool = false,
          permission: String = "approval-required") throws {
          let w = app.workspace
          w.layoutSubtreeIfNeeded()
          let chat = try #require(w.panes[.chat(id)]?.content as? Conversation)
          chat.existingCheckout = try JSONDecoder().decode(ComposerCheckout.self,
            from: Data(#"{"branch":"main","runtimeMode":"\#(permission)"}"#.utf8))
          chat.working = working
          chat.activeRunID = working ? rows.last?.runID : nil
          chat.acceptChatUpdate(.snapshot(rows))
          chat.refresh()
          w.layoutSubtreeIfNeeded()
          chat.transcript.scrollToEnd()
          w.layoutSubtreeIfNeeded()
        }
        func terminals(_ app: Application, chat: String) async throws {
          let w = app.workspace
          let first = Pane.terminal(chat, "tests"), second = Pane.terminal(chat, "log")
          w.terminals = try JSONDecoder().decode([TerminalInfo].self, from: JSONSerialization.data(withJSONObject:
            [("tests", "Tests"), ("log", "Git log")].map {
              ["threadId": chat, "terminalId": $0.0, "cwd": Work.folder, "label": $0.1, "status": "running"]
            }))
          let tab = try #require(w.tabs.active)
          w.tabs.replace(tab, with: .split(UUID(), false, 0.56, .pane(.chat(chat)),
            .split(UUID(), true, 0.52, .pane(first), .pane(second))))
          w.displayTab()
          w.layoutSubtreeIfNeeded()
          for (pane, text) in [(first, WorkTerminal.tests), (second, .log)] {
            let view = try #require(w.panes[pane]?.content as? TerminalView)
            view.connect(text)
            for _ in 0..<60 where view.offscreenBitmap() == nil { try await Task.sleep(for: .milliseconds(50)) }
          }
          try await Task.sleep(for: .milliseconds(300))
        }

        if wants("tour-find") {
          let (app, window) = try stage()
          defer { window.close() }
          let defaults = try #require(UserDefaults(suiteName: UUID().uuidString))
          let tour = Tour(app, defaults)
          tour.progress.walk = .changes
          tour.walkOn()
          for _ in 0..<4 { tour.guide?.tick(); app.workspace.layoutSubtreeIfNeeded() }
          try await shot("tour-find", app.workspace)
          tour.escape()
        }
        if wants("tour-start") {
          let (app, window) = try stage()
          defer { window.close() }
          let defaults = try #require(UserDefaults(suiteName: UUID().uuidString))
          let tour = Tour(app, defaults)
          tour.startWalk()
          try await shot("tour-start", try #require(tour.page))
          tour.escape()
        }
        if wants("chat-settings") {
          let fixture = try SettingsPagesFixture(preferences)
          fixture.settings.frame.size.width = CGFloat(width)
          await fixture.open(.chat)
          try await shot("chat-settings", fixture.settings)
        }
        if wants("tour-look") {
          let (app, window) = try stage()
          defer { window.close() }
          let fixture = try SettingsPagesFixture(preferences)
          let defaults = try #require(UserDefaults(suiteName: UUID().uuidString))
          let tour = Tour(app, defaults)
          window.contentView = fixture.settings
          fixture.settings.frame = NSRect(origin: .zero, size: window.contentLayoutRect.size)
          tour.settings = { page, row in
            fixture.settings.select(page, target: row)
            return fixture.settings
          }
          let card = try #require(tour.cards.first { $0.id == "look" })
          for i in card.steps.indices {
            await fixture.open(.appearance)
            tour.open(card, at: i)
            for _ in 0..<3 { tour.guide?.tick(); fixture.settings.layoutSubtreeIfNeeded() }
            try await shot("tour-look-\(i + 1)", fixture.settings)
          }
          tour.escape()
        }
        if wants("control-fox") {
          let fixture = try SettingsPagesFixture(preferences)
          let sheet = ControlFoxSheet(fixture.workspace.s, width: min(500, CGFloat(width) - 20),
            server: fixture.host, address: "https://fox.example", mayChange: true, enabled: true, privateDetails: false)
          sheet.show(try controlFoxSampleAccess())
          try await shot("control-fox", try #require(sheet.dialog.panel.contentView))
        }
        if wants("control-fox-off") {
          let fixture = try SettingsPagesFixture(preferences)
          let sheet = ControlFoxSheet(fixture.workspace.s, width: min(500, CGFloat(width) - 20),
            server: fixture.host, address: "https://fox.example", mayChange: true, enabled: false, privateDetails: false)
          sheet.show(try controlFoxSampleAccess())
          try await shot("control-fox-off", try #require(sheet.dialog.panel.contentView))
        }
        if wants("start") {
          let (app, window) = try stage(empty: true)
          #if FOX_STORE
            let view = StoreWelcome(app.workspace.s)
          #else
            let view = Welcome(app.workspace.s)
            view.appearance = app.workspace.appearance
          #endif
          window.contentView = view
          try await shot("start", view)
          window.close()
        }
        if wants("empty") {
          let (app, window) = try stage(empty: true)
          app.workspace.closeTabs(app.workspace.tabs.ids)
          try await shot("empty", app.workspace)
          window.close()
        }
        if wants("new") {
          let (app, window) = try stage()
          app.workspace.newChat("invoices")
          app.workspace.layoutSubtreeIfNeeded()
          await app.workspace.primary?.draftBranchTask?.value
          app.workspace.primary?.draftBranchName = "main"
          app.workspace.primary?.refresh()
          try await shot("new", app.workspace)
          window.close()
        }
        if wants("project") || wants("free") || wants("race") {
          let (app, window) = try stage()
          let w = app.workspace
          w.scratchRoot = "/sample/no-project"
          w.permissions.insert("source-control:write")
          w.newChat("invoices")
          w.layoutSubtreeIfNeeded()
          let chat = try #require(w.primary)
          await chat.draftBranchTask?.value
          chat.draftBranchName = "main"
          chat.refresh()
          if wants("project") {
            chat.showDraftProjects()
            try await shot("project", w)
            chat.closeDraftFloatingMenu()
          }
          if wants("race") {
            chat.showDraftRace()
            try await shot("race", w)
            chat.closeDraftFloatingMenu()
          }
          if wants("free") {
            chat.draft.newChat?.projectID = nil
            w.needsLayout = true
            chat.refresh()
            try await shot("unset", w)
            chat.draft.newChat?.projectID = "scratch"
            chat.draft.newChat?.scratch = true
            w.needsLayout = true
            chat.refresh()
            try await shot("free", w)
          }
          window.close()
        }
        if wants("long") {
          let (app, window) = try stage()
          try open(app, "total", (0..<12).flatMap { turn in
            Work.answer().map { row in
              ChatMessage(id: "\(turn)-\(row.id)", role: row.role, text: row.text,
                createdAt: row.createdAt.addingTimeInterval(Double(turn) * 60), additions: row.additions,
                deletions: row.deletions, duration: row.duration, isCommand: row.isCommand,
                runID: "\(turn)-run", state: row.state, detail: row.detail, assistantPhase: row.assistantPhase)
            }
          })
          try await shot("long", app.workspace)
          let chat = try #require(app.workspace.focused)
          chat.transcript.scrollToStart()
          try await shot("long-start", app.workspace)
          window.close()
        }
        if wants("list") {
          let (app, window) = try stage(laptop: true)
          try open(app, "total", Work.answer())
          if app.workspace.compact { app.workspace.toggleSidebar() }
          try await shot("list", app.workspace)
          window.close()
        }
        #if !FOX_STORE
          if wants("paired") {
            let (app, window) = try stage(laptop: true)
            let library = WorkLibrary(app.workspace, .paired)
            window.setContentSize(NSSize(width: min(width, 620), height: 590))
            window.contentView = library
            library.rows.clear()
            library.showPairedNeeds(try JSONDecoder().decode([PairedAttentionSource].self, from: Data(#"""
              [{"environmentId":"laptop","label":"Laptop","status":"ready","threads":[
                {"threadId":"webhook","title":"Book each payment once"},{"threadId":"login","title":"Speed up the login query","failed":true}]},
               {"environmentId":"mini","label":"Office Mac mini","status":"limited","threads":[]},
               {"environmentId":"old","label":"Old laptop","status":"unavailable","threads":[]}]
              """#.utf8)), groups: nil)
            try await shot("paired", library)
            library.rows.clear()
            library.showPairedNeeds([], groups: try JSONDecoder().decode(WorkGroups.self, from: Data(#"{"swarms":[],"running":0,"limit":4}"#.utf8)))
            try await shot("paired-none", library)
            window.close()
          }
        #endif
        if wants("answer") || wants("search") || wants("settings") || wants("changes") {
          let (app, window) = try stage()
          let w = app.workspace
          try open(app, "total", Work.answer())
          if wants("answer") { try await shot("answer", w) }
          if wants("search") {
            w.showCommandPalette()
            w.palette?.field.stringValue = "invoice"
            w.palette.map { $0.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification, object: $0.field)) }
            try await Task.sleep(for: .milliseconds(400))
            try await shot("search", w)
            w.hidePalette()
          }
          if wants("changes") {
            w.inspectChanges()
            let inspector = try #require(w.inspector)
            await inspector.loadTask?.value
            for task in inspector.inlineTasks.values { await task.value }
            w.layoutSubtreeIfNeeded()
            (w.panes[.chat("total")]?.content as? Conversation)?.transcript.scrollToEnd()
            try await shot("changes", w)
          }
          if wants("settings") {
            let settings = Settings(w)
            settings.frame = NSRect(x: 0, y: 0, width: min(width, 1080), height: 760)
            window.contentView = settings
            settings.select(.general)
            try await Task.sleep(for: .milliseconds(200))
            try await shot("settings", settings)
          }
          window.close()
        }
        if wants("working") {
          let (app, window) = try stage()
          try open(app, "total", Array(Work.steps().dropLast()) + [
            LookFixture.command("live", "pnpm test total", at: 18, run: Work.run, exit: nil, state: .running),
          ], working: true)
          try await shot("working", app.workspace)
          window.close()
        }
        if wants("request") {
          let (app, window) = try stage(asking: true)
          for id in style.hasPrefix("terminal") ? [] : ["export"] { _ = app.workspace.tabs.open(id) }
          try open(app, "total", Work.request(), working: true)
          try await shot("request", app.workspace)
          window.close()
        }
        if wants("question") {
          let (app, window) = try stage()
          try open(app, "total", Work.answer() + [Work.question()], working: true)
          try await shot("question", app.workspace)
          window.close()
        }
        if wants("panes") {
          let (app, window) = try stage()
          try open(app, "total", Work.answer())
          try await terminals(app, chat: "total")
          try show(app, "total", Work.answer())
          try await shot("panes", app.workspace)
          window.close()
        }
        if wants("computers") || wants("offline") {
          let (app, window) = try stage(laptop: true)
          let far = ComputerID.join("laptop", "webhook")
          try open(app, "total", Work.steps() + [Work.request()[7]])
          app.workspace.showPanel(.chat(far))
          try show(app, "total", Work.steps() + [Work.request()[7]])
          try show(app, far, Work.laptop())
          if wants("computers") { try await shot("computers", app.workspace) }
          if wants("offline") {
            app.computers[0].facts.connected = false
            app.computers[0].state = .waiting(retryAt: .distantFuture)
            app.refreshComputerMarks()
            app.mergeComputers()
            app.workspace.tabs.active = app.workspace.tabs.open(far)
            app.workspace.displayTab()
            app.computersChanged()
            app.workspace.layoutSubtreeIfNeeded()
            try await shot("offline", app.workspace)
          }
          window.close()
        }
      }
    }
  }
}
