#if !FOX_STORE
  import AppKit
  import Darwin
  import FoxKit

  @MainActor final class AppInstance: NSObject {
    enum Choice: String { case useOpen, replace }
    struct Record: Codable, Equatable {
      let pid: Int32
      let version: String
    }

    static var runningVersion: String {
      let info = Bundle.main.infoDictionary
      let changed = Bundle.main.executableURL.flatMap {
        try? $0.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
      }
      return [info?["FoxReleaseVersion"], info?["CFBundleShortVersionString"], info?["CFBundleVersion"]]
        .compactMap { $0 as? String }.joined(separator: " ") + " \(Int(changed?.timeIntervalSince1970 ?? 0))"
    }

    private static let channel = Notification.Name("com.foxapp.instance")
    private let folder: URL
    private let version: String
    private var lock: Int32 = -1
    private var replies = Set<String>()
    var show: () -> Void = {}
    var quit: () -> Void = {}
    var older: () async -> Int32? = { nil }
    var question: (_ sameVersion: Bool) async -> Choice = { _ in .useOpen }
    var waiting: () -> Void = {}

    init(_ folder: URL, version: String = runningVersion) {
      self.folder = folder
      self.version = version
      super.init()
      DistributedNotificationCenter.default().addObserver(self, selector: #selector(received(_:)),
        name: Self.channel, object: folder.path, suspensionBehavior: .deliverImmediately)
    }

    deinit { DistributedNotificationCenter.default().removeObserver(self) }

    private var file: String { folder.appending(path: "native-app.lock").path }
    var holder: Record? {
      FileManager.default.contents(atPath: file).flatMap { try? JSONDecoder().decode(Record.self, from: $0) }
    }

    func claim() -> Bool {
      if lock >= 0 { return true }
      let opened = open(file, O_RDWR | O_CREAT | O_NOFOLLOW | O_CLOEXEC, 0o600)
      guard opened >= 0 else { return errno != EWOULDBLOCK }
      guard flock(opened, LOCK_EX | LOCK_NB) == 0 else {
        close(opened)
        return false
      }
      lock = opened
      if let data = try? JSONEncoder().encode(Record(pid: getpid(), version: version)) {
        ftruncate(lock, 0)
        _ = data.withUnsafeBytes { pwrite(lock, $0.baseAddress, data.count, 0) }
      }
      return true
    }

    func arrive() async -> Bool {
      var other: Int32?
      var same = false
      if claim() {
        other = await older()
        if other == nil { return true }
      } else if let holder {
        other = holder.pid
        same = holder.version == version
        if same, await ask("show", holder.pid) {
          bringForward(holder.pid)
          return false
        }
        if claim() { return true }
      }
      if await question(same) == .useOpen {
        if let other {
          if !same { _ = await ask("show", other) }
          bringForward(other)
        }
        return false
      }
      waiting()
      if let other {
        if lock >= 0 { NSRunningApplication(processIdentifier: other)?.terminate() }
        else if await !ask("quit", other) { NSRunningApplication(processIdentifier: other)?.terminate() }
        bringForward(other)
      }
      while !claim() || other.map({ kill($0, 0) == 0 }) == true {
        do { try await Task.sleep(for: .milliseconds(100)) } catch { return false }
      }
      return true
    }

    private func bringForward(_ pid: Int32) {
      NSRunningApplication(processIdentifier: pid)?.activate(options: .activateAllWindows)
    }

    private func ask(_ action: String, _ pid: Int32) async -> Bool {
      let id = UUID().uuidString
      post(["action": action, "to": String(pid), "id": id])
      let clock = ContinuousClock()
      let end = clock.now + .seconds(3)
      while clock.now < end {
        if replies.remove(id) != nil { return true }
        do { try await Task.sleep(for: .milliseconds(25)) } catch { return false }
      }
      return false
    }

    private func post(_ info: [String: String]) {
      DistributedNotificationCenter.default().postNotificationName(Self.channel, object: folder.path,
        userInfo: info, deliverImmediately: true)
    }

    @objc private func received(_ note: Notification) {
      guard let action = note.userInfo?["action"] as? String, let id = note.userInfo?["id"] as? String else { return }
      if action == "done" { replies.insert(id); return }
      guard lock >= 0, note.userInfo?["to"] as? String == String(getpid()) else { return }
      post(["action": "done", "id": id])
      if action == "show" { show() }
      if action == "quit" { quit() }
    }
  }

  extension Launcher {
    static func openCopyQuestion(sameVersion: Bool) async -> AppInstance.Choice {
      var choice = AppInstance.Choice.useOpen
      let dialog = GeneralDialog.ask(Style(Preferences()), title: "Fox is already open", message: sameVersion
        ? "The open Fox does not answer. Both copies use the same chats."
        : "Another version of Fox is open. Both copies use the same chats.", symbol: "macwindow.on.rectangle", width: 560,
        buttons: [("Quit the other Fox and open this one", .plain), ("Use the open Fox", .primary)]) { if $0 == 0 { choice = .replace } }
      NSApp.activate(ignoringOtherApps: true)
      dialog.runAlone()
      return choice
    }

    func takePlace() {
      guard let folder = try? engine.folder() else { openFirstWindow(); return }
      let place = AppInstance(folder)
      instance = place
      place.show = { [weak self] in
        NSApp.unhide(nil)
        NSApp.activate(ignoringOtherApps: true)
        self?.main.deminiaturize(nil)
        self?.main.makeKeyAndOrderFront(nil)
      }
      place.quit = { [weak place] in
        place?.show()
        NSApp.terminate(nil)
      }
      place.older = { [weak self] in await self?.engine.olderCopy() }
      place.question = Self.openCopyQuestion
      place.waiting = { [weak self] in
        guard let self else { return }
        openMain(lastScreen: false)
        welcome.starting = true
        welcome.note.stringValue = "Waiting for the other Fox to close…"
      }
      if place.claim(), !engine.serverRuns { openFirstWindow(); return }
      Task { @MainActor in
        if await place.arrive() { openFirstWindow() } else { NSApp.terminate(nil) }
      }
    }
  }

  @MainActor func checkInstance(_ arguments: [String]) async {
    let place = AppInstance(URL(filePath: arguments[0]), version: arguments[1])
    func say(_ value: String) { print(value); fflush(nil) }
    place.show = { say("shown") }
    place.quit = { say("quit"); exit(0) }
    place.question = { same in
      say(same ? "question no answer" : "question other version")
      return AppInstance.Choice(rawValue: arguments[2]) ?? .useOpen
    }
    guard await place.arrive() else { say("left"); exit(0) }
    say("opened")
    withExtendedLifetime(place) {}
    try? await Task.sleep(for: .seconds(60))
    withExtendedLifetime(place) {}
    exit(1)
  }
#endif
