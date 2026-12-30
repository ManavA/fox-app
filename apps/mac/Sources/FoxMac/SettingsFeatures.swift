import AppKit
import FoxKit

extension Settings {
  func showCommonFeaturePage() {
    let rows = SettingsRows(workspace.s)
    addSubview(rows)
    switch page {
    case .secrets: showSecrets(rows)
    case .labs: showLabs(rows)
    case .browser: showBrowserDevices(rows)
    case .voice: showVoice(rows)
    case .access:
      loadFeaturePage(
        rows, section: "Sharing & access",
        load: { server in
          async let clients = try? server.settingsClients()
          async let shares = try? server.settingsSharedChats()
          return await (clients, shares)
        }
      ) { settings, rows, server, values in
        rows.clear()
        settings.sharing(rows, server, clients: values.0, chats: values.1)
      }
    case .archived:
      loadFeaturePage(rows, section: "Archived chats", load: { try await $0.archivedChats() }) {
        settings, rows, server, chats in settings.showArchived(rows, chats: chats, server: server)
      }
    default: break
    }
  }

  #if FOX_STORE
    func showStoreAbout() {
      let rows = SettingsRows(workspace.s)
      addSubview(rows)
      rows.section("About")
      let version =
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
      rows.item("Version", version ?? "Development build", icon: "app")
      rows.item("Updates", "Delivered through the Mac App Store.", icon: "arrow.down.circle")
    }
  #endif

  func loadFeaturePage<Value: Sendable>(
    _ rows: SettingsRows, section: String,
    load: @escaping (RemoteServer) async throws -> Value,
    show: @escaping (Settings, SettingsRows, RemoteServer, Value) -> Void
  ) {
    rows.section(section)
    guard workspace.connected, let server = workspace.server as? RemoteServer else {
      rows.item(
        "Connection required", "Connect an environment to manage these settings.",
        icon: "wifi.slash")
      return
    }
    rows.text("Loading…")
    hostTask = Task { [weak self, weak rows] in
      do {
        let value = try await load(server)
        guard let self, let rows, !Task.isCancelled else { return }
        rows.clear()
        rows.section(section)
        show(self, rows, server, value)
        revealSearchTarget(in: rows)
      } catch {
        guard let self, let rows, !Task.isCancelled else { return }
        rows.clear()
        rows.section(section)
        rows.item(
          "Settings unavailable", "Check the connection and your access.", icon: "wifi.slash",
          controls: [rows.action("Retry", for: section) { [weak self] in self?.render() }])
      }
    }
  }

  func showSecrets(_ rows: SettingsRows) {
    loadFeaturePage(
      rows, section: "Secret providers", load: { try await $0.settingsSecretProviders() }
    ) {
      settings, rows, server, entries in
      guard let entries else {
        rows.text("Update Fox on the connected environment to manage its secret providers.")
        return
      }
      let editable = settings.canWriteHostSettings("providers:manage")
      let add = rows.action("Add provider", for: "secret providers") { [weak settings, weak rows] in
        guard let settings, let rows else { return }
        settings.editSecretProvider(rows, server, entries: entries)
      }
      if editable { rows.item("1Password", icon: "key", controls: [add]) }
      if entries.isEmpty {
        rows.item(
          "No secret providers configured.",
          "Add a 1Password account, then pick it as the source of a provider variable.", icon: "key"
        )
      }
      for (id, entry) in entries.sorted(by: {
        $0.value.label.localizedStandardCompare($1.value.label) == .orderedAscending
      }) {
        var controls: [NSView] = []
        if editable, entry.kind == "one_password" {
          controls.append(
            rows.action("Edit", for: entry.label) { [weak settings, weak rows] in
              guard let settings, let rows else { return }
              settings.editSecretProvider(rows, server, entries: entries, editing: id)
            })
        }
        if editable {
          controls.append(
            rows.action("Remove", for: entry.label, destructive: true) {
              [weak settings, weak rows] in
              guard let settings, let rows else { return }
              settings.confirm(
                "Remove " + entry.label + "?",
                message: "Provider variables that read from this account will be unset.",
                action: "Remove"
              ) {
                settings.hostAction(rows) {
                  try await server.updateSettingsSecretProvider(id, entry: nil)
                }
              }
            })
        }
        rows.item(
          entry.label, entry.kind == "one_password" ? "1Password" : "Unsupported provider",
          icon: "key", controls: controls)
      }
    }
  }

  private func editSecretProvider(
    _ rows: SettingsRows, _ server: RemoteServer, entries: [String: SecretProviderEntry],
    editing id: String? = nil
  ) {
    guard let window, canWriteHostSettings("providers:manage") else { return }
    let entry = id.flatMap { entries[$0] }
    let form = SettingsForm(title: entry == nil ? "Add secret provider" : "Edit secret provider")
    let label = form.field("Name", value: entry?.label ?? "")
    let account = form.field("1Password account", value: entry?.config?.account ?? "")
    form.note(
      "Enter the account shorthand or sign-in address recognized by the 1Password CLI on this environment."
    )
    form.present(on: window) { [weak self, weak rows] in
      guard let self, let rows else { return nil }
      let name = label.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      let address = account.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      guard (1...64).contains(name.count), !address.isEmpty, !address.hasPrefix("-") else {
        return "Enter an account and a name of up to 64 characters."
      }
      let providerID = id ?? UUID().uuidString.lowercased()
      hostAction(rows) {
        try await server.updateSettingsSecretProvider(
          providerID,
          entry: SecretProviderEntry(label: name, account: address))
      }
      return nil
    }
  }

  func showLabs(_ rows: SettingsRows) {
    if !workspace.connected || !(workspace.server is RemoteServer) { showDeviceLabs(rows) }
    loadFeaturePage(rows, section: "Beta features", load: { try await $0.settingsExperiments() }) {
      settings, rows, server, labs in
      rows.clear()
      settings.showDeviceLabs(rows)
      rows.section("Environment")
      let flags: [(SettingsExperiments.Flag, String, String)] = [
        (.guestSharingEnabled, "Guest links", "Share a chat with a guest through Fox Connect."),
        (.workflowsEnabled, "Workflows", "Run saved workflows on this environment."),
        (
          .backgroundCompactionEnabled, "Background compaction",
          "Compact eligible chats while idle."
        ),
        (
          .fastWorktreeCheckout, "Fast worktree checkout",
          "Prepare a new worktree without waiting for the full checkout."
        ),
        (.deleteOldToolCalls, "Delete old tool calls", "Reclaim space from old tool calls."),
      ]
      for (flag, title, description) in flags {
        rows.toggle(
          title, state: description, icon: "flask", on: labs.enabled(flag),
          enabled: settings.canWriteHostSettings()
        ) { [weak settings, weak rows] enabled in
          guard let settings, let rows else { return }
          settings.hostAction(rows) { try await server.updateSettingsExperiment(flag, on: enabled) }
        }
      }
    }
  }

  private func showDeviceLabs(_ rows: SettingsRows) {
    rows.section("Beta")
      rows.item(
        "These are experimental features",
        "Things here can break, change and disappear at any point.",
        icon: "exclamationmark.triangle")
      rows.item(
        "Agents by state", "Show chats in groups based on what their agent is doing.",
        icon: "list.bullet",
        controls: [
          SettingsSwitch("Agents by state", on: workspace.p.sidebarAgentsByState == true) {
            [weak self] value in self?.change { $0.sidebarAgentsByState = value }
          }
        ])
      rows.item(
        "Group chats by project", "Show chats below their project in the sidebar.",
        icon: "folder",
        controls: [
          SettingsSwitch(
            "Group chats by project", on: workspace.p.boringSidebarEnabled == true
          ) {
            [weak self] value in self?.change { $0.boringSidebarEnabled = value }
          }
        ])
  }

  func showBrowserDevices(_ rows: SettingsRows) {
    loadFeaturePage(
      rows, section: "Browser & devices",
      load: { server in
        async let browser = try? server.settingsBrowserHost()
        async let clients = try? server.settingsClients()
        return await (browser, clients)
      }
    ) { settings, rows, server, values in
      rows.clear()
      if let host = values.0 {
        rows.section("Agent access")
        let flags: [(BrowserHostSettings.Flag, String, String, Bool?)] = [
          (
            .enableAgentBrowserAccess, "Agent browser access",
            "Allow agents to open and control browser tabs.", host.enableAgentBrowserAccess
          ),
          (
            .enableAgentDeviceAccess, "Agent device access",
            "Allow agents to use connected devices.", host.enableAgentDeviceAccess
          ),
          (
            .enablePreviewTunnel, "Preview tunnel",
            "Let clients reach loopback ports through the environment.", host.enablePreviewTunnel
          ),
        ]
        for (flag, title, text, value) in flags {
          guard let value else { continue }
          rows.toggle(
            title, state: text, icon: "globe", on: value,
            enabled: settings.canWriteHostSettings()
          ) { [weak settings, weak rows] enabled in
            guard let settings, let rows else { return }
            settings.hostAction(rows) {
              try await server.setSettingsBrowserFlag(flag, enabled: enabled)
            }
          }
        }
      }
      #if !FOX_STORE
        settings.showBrowserPreferences(rows)
      #endif
      rows.section("Devices")
      settings.showDevices(rows, server, clients: values.1)
    }
    #if !FOX_STORE
      if !workspace.connected { showBrowserPreferences(rows) }
    #endif
  }

  func sharing(
    _ rows: SettingsRows, _ server: RemoteServer,
    clients: [SettingsClient]?, chats: [SettingsSharedChat]?
  ) {
    rows.section("Clients")
    if let origin = workspace.owner?.root.destination?.base ?? webAddress(workspace.p.origin) {
      let create = rows.action("Create link", for: "pairing") { [weak self] in
        self?.copyPairingLink(server, origin: origin)
      }
      create.isEnabled = canWriteHostSettings("access:write")
      rows.item("Pair another device", "Create a one-time sign-in link for this environment.",
        icon: "link", controls: [create])
      let mcp = origin.appending(path: "mcp")
      let copy = rows.action("Copy", for: "MCP URL") {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(mcp.absoluteString, forType: .string)
      }
      rows.item("MCP URL", "Connect this environment to another app that supports MCP.",
        icon: "link", controls: [copy])
    }
    showDevices(rows, server, clients: clients)
    rows.section("Shared chats")
    if chats?.isEmpty != false {
      rows.item(
        "Guest links", chats == nil ? "Unavailable on this connection." : "No active links.",
        icon: "link")
    }
    for chat in chats ?? [] {
      let open = rows.action("Open", for: chat.title) { [weak self] in
        self?.workspace.open(chat.threadId)
        self?.window?.close()
      }
      let stop = rows.action("Revoke", for: chat.title, destructive: true) {
        [weak self, weak rows] in
        guard let self, let rows else { return }
        confirm(
          "Revoke access to \(chat.title)?", message: "The guest link will stop working.",
          action: "Revoke"
        ) {
          self.hostAction(rows) { try await server.settingsStopSharing(chat) }
        }
      }
      rows.item(
        chat.title, chat.guestName ?? "Active link", icon: "link", controls: [open, stop])
    }
  }

  private func copyPairingLink(_ server: RemoteServer, origin: URL) {
    let generation = hostGeneration
    Task { [weak self] in
      do {
        let token = try await server.pairingToken()
        let url = try storeLink(origin.absoluteString, code: token)
        guard let self, hostGeneration == generation, let window, window.isVisible else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(url.absoluteString, forType: .string)
        confirm("Pairing link copied", message: "Open the link on the device you want to pair.", action: "Done")
      } catch {
        guard let self, hostGeneration == generation else { return }
        confirm("Couldn’t create a pairing link", message: "Check your connection and access.", action: "Done")
      }
    }
  }

  func showDevices(_ rows: SettingsRows, _ server: RemoteServer, clients: [SettingsClient]?) {
    let devices = (clients ?? []).filter { $0.pairedComputer != true }
    if devices.isEmpty {
      rows.item(
        "Authorized clients",
        clients == nil ? "Unavailable on this connection." : "Devices appear here after pairing.",
        icon: "desktopcomputer")
    }
    for client in devices {
      let name = client.client.label ?? client.client.os ?? client.client.deviceType.capitalized
      let status = client.current ? "This session" : client.connected ? "Connected" : "Offline"
      var controls: [NSView] = []
      if !client.current {
        controls.append(
          rows.action("Revoke", for: name, destructive: true) { [weak self, weak rows] in
            guard let self, let rows else { return }
            confirm(
              "Revoke access for \(name)?", message: "The client will need to pair again.",
              action: "Revoke"
            ) {
              self.hostAction(rows) { try await server.revoke(sessionID: client.sessionId) }
            }
          })
      }
      rows.item(
        name, status, icon: client.client.deviceType == "mobile" ? "iphone" : "desktopcomputer",
        controls: controls)
    }
  }

  func confirm(
    _ title: String, message: String, action: String, perform: @escaping () -> Void = {}
  ) {
    guard let window, workspace.live else { return }
    let alert = NSAlert()
    alert.messageText = title
    alert.informativeText = message
    alert.addButton(withTitle: action)
    if action != "Done" {
      alert.addButton(withTitle: "Cancel")
      alert.buttons[0].keyEquivalent = ""
      alert.buttons[1].keyEquivalent = "\u{1b}"
    }
    alert.beginSheetModal(for: window) { result in
      if result == .alertFirstButtonReturn { perform() }
    }
  }

  func hostAction(_ rows: SettingsRows, perform: @escaping () async throws -> Void) {
    let generation = hostGeneration
    rows.clear()
    rows.text("Saving…")
    Task { [weak self, weak rows] in
      do {
        try await perform()
        guard let self, hostGeneration == generation else { return }
        render()
      } catch {
        guard let self, let rows, hostGeneration == generation else { return }
        rows.clear()
        rows.item(
          "Change unconfirmed", "Refresh before trying again.", icon: "exclamationmark.circle",
          controls: [rows.action("Refresh", for: "settings") { [weak self] in self?.render() }])
      }
    }
  }
  func showArchived(_ rows: SettingsRows, chats: [SavedChat], server: RemoteServer) {
    rows.clear()
    if chats.isEmpty {
      rows.item("No archived chats", icon: "archivebox")
      return
    }
    rows.section("Archived chats")
    for chat in chats.prefix(archiveLimit) {
      let restore = rows.action("Unarchive", for: chat.title) { [weak self, weak rows] in
        guard let self, let rows else { return }
        hostAction(rows) { try await server.send(.unarchive(chat.id)) }
      }
      let remove = rows.action("Delete", for: chat.title, destructive: true) {
        [weak self, weak rows] in
        guard let self, let rows else { return }
        if workspace.p.confirmThreadDelete == false {
          hostAction(rows) { try await server.send(.delete(chat.id)) }
          return
        }
        confirm("Delete chat?", message: chat.title, action: "Delete") { [weak self, weak rows] in
          guard let self, let rows else { return }
          hostAction(rows) { try await server.send(.delete(chat.id)) }
        }
      }
      rows.item(chat.title, icon: "archivebox", controls: [restore, remove])
    }
    if archiveLimit < chats.count {
      let more = rows.action("Show more", for: "archived chats") { [weak self, weak rows] in
        guard let self, let rows else { return }
        let position = rows.contentView.bounds.origin
        archiveLimit += 100
        showArchived(rows, chats: chats, server: server)
        rows.layoutSubtreeIfNeeded()
        rows.contentView.scroll(to: position)
        rows.reflectScrolledClipView(rows.contentView)
      }
      rows.item("Showing \(archiveLimit) of \(chats.count)", icon: "", controls: [more])
    }
  }
  func canWriteHostSettings(_ scope: String = "settings:write") -> Bool {
    workspace.connected && workspace.permissions.contains(scope)
  }

}
