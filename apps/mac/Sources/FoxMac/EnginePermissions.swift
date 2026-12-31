#if !FOX_STORE
  import AppKit
  import AVFoundation
  import UserNotifications

  @MainActor protocol FirstRunPermissionHelping: AnyObject {
    func states() async -> [String: String]
    func allow(_ id: String, onward: Bool)
    func leave()
    /// Whether macOS answers this row only in System Settings.
    func opensSettings(_ id: String, state: String?) -> Bool
  }

  extension FirstRunPermissionHelping {
    func opensSettings(_ id: String, state: String?) -> Bool {
      id == "accessibility" || id == "screen-recording" || state == "Refused"
    }
  }

  @MainActor final class EnginePermissions: FirstRunPermissionHelping {
    struct Row {
      let id, source, name, purpose, symbol, page: String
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
          purpose: "Agents can read folders that macOS protects, without a question each time.",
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

    private var process: Process?
    private var input: FileHandle?
    private var events: Task<Void, Never>?
    private let marker = "permission-card-open"
    var onChange: (() -> Void)?
    var onFinished: (() -> Void)?
    var onEnd: (() -> Void)?
    var onFocus: ((String) -> Void)?
    private var advanceAutomatically = false
    private var active: String?
    /// The rows of the first start. The card then goes away after its last answer.
    private var wanted: [String]?
    var resumeFocus: String?
    var restart: (() -> Void)?

    func states() async -> [String: String] {
      let answers: Answers?
      if let helper = Bundle.main.resourceURL?.appending(path: "computer-control/t3-computer-control") {
        answers = await Self.check(helper)
      } else { answers = nil }
      let notification = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
      let microphone = AVCaptureDevice.authorizationStatus(for: .audio)
      func label(_ allowed: Bool?, denied: Bool = false) -> String {
        if denied { return "Refused" }
        guard let allowed else { return "Unknown" }
        return allowed ? "Granted" : "Not granted"
      }
      return [
        "accessibility": label(answers?.accessibility),
        "notifications": label(notification == .authorized || notification == .provisional, denied: notification == .denied),
        "full-disk-access": label(answers?.disk),
        "microphone": label(microphone == .authorized, denied: microphone == .denied),
        "screen-recording": label(answers?.screen),
      ]
    }

    func allow(_ id: String, onward: Bool) {
      wanted = FirstRunPermissionCard.order
      advanceAutomatically = onward
      resumeFocus = id
      open(start: id)
    }

    func leave() {
      if wanted != nil { closeCard() }
      wanted = nil
      advanceAutomatically = false
      resumeFocus = nil
    }

    private func closeCard() {
      if process?.isRunning == true { process?.terminate() }
    }

    func open(start: String? = nil) {
      if process?.isRunning == true {
        if let start {
          active = start
          send(["type": "start", "id": start])
        }
        return
      }
      guard
        let base = Bundle.main.resourceURL,
        let png = Self.picture(base, compact: wanted != nil)
      else { return }
      let helper = base.appending(path: "computer-control/t3-computer-control")
      events?.cancel()
      events = Task { [weak self] in
        guard let self else { return }
        var states = await states()
        active = start
        let rows = Self.rows().filter { wanted?.contains($0.id) != false }
        @MainActor func advance(after id: String) {
          states[id] = "Granted"
          guard wanted != nil, active == id else { return }
          let order = FirstRunPermissionCard.order.compactMap { id in rows.first { $0.id == id } }
          guard advanceAutomatically, let next = order.first(where: { states[$0.id] == "Not granted" }) else {
            closeCard()
            onFinished?()
            return
          }
          active = next.id
          onFocus?(next.id)
          send(["type": "start", "id": next.id])
        }
        let center = UNUserNotificationCenter.current()
        let setup: [String: Any] = [
          "subject": Bundle.main.bundlePath, "icon": png.base64EncodedString(),
          "start": start.map { $0 as Any } ?? NSNull(),
          "focus": resumeFocus.map { $0 as Any } ?? NSNull(),
          "rows": rows.map { row in
            [
              "id": row.id, "source": row.source, "name": row.name, "purpose": row.purpose,
              "symbol": row.symbol, "page": row.page, "granted": states[row.id] == "Granted",
              "refused": states[row.id] == "Refused", "optional": row.id == "microphone",
            ] as [String: Any]
          },
          "compact": wanted != nil,
          "text": wanted != nil ? Self.compactText() : [
            "title": "Allow Fox on this Mac", "grant": "Grant", "notNow": "Not now",
            "granted": "Granted", "drag": "Drag this icon into the list",
            "plus": "Press + below the list, then drag this icon into the window that opens",
            "add": "Press Add to add Fox", "confirm": "Check that the switch for Fox is on",
            "answer": "Allow Fox in the question from macOS",
            "switch": "Turn on the switch for Fox in System Settings",
            "restart": "If the switch is on, quit Fox and open it again.",
          ],
        ]
        let child = Process()
        child.executableURL = helper
        child.arguments = ["--permission-card"]
        let stdin = Pipe()
        let stdout = Pipe()
        child.standardInput = stdin
        child.standardOutput = stdout
        child.standardError = FileHandle.nullDevice
        guard !Task.isCancelled else { return }
        do { try child.run() } catch {
          onEnd?()
          return
        }
        process = child
        input = stdin.fileHandleForWriting
        child.terminationHandler = { [weak self] ended in
          Task { @MainActor in
            guard let self, self.process === ended else { return }
            self.input = nil
            self.process = nil
            UserDefaults.standard.removeObject(forKey: self.marker)
            self.onEnd?()
            self.onChange?()
          }
        }
        UserDefaults.standard.set(Date(), forKey: marker)
        send(setup)
        do {
          for try await line in stdout.fileHandleForReading.bytes.lines {
            guard let data = line.data(using: .utf8),
              let event = try? JSONDecoder().decode(CardEvent.self, from: data)
            else { continue }
            switch (event.event, event.id) {
            case ("focus", let id?):
              active = id
              onFocus?(id)
            case ("ask", "notifications"):
              _ = try? await center.requestAuthorization(options: [.alert, .badge])
              let status = await center.notificationSettings().authorizationStatus
              onChange?()
              send([
                "type": "state", "id": "notifications", "granted": status == .authorized,
                "refused": status == .denied,
              ])
              if status == .authorized { advance(after: "notifications") }
            case ("ask", "microphone"):
              let allowed = await AVCaptureDevice.requestAccess(for: .audio)
              onChange?()
              send(["type": "state", "id": "microphone", "granted": allowed, "refused": !allowed])
              if allowed { advance(after: "microphone") }
            case ("read", let id?):
              if event.granted == true { advance(after: id) }
              onChange?()
            case ("end", _):
              if event.done == true { onFinished?() }
              onChange?()
            case ("restart", _):
              if let restart { restart() } else { NSApp.terminate(nil) }
            default: break
            }
          }
        } catch {}
      }
    }

    /// The first start shows the fox itself, the settings the icon of the app.
    static func picture(_ resources: URL, compact: Bool) -> Data? {
      guard compact else {
        return NSImage(contentsOf: resources.appending(path: "AppIcon.icns"))?.tiffRepresentation
          .flatMap(NSBitmapImageRep.init(data:))?.representation(using: .png, properties: [:])
      }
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

    /// The text before a line break is the headline.
    static func compactText() -> [String: String] {
      func text(_ source: String) -> String { NativeStrings.text(source) }
      return [
        "title": text("Let Fox use your Mac"), "grant": text("Allow"), "notNow": text("Not now"), "granted": text("Allowed"),
        "drag": text("Drag the fox into the list") + "\n" + text("Then turn on its switch."),
        "plus": text("Click + below the list") + "\n" + text("Then drag the fox into the window that opens."),
        "add": text("Press the button that adds Fox"),
        "confirm": text("Check that the switch for Fox is on"),
        "answer": text("Allow Fox in the question from macOS"),
        "switch": text("Turn on the switch for Fox"),
        "restart": text("Restart Fox"),
      ]
    }

    private func send(_ value: [String: Any]) {
      guard process?.isRunning == true,
        let payload = try? JSONSerialization.data(withJSONObject: value)
      else { return }
      try? input?.write(contentsOf: payload + Data([10]))
    }

    private struct CardEvent: Decodable {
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
