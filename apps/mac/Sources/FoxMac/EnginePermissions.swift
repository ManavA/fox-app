#if !FOX_STORE
  import AppKit
  import AVFoundation
  import UserNotifications

  /// What can keep a switch of a person from counting.
  struct PermissionTrouble: Equatable {
    var managed = false
    var otherCopies: [String] = []
  }

  @MainActor protocol FirstRunPermissionHelping: AnyObject {
    func trouble() async -> PermissionTrouble
    func states() async -> [String: String]
    func allow(_ id: String, onward: Bool)
    func leave()
    /// Goes on with the rows of a card that a restart closed.
    func walk(_ plan: [String], from id: String?)
    /// Whether macOS answers this row only in System Settings.
    func opensSettings(_ id: String, state: String?) -> Bool
  }

  extension FirstRunPermissionHelping {
    func trouble() async -> PermissionTrouble { PermissionTrouble() }
    func walk(_ plan: [String], from id: String?) {}
    func opensSettings(_ id: String, state: String?) -> Bool {
      ["accessibility", "screen-recording", "full-disk-access"].contains(id) || state == "Refused"
    }
  }

  @MainActor final class EnginePermissions: FirstRunPermissionHelping {
    struct Row {
      let id, source, name, purpose, symbol, page: String
      var usesList: Bool { source != "app" }
    }

    /// From macOS 27.3 the lists take no icons. The app goes into the window that + opens.
    static func listNeedsPlus(_ system: OperatingSystemVersion = ProcessInfo.processInfo.operatingSystemVersion) -> Bool {
      (system.majorVersion, system.minorVersion) >= (27, 3)
    }

    static func rows(system: OperatingSystemVersion = ProcessInfo.processInfo.operatingSystemVersion) -> [Row] {
      let privacy = "x-apple.systempreferences:com.apple.preference.security?Privacy_"
      let control = if system.majorVersion < 27 {
        "Accessibility"
      } else if system.majorVersion > 27 || system.minorVersion >= 3 {
        "System & App Protection Override"
      } else {
        "Device Control and Data Access"
      }
      return [
        .init(id: "accessibility", source: "accessibility", name: control,
          purpose: "Agents can click and type in your apps.", symbol: "accessibility",
          page: privacy + "Accessibility"),
        .init(id: "notifications", source: "app", name: "Notifications",
          purpose: "Fox tells you when an agent needs you or is done.", symbol: "bell.badge",
          page: "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id="
            + (Bundle.main.bundleIdentifier ?? "")),
        .init(id: "full-disk-access", source: "disk", name: "Full Disk Access",
          purpose: "Agents can read protected folders, such as Mail.",
          symbol: "internaldrive", page: privacy + "AllFiles"),
        .init(id: "microphone", source: "app", name: "Microphone",
          purpose: "Only for dictation. You can leave this out.", symbol: "mic",
          page: privacy + "Microphone"),
        .init(id: "screen-recording", source: "screen",
          name: system.majorVersion >= 15 ? "Screen & System Audio Recording" : "Screen Recording",
          purpose: system.majorVersion >= 15
            ? "Agents can see the app they work in. If macOS asks to quit Fox, choose Later. It asks once more about the screen: choose Allow."
            : "Agents can see the app they work in. If macOS asks to quit Fox, choose Later.",
          symbol: "rectangle.dashed.badge.record", page: privacy + "ScreenCapture"),
      ]
    }

    /// What the app itself asks macOS. A test replaces it.
    struct System {
      var notifications: () async -> (granted: Bool, refused: Bool) = {
        let status = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
        return (status == .authorized || status == .provisional, status == .denied)
      }
      var microphone: () -> (granted: Bool, refused: Bool) = {
        let status = AVCaptureDevice.authorizationStatus(for: .audio)
        return (status == .authorized, status == .denied || status == .restricted)
      }
      /// A profile of an organization forbids the microphone, so no switch of a person helps.
      var microphoneManaged: () -> Bool = { AVCaptureDevice.authorizationStatus(for: .audio) == .restricted }
      var trouble: () async -> PermissionTrouble = { PermissionTrouble() }
      var askNotifications: () async -> Void = {
        _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .badge])
      }
      var askMicrophone: () async -> Void = { _ = await AVCaptureDevice.requestAccess(for: .audio) }
      /// Asks for a permission of a list, so that macOS knows Fox there. This can show a question.
      var ask: (_ id: String, _ part: Bool) -> Void = { _, _ in }
      /// The first real picture of the screen, at which macOS asks its second question. Whether macOS was asked.
      var firstCapture: (_ helper: URL) async -> Bool = { _ in false }
      /// The running System Settings, and its end.
      var settings: () -> pid_t? = { nil }
      var closeSettings: () -> Void = {}

      static var live: Self {
        var system = Self()
        system.trouble = { await PermissionTrouble.look() }
        system.firstCapture = { helper in
          let child = Process()
          child.executableURL = helper
          child.arguments = ["--first-capture"]
          child.standardOutput = FileHandle.nullDevice
          child.standardError = FileHandle.nullDevice
          let ended = AsyncStream<Int32>.makeStream()
          child.terminationHandler = {
            ended.continuation.yield($0.terminationStatus)
            ended.continuation.finish()
          }
          guard (try? child.run()) != nil else { return false }
          for await status in ended.stream { return status != 2 }
          return false
        }
        func settings() -> NSRunningApplication? {
          NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.systempreferences").first
        }
        system.settings = { settings()?.processIdentifier }
        system.closeSettings = { settings()?.terminate() }
        system.ask = { id, part in
          switch id {
          case "accessibility":
            var options: [String: Any] = ["AXTrustedCheckOptionPrompt": true]
            if #available(macOS 27.3, *), part {
              options[kAXTrustedCheckOptionTargetBundleIdentifier as String] = kAXTrustedCheckTargetAllApplications
            }
            _ = AXIsProcessTrustedWithOptions(options as CFDictionary)
          case "screen-recording": _ = CGRequestScreenCaptureAccess()
          // macOS has no request for this one. It can only notice that Fox tried.
          default: try? FileHandle(forReadingFrom: URL(filePath: "/Library/Application Support/com.apple.TCC/TCC.db")).close()
          }
        }
        return system
      }
    }

    /// The rows that the card goes through, kept for a restart that macOS or the card asks for.
    struct Walk: Codable, Equatable {
      var plan: [String]
      var focus: String
      var superAgent = false
      var at = Date()
    }

    private final class Card {
      let process: Process
      let input: FileHandle
      var states: [String: String]
      var finished = false
      init(_ process: Process, _ input: FileHandle, _ states: [String: String]) {
        (self.process, self.input, self.states) = (process, input, states)
      }
    }

    private static let marker = "permission-card-open"
    /// macOS repeats its second question by itself after some weeks. Fox brings it once.
    private static let captured = "screen-question-came"
    /// The System Settings that Fox started. A restart of Fox in between keeps it.
    private static let started = "settings-started-by-fox"
    /// A later start of Fox must not open the card by itself.
    private static let resumes: TimeInterval = 10 * 60
    private let helper: URL?
    private let defaults: UserDefaults
    private let system: System
    private let again: Duration
    private let version: OperatingSystemVersion
    /// The row whose page is open for long without a grant.
    private var missing: String?
    /// Fox asked about it when the person came back.
    private var offered = false
    private var asking = false
    private var capturing = false
    /// A page opens, and the System Settings that is not this one comes from Fox.
    private var startsAfter: pid_t??
    /// System Settings has to quit for it, so the person says yes first.
    var askAnew: ((_ answer: @escaping (Bool) -> Void) -> Void)?
    private var card: Card?
    private var opening: Task<Void, Never>?
    private(set) var walking: Walk?
    private var afterwards: Walk?
    private weak var origin: NSWindow?
    private var restarting = false
    var onChange: (() -> Void)?
    var onEnd: (() -> Void)?
    var onFocus: ((String) -> Void)?
    var onWalk: ((_ focus: String?) -> Void)?
    var onSettings: (() -> Void)?
    var restart: (() -> Void)?

    init(helper: URL? = Bundle.main.resourceURL?.appending(path: "computer-control/t3-computer-control"),
      defaults: UserDefaults = .standard, system: System = System(), again: Duration = .seconds(1),
      version: OperatingSystemVersion = ProcessInfo.processInfo.operatingSystemVersion
    ) {
      self.helper = helper
      self.defaults = defaults
      self.system = system
      self.again = again
      self.version = version
    }

    var isOpen: Bool { card != nil || opening != nil }

    func states() async -> [String: String] {
      let answers = if let helper { await Self.check(helper) } else { Answers?.none }
      let notifications = await system.notifications(), microphone = system.microphone()
      func label(_ allowed: Bool?) -> String {
        guard let allowed else { return "Unknown" }
        return allowed ? "Granted" : "Not granted"
      }
      func label(_ answer: (granted: Bool, refused: Bool)) -> String { answer.refused ? "Refused" : label(answer.granted) }
      var states = [
        "accessibility": answers?.part == true ? "Some apps" : label(answers?.accessibility), "screen-recording": label(answers?.screen),
        "full-disk-access": label(answers?.disk), "notifications": label(notifications),
        "microphone": microphone.refused && system.microphoneManaged() ? "Managed" : label(microphone),
      ]
      if let missing, states[missing] == "Not granted" { states[missing] = "Not in the list" }
      return states
    }

    func trouble() async -> PermissionTrouble { await system.trouble() }

    static func hint(_ row: Row, state: String?, waits: Bool, plus: Bool) -> String? {
      switch state {
      case "Some apps": "Fox may use only some apps"
      case "Not in the list": "Fox is not in the list yet"
      case "Refused": "You said no before."
      case "Managed": "An organization manages this Mac. Only your administrator can allow it."
      default:
        if !waits { nil } else if !plus || !row.usesList { "Waiting for you in System Settings" }
        else { row.id == "screen-recording" ? "Turn on the switch for Fox" : plusLine }
      }
    }

    func allow(_ id: String, onward: Bool) { walk(onward ? FirstRunPermissionCard.order : [id], from: id) }

    func walk(_ plan: [String], from id: String? = nil) { walk(plan, from: id, superAgent: false) }

    func walk(_ plan: [String], from id: String? = nil, superAgent: Bool) {
      guard let start = id ?? plan.first else { return }
      // Show again and Allow on one row point at a step of a longer way. They do not end it.
      if let now = walking, plan == [start], now.superAgent || now.plan.contains(start) {
        walking?.plan = now.plan.contains(start) ? now.plan : [start] + now.plan
        walking?.focus = start
      } else {
        walking = Walk(plan: plan, focus: start, superAgent: superAgent)
      }
      if card == nil || origin == nil { origin = NSApp?.keyWindow }
      if card?.finished == true {
        afterwards = walking
      } else if let card, missing == start, askAnew != nil {
        offerAnew(in: card)
      } else if let card {
        remember(start)
        begin(start, in: card)
      } else if opening == nil {
        opening = Task { [weak self] in
          await self?.open()
          self?.opening = nil
        }
      }
    }

    func leave() {
      walking = nil
      afterwards = nil
      opening?.cancel()
      forget()
      closeSettings()
      guard let card else { return }
      card.process.terminate()
      self.card = nil
      (missing, offered) = (nil, false)
      onEnd?()
      onWalk?(nil)
      change()
    }

    private func remember(_ id: String) {
      walking?.focus = id
      walking?.at = .now
      if let walking { defaults.set(try? JSONEncoder().encode(walking), forKey: Self.marker) }
    }
    func restartCancelled() {
      restarting = false
      if card == nil { forget() }
    }

    /// The card is done, and the person still has to say yes to Super agent mode.
    func keepWish(_ on: Bool) {
      guard on else {
        if card == nil { forget() }
        return
      }
      let wish = Walk(plan: SuperAgentFlow.needs, focus: SuperAgentFlow.needs[0], superAgent: true)
      defaults.set(try? JSONEncoder().encode(wish), forKey: Self.marker)
    }

    private func noteSettings() {
      guard let before = startsAfter, let now = system.settings(), now != before else { return }
      startsAfter = nil
      defaults.set(Int(now), forKey: Self.started)
    }

    /// Ends the System Settings that Fox started. One that the person opened stays.
    func closeSettings() {
      noteSettings()
      startsAfter = nil
      if let now = system.settings(), defaults.object(forKey: Self.started) as? Int == Int(now) { system.closeSettings() }
      defaults.removeObject(forKey: Self.started)
    }

    private func forget() { defaults.removeObject(forKey: Self.marker) }

    /// The card that was open when Fox quit a moment ago, once.
    func takeWalk(now: Date = .now) -> Walk? {
      guard let data = defaults.data(forKey: Self.marker) else { return nil }
      forget()
      guard let walk = try? JSONDecoder().decode(Walk.self, from: data),
        (0...Self.resumes).contains(now.timeIntervalSince(walk.at)) else { return nil }
      return walk
    }

    private func open() async {
      let states = await states()
      guard let helper, let walk = walking, !Task.isCancelled, let png = Self.picture() else { return ended(nil) }
      let plus = Self.listNeedsPlus(version)
      let setup: [String: Any] = [
        "subject": Bundle.main.bundlePath, "icon": png.base64EncodedString(), "start": walk.focus, "focus": walk.focus,
        "rows": Self.rows(system: version).map { row in
          [
            "id": row.id, "source": row.source, "name": row.name, "purpose": row.purpose,
            "symbol": row.symbol, "page": row.page, "granted": states[row.id] == "Granted",
            "refused": ["Refused", "Managed"].contains(states[row.id]), "optional": row.id == "microphone",
            "listed": plus && row.id == "screen-recording", "text": plus ? Self.steps(row.id) : [:],
          ] as [String: Any]
        },
        "compact": true, "text": Self.compactText(),
      ]
      let child = Process()
      let stdin = Pipe(), stdout = Pipe()
      child.executableURL = helper
      child.arguments = ["--permission-card"]
      child.standardInput = stdin
      child.standardOutput = stdout
      child.standardError = FileHandle.nullDevice
      if system.settings() == nil { startsAfter = .some(nil) }
      do { try child.run() } catch { return ended(nil) }
      _ = fcntl(stdin.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1)
      let card = Card(child, stdin.fileHandleForWriting, states)
      self.card = card
      restarting = false
      remember(walk.focus)
      ask(walk.focus, in: card)
      send(setup, to: card)
      focus(walk.focus)
      if states["screen-recording"] == "Granted", walk.plan.contains("screen-recording") { bringSecondQuestion() }
      // The grant can arrive while the card opens.
      if states[walk.focus] == "Granted" { advance(after: walk.focus, in: card) }
      Task { [weak self] in
        do {
          for try await line in stdout.fileHandleForReading.bytes.lines {
            guard let data = line.data(using: .utf8), let event = try? JSONDecoder().decode(CardEvent.self, from: data)
            else { continue }
            await self?.hear(event, from: card)
          }
        } catch {}
        self?.ended(card)
      }
      Task { [weak self, again] in
        while let self, self.card === card {
          noteSettings()
          for id in ["notifications", "microphone"] where card.states[id] != "Granted" { await reread(id, for: card) }
          try? await Task.sleep(for: again)
        }
      }
    }

    /// Before the page opens, so that the page already knows Fox.
    private func ask(_ id: String, in card: Card) {
      let state = card.states[id]
      guard Self.listNeedsPlus(version), SuperAgentFlow.needs.contains(id), state != "Granted" else { return }
      system.ask(id, state == "Some apps")
    }

    private func begin(_ id: String, in card: Card, anew: Bool = false) {
      (missing, offered) = (nil, false)
      ask(id, in: card)
      if anew || system.settings() == nil { startsAfter = .some(system.settings()) }
      send(anew ? ["type": "start", "id": id, "anew": true] : ["type": "start", "id": id], to: card)
    }

    /// The person is back in Fox while the list does not show it.
    func returned() {
      guard let card, missing != nil, !offered else { return }
      offerAnew(in: card)
    }

    private func offerAnew(in card: Card) {
      guard let id = missing, let askAnew, !asking else { return }
      (asking, offered) = (true, true)
      askAnew { [weak self] yes in
        guard let self else { return }
        asking = false
        guard yes, self.card === card, !card.finished, card.states[id] != "Granted" else { return }
        remember(id)
        begin(id, in: card, anew: true)
      }
    }

    /// `then` runs after the answer, or at once where no question comes.
    private func bringSecondQuestion(_ then: @escaping () -> Void = {}) {
      guard let helper, version.majorVersion >= 15, !defaults.bool(forKey: Self.captured), !capturing else { return then() }
      capturing = true
      Task { [weak self, system] in
        let came = await system.firstCapture(helper)
        self?.capturing = false
        if came { self?.defaults.set(true, forKey: Self.captured) }
        then()
      }
    }

    private func focus(_ id: String) {
      onFocus?(id)
      onWalk?(id)
    }

    private func change() {
      onChange?()
      onSettings?()
    }

    /// The person can also turn the switch in System Settings, and macOS tells nobody.
    private func reread(_ id: String, for card: Card) async {
      let answer = id == "notifications" ? await system.notifications() : system.microphone()
      let state = answer.refused ? id == "microphone" && system.microphoneManaged() ? "Managed" : "Refused" : answer.granted ? "Granted" : "Not granted"
      guard self.card === card, card.states[id] != state else { return }
      card.states[id] = state
      send(["type": "state", "id": id, "granted": answer.granted, "refused": answer.refused], to: card)
      change()
      if answer.granted { advance(after: id, in: card) }
    }

    private func hear(_ event: CardEvent, from card: Card) async {
      guard self.card === card else { return }
      switch (event.event, event.id) {
      case ("focus", let id?):
        if walking?.plan.contains(id) == true {
          remember(id)
          focus(id)
        }
      case ("ask", let id?):
        // macOS can wait for the person for hours. The card goes on hearing meanwhile.
        Task { [weak self, system] in
          if id == "notifications" { await system.askNotifications() } else { await system.askMicrophone() }
          card.states[id] = nil
          await self?.reread(id, for: card)
        }
      case ("read", let id?):
        card.states[id] = event.granted == true ? "Granted" : event.part == true ? "Some apps" : "Not granted"
        change()
        if id == "screen-recording", event.granted == true {
          bringSecondQuestion { [weak self, weak card] in
            guard let self, let card, self.card === card, card.states[id] == "Granted" else { return }
            advance(after: id, in: card)
          }
          return
        }
        if event.granted == true { advance(after: id, in: card) }
      case ("missing", let id):
        missing = id
        change()
      case ("anew", _?): offerAnew(in: card)
      case ("end", _): card.finished = card.finished || event.done == true
      case ("restart", _):
        restarting = true
        if let restart { restart() } else { NSApp.terminate(nil) }
      default: break
      }
    }

    private func advance(after id: String, in card: Card) {
      guard let walking, walking.focus == id, !card.finished else { return }
      if let next = walking.plan.first(where: { ["Not granted", "Some apps"].contains(card.states[$0]) }) {
        remember(next)
        focus(next)
        begin(next, in: card)
      } else {
        card.finished = true
        send(["type": "finish"], to: card)
      }
    }

    private func ended(_ card: Card?) {
      guard self.card === card else { return }
      noteSettings()
      self.card = nil
      (missing, offered) = (nil, false)
      let wish = card?.finished == true && walking?.superAgent == true
      walking = nil
      if !restarting && !wish { forget() }
      if let next = afterwards {
        afterwards = nil
        walk(next.plan, from: next.focus, superAgent: next.superAgent)
        return
      }
      if card?.finished == true { closeSettings() }
      if card?.finished == true, let origin {
        NSApp.activate()
        origin.makeKeyAndOrderFront(nil)
      }
      onEnd?()
      onWalk?(nil)
      change()
    }

    static func picture() -> Data? {
      let side = 352
      guard let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: side, pixelsHigh: side, bitsPerSample: 8,
        samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)
      else { return nil }
      NSGraphicsContext.saveGraphicsState()
      defer { NSGraphicsContext.restoreGraphicsState() }
      NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
      ProviderLogo.image("fox-app", name: "Fox", ink: .black, dark: true)
        .draw(in: NSRect(x: 0, y: 0, width: side, height: side))
      return bitmap.representation(using: .png, properties: [:])
    }

    static let plusLine = "Press +, then choose Fox"

    /// From macOS 27.3 each list has its own way, and only the one for the screen starts with a switch.
    static func steps(_ id: String) -> [String: String] {
      func two(_ line: String, _ hint: String) -> String { NativeStrings.text(line) + "\n" + NativeStrings.text(hint) }
      let window = two("Drag the fox into the window", "Or choose Fox there and press the button that adds it.")
      return switch id {
      case "accessibility":
        [
          "drag": window,
          "plus": two(plusLine, "Then choose “Override System Protections”. Read each point, press OK, then Allow."),
          "confirm": two("Read each point, press OK, then Allow", "Choose “Override System Protections” first."),
        ]
      case "full-disk-access":
        [
          "drag": window,
          "plus": two(plusLine,
            "Then choose “Bypass System Protections”. Read each point, press OK, then “Turn On Full Disk Access”."),
          "confirm": two("Read each point, press OK, then turn it on", "Choose “Bypass System Protections” first."),
        ]
      case "screen-recording":
        ["drag": window, "switch": two("Turn on the switch for Fox", "Fox is not there? Press + and choose it.")
          + " " + NativeStrings.text("macOS then asks once more about the screen. Choose Allow.")]
      default: [:]
      }
    }

    /// The text before a line break is the headline.
    static func compactText() -> [String: String] {
      func text(_ source: String) -> String { NativeStrings.text(source) }
      return [
        "title": text("Let Fox use your Mac"), "grant": text("Allow"), "notNow": text("Not now"), "granted": text("Allowed"),
        "drag": text("Drag the fox into the list") + "\n" + text("Then turn on its switch."),
        "plus": text(plusLine),
        "add": text("Press the button that adds Fox"),
        "confirm": text("Check that the switch for Fox is on"),
        "answer": text("Allow Fox in the question from macOS"),
        "switch": text("Turn on the switch for Fox"),
        "part": text("Fox may use only some apps") + "\n"
          + text("Press (i) beside Fox, then turn on “Control Your Entire Mac and All Apps”."),
        "missing": text("Fox is not in the list yet") + "\n" + text("Go back to Fox. It can open System Settings anew."),
        "restart": text("Restart Fox"),
      ]
    }

    private func send(_ value: [String: Any], to card: Card) {
      guard card.process.isRunning, let payload = try? JSONSerialization.data(withJSONObject: value) else { return }
      try? card.input.write(contentsOf: payload + Data([10]))
    }

    private struct CardEvent: Decodable, Sendable {
      let event: String
      let id: String?
      let granted, part, done: Bool?
    }
    struct Answers: Decodable, Sendable {
      let accessibility, screen, disk: Bool
      let part: Bool?
      var allowsControl: Bool { accessibility && screen }
    }

    static func check(_ helper: URL, environment: [String: String]? = nil) async -> Answers? {
      let child = Process()
      let output = Pipe()
      child.executableURL = helper
      child.arguments = ["--permissions"]
      child.environment = environment
      child.standardOutput = output
      child.standardError = FileHandle.nullDevice
      do { try child.run() } catch { return nil }
      return await Task.detached {
        try? JSONDecoder().decode(
          Answers.self, from: output.fileHandleForReading.readDataToEndOfFile())
      }.value
    }
  }

  extension PermissionTrouble {
    static func isManaged(_ enrollment: String) -> Bool { enrollment.contains(/(?m)^MDM enrollment:\s*Yes/) }

    @MainActor static func look() async -> Self {
      let app = Bundle.main.bundleURL.resolvingSymlinksInPath().path
      let copies = Bundle.main.bundleIdentifier.map { NSWorkspace.shared.urlsForApplications(withBundleIdentifier: $0) } ?? []
      let other = Set(copies.map { $0.resolvingSymlinksInPath().path }
        .filter { $0 != app && !$0.contains("/.") }).sorted()
      let enrollment = await Task.detached {
        let profiles = Process(), output = Pipe()
        profiles.executableURL = URL(filePath: "/usr/bin/profiles")
        profiles.arguments = ["status", "-type", "enrollment"]
        profiles.standardOutput = output
        profiles.standardError = FileHandle.nullDevice
        guard (try? profiles.run()) != nil else { return "" }
        return String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
      }.value
      return Self(managed: isManaged(enrollment), otherCopies: other)
    }

    /// What helps when Fox is missing in a list, or its switch does not count.
    @MainActor func advice(plus: Bool) -> String {
      if managed { return NativeStrings.text("An organization manages this Mac. If the switch is gray, only your administrator can allow Fox.") }
      if otherCopies.count == 1, let otherCopy = otherCopies.first {
        return NativeStrings.format("The list may have another Fox, from %@. Select Fox in the list, press −, then add this Fox from Finder.", otherCopy)
      }
      if !otherCopies.isEmpty {
        return NativeStrings.text("The list may use another copy of Fox. Select Fox in the list, press −, then add this Fox from Finder.")
          + "\n" + otherCopies.joined(separator: "\n")
      }
      return NativeStrings.text(plus ? "Press + below the list and choose Fox, or drag it there from Finder." : "Drag Fox from Finder into the list, then switch it on.")
    }
  }
#endif
