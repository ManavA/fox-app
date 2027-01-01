#if !FOX_STORE
  import AppKit

  /// Brings the app to Applications, because macOS ties what a person allows to the place of the app.
  struct AppMove: Sendable {
    enum Place: Equatable { case applications, diskImage, temporary, downloads, elsewhere }
    enum Other: Equatable { case none, older(String), newer(String), running(String), working(String), several, stranger }
    enum Problem: Error { case refused }

    let app: URL
    var applications = URL(filePath: "/Applications")
    var writable: @Sendable (URL) -> Bool = { access($0.deletingLastPathComponent().path, W_OK) == 0 }
    var running: @Sendable (URL) -> Bool = { target in
      NSWorkspace.shared.runningApplications.contains { $0.bundleURL?.resolvingSymlinksInPath().path == target.path }
    }
    var busy: @Sendable (URL) -> Bool = AppMove.runs
    var verify: @Sendable (_ copy: URL) throws -> Void = { try UpdateTrust(running: Bundle.main.bundleURL, live: true).verify($0) }
    var trash: @Sendable (URL) throws -> Void = { try FileManager.default.trashItem(at: $0, resultingItemURL: nil) }

    static var live: Self? {
      let app = Bundle.main.bundleURL
      return app.pathExtension == "app" ? Self(app: app) : nil
    }

    var target: URL { others.first ?? applications.appending(path: app.lastPathComponent) }

    /// Every Fox in Applications, whatever its name is.
    private var others: [URL] {
      guard let id = Self.facts(app).id else { return [] }
      return ((try? FileManager.default.contentsOfDirectory(atPath: applications.path)) ?? []).sorted()
        .filter { $0.hasSuffix(".app") }.map { applications.appending(path: $0) }.filter { Self.facts($0).id == id }
    }

    /// Whether a process of this app runs, also the engine that goes on without a window.
    static func runs(_ app: URL) -> Bool {
      guard let path = realpath(app.path, nil) else { return false }
      defer { free(path) }
      let root = String(cString: path) + "/"
      var ids = [pid_t](repeating: 0, count: Int(proc_listallpids(nil, 0)) + 64)
      let count = proc_listallpids(&ids, Int32(ids.count * MemoryLayout<pid_t>.size))
      var name = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
      return ids.prefix(Int(max(0, count))).contains { id in
        proc_pidpath(id, &name, UInt32(name.count)) > 0 && String(cString: name).hasPrefix(root)
      }
    }

    var place: Place {
      let path = app.path
      if path.hasPrefix(applications.path + "/") || path.hasPrefix(NSHomeDirectory() + "/Applications/") { return .applications }
      if path.contains("/AppTranslocation/") { return .temporary }
      if path.hasPrefix("/Volumes/"), !writable(app) { return .diskImage }
      return path.wholeMatch(of: /\/Users\/[^\/]+\/Downloads\/.+/) == nil ? .elsewhere : .downloads
    }

    var needed: Bool { [.diskImage, .temporary, .downloads].contains(place) }

    private static func facts(_ app: URL) -> (id: String?, version: String) {
      let info = NSDictionary(contentsOf: app.appending(path: "Contents/Info.plist"))
      return (info?["CFBundleIdentifier"] as? String,
        info?["FoxReleaseVersion"] as? String ?? info?["CFBundleShortVersionString"] as? String ?? "")
    }

    var other: Other {
      let others = others
      guard others.count < 2 else { return .several }
      guard let target = others.first else {
        return (try? FileManager.default.attributesOfItem(atPath: target.path)) == nil ? .none : .stranger
      }
      let mine = Self.facts(app), found = Self.facts(target)
      if running(target.resolvingSymlinksInPath()) { return .running(found.version) }
      if busy(target) { return .working(found.version) }
      guard let old = FoxVersion(found.version), let new = FoxVersion(mine.version), old > new else { return .older(found.version) }
      return .newer(found.version)
    }

    var canMove: Bool {
      switch other {
      case .none, .older: true
      default: false
      }
    }

    /// A checked copy beside the place that it takes. Nothing is replaced before finish().
    struct Ready: Sendable {
      let move: AppMove
      let folder, target: URL
      fileprivate let other: Other
      private var copy: URL { folder.appending(path: move.app.lastPathComponent) }

      /// Everything is checked again here, because time has passed. An older Fox goes to the Trash, or comes back.
      func finish() throws {
        var kept = false
        defer { if !kept { discard() } }
        guard move.canMove, move.other == other, move.target == target else { throw Problem.refused }
        try move.verify(copy)
        func exchange(_ flag: Int32) -> Bool { renameatx_np(AT_FDCWD, copy.path, AT_FDCWD, target.path, UInt32(flag)) == 0 }
        guard exchange(other == .none ? RENAME_EXCL : RENAME_SWAP) else { throw Problem.refused }
        guard other != .none else { return }
        let old = folder.appending(path: target.lastPathComponent)
        do {
          if old != copy { try FileManager.default.moveItem(at: copy, to: old) }
          try move.trash(old)
        } catch {
          if old != copy { try? FileManager.default.moveItem(at: old, to: copy) }
          // Without the way back, the new Fox stays and the old one waits in its folder for tidy().
          guard exchange(RENAME_SWAP) else { kept = true; return }
          throw error
        }
      }

      func discard() { try? FileManager.default.removeItem(at: folder) }
    }

    private static let stage = ".fox-move-"

    func prepare() throws -> Ready {
      let other = other
      guard canMove else { throw Problem.refused }
      Self.tidy(applications, trash: trash)
      let folder = applications.appending(path: Self.stage + UUID().uuidString, directoryHint: .isDirectory)
      let ready = Ready(move: self, folder: folder, target: target, other: other)
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
      do {
        let copy = folder.appending(path: app.lastPathComponent)
        let ditto = Process()
        ditto.executableURL = URL(filePath: "/usr/bin/ditto")
        ditto.arguments = ["--noqtn", app.path, copy.path]
        ditto.standardError = FileHandle.nullDevice
        try ditto.run()
        ditto.waitUntilExit()
        guard ditto.terminationStatus == 0 else { throw Problem.refused }
        try verify(copy)
        return ready
      } catch {
        ready.discard()
        throw error
      }
    }

    /// Clears moves that were cut off. What they hold can be the only old Fox, so it goes to the Trash.
    static func tidy(_ applications: URL, now: Date = .now, trash: (URL) throws -> Void) {
      let files = FileManager.default
      for name in (try? files.contentsOfDirectory(atPath: applications.path)) ?? [] where name.hasPrefix(stage) {
        let folder = applications.appending(path: name)
        guard UUID(uuidString: String(name.dropFirst(stage.count))) != nil,
          let changed = (try? files.attributesOfItem(atPath: folder.path))?[.modificationDate] as? Date,
          now.timeIntervalSince(changed) > 3600, let held = try? files.contentsOfDirectory(atPath: folder.path) else { continue }
        for item in held { try? trash(folder.appending(path: item)) }
        rmdir(folder.path)
      }
    }

    static let movedFrom = "--fox-moved-from"

    /// What the new copy starts with. Only the one in Downloads is cleared: a disk image is not in the way.
    var startArguments: [String] { place == .downloads ? [Self.movedFrom, app.path] : [] }

    /// The moved Fox has started and works, so the one in Downloads is no longer needed.
    static func clearSource(_ arguments: [String], bundle: URL, applications: URL = URL(filePath: "/Applications"),
      place: (URL) -> Place = { AppMove(app: $0).place }, busy: (URL) -> Bool = AppMove.runs,
      trash: (URL) throws -> Void = { try FileManager.default.trashItem(at: $0, resultingItemURL: nil) })
    {
      guard let index = arguments.firstIndex(of: movedFrom), arguments.indices.contains(index + 1),
        bundle.path.hasPrefix(applications.path + "/") else { return }
      let source = URL(filePath: arguments[index + 1]), own = facts(bundle).id
      guard source.pathExtension == "app", place(source) == .downloads, own != nil, facts(source).id == own, !busy(source) else { return }
      try? trash(source)
    }

    @MainActor var reason: String {
      let reason = switch place {
      case .diskImage: "Fox runs from the disk image it came in. macOS forgets what you allow there."
      case .temporary: "macOS runs this Fox from a temporary place and forgets what you allow there."
      default: "Fox runs from Downloads. If you move or delete it later, you have to allow everything again."
      }
      return NativeStrings.text(reason)
    }

    @MainActor var outcome: String {
      func move(_ old: String?) -> String {
        [NativeStrings.text("Fox moves itself, starts again and comes back here."),
          NativeStrings.text("If agents are working, Fox asks before it stops them."),
          old.map { NativeStrings.format("Fox %@ in Applications goes to the Trash.", $0) },
          place == .downloads ? NativeStrings.text("The Fox in Downloads goes to the Trash once the moved one has started.") : nil]
          .compactMap { $0 }.joined(separator: " ")
      }
      return switch other {
      case .none: move(nil)
      case .older(let version): move(version)
      case .newer(let version):
        NativeStrings.format("Applications already has a newer Fox (%@). Quit this one and open that one.", version)
      case .working(let version):
        NativeStrings.format("Fox %@ in Applications still works in the background. Choose “Quit and Stop Everything…” in the Fox menu, then open this Fox again.", version)
      case .several: NativeStrings.text("Applications has more than one Fox. Keep only the newest one there, then come back here.")
      case .running(let version): NativeStrings.format("Fox %@ in Applications is open. Quit it, then come back here.", version)
      case .stranger:
        NativeStrings.text("Applications has another app with the same name, and Fox leaves it alone. Rename this Fox in Finder, then open it again.")
      }
    }
  }

  @MainActor final class AppMoveCard: Surface {
    private let problem: NSTextField
    private let button: SoftButton?
    let outcome: String

    init(_ style: Style, move: AppMove, start: @escaping () -> Void, stay: @escaping () -> Void) {
      problem = style.softLabel("", 12, wraps: true)
      problem.isHidden = true
      let can = move.canMove
      outcome = move.outcome
      button = can ? SoftButton(NativeStrings.text("Move to Applications"), style: style, action: start) : nil
      super.init(frame: .zero)
      let title = style.softLabel(NativeStrings.text("Move Fox to Applications first"), 15, .semibold)
      let words = [move.reason, outcome].map { style.softLabel($0, 13, muted: true, wraps: true) }
      let actions = NSStackView(views: [button, SoftButton(NativeStrings.text("Go on without moving"), .plain, style: style, action: stay)].compactMap { $0 })
      actions.spacing = 10
      let stack = NSStackView(views: [title] + words + [problem, actions])
      stack.orientation = .vertical
      stack.alignment = .leading
      stack.spacing = 8
      stack.edgeInsets = NSEdgeInsets(top: 16, left: 0, bottom: 14, right: 0)
      let card = SoftCard(style)
      card.add(stack)
      card.translatesAutoresizingMaskIntoConstraints = false
      addSubview(card)
      NSLayoutConstraint.activate([
        card.topAnchor.constraint(equalTo: topAnchor), card.bottomAnchor.constraint(equalTo: bottomAnchor),
        card.leadingAnchor.constraint(equalTo: leadingAnchor), card.trailingAnchor.constraint(equalTo: trailingAnchor),
      ] + (words + [problem]).map { $0.widthAnchor.constraint(equalTo: stack.widthAnchor) })
    }

    required init?(coder: NSCoder) { fatalError() }

    func show(moving: Bool, failed: Bool) {
      button?.isEnabled = !moving
      problem.isHidden = !moving && !failed
      problem.stringValue = NativeStrings.text(moving ? "Moving Fox…"
        : "Fox could not move itself, and nothing was replaced. Try again, or drag Fox to Applications in Finder and open it there.")
      if failed {
        NSAccessibility.post(element: problem, notification: .announcementRequested, userInfo: [
          .announcement: problem.stringValue, .priority: NSAccessibilityPriorityLevel.high.rawValue])
      }
    }
  }
#endif
