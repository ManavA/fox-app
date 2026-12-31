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
      guard workspace.live, workspace.connected, let server = workspace.server as? RemoteServer else {
        return
      }
      hostTask = Task { [weak self, weak rows] in
        let helper = Bundle.main.resourceURL?.appending(path: "computer-control/t3-computer-control")
        async let status = try? server.macControlStatus()
        let answers = if let helper, setup != nil { await EnginePermissions.check(helper) } else {
          nil as EnginePermissions.Answers?
        }
        let notifications = if setup != nil, Bundle.main.bundleURL.pathExtension == "app" {
          await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
        } else { nil as UNAuthorizationStatus? }
        let controls = await status
        guard let self, let rows, !Task.isCancelled else { return }
        permissionCards(rows, setup: setup, answers: answers,
          notifications: notifications, controls: controls, loadFailed: controls == nil)
        revealSearchTarget(in: rows)
      }
    }

    func permissionCards(
      _ rows: SettingsRows, setup: EngineSetup? = nil, answers: EnginePermissions.Answers? = nil,
      notifications: UNAuthorizationStatus? = nil, controls: RemoteServer.MacControlStatus? = nil,
      loadFailed: Bool = false
    ) {
      rows.clear()
      let title = "Computer control"
      let enabled = controls?.enabled == true
      rows.toggle(
        title,
        state: "Agents with Full access can use the screen and apps. Use Stop on that computer to end access. Open chats pick up changes on the next message.",
        on: enabled, enabled: controls != nil && canWriteHostSettings()
      ) { [weak self, weak rows] value in
        guard let self, let rows else { return }
        changePermission(rows) { server in
          if value { _ = try await server.turnOnMacComputerControl() }
          else { try await server.turnOffMacComputerControl() }
        }
      }
      if loadFailed {
        rows.section("Permissions")
        rows.item("Could not check permissions", controls: [
          rows.action("Try again", for: "computer control") { [weak self] in self?.render() },
        ])
      }
      guard let controls, enabled || controls.superAgentOn else { return }
      if !controls.computerApproved, controls.availability == "ready" {
        let ask = rows.action(setup == nil ? "Ask in the desktop app" : "Turn on computer control",
          for: title) { [weak self, weak rows] in
          guard let self, let rows else { return }
          changePermission(rows) { _ = try await $0.turnOnMacComputerControl() }
        }
        ask.isEnabled = canWriteHostSettings()
        rows.section("Not on yet")
        rows.item("Needs your answer", "Allow computer control on the environment’s computer.", controls: [ask])
      }
      if let controller = controls.controller {
        rows.section("Now")
        let stop = rows.action("Stop", for: title, destructive: true) { [weak self, weak rows] in
          guard let self, let rows else { return }
          changePermission(rows) { try await $0.stopMacComputerControl() }
        }
        stop.isEnabled = workspace.permissions.contains("orchestration:operate")
        rows.item(controller.app.map { "Fox is controlling " + $0 } ?? "Fox is controlling this computer",
          controller.title, controls: [stop])
      }
      if controls.platform == "darwin" {
        let own = controls.ownComputerControl.contains("codex")
        rows.section("Agents with their own computer use")
        let picker = Choice("Computer control for Codex", ["Fox", "Codex’s own"], own ? "Codex’s own" : "Fox") {
          [weak self, weak rows] label in
          guard let self, let rows else { return }
          changePermission(rows) { try await $0.setCodexOwnComputerControl(label != "Fox") }
        }
        picker.isEnabled = canWriteHostSettings()
        rows.picker("Codex", picker, state: own
          ? "Codex uses its own computer control. Press Stop in the chat to stop it."
          : "Codex uses Fox’s computer control in chats with Full access.")
      }
      guard setup != nil else { return }
      rows.section("Permissions")
      let grants: [(String, String, String, String, Bool?)] = [
        ("accessibility", "Accessibility", "Let agents click and type.", "accessibility", answers?.accessibility),
        ("screen-recording", "Screen Recording", "Let agents see the apps they work with.",
          "rectangle.dashed.badge.record", answers?.screen),
        ("full-disk-access", "Full Disk Access", "Allow Fox to open protected folders.", "internaldrive", answers?.disk),
        ("notifications", "Notifications", "Show alerts when an agent needs you.", "bell",
          notifications.map { $0 == .authorized || $0 == .provisional }),
        ("microphone", "Microphone", "Enable dictation.", "microphone",
          setup == nil ? nil : AVCaptureDevice.authorizationStatus(for: .audio) == .authorized),
      ]
      for (id, title, detail, symbol, granted) in grants {
        let status = granted.map { $0 ? "Granted" : "Off" }
        let allow = granted == false ? [rows.action("Allow", for: title) { setup?.permissionCard(start: id) }] : []
        rows.item(title, status.map { $0 + ". " + detail } ?? detail, icon: symbol, controls: allow)
      }
      if let setup {
        rows.item("Manage macOS permissions", "Follow the steps for each macOS grant.",
          icon: "gearshape", controls: [
            rows.action("Manage", for: "macOS permissions") { setup.permissionCard() },
            rows.action("Refresh", for: "macOS permissions") { [weak self] in self?.render() },
          ])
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
