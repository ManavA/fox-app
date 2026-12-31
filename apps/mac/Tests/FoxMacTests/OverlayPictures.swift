import AppKit
@testable import FoxKit
import Testing

@testable import FoxMac

@MainActor @Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["FOX_OVERLAY_PICTURES"] != nil))
struct OverlayPictures {
  static let looks: [(String, String, Mode)] = [
    ("fox-default", "dark", .dark), ("fox-default", "light", .light), ("fox-nord", "nord", .dark),
    ("fox-hacker", "hacker", .dark), ("fox-paper", "paper", .light), ("fox-default", "terminal", .dark),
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
      let dialog = GeneralDialog.confirmation(w.s, title: "Delete “Fix the distance function”?",
        message: "This permanently removes the selected chats.", action: "Delete", destructive: true) {}
      try dialogShot("delete", try #require(dialog.panel.contentView))
      let archive = GeneralDialog.confirmation(w.s, title: "Archive 3 chats?", message: "", action: "Archive") {}
      try dialogShot("archive", try #require(archive.panel.contentView))
      try dialogShot("quit", try #require(quitDialog(w.s, work: QuitWork(agents: ["Fix the distance function", "Check the hut list"], terminals: ["Server"])) { _, _ in }.panel.contentView))
    }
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
    try await settle { dialog.rowTitles.contains("atlas") }
    try shot("project")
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
          + #"{"id":"default","label":"Standard"},{"id":"fast","label":"Fast"}]}]}}"#
      }.joined(separator: ",")
    }
    let off = ["cursor", "opencode", "copilot", "antigravity", "grok", "kiro", "meta", "custom"].map {
      #"{"instanceId":"\#($0)","driver":"\#($0)","displayName":"\#($0)","auth":{"status":"unauthenticated"},"models":[]}"#
    }
    let gpt = ["GPT-6.3-Astra", "GPT-6.2-Sol", "GPT-6.1 Terra", "GPT-6-Luna", "GPT-5.9", "GPT-5.8 mini", "GPT-5.7"]
    let json = "[" + ([#"{"instanceId":"codex","driver":"codex","displayName":"Codex","models":[\#(models(gpt))]}"#,
      #"{"instanceId":"claude","driver":"claudeAgent","displayName":"Claude","models":[\#(models(["Opus", "Sonnet", "Haiku"]))]}"#] + off)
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
    chat.configureModels(providers, .init(instanceId: "codex", model: "GPT-6.2-Sol"))
    w.p.recentModels = [FoxModel.pickerKey("claude", "Opus"), FoxModel.pickerKey("codex", "GPT-6.1 Terra")]
    chat.showModelMenu()
    w.layoutSubtreeIfNeeded()
    RunLoop.main.run(until: .now + 0.1)
    try shot("models-recent")
    chat.modelPopover?.close()
  }
}
