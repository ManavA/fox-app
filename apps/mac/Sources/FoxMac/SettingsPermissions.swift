#if !FOX_STORE
  import AppKit
  import AVFoundation
  import FoxKit
  import UserNotifications

  extension Settings {
    func showPermissions() {
      let rows = SettingsRows(workspace.s)
      addSubview(rows)
      let setup = workspace.owner?.root.localSetup
      permissionCards(rows, setup: setup)
      guard workspace.live, let setup, let server = workspace.server as? RemoteServer else {
        return
      }
      hostTask = Task { [weak self, weak rows] in
        let helper = Bundle.main.resourceURL?.appending(path: "computer-control/t3-computer-control")
        async let status = try? server.macControlStatus()
        let answers = if let helper { await EnginePermissions.check(helper) } else {
          nil as EnginePermissions.Answers?
        }
        let notification = await UNUserNotificationCenter.current().notificationSettings()
        let controls = await status
        guard let self, let rows, !Task.isCancelled else { return }
        permissionCards(rows, setup: setup, answers: answers,
          notifications: notification.authorizationStatus, controls: controls)
      }
    }

    func permissionCards(
      _ rows: SettingsRows, setup: EngineSetup? = nil, answers: EnginePermissions.Answers? = nil,
      notifications: UNAuthorizationStatus? = nil, controls: RemoteServer.MacControlStatus? = nil
    ) {
      rows.clear()
      rows.section("macOS permissions")
      let grants: [(String, String, String, Bool?)] = [
        ("Accessibility", "Let agents click and type.", "accessibility", answers?.accessibility),
        ("Screen Recording", "Let agents see the apps they work with.",
          "rectangle.dashed.badge.record", answers?.screen),
        ("Full Disk Access", "Allow Fox to open protected folders.", "internaldrive", answers?.disk),
        ("Notifications", "Show alerts when an agent needs you.", "bell",
          notifications.map { $0 == .authorized || $0 == .provisional }),
        ("Microphone", "Enable dictation.", "microphone",
          setup == nil ? nil : AVCaptureDevice.authorizationStatus(for: .audio) == .authorized),
      ]
      for (title, detail, symbol, granted) in grants {
        let status = granted.map { $0 ? "Granted" : "Off" }
        rows.item(title, status.map { $0 + ". " + detail } ?? detail, icon: symbol)
      }
      if let setup {
        rows.item("Manage macOS permissions", "Follow the steps for each macOS grant.",
          icon: "gearshape", controls: [
            rows.action("Manage", for: "macOS permissions") { setup.permissionCard() },
            rows.action("Refresh", for: "macOS permissions") { [weak self] in self?.render() },
          ])
      }
      rows.section("Agent access")
      let computerOn = controls?.computerApproved == true
      let superOn = controls?.superAgentOn == true
      let available = setup?.hasComputerChannel == true && controls != nil
      rows.item(
        "Computer control",
        available ? (computerOn ? "Allowed until quit" : "Off") : "Available on a local Fox host.",
        icon: "cursorarrow.rays", controls: available ? [
          rows.action(computerOn ? "Turn off" : "Allow…", for: "computer control") { [weak self] in
            self?.changePermission(rows) { server in
              if computerOn { try await server.turnOffMacComputerControl() }
              else { _ = try await server.turnOnMacComputerControl() }
            }
          },
          rows.action("Stop", for: "computer control") { [weak self] in
            self?.changePermission(rows) { try await $0.stopMacComputerControl() }
          },
        ] : [])
      rows.item(
        "Super agent mode",
        superOn ? "On until quit" : "Off. Full access for all agents requires your approval.",
        icon: "lock.shield",
        controls: available && controls?.superAgentAvailable == true
          ? [
            rows.action(superOn ? "Turn off" : "Allow…", for: "Super agent mode") { [weak self] in
              self?.changePermission(rows) { try await $0.setMacSuperAgent(!superOn) }
            }
          ] : [])
      let scopes = workspace.permissions.sorted()
      if !scopes.isEmpty {
        rows.section("Session permissions")
        rows.item("Granted by this server", icon: "checkmark.shield",
          details: [scopes.joined(separator: ", ")])
      }
    }

    private func changePermission(
      _ rows: SettingsRows, _ action: @escaping (RemoteServer) async throws -> Void
    ) {
      guard let server = workspace.server as? RemoteServer else { return }
      hostAction(rows) { try await action(server) }
    }
  }
#endif
