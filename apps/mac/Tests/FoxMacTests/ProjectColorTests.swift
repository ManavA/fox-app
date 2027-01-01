import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor struct ProjectColorTests {
  private static func icon(_ kind: String, _ color: String, _ name: String) -> JSONValue {
    .object(["kind": .string(kind), "color": .string(color), (kind == "lucide" ? "name" : "text"): .string(name)])
  }
  static let projects = [
    Project(id: "trail", name: "trail-map", path: "/sample/trail", projectIcon: icon("monogram", "fuchsia", "TM")),
    Project(id: "notes", name: "field-notes", path: "/sample/notes", projectIcon: icon("monogram", "blue", "FN")),
    Project(id: "rocket", name: "rocket", path: "/sample/rocket", projectIcon: icon("lucide", "orange", "rocket")),
    Project(id: "plain", name: "billing-api", path: "/sample/billing"),
  ]
  static func chats() -> [Chat] {
    projects.enumerated().map { index, project in
      Chat(id: project.id, projectID: project.id, title: "Chat in " + project.name, status: .idle,
        updatedAt: .now.addingTimeInterval(Double(-60 * index)))
    }
  }

  /// The strongest color of a picture: its saturation and its hue.
  private func strongest(_ image: NSImage?) throws -> (saturation: CGFloat, hue: CGFloat) {
    let image = try #require(image)
    let rep = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 32, pixelsHigh: 32, bitsPerSample: 8,
      samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    image.draw(in: NSRect(x: 0, y: 0, width: 32, height: 32))
    NSGraphicsContext.restoreGraphicsState()
    var best: (saturation: CGFloat, hue: CGFloat) = (0, 0)
    for x in 0..<32 {
      for y in 0..<32 {
        guard let color = rep.colorAt(x: x, y: y), color.alphaComponent > 0.3, color.saturationComponent > best.saturation
        else { continue }
        best = (color.saturationComponent, color.hueComponent)
      }
    }
    return best
  }

  private func icon(_ id: String, in list: SourceList) throws -> (row: NSView, image: NSImageView) {
    let index = try #require(list.entries.firstIndex { $0.chat?.id == id })
    let row = try #require(list.tableView(list.table, viewFor: list.table.tableColumns.first, row: index))
    let name = try #require(Self.projects.first { $0.id == id }?.name)
    return (row, try #require(lookViews(row).compactMap { $0 as? NSImageView }.first { $0.accessibilityLabel() == name }))
  }

  private func list(_ chats: [Chat]) -> SourceList {
    let list = SourceList(Style(Preferences(), offscreen: true))
    list.frame.size = NSSize(width: 260, height: 600)
    list.expandedShelves.insert(list.foldKey("Settled"))
    list.update(.init(projects: Self.projects, chats: chats), "trail")
    return list
  }

  @Test func everyChatKeepsTheColorOfItsProject() throws {
    let list = list(Self.chats())
    for project in Self.projects {
      let saturation = try strongest(icon(project.id, in: list).image.image).saturation
      #expect(saturation > 0.4, "\(project.name)")
    }
  }

  @Test func onlyAFinishedChatIsDimmedUntilThePointerIsOnIt() throws {
    var chats = Self.chats()
    chats[1].settledOverride = "settled"
    let (row, image) = try icon("notes", in: list(chats))
    let event = try #require(NSEvent.enterExitEvent(with: .mouseEntered, location: .zero, modifierFlags: [], timestamp: 0,
      windowNumber: 0, context: nil, eventNumber: 0, trackingNumber: 0, userData: nil))
    #expect(try strongest(image.image).saturation < 0.08)
    row.mouseEntered(with: event)
    #expect(try strongest(image.image).saturation > 0.4)
    row.mouseExited(with: event)
    #expect(try strongest(image.image).saturation < 0.08)
  }

  @Test func aChosenIconHasItsChosenColor() throws {
    for mode in [Mode.light, .dark] {
      var preferences = Preferences()
      preferences.mode = mode
      let image = ProjectMark.image(Self.projects[2], style: Style(preferences, offscreen: true))
      let found = try strongest(image)
      #expect(!image.isTemplate && found.saturation > 0.4 && (0.02...0.13).contains(found.hue), "\(mode) \(found)")
    }
  }

  @Test func everyColorCanBeReadInEveryTheme() {
    for look in Look.allCases {
      for mode in [Mode.light, .dark] {
        for app in [Preferences().appLook, .terminal] {
          var preferences = Preferences()
          (preferences.look, preferences.mode, preferences.appLook) = (look, mode, app)
          let style = Style(preferences, offscreen: true)
          for name in ProjectMark.colorNames {
            let color = ProjectMark.color("", chosen: name, style: style)
            #expect(color.contrast(with: style.sidebar) >= 4.4, "\(look.id) \(mode) \(name)")
          }
        }
      }
    }
  }

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_PROJECT_PICTURES"] != nil))
  func pictures() async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let root = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_PROJECT_PICTURES"]))
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    for (name, mode, terminal) in [("light", Mode.light, false), ("dark", .dark, false), ("terminal", .dark, true)] {
      var preferences = Preferences()
      preferences.mode = mode
      if terminal { preferences.appLook = .terminal }
      let w = Workspace(FixtureServer(), preferences, Tabs(), live: false)
      let window = LookFixture.Window(contentRect: NSRect(x: 0, y: 0, width: 900, height: 620),
        styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      window.contentView = w
      w.apply(preferences)
      var chats = Self.chats()
      for index in 0..<4 {
        var chat = Chat(id: "done\(index)", projectID: Self.projects[index].id, title: "Finished \(index + 1)", status: .idle,
          updatedAt: .now.addingTimeInterval(Double(-9000 * (index + 1))))
        chat.settledOverride = "settled"
        chats.append(chat)
      }
      w.sidebar.expandedShelves = [w.sidebar.foldKey("Settled")]
      w.update(ShellState(projects: Self.projects, chats: chats))
      w.open("trail")
      let menu = Surface(frame: NSRect(x: 0, y: 0, width: 260, height: 100))
      for (index, chat) in Self.projects.enumerated() {
        let row = ArchivedChatRow(w.s, title: chat.name, detail: chat.path, mark: ProjectMark.image(chat, style: w.s),
          back: w.s.button("Restore", "arrow.uturn.backward") {}, menu: NSMenu()) {}
        menu.put(row, 0, CGFloat(index) * 50, 500, 50)
      }
      menu.frame.size = NSSize(width: 500, height: 200)
      menu.paint(w.s.canvas)
      for (part, view) in [("list", w as NSView), ("by-project", w), ("archived", menu)] {
        if part == "by-project" { w.changeList { $0.organize = .project } }
        view.layoutSubtreeIfNeeded()
        try await Task.sleep(for: .milliseconds(300))
        view.layoutSubtreeIfNeeded()
        let rep = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(view.bounds.width * 2),
          pixelsHigh: Int(view.bounds.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
          colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        rep.size = view.bounds.size
        view.cacheDisplay(in: view.bounds, to: rep)
        try #require(rep.representation(using: .png, properties: [:])).write(to: root.appending(path: "\(name)-\(part).png"))
      }
      window.close()
    }
  }
}
