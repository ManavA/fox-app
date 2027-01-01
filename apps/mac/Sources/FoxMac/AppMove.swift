#if !FOX_STORE
  import AppKit

  /// Brings the app to Applications, because macOS ties what a person allows to the place of the app.
  struct AppMove: Sendable {
    enum Place: Equatable { case applications, diskImage, temporary, downloads, elsewhere }
    enum Other: Equatable { case none, older(String), newer(String), running(String), stranger }
    enum Problem: Error { case refused }

    let app: URL
    var applications = URL(filePath: "/Applications")
    var writable: @Sendable (URL) -> Bool = { access($0.deletingLastPathComponent().path, W_OK) == 0 }
    var running: @Sendable (URL) -> Bool = { target in
      NSWorkspace.shared.runningApplications.contains { $0.bundleURL?.resolvingSymlinksInPath().path == target.path }
    }
    var verify: @Sendable (_ copy: URL, _ app: URL) throws -> Void = { try UpdateTrust(running: $1).verify($0) }
    var trash: @Sendable (URL) throws -> Void = { try FileManager.default.trashItem(at: $0, resultingItemURL: nil) }

    static var live: Self? {
      let app = Bundle.main.bundleURL
      return app.pathExtension == "app" ? Self(app: app) : nil
    }

    var target: URL { applications.appending(path: app.lastPathComponent) }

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
      guard (try? FileManager.default.attributesOfItem(atPath: target.path)) != nil else { return .none }
      let mine = Self.facts(app), found = Self.facts(target)
      guard found.id != nil, found.id == mine.id else { return .stranger }
      if running(target) { return .running(found.version) }
      guard let old = FoxVersion(found.version), let new = FoxVersion(mine.version), old > new else { return .older(found.version) }
      return .newer(found.version)
    }

    var canMove: Bool {
      switch other {
      case .none, .older: true
      default: false
      }
    }

    /// The checked copy takes its place only as a whole. An older one goes to the Trash, or comes back.
    func install() throws {
      guard canMove else { throw Problem.refused }
      let files = FileManager.default
      let folder = applications.appending(path: ".fox-move-" + UUID().uuidString, directoryHint: .isDirectory)
      try files.createDirectory(at: folder, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
      defer { try? files.removeItem(at: folder) }
      let copy = folder.appending(path: app.lastPathComponent)
      let ditto = Process()
      ditto.executableURL = URL(filePath: "/usr/bin/ditto")
      ditto.arguments = ["--noqtn", app.path, copy.path]
      ditto.standardError = FileHandle.nullDevice
      try ditto.run()
      ditto.waitUntilExit()
      guard ditto.terminationStatus == 0 else { throw Problem.refused }
      try verify(copy, app)
      guard canMove else { throw Problem.refused }
      let replaces = other != .none
      func exchange(_ flag: Int32) throws {
        guard renameatx_np(AT_FDCWD, copy.path, AT_FDCWD, target.path, UInt32(flag)) == 0 else { throw Problem.refused }
      }
      try exchange(replaces ? RENAME_SWAP : RENAME_EXCL)
      guard replaces else { return }
      do { try trash(copy) } catch {
        try exchange(RENAME_SWAP)
        throw error
      }
    }

    /// Once the app has quit, what it started from is no longer needed.
    func clearSource() {
      if place == .downloads { try? trash(app) }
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
      switch other {
      case .none: NativeStrings.text("Fox moves itself, starts again and comes back here.")
      case .older(let version):
        NativeStrings.text("Fox moves itself, starts again and comes back here.") + " "
          + NativeStrings.format("Fox %@ in Applications goes to the Trash.", version)
      case .newer(let version):
        NativeStrings.format("Applications already has a newer Fox (%@). Quit this one and open that one.", version)
      case .running(let version): NativeStrings.format("Fox %@ in Applications is open. Quit it, then come back here.", version)
      case .stranger:
        NativeStrings.text("Applications has another app with the same name, and Fox leaves it alone. Rename this Fox in Finder, then open it again.")
      }
    }
  }

  @MainActor final class AppMoveCard: Surface {
    private let problem: NSTextField
    private let button: SoftButton?

    init(_ style: Style, move: AppMove, start: @escaping () -> Void, stay: @escaping () -> Void) {
      problem = style.softLabel("", 12, wraps: true)
      problem.isHidden = true
      let can = move.canMove
      button = can ? SoftButton(NativeStrings.text("Move to Applications"), style: style, action: start) : nil
      super.init(frame: .zero)
      let title = style.softLabel(NativeStrings.text("Move Fox to Applications first"), 15, .semibold)
      let words = [move.reason, move.outcome].map { style.softLabel($0, 13, muted: true, wraps: true) }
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
