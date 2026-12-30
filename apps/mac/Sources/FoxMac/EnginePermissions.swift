#if !FOX_STORE
  import AppKit
  import AVFoundation
  import UserNotifications

  @MainActor final class EnginePermissions {
    private var process: Process?
    private var input: FileHandle?
    private var events: Task<Void, Never>?
    private let marker = "permission-card-open"

    func open() {
      guard process?.isRunning != true,
        let base = Bundle.main.resourceURL,
        let icon = NSImage(contentsOf: base.appending(path: "AppIcon.icns"))?.tiffRepresentation,
        let png = NSBitmapImageRep(data: icon)?.representation(using: .png, properties: [:])
      else { return }
      let helper = base.appending(path: "computer-control/t3-computer-control")
      events?.cancel()
      events = Task { [weak self] in
        guard let self else { return }
        let answers = await Self.check(helper)
        let center = UNUserNotificationCenter.current()
        let notifications = await center.notificationSettings().authorizationStatus
        let mic = AVCaptureDevice.authorizationStatus(for: .audio)
        let system = ProcessInfo.processInfo.operatingSystemVersion
        let privacy = "x-apple.systempreferences:com.apple.preference.security?Privacy_"
        let accessibility: String
        if system.majorVersion < 27 {
          accessibility = "Accessibility"
        } else if system.majorVersion > 27 || system.minorVersion >= 3 {
          accessibility = "System & App Protection Override"
        } else {
          accessibility = "Device Control and Data Access"
        }
        func row(
          _ id: String, _ source: String, _ name: String, _ purpose: String, _ symbol: String,
          _ page: String, _ granted: Bool, refused: Bool = false, optional: Bool = false
        ) -> [String: Any] {
          [
            "id": id, "source": source, "name": name, "purpose": purpose, "symbol": symbol,
            "page": page, "granted": granted, "refused": refused, "optional": optional,
          ]
        }
        let setup: [String: Any] = [
          "subject": Bundle.main.bundlePath, "icon": png.base64EncodedString(),
          "start": NSNull(),
          "rows": [
            row(
              "accessibility", "accessibility", accessibility, "Allow agents to click and type.",
              "accessibility", privacy + "Accessibility", answers?.accessibility == true),
            row(
              "notifications", "app", "Notifications", "Hear when an agent needs you.",
              "bell.badge",
              "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id="
                + (Bundle.main.bundleIdentifier ?? ""), notifications == .authorized,
              refused: notifications == .denied),
            row(
              "full-disk-access", "disk", "Full Disk Access", "Allow access to protected folders.",
              "internaldrive", privacy + "AllFiles", answers?.disk == true),
            row(
              "microphone", "app", "Microphone", "Enable dictation.", "microphone",
              privacy + "Microphone", mic == .authorized, refused: mic == .denied, optional: true),
            row(
              "screen-recording", "screen",
              system.majorVersion >= 15
                ? "Screen & System Audio Recording" : "Screen Recording",
              "Allow agents to see the apps they work with.", "rectangle.dashed.badge.record",
              privacy + "ScreenCapture", answers?.screen == true),
          ],
          "text": [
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
        do { try child.run() } catch { return }
        process = child
        input = stdin.fileHandleForWriting
        child.terminationHandler = { [weak self] _ in
          Task { @MainActor in
            self?.input = nil
            self?.process = nil
            self?.events?.cancel()
            UserDefaults.standard.removeObject(forKey: self?.marker ?? "")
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
            case ("ask", "notifications"):
              _ = try? await center.requestAuthorization(options: [.alert, .badge])
              let status = await center.notificationSettings().authorizationStatus
              send([
                "type": "state", "id": "notifications", "granted": status == .authorized,
                "refused": status == .denied,
              ])
            case ("ask", "microphone"):
              let allowed = await AVCaptureDevice.requestAccess(for: .audio)
              send(["type": "state", "id": "microphone", "granted": allowed, "refused": !allowed])
            case ("restart", _):
              NSApp.terminate(nil)
            default: break
            }
          }
        } catch {}
      }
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
