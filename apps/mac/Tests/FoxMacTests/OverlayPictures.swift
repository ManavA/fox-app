import AppKit
@testable import FoxKit
import Testing

@testable import FoxMac

@MainActor @Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["FOX_OVERLAY_PICTURES"] != nil))
struct OverlayPictures {
  static let looks: [(String, String, Mode)] = [
    ("fox-default", "dark", .dark), ("fox-default", "light", .light), ("fox-nord", "nord", .dark),
    ("fox-hacker", "hacker", .dark), ("fox-paper", "paper", .light), ("fox-default", "terminal", .dark),
    ("fox-default", "de", .light), ("fox-default", "ja", .dark), ("fox-default", "ru", .light),
  ]

  static func picture(_ view: NSView) throws -> NSBitmapImageRep {
    view.layoutSubtreeIfNeeded()
    let size = view.bounds.size
    let image = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width * 2),
      pixelsHigh: Int(size.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
      colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 32))
    image.size = size
    view.cacheDisplay(in: view.bounds, to: image)
    return image
  }

  static func save(_ image: NSBitmapImageRep, to file: URL) throws {
    try #require(image.representation(using: .png, properties: [:])).write(to: file)
  }

  static func laid(_ front: NSBitmapImageRep, over back: NSBitmapImageRep) throws -> NSBitmapImageRep {
    let context = try #require(NSGraphicsContext(bitmapImageRep: back))
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = context
    front.draw(in: NSRect(x: floor((back.size.width - front.size.width) / 2),
      y: back.size.height - front.size.height - 60, width: front.size.width, height: front.size.height),
      from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: false, hints: nil)
    NSGraphicsContext.restoreGraphicsState()
    return back
  }

  @Test func overlays() async throws {
    let environment = ProcessInfo.processInfo.environment
    let folder = URL(filePath: try #require(environment["FOX_OVERLAY_PICTURES"]))
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    UserDefaults.standard.setVolatileDomain(["AppleShowScrollBars": "Always"], forName: UserDefaults.argumentDomain)
    print("scrollers", NSScroller.preferredScrollerStyle.rawValue)
    let wanted = environment["FOX_OVERLAY_LOOKS"]?.split(separator: ",").map(String.init)
    for (theme, name, mode) in Self.looks where wanted?.contains(name) != false {
      NativeStrings.choice = NativeStrings.languages.contains(name) ? name : nil
      defer { NativeStrings.choice = nil }
      let stage = try await PageStage(size: NSSize(width: 1203, height: 800))
      defer { stage.end() }
      let w = stage.w
      var preferences = w.p
      preferences.look = try #require(Look(rawValue: theme))
      preferences.mode = mode
      if name == "terminal" { preferences.appLook = .terminal }
      w.apply(preferences)
      func shot(_ page: String) throws {
        try Self.save(try Self.picture(w), to: folder.appending(path: "\(page)-\(name).png"))
      }
      func dialogShot(_ page: String, _ panel: NSView) throws {
        try Self.save(try Self.laid(try Self.picture(panel), over: try Self.picture(w)),
          to: folder.appending(path: "\(page)-\(name).png"))
      }
      try shot("rest")
      w.showCommandPalette()
      try shot("palette")
      w.palette?.field.stringValue = "settings"
      w.palette?.filter()
      try shot("palette-find")
      w.hidePalette()
      try await projects(w, shot: shot)
      try models(w, shot: shot)
      try await menus(w, shot: shot, panel: dialogShot)
      let dialog = GeneralDialog.confirmation(w.s, title: said("Delete “%1$@”?", "Fix the distance function"),
        message: Workspace.deleteWords(1), action: "Delete", destructive: true) {}
      try dialogShot("delete", try #require(dialog.panel.contentView))
      let archive = GeneralDialog.confirmation(w.s, title: said("Archive %1$@ chats?", "3"), message: "", action: "Archive") {}
      try dialogShot("archive", try #require(archive.panel.contentView))
      try questions(w, panel: dialogShot)
      try dialogShot("quit", try #require(quitDialog(w.s, work: QuitWork(agents: ["Fix the distance function", "Check the hut list"], terminals: ["Server"])) { _, _ in }.panel.contentView))
    }
  }

  private func questions(_ w: Workspace, panel: (String, NSView) throws -> Void) throws {
    func save(_ name: String, _ dialog: GeneralDialog?) throws {
      guard let dialog else { return }
      dialog.layout()
      try panel("ask-" + name, try #require(dialog.panel.contentView))
    }
    let s = w.s
    try save("control", EngineAnswers.approval(s) { _ in })
    try save("connect", GeneralDialog.consent(s, title: said("Connect to %1$@?", "studio"),
      message: "http://studio:3773\n\n" + NativeStrings.text(PlainAddress.warning), allow: "Allow and Connect") { _ in })
    try save("paste", GeneralDialog.paste(s, text: "git status\nswift test --filter Distance\n", canEdit: true) { _ in })
    let question = Question(id: "one", text: "Which trails should the map show?",
      choices: ["All trails", "Marked trails", "Only the loop"].map { .init(label: $0, value: $0, description: nil) }, allowsText: true, multiple: true)
    try save("question", try #require(w.focused).questionDialog(question, message: said("Question %1$@ of %2$@", "1", "2"),
      existing: ["Marked trails"], buttons: [("Cancel", .cancel), ("Dismiss questions", .plain), ("Next", .primary)]) { _, _, _ in })
    let form = SettingsForm(s, title: "Save as skill", verb: "Save skill")
    form.note("A skill tells agents how to do this kind of work again. Nothing is saved until you press Save skill.")
    form.field("Name", value: "release-notes")
    form.multiline("When agents use it", value: "Before a release").scrollRangeToVisible(NSRange())
    form.multiline("Instructions", value: "Read the commits and write short notes.").scrollRangeToVisible(NSRange())
    form.finish { nil }
    try save("skill", form.dialog)
    let rows = SidebarAppearanceEditor(s, layout: AppearanceSidebarRows())
    try save("rows", rows.dialog)
  }

  private func projects(_ w: Workspace, shot: (String) throws -> Void) async throws {
    let project = Project(id: "trail", name: "trail-map", path: "/Users/sam/code/trail-map")
    let actions = DraftProjectDialogActions(root: { "/Users/sam/code" }, create: { _ in (project, nil) },
      clone: { _, _, _ in project }, pick: { _, _ in }, add: { _ in project }, folders: { _ in
        ServerFolders(parentPath: "/Users/sam/code", entries: ["atlas", "field-notes", "trail-map", ".cache"].map {
          ServerFolder(name: $0, fullPath: "/Users/sam/code/" + $0)
        })
      }, found: { [
        .init(title: "atlas", path: "/Users/sam/code/atlas"), .init(title: "field-notes", path: "/Users/sam/code/field-notes"),
        .init(title: "invoices", path: "/Users/sam/clients/northern-ridge/accounting/2026/invoices"),
      ] }, importWork: {}, browse: { _, _ in })
    let dialog = DraftProjectDialog(style: w.s, actions: actions, root: "/Users/sam/code",
      machines: [.init(label: "This Mac", actions: actions, local: true), .init(label: "Studio", actions: actions)])
    w.addSubview(dialog)
    dialog.frame = w.bounds
    try shot("project")
    pageViews(dialog).compactMap { $0 as? OverlayAction }.first { $0.row.title.stringValue == NativeStrings.text("Find projects used with agents…") }?.invoke()
    try await settle { dialog.rowTitles.contains("atlas") }
    try shot("project-found")
    dialog.open(.start, input: "~/code/")
    await dialog.foldersListed()
    try shot("project-existing")
    dialog.open(.repository, input: "sample/field-notes")
    try shot("project-clone")
    dialog.runPrimary()
    try shot("project-destination")
    dialog.removeFromSuperview()
  }

  private func models(_ w: Workspace, shot: (String) throws -> Void) throws {
    func models(_ names: [String]) -> String {
      names.enumerated().map { index, name in
        #"{"slug":"\#(name)","name":"\#(name)","description":"\#(index == 0 ? "Complex work across many files" : "Fast everyday work")","#
          + #""capabilities":{"optionDescriptors":[{"id":"reasoningEffort","label":"Reasoning","type":"select","currentValue":"low","options":["#
          + #"{"id":"low","label":"Low"},{"id":"medium","label":"Medium"},{"id":"high","label":"High"}\#(index == 1 ? "" : #",{"id":"xhigh","label":"Extra High"},{"id":"max","label":"Max"}"#)]},"#
          + #"{"id":"serviceTier","label":"Service Tier","type":"select","currentValue":"default","options":["#
          + #"{"id":"default","label":"Standard"},{"id":"fast","label":"Fast","description":"Faster, higher usage"}]}]}}"#
      }.joined(separator: ",")
    }
    let off = ["cursor", "opencode", "copilot", "antigravity", "grok", "kiro", "meta", "custom"].map {
      #"{"instanceId":"\#($0)","driver":"\#($0)","displayName":"\#($0)","auth":{"status":"unauthenticated"},"models":[]}"#
    }
    let gpt = ["GPT-6.3-Astra", "GPT-6.2-Sol", "GPT-6.1 Terra", "GPT-6-Luna", "GPT-5.9", "GPT-5.8 mini", "GPT-5.7"]
    let json = "[" + ([#"{"instanceId":"codex","driver":"codex","displayName":"Codex","models":[\#(models(gpt))]}"#,
      #"{"instanceId":"claude","driver":"claudeAgent","displayName":"Claude","models":[\#(models(["Opus", "Sonnet"])),\#(models(["Haiku"]).replacingOccurrences(of: "serviceTier", with: "tone").replacingOccurrences(of: "Service Tier", with: "Tone").replacingOccurrences(of: "Standard", with: "Plain").replacingOccurrences(of: "\"Fast\"", with: "\"Warm\""))]}"#] + off)
      .joined(separator: ",") + "]"
    let providers = try JSONDecoder().decode([Provider].self, from: Data(json.utf8))
    w.providers = providers
    w.newChat()
    let chat = try #require(w.focused)
    chat.online = true
    chat.configureModels(providers, .init(instanceId: "codex", model: "GPT-6.3-Astra"))
    w.layoutSubtreeIfNeeded()
    chat.showModelMenu()
    w.layoutSubtreeIfNeeded()
    RunLoop.main.run(until: .now + 0.1)
    try shot("models")
    chat.modelPopover?.close()
    chat.configureModels(providers, FoxModel(instanceId: "codex", model: "GPT-6.3-Astra").setting("serviceTier", to: .choice("fast")))
    chat.showModelMenu()
    w.layoutSubtreeIfNeeded()
    RunLoop.main.run(until: .now + 0.1)
    try shot("models-fast")
    chat.modelPopover?.close()
    chat.configureModels(providers, .init(instanceId: "claude", model: "Haiku"))
    chat.showModelMenu()
    w.layoutSubtreeIfNeeded()
    RunLoop.main.run(until: .now + 0.1)
    try shot("models-standard-only")
    chat.modelPopover?.close()
    chat.configureModels(providers, .init(instanceId: "codex", model: "GPT-6.2-Sol"))
    w.p.recentModels = [FoxModel.pickerKey("claude", "Opus"), FoxModel.pickerKey("codex", "GPT-6.1 Terra")]
    chat.showModelMenu()
    w.layoutSubtreeIfNeeded()
    RunLoop.main.run(until: .now + 0.1)
    try shot("models-recent")
    chat.modelPopover?.close()
  }

  private func menus(_ w: Workspace, shot: (String) throws -> Void, panel: (String, NSView) throws -> Void) async throws {
    let chat = try #require(w.focused)
    let trail = Project(id: "trail", name: "trail-map", path: "/Users/sam/code/trail-map")
    let notes = Project(id: "notes", name: "field-notes", path: "/Users/sam/code/field-notes")
    chat.draftBranchName = "main"
    chat.draftBranches = .ready(try JSONDecoder().decode([Branch].self, from: Data(#"""
      [{"name":"main","current":true},{"name":"feature/distance","current":false},
       {"name":"field-notes","current":false,"worktreePath":"/sample/field-notes"}]
      """#.utf8)))
    func shown(_ name: String, _ controller: NSViewController, _ anchor: NSView, _ place: DraftFloatingMenu.Placement) throws {
      chat.showDraftFloatingMenu(controller, anchor: anchor, placement: place)
      w.layoutSubtreeIfNeeded()
      try shot(name)
      chat.closeDraftFloatingMenu()
    }
    let picker = DraftProjectPicker(chat.s, rows: [trail, notes].map {
      .init(id: $0.id, title: $0.name, path: $0.path, computer: "This computer", pinned: $0.id == trail.id,
        image: ProjectMark.image($0, style: chat.s))
    }, selected: notes.id, select: { _ in }, pin: { _ in nil }, create: { _ in }, open: {}, scratch: {})
    try shown("menu-project", picker, chat.heroProject, .project)
    try shown("menu-branch", chat.makeDraftBranchPicker(), chat.branch, .trailing)
    let permissions = NSViewController()
    permissions.view = chat.makeDraftPermissions()
    try shown("menu-permissions", permissions, chat.permission, .trailing)
    try panel("menu-filter", WindowFrameMenu(w.sidebarFilterMenu(), style: w.s, width: 280, searchProjects: true))
    w.connected = true
    w.permissions = ["orchestration:operate", "source-control:write", "terminal:operate"]
    chat.showDraftRace()
    w.layoutSubtreeIfNeeded()
    try await Task.sleep(for: .milliseconds(50))
    try shot("race")
    chat.closeDraftFloatingMenu()
    chat.addSubview(chat.suggestions)
    chat.suggestions.show(["/clear", "/model", "/review", "@Sources/Distance.swift"],
      descriptions: ["/clear": "Start with fresh context", "/model": "Choose a model", "/review": "Review the changes"])
    chat.layoutSubtreeIfNeeded()
    try shot("suggestions")
    chat.suggestions.show([])
    w.report("Could not reach Studio. Check that it is on.")
    w.notice.offer([("Try again", {})])
    w.layoutSubtreeIfNeeded()
    try shot("notice")
    w.report("")
    w.showWorkspaceLaunchMenu()
    w.layoutSubtreeIfNeeded()
    try shot("plus-menu")
    w.workspaceMenu?.dismiss()
    let icons = ProjectIconChooser(trail, style: w.s)
    let dialog = GeneralDialog(w.s)
    dialog.note("Project icon", heading: true)
    dialog.add(icons, height: 450, width: 462)
    dialog.layout()
    try panel("icons", try #require(dialog.panel.contentView))
    let pairing = PairingForm(w.s, language: nil) { _, _ in }
    pairing.render()
    try panel("pair-start", try #require(pairing.dialog.panel.contentView))
    for (name, step) in [
      ("pair-code", #"{"step":"code","code":"ABCDEFGH","addresses":["192.168.1.20"]}"#),
      ("pair-confirm", #"{"step":"confirm","other":{"label":"Studio"},"digits":"482913","showedCode":true,"asked":"workers"}"#),
    ] {
      pairing.update(try JSONDecoder().decode(JSONValue.self, from: Data(step.utf8)))
      try panel(name, try #require(pairing.dialog.panel.contentView))
    }
    #if !FOX_STORE
      let found = try JSONDecoder().decode([AgentImportCandidate].self, from: Data(#"""
        [{"path":"/Users/sam/code/atlas","title":"atlas","sources":["codex"],"threadCount":42,"alreadyImported":false},
         {"path":"/Users/sam/code/field-notes","title":"field-notes","sources":["claudeAgent"],"threadCount":7,"alreadyImported":false},
         {"path":"/Users/sam/code/trail-map","title":"trail-map","sources":["codex","claudeAgent"],"threadCount":1,"alreadyImported":true}]
        """#.utf8))
      let imports = ImportDialog(w.s, actions: .init(scan: { found }, importProject: { $0.threadCount }, readExport: { _ in [] },
        known: { _ in [] }, importWeb: { _, _ in }))
      imports.scan()
      await imports.work?.value
      try panel("import", try #require(imports.dialog.panel.contentView))
      let link = try #require(URL(string: "https://example.invalid/pair#token=preview"))
      for (name, card) in [("phone-route", PhonePairingCard(style: w.s, tailscaleReady: true, localReady: true)),
        ("phone-code", PhonePairingCard(style: w.s, url: link))] {
        card.paint(w.s.overlaySurface, w.s.corner(Overlay.corner))
        try panel(name, card)
      }
    #endif
  }
}
