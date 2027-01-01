#if !FOX_STORE
  import AppKit
  import AVFoundation
  import UserNotifications

  @MainActor protocol FirstRunPermissionHelping: AnyObject {
    func states() async -> [String: String]
    func allow(_ id: String, onward: Bool)
    func leave()
    /// Goes on with the rows of a card that a restart closed.
    func walk(_ plan: [String], from id: String?)
    /// Whether macOS answers this row only in System Settings.
    func opensSettings(_ id: String, state: String?) -> Bool
  }

  extension FirstRunPermissionHelping {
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
          purpose: "Agents can see the app they work in. If macOS asks to quit Fox, choose Later.",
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
      var askNotifications: () async -> Void = {
        _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .badge])
      }
      var askMicrophone: () async -> Void = { _ = await AVCaptureDevice.requestAccess(for: .audio) }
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
    /// A later start of Fox must not open the card by itself.
    private static let resumes: TimeInterval = 10 * 60
    private let helper: URL?
    private let defaults: UserDefaults
    private let system: System
    private let again: Duration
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
      defaults: UserDefaults = .standard, system: System = System(), again: Duration = .seconds(1)
    ) {
      self.helper = helper
      self.defaults = defaults
      self.system = system
      self.again = again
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
      return [
        "accessibility": label(answers?.accessibility), "screen-recording": label(answers?.screen),
        "full-disk-access": label(answers?.disk), "notifications": label(notifications), "microphone": label(microphone),
      ]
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
      } else if let card {
        remember(start)
        send(["type": "start", "id": start], to: card)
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
      guard let card else { return }
      card.process.terminate()
      self.card = nil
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
      let setup: [String: Any] = [
        "subject": Bundle.main.bundlePath, "icon": png.base64EncodedString(), "start": walk.focus, "focus": walk.focus,
        "rows": Self.rows().map { row in
          [
            "id": row.id, "source": row.source, "name": row.name, "purpose": row.purpose,
            "symbol": row.symbol, "page": row.page, "granted": states[row.id] == "Granted",
            "refused": states[row.id] == "Refused", "optional": row.id == "microphone",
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
      do { try child.run() } catch { return ended(nil) }
      _ = fcntl(stdin.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1)
      let card = Card(child, stdin.fileHandleForWriting, states)
      self.card = card
      restarting = false
      remember(walk.focus)
      send(setup, to: card)
      focus(walk.focus)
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
          for id in ["notifications", "microphone"] where card.states[id] != "Granted" { await reread(id, for: card) }
          try? await Task.sleep(for: again)
        }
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
      let state = answer.refused ? "Refused" : answer.granted ? "Granted" : "Not granted"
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
        card.states[id] = event.granted == true ? "Granted" : "Not granted"
        change()
        if event.granted == true { advance(after: id, in: card) }
      case ("end", _): card.finished = card.finished || event.done == true
      case ("restart", _):
        restarting = true
        if let restart { restart() } else { NSApp.terminate(nil) }
      default: break
      }
    }

    private func advance(after id: String, in card: Card) {
      guard let walking, walking.focus == id, !card.finished else { return }
      if let next = walking.plan.first(where: { card.states[$0] == "Not granted" }) {
        remember(next)
        focus(next)
        send(["type": "start", "id": next], to: card)
      } else {
        card.finished = true
        send(["type": "finish"], to: card)
      }
    }

    private func ended(_ card: Card?) {
      guard self.card === card else { return }
      self.card = nil
      let wish = card?.finished == true && walking?.superAgent == true
      walking = nil
      if !restarting && !wish { forget() }
      if let next = afterwards {
        afterwards = nil
        walk(next.plan, from: next.focus, superAgent: next.superAgent)
        return
      }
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

    static let plusLine = "Press +, then drag the fox"

    /// The text before a line break is the headline.
    static func compactText() -> [String: String] {
      func text(_ source: String) -> String { NativeStrings.text(source) }
      return [
        "title": text("Let Fox use your Mac"), "grant": text("Allow"), "notNow": text("Not now"), "granted": text("Allowed"),
        "drag": text("Drag the fox into the list") + "\n" + text("Then turn on its switch."),
        "plus": text(plusLine) + "\n" + text("The + is below the list and opens a window for it."),
        "add": text("Press the button that adds Fox"),
        "confirm": text("Check that the switch for Fox is on"),
        "answer": text("Allow Fox in the question from macOS"),
        "switch": text("Turn on the switch for Fox"),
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
      let granted, done: Bool?
    }
    struct Answers: Decodable, Sendable {
      let accessibility, screen, disk: Bool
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
#endif
