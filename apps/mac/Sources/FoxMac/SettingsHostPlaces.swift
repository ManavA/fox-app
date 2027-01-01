import AVFoundation
import AppKit
import FoxKit
import UserNotifications

extension Settings {
  // MARK: Connections

  static func connectionFold(_ id: String) -> String { Page.computers.rawValue + "|" + id }

  /// The live list of this app's own computer. The lists of other computers are read again and again.
  private func access(_ host: HostPage, on target: SourceTarget?) -> (list: AccessList, live: Connections?) {
    if let root = workspace.owner?.root, target?.id == root.homeID, root.connections.access.received {
      return (root.connections.access, root.connections)
    }
    if target?.host != nil { hostState.polls = true }
    var list = AccessList()
    if let answer = host.answer("subscribeAuthAccess", on: target?.id) { list.apply(answer) }
    return (list, nil)
  }

  func environmentsPage(_ host: HostPage) {
    openDetailsForSearch(host)
    let (access, live) = access(host, on: host.target)
    let online = live?.online ?? true
    let pairing = live?.paired ?? host.answer("pairing.subscribe")
    let paired = pairing?["computers"]?.elements ?? []
    let devices = access.devices.filter { !$0.current }
    connectedDevices(host, access, devices.filter { $0.kind != .app && $0.kind != .desktop }, online: online,
      empty: devices.isEmpty && paired.isEmpty && host.environments.count < 2)
    for (title, kind) in [("Fox on other computers", ConnectedDevice.Kind.desktop), ("Other apps", .app)] {
      let some = devices.filter { $0.kind == kind }
      if !some.isEmpty { host.rows.section(title) }
      for device in some { deviceRows(host, device, online: online, twins: some) }
    }
    computerRows(host, paired: paired, known: pairing != nil)
    for target in host.environments where target.id != host.target?.id && target.host != nil { devicesElsewhere(host, target) }
    #if !FOX_STORE
      if let root = workspace.owner?.root, root.closePhoneRoute != nil { waysIn(host, root) }
    #endif
    memoryRows(host, computers: paired)
    host.rows.section("")
    host.rows.item("Let another agent control Fox", controls: [
      host.button("Open", for: "Let another agent control Fox", enabled: host.target?.host != nil) { [weak self] in
        guard let self, let window, window.attachedSheet == nil, let server = host.target?.host else { return }
        let address = workspace.p.broadcastMode == true ? nil : host.target?.address
        let sheet = ControlFoxSheet(workspace.s, width: min(500, window.frame.width - 20),
          server: server, address: address, mayChange: host.can("access:write"),
          enabled: host.settings["enableOutsideAgents"]?.bool, privateDetails: workspace.p.broadcastMode == true)
        sheet.present(on: window) { [weak self] in
          guard let self, self.page == .computers,
            let rows = subviews.compactMap({ $0 as? SettingsRows }).first else { return }
          loadHostPage(rows, forced: true)
        }
      },
    ])
    host.rows.item("Sharing & access", "Links, shared chats and other apps.", controls: [
      host.button("Open", for: "Sharing & access") { [weak self] in
        self?.sourceControl.environment = host.target?.id
        self?.select(.access)
      },
    ])
  }

  /// The devices that are signed in on another computer of this window.
  private func devicesElsewhere(_ host: HostPage, _ target: SourceTarget) {
    let (access, _) = access(host, on: target), devices = access.devices.filter { !$0.current }
    let reason = access.received ? nil : host.failure("subscribeAuthAccess", on: target.id)
    guard !devices.isEmpty || reason != nil else { return }
    host.rows.section(NativeStrings.format("Signed in on %@", target.label))
    if let reason { host.unavailable("Couldn't check who has access", reason) }
    for device in devices { deviceRows(host, device, online: true, twins: devices, on: target) }
  }

  private func connectedDevices(_ host: HostPage, _ access: AccessList, _ devices: [ConnectedDevice], online: Bool, empty: Bool) {
    let rows = host.rows
    var actions = [ActionButton]()
    if let phone = phoneServer(host) {
      actions.append(host.button("Connect a phone", for: "Fox", enabled: host.can("access:write")) { [weak self] in self?.pairPhone(phone) })
    }
    rows.section("Phones, tablets and browsers", headerAction: actions.first)
    if !access.received {
      if let reason = host.failure("subscribeAuthAccess") { host.unavailable("Couldn't check who has access", reason) }
      else { rows.item(host.target?.host == nil ? "Not connected" : "Checking who has access…") }
    } else if empty {
      rows.item("Nothing is connected yet", "Use Fox from your phone, or let two computers work together.")
    } else if devices.isEmpty { rows.item("No phone or browser yet", "Use Fox from your phone or from a browser on another device.") }
    for device in devices { deviceRows(host, device, online: online, twins: devices) }
  }

  private func details(_ host: HostPage, _ id: String, for name: String) -> (open: Bool, button: ActionButton) {
    let key = Self.connectionFold(id), open = hostState.open.contains(key)
    let button = host.button(open ? "Hide details" : "Details", for: name) { [weak self] in
      if self?.hostState.open.remove(key) == nil { self?.hostState.open.insert(key) }
      self?.redrawHostPage()
    }
    button.setAccessibilityExpanded(open)
    return (open, button)
  }

  private func deviceRows(_ host: HostPage, _ device: ConnectedDevice, online: Bool, twins: [ConnectedDevice], on target: SourceTarget? = nil) {
    let rows = host.rows, marks = device.marks(among: twins), id = (target.map { $0.id + "|" } ?? "") + device.id
    let spoken = ([device.name] + marks).joined(separator: ", ")
    let more = details(host, id, for: spoken)
    rows.item(device.name, ([device.state(online: online)] + marks).joined(separator: " · "),
      image: device.computerKind.image(workspace.s, connected: online && device.connected), controls: [more.button])
    rows.mark(Self.connectionFold(id))
    guard more.open else { return }
    if !device.session.isEmpty {
      rows.item("Access", device.access, details: [NativeStrings.text("To change this, remove it and pair again.")])
    }
    let question = host.environments.count < 2 ? NativeStrings.format("Remove %@?", spoken)
      : NativeStrings.format("Remove %1$@ from %2$@?", spoken, (target ?? host.target)?.label ?? "")
    rows.item("Paired", [device.system, device.browser, device.paired.map { settingsMoment($0, time: .omitted) },
      device.address.map { NativeStrings.format("Last address %@", $0) }].compactMap { $0 }.joined(separator: " · "), controls: [
      host.button("Remove", for: spoken, enabled: host.can("access:write", on: target), destructive: true) {
        let back = device.usesConnect && !Self.asksBeforeConnect(host, target)
        host.confirm(question, NativeStrings.text(back ? "It is disconnected now." : "It is disconnected now and must pair again.")
          + (back ? " " + NativeStrings.text("It can sign back in through Fox Connect, because approval is off.") : ""), "Remove") {
          host.mutate(on: target) { try await $0.signOut { $0.id == device.id } }
        }
      },
    ])
  }

  /// A computer that did not say so yet counts as one that does not ask.
  private static func asksBeforeConnect(_ host: HostPage, _ target: SourceTarget? = nil) -> Bool {
    (target ?? host.target).flatMap { host.page.hostState.configs[$0.id]?.settings["requireConnectDeviceApproval"]?.bool } == true
  }

  private func computerRows(_ host: HostPage, paired: [JSONValue], known: Bool) {
    let rows = host.rows
    let ready = workspace.owner?.root.pairedSessionStore != nil || host.can("access:write")
    rows.section("Computers", headerAction: host.button("Add a computer", for: "Fox", enabled: ready) { [weak self, weak rows] in
      self?.workspace.addComputer(over: self?.window) {
        guard let self, let rows, self.page == .computers else { return }
        self.loadHostPage(rows, forced: true)
      }
    })
    for (index, target) in host.environments.enumerated() {
      windowComputer(host, target, first: index == 0, pair: paired.first { $0["environmentId"]?.string == target.id })
    }
    let shown = Set(host.environments.map(\.id))
    for pair in paired where !shown.contains(pair["environmentId"]?.string ?? "") { pairedComputer(host, pair) }
    if !known, let reason = host.failure("pairing.subscribe") { host.unavailable("Could not load paired computers", reason) }
  }

  private func windowComputer(_ host: HostPage, _ target: SourceTarget, first: Bool, pair: JSONValue?) {
    let rows = host.rows, app = workspace.owner?.root, name = target.label
    let environment = host.answer("server.getConfig", on: target.id)?["environment"]
    let peer = app?.computers.first { $0.id == target.id }
    let home = first && target.id == (app?.homeID ?? target.id)
    let connected = target.host != nil
    let mayLeave = app != nil && (peer != nil || home && app?.destination?.local == false && app?.computers.isEmpty == false)
    let more = details(host, target.id, for: name)
    var controls: [NSView] = [more.button]
    if let app, peer != nil || home, !connected {
      controls.append(host.button("Connect", for: name) { [weak app] in app?.connectAgain(target.id) })
    }
    let state = home && connected ? NativeStrings.text("This window") : connected ? NativeStrings.text("Connected")
      : peer.map { $0.paused || $0.state == .needsPairing || $0.lastSeen == nil ? NativeStrings.text($0.label) : Connections.away($0.lastSeen) }
        ?? NativeStrings.text("Offline")
    let system = environment?["platform"]?["os"]?.string ?? pair?["os"]?.string
    rows.item(name, state, image: ComputerKind(system: system, name: name).image(workspace.s, connected: connected && !home), controls: controls,
      status: pair.flatMap(Self.pairTrouble))
    rows.mark(Self.connectionFold(target.id))
    guard more.open else { return }
    let shared = connected && host.can("settings:write", on: target)
    if shared || peer != nil || home && app != nil {
      let field = host.field(NativeStrings.format("Name of %@", name), value: name, width: 176) { [weak app] text in
        if shared {
          host.call("server.updateSettings", ["patch": .object(["environmentName": .string(text)])], on: target)
        }
        app?.renameComputer(target.id, text)
      }
      field.accepts = { !$0.isEmpty && $0.count <= 60 }
      rows.item("Name", controls: [field])
    }
    var leave: [NSView] = []
    if mayLeave {
      leave.append(host.button("Remove computer", for: name, destructive: true) { [weak self] in
        guard let pair, host.can("access:write") else {
          self?.workspace.confirmForget(target.id, name: name, over: self?.window)
          return
        }
        host.confirm(NativeStrings.format("Remove %@?", name), Self.removal(pair) + " "
          + NativeStrings.format("Its chats leave this window and stay on %@. Unsent drafts return when you pair again.", name), "Remove") {
          host.call("pairing.remove", ["environmentId": .string(target.id)])
          app?.forgetComputer(target.id)
        }
      })
      if connected { leave.append(host.button("Disconnect", for: name) { [weak app] in app?.pauseComputer(target.id) }) }
    }
    let version = environment?["serverVersion"]?.string.map { "Fox " + $0 }
    rows.item("Address", [target.address, version].compactMap { $0 }.joined(separator: " · "), controls: leave)
    if app?.keepsRoutes(target.id) == true { routeRows(host, target.id, name: name) }
    if let pair { sharedWork(host, pair, name: name, removes: !mayLeave) }
    if target.id == host.target?.id { relayRows(host, access(host, on: target).live?.paired ?? host.answer("pairing.subscribe")) }
  }

  private func pairedComputer(_ host: HostPage, _ pair: JSONValue) {
    let name = pair["label"]?.string ?? NativeStrings.text("Computer"), on = host.target?.host != nil && pair["status"]?.string == "on"
    let more = details(host, pair["environmentId"]?.string ?? "", for: name)
    let state = on ? NativeStrings.text("Connected") : Self.pairTrouble(pair)
      ?? settingsDate(pair["lastSeenAt"]?.string).map { Connections.away($0) } ?? NativeStrings.text("Offline")
    host.rows.item(name, state, image: ComputerKind(system: pair["os"]?.string, name: name).image(workspace.s, connected: on),
      controls: [more.button])
    host.rows.mark(Self.connectionFold(pair["environmentId"]?.string ?? ""))
    if more.open { sharedWork(host, pair, name: name, removes: true) }
  }

  private static func pairTrouble(_ pair: JSONValue) -> String? {
    switch pair["status"]?.string {
    case "removed": NativeStrings.text("It no longer knows this computer. Pair again.")
    case "other_version": NativeStrings.text("The two Fox versions do not match. Update both.")
    default: nil
    }
  }

  private static func removal(_ pair: JSONValue) -> String {
    NativeStrings.text("Neither computer can use the other one afterwards. Its work here stops.")
      + (pair["access"]?.string == "full-access"
        ? " " + NativeStrings.text("It had full access, so also check Connections for devices it added.") : "")
  }

  /// What the two computers may do with each other.
  private func sharedWork(_ host: HostPage, _ pair: JSONValue, name: String, removes: Bool) {
    let id = pair["environmentId"] ?? .null, editable = host.can("access:write")
    let choices = [("Memory only", "memory"), ("Memory and workers", "workers"), ("Full access", "full-access")]
    let current = pair["access"]?.string, was = pair["pairedAs"]?.string
    let system = ["darwin": "macOS", "linux": "Linux", "windows": "Windows"][pair["os"]?.string ?? ""]
    host.rows.item(NativeStrings.format("What %@ may do here", name),
      [system, pair["version"]?.string.map { "Fox " + $0 }].compactMap { $0 }.joined(separator: " · "),
      details: [was != nil && was != name ? NativeStrings.format("You paired it as %@.", was ?? "") : nil,
        Self.pairAccessText(current, here: name), Self.pairAccessText(pair["theirAccess"]?.string, there: name)].compactMap { $0 },
      controls: (removes ? [host.button("Remove", for: name, enabled: editable, destructive: true) {
        host.confirm(NativeStrings.format("Remove %@?", name), Self.removal(pair), "Remove") {
          host.call("pairing.remove", ["environmentId": id])
        }
      }] : []) + [
        host.choice(NativeStrings.format("What %@ may do here", name), choices, selected: current, enabled: editable) { value in
          let label = choices.first { $0.1 == value }?.0 ?? value
          host.confirm(NativeStrings.format("Change access for %@?", name), NativeStrings.format("Its access on this computer: %@.", NativeStrings.text(label)), "Change access", destructive: false) {
            host.call("pairing.setAccess", ["environmentId": id, "access": .string(value)])
          }
        },
      ])
    host.toggle(NativeStrings.format("My work may go to %@", name), on: pair["sendsWork"]?.bool == true, enabled: editable) {
      host.call("pairing.setSendsWork", ["environmentId": id, "sendsWork": .bool($0)])
    }
    if current != "memory", let answers = pair["answersWork"]?.bool {
      host.toggle(NativeStrings.format("%@ may answer for the workers it starts here", name), on: answers, enabled: editable) {
        host.call("pairing.setAnswersWork", ["environmentId": id, "answersWork": .bool($0)])
      }
    }
  }

  #if !FOX_STORE
    private func waysIn(_ host: HostPage, _ app: Application) {
      host.rows.section("Ways in", subtitle: "How other devices reach this computer. Only devices you pair get in.")
      for (title, route, on) in [("Same Wi-Fi", PhoneSheet.Route.local, app.sharedRoutes.local), ("Tailscale", .anywhere, app.sharedRoutes.tailscale)] {
        let closing = app.closingRoutes.contains(route)
        let button = on ? host.button("Turn off", for: title, enabled: host.can("access:write")) { [weak self, weak app] in
          Task {
            do { try await app?.closePhoneRoute?(route) } catch { self?.workspace.report(error.localizedDescription) }
          }
          Task { self?.redrawHostPage() }
        } : host.button("Turn on", for: title, enabled: host.can("access:write")) { [weak self] in
          if let self, let phone = phoneServer(host) { pairPhone(phone, route: route) }
        }
        host.rows.item(title, on ? NativeStrings.text("On") + ". " + NativeStrings.text("Turning this off restarts Fox’s server.") : "Off",
          controls: closing ? [] : [button], status: closing ? "Turns off as soon as no agent is working." : on ? app.portNote : nil)
      }
    }
  #endif

  static func pairAccessText(_ access: String?, here name: String) -> String? {
    switch access {
    case "memory": NativeStrings.format("Here, %@ can share memory, but cannot start workers.", name)
    case "workers": NativeStrings.format("Here, %@ can share memory and start workers.", name)
    case "full-access": NativeStrings.format("Here, %@ has full access.", name)
    default: nil
    }
  }

  static func pairAccessText(_ access: String?, there name: String) -> String? {
    switch access {
    case "memory": NativeStrings.format("On %@, this computer can share memory, but cannot start workers.", name)
    case "workers": NativeStrings.format("On %@, this computer can share memory and start workers.", name)
    case "full-access": NativeStrings.format("On %@, this computer has full access.", name)
    default: nil
    }
  }

  private func memoryRows(_ host: HostPage, computers: [JSONValue]) {
    guard let memory = host.answer("pairing.memory.subscribe") else { return }
    let rows = host.rows, editable = host.can("access:write") && memory["problem"]?.string == nil
    let projects = memory["projects"]?.elements ?? []
    let shared = projects.filter { $0["on"]?.bool == true }.count
    rows.section("Shared memory")
    rows.item("Shared memory", "Keeps the notes of the projects you choose the same on your computers.",
      status: memory["problem"]?.string != nil ? "FoxDB on this computer cannot share notes."
        : shared == 0 ? "No project is shared." : NativeStrings.format("%1$d of %2$d projects shared.", shared, projects.count))
    for project in projects {
      let held = Int(project["heldBack"]?.number ?? 0)
      host.toggle(project["title"]?.string ?? "Project", held > 0 ? NativeStrings.format("Notes that look private and stay here: %d", held) : "",
        on: project["on"]?.bool == true, enabled: editable) {
        host.call("pairing.memory.set", ["projectId": project["projectId"] ?? .null, "on": .bool($0)])
      }
    }
    if !projects.isEmpty {
      host.toggle("Notes that belong to no project", on: memory["allProjects"]?.bool == true, enabled: editable) {
        host.call("pairing.memory.set", ["projectId": .null, "on": .bool($0)])
      }
    }
    for computer in memory["computers"]?.elements ?? [] {
      let id = computer["environmentId"] ?? .null
      let name = computers.first { $0["environmentId"] == id }?["label"]?.string ?? "Paired computer"
      let syncing = computer["syncing"]?.bool == true
      let last = settingsRelativeDate(computer["lastSyncAt"]?.string).map { NativeStrings.format("Last sync %@", $0) } ?? "Not synced yet"
      rows.item(name, syncing ? "Syncing…" : last, controls: syncing ? [] : [
        host.button("Sync now", for: name, enabled: editable) {
          host.call("pairing.memory.syncNow", ["environmentId": id])
        },
      ], status: computer["problem"].flatMap { $0 == .null ? nil : "The last sync failed." })
      for offer in computer["offers"]?.elements ?? [] {
        let label = offer["label"]?.string ?? ""
        rows.item(NativeStrings.format("%1$@ shares “%2$@”", name, label), "No project here has the same Git history. Choose the one it belongs to.", controls: [
          host.choice(NativeStrings.format("Connect %@ to", label), projects.map { ($0["title"]?.string ?? "", $0["projectId"]?.string ?? "") },
            selected: nil, enabled: editable) {
            host.call("pairing.memory.connect", ["key": offer["key"] ?? .null, "projectId": .string($0)])
          },
        ])
      }
    }
  }

  // MARK: Sharing & access

  func sharingPage(_ host: HostPage) {
    let rows = host.rows
    let editable = host.can("access:write")
    let base = host.target?.address.flatMap(URL.init)
    let (access, live) = access(host, on: host.target)
    let question = host.environments.count < 2 ? NativeStrings.text("Sign out all other devices?")
      : NativeStrings.format("Sign out all other devices of %@?", host.target?.label ?? "")
    rows.section("Links", subtitle: "A link lets one more device or computer in. It works once.", headerAction: SettingsActions([
      host.button("Sign out others", for: "every device but this one", enabled: editable && access.devices.contains { !$0.current }) {
        let back = access.devices.contains { !$0.current && $0.usesConnect } && !Self.asksBeforeConnect(host)
        host.confirm(question, NativeStrings.text("Each one must pair again. Paired computers stay.")
          + (back ? " " + NativeStrings.text("Devices of your account can sign back in through Fox Connect, because approval is off.") : ""), "Sign out") {
          host.mutate { try await $0.signOut { _ in true } }
        }
      },
      host.button("Create link", for: "a new device", enabled: editable && base != nil) { [weak self] in
        self?.createLink(host)
      },
    ]))
    if !access.received {
      if let reason = host.failure("subscribeAuthAccess") { host.unavailable("Couldn't check who has access", reason) }
      else { rows.item("Checking who has access…") }
    } else if access.links.isEmpty { rows.item("No open links") }
    for link in access.links {
      let name = link["label"]?.string ?? "Pairing link"
      rows.item(name, settingsDate(link["expiresAt"]?.string).map {
        NativeStrings.format("Expires %@", settingsMoment($0, day: .omitted))
      } ?? "Not used yet")
    }
    let devices = access.devices.filter { !$0.current }
    if !devices.isEmpty {
      rows.section("Devices")
      for device in devices {
        deviceRows(host, device, online: live?.online ?? true, twins: devices)
      }
    }
    let name = host.config["environment"]?["label"]?.string ?? host.target?.label ?? "This computer"
    rows.section(name)
    let version = host.config["environment"]?["serverVersion"]?.string
    rows.item("Version", [version, host.target?.address].compactMap { $0 }.joined(separator: " · "))
    if let mcp = base?.appending(path: "mcp") {
      rows.item("MCP URL", NativeStrings.format("Give this URL to an agent running on this computer: %@", mcp.absoluteString), controls: [
        host.button("Copy", for: "MCP URL") {
          NSPasteboard.general.clearContents()
          NSPasteboard.general.setString(mcp.absoluteString, forType: .string)
        },
      ])
    }
    host.toggle("Open local pages on other devices",
      "Lets other devices open this computer's local servers. Off: browser tabs stream from this computer.",
      on: host.settings["enablePreviewTunnel"]?.bool ?? true, enabled: host.can() && !host.settings.isEmpty) {
      host.patch(["enablePreviewTunnel": .bool($0)])
    }
    let shares = host.answer("guestShare.list")?["shares"]?.elements ?? []
    guard !shares.isEmpty else { return }
    rows.section("Shared chats")
    for share in shares {
      let title = share["title"]?.string ?? "Chat"
      rows.item(title, share["guestName"]?.string ?? "Active link", controls: [
        host.button("Open", for: title) { [weak self] in
          guard let id = share["threadId"]?.string else { return }
          guard let self else { return }
          workspace.open(windowID(id, on: host.target))
          window?.close()
        },
        host.button("Stop sharing", for: title, enabled: host.can("orchestration:operate"), destructive: true) {
          host.confirm(NativeStrings.format("Stop sharing “%@”?", title), "The guest link will stop working.", "Stop sharing") {
            host.call("orchestration.dispatchCommand", ["type": .string("thread.guest-share.close"),
              "commandId": .string(UUID().uuidString), "threadId": share["threadId"] ?? .null, "shareId": share["shareId"] ?? .null])
          }
        },
      ])
    }
  }

  func phoneMarks(_ rows: SettingsRows, _ list: PhoneDevices) {
    for phone in list.devices.filter(workspace.isPhone).sorted(by: { $0.added > $1.added }).prefix(3) {
      let check = PhoneMark.check(workspace.s)
      check.setAccessibilityElement(true)
      check.setAccessibilityLabel(NativeStrings.text(phone.phoneState))
      rows.item(phone.phoneState, phone.name ?? "", controls: [check])
    }
  }

  private func phoneServer(_ host: HostPage) -> (any GeneralHostAPI)? {
    host.target?.id == projectTargets.first?.id ? generalAPI : host.target?.server as? any GeneralHostAPI
  }

  func pairPhone(_ server: any GeneralHostAPI, route: PhoneSheet.Route? = nil) {
    guard let window, window.attachedSheet == nil, let host = server as? any PhonePairingHost else { return }
    let peer = workspace.computers.first { $0.server as AnyObject === server }
    workspace.presentPhone(host, permissions: peer?.facts.permissions ?? workspace.permissions,
      routes: workspace.phoneRoutes(peer), route: route, on: window) { [weak self] in self?.showPhoneAlertsSetup() }
  }

  private func createLink(_ host: HostPage) {
    guard let server = host.target?.host, let address = host.target?.address else { return }
    let generation = hostGeneration
    Task { [weak self] in
      let token = try? await server.projectSettingsRequest("auth.pairingToken", [:]).string
      guard let self, hostGeneration == generation, let window else { return }
      guard let token, let url = try? storeLink(address, code: token) else {
        notice.stringValue = NativeStrings.text("Couldn’t create a pairing link. Check your access.")
        needsLayout = true
        return
      }
      let form = SettingsForm(workspace.s, title: "Pairing link", verb: "Copy", language: workspace.p.language)
      form.note("Open this link on the device you want to pair. It works once.")
      form.field("Link", value: url.absoluteString).isEditable = false
      form.present(on: window) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(url.absoluteString, forType: .string)
        return nil
      }
      if let rows = subviews.compactMap({ $0 as? SettingsRows }).first { loadHostPage(rows) }
    }
  }

  // MARK: Archived chats

  /// The archived chats of every connected computer, the newest first.
  func archivedPage(_ host: HostPage) {
    let rows = host.rows
    let method = "orchestration.getArchivedShellSnapshot"
    let input: [String: JSONValue] = ["compactShell": .bool(false), "compactIds": .bool(false)]
    let several = host.environments.count > 1
    rows.section("Archived chats")
    for target in host.environments where target.host == nil {
      rows.item("Computer disconnected", target.label, controls: [host.button("Retry", for: target.label) { [weak self] in self?.render() }])
    }
    let online = host.environments.filter { $0.host != nil }
    var chats: [(chat: JSONValue, place: SourceTarget, project: Project?)] = [], answers = 0
    for target in online {
      if let reason = host.failure(method, input, on: target.id) {
        host.unavailable(several ? NativeStrings.format("Could not load the archived chats of %@", target.label) : "Could not load archived chats", reason)
        continue
      }
      guard let answer = host.answer(method, input, on: target.id) else {
        rows.item("Loading archived chats", several ? target.label : "")
        continue
      }
      answers += 1
      chats += (answer["threads"]?.elements ?? []).map { chat in
        (chat, target, target.shell.projects.first { ComputerID.local($0.id) == chat["projectId"]?.string.map(ComputerID.local) })
      }
    }
    if chats.isEmpty {
      guard answers > 0, answers == online.count else { return }
      rows.item("No archived chats", "Chats you archive stay here and can be restored at any time.")
      rows.item("Archive a chat", "From its menu in the sidebar.")
      return
    }
    chats.sort { ($0.chat["archivedAt"]?.string ?? "") > ($1.chat["archivedAt"]?.string ?? "") }
    let query = hostState.archiveQuery.split(whereSeparator: \.isWhitespace)
    rows.item("Search archived chats", controls: [
      host.field("Search archived chats", value: hostState.archiveQuery,
        placeholder: several ? "Title, project or computer" : "Title or project") { [weak self] text in
        self?.hostState.archiveQuery = text
        self?.hostState.archivedLimit = 100
        self?.redrawHostPage()
      },
    ])
    let found = chats.filter { entry in
      let text = [entry.chat["title"]?.string, entry.project?.name, several ? entry.place.label : nil].compactMap { $0 }.joined(separator: " ")
      return query.allSatisfy { text.localizedStandardContains(String($0)) }
    }
    if found.isEmpty { rows.item("No matching archived chats", "Try another title, project, or computer.") }
    for (chat, place, project) in found.prefix(hostState.archivedLimit) {
      guard let id = chat["id"]?.string else { continue }
      let title = chat["title"]?.string ?? "Untitled chat"
      let reason = host.writeBlock("orchestration:operate", on: place), server = place.server
      func send(_ action: FoxCommand) {
        guard let server else { return }
        hostMutation(rows) { try await server.send(action) }
      }
      let when = settingsRelativeDate(chat["archivedAt"]?.string).map { NativeStrings.format("Archived %@", $0) }
      let detail = [several ? place.label : nil, project?.name, when].compactMap { $0 }.joined(separator: " · ")
      let named = several ? [title, place.label].joined(separator: ", ") : title
      let window = windowID(id, on: place)
      let open = { [weak self] in
        guard let self else { return }
        workspace.owner?.root.archivedPaletteChats[window] = title
        workspace.open(window)
      }
      let menu = NSMenu()
      menu.appearance = workspace.appearance
      menu.chatAction(NativeStrings.text("Open"), run: open)
      menu.chatAction("Restore", reason: reason) { send(.unarchive(id)) }
      menu.addItem(.separator())
      menu.chatAction("Delete…", reason: reason) {
        host.confirm("Delete chat?", [title, place.label].joined(separator: "\n"), "Delete") { send(.delete(id)) }
      }
      let back = host.button("Restore", for: named, reason: reason) { send(.unarchive(id)) }
      rows.block(ArchivedChatRow(workspace.s, title: title, detail: detail, actionName: named,
        mark: project.flatMap { workspace.isScratch($0) ? nil : ProjectMark.image($0, style: workspace.s) }, back: back, menu: menu, open: open),
        height: SettingsMeasures.tallRow, target: title)
    }
    if hostState.archivedLimit < found.count {
      rows.item(NativeStrings.format("Showing %1$@ of %2$@", String(hostState.archivedLimit), String(found.count)), controls: [
        host.button("Show more", for: "archived chats") { [weak self] in
          self?.hostState.archivedLimit += 100
          self?.redrawHostPage()
        },
      ])
    }
  }

  // MARK: About

  func aboutPage(_ host: HostPage) {
    let rows = host.rows
    let info = Bundle.main.infoDictionary ?? [:]
    let version = info["FoxReleaseVersion"] as? String ?? info["FoxBuildVersion"] as? String ?? info["CFBundleShortVersionString"] as? String
    let build = (info["CFBundleVersion"] as? String).map { NativeStrings.format("Build %@", $0) }
    let label = [version, build].compactMap { $0 }.joined(separator: ", ")
    rows.section("App")
    rows.item("Version", label.isEmpty ? "Development build" : label)
    #if FOX_STORE
      rows.item("Updates", "Delivered through the Mac App Store.")
      #if FOX_STORE_ENGINE
        rows.item("On this Mac", "This edition runs Codex in the folders you choose. Apple does not let it open terminals, control other apps, run other agents or work in the background after you quit. Connect to another computer with Fox for these.")
      #endif
    #else
      if let updater = workspace.updater {
        let action: ActionButton
        switch updater.state {
        case .available: action = host.button("Download", for: "update") { updater.download() }
        case .ready: action = host.button("Update now", for: "Fox") { updater.apply(force: true) }
        case .failed: action = host.button("Try again", for: "update") { updater.retry() }
        default:
          action = host.button("Check now", for: "updates",
            enabled: ![.checking, .downloading, .installing].contains(updater.state)) { updater.check() }
        }
        rows.item("Software update", updater.text, controls: [action])
        host.toggle("Automatic downloads", on: updater.automatic) { updater.automatic = $0 }
        rows.item("Update channel", controls: [
          host.choice("Update channel", [("Stable", "Stable"), ("Beta", "Beta")], selected: updater.channel.title) {
            updater.channel = $0 == "Beta" ? .beta : .latest
          },
        ])
      } else {
        rows.item("Software update", "Automatic updates are not available in this build.")
      }
      rows.item("What’s new", controls: [
        host.button("Open", for: "release notes") { Outside.open(UpdateSource.releases) },
      ])
      if let app = workspace.owner?.root, app.localSetup != nil {
        rows.item("Welcome page", "Choose a look, set up agents and import projects.", controls: [
          host.button("Open", for: "welcome page") { [weak app] in app?.showFirstRun() },
        ])
      }
      shellCommandRow(host)
    #endif
    if let app = workspace.owner?.root {
      rows.item("Walkthrough", "The first steps and what else Fox can do.", controls: [
        host.button("Show the walkthrough", for: "Fox") { [weak app] in app?.tour.startWalk() },
        host.button("See what else Fox can do", for: "walkthrough") { [weak app] in app?.tour.openFromMenu() },
      ])
    }
    if let phone = phoneServer(host) {
      hostState.polls = true
      phoneMarks(rows, PhoneDevices(access: host.answer("subscribeAuthAccess")?["payload"]))
      rows.item("Mobile app", "Connect to your server from your phone or tablet.", controls: [
        host.button("Pair a phone or tablet", for: "Fox", enabled: host.can("access:write")) { [weak self] in self?.pairPhone(phone) },
      ])
    }
    rows.section("Legal")
    rows.item("Usage data guide", "Fox sends no usage data unless you set that up.", controls: [
      host.button("View guide", for: "usage data") {
        if let url = URL(string: "https://github.com/ManavA/fox-app/blob/main/docs/user/telemetry.md") {
          Outside.open(url)
        }
      },
    ])
    rows.item("Open source licenses", "Notices for dependencies, assets, and optional tools used by Fox.", controls: [
      host.button("View licenses", for: "open source software") { [weak self] in self?.select(.licenses) },
    ])
  }

  #if !FOX_STORE
    private func shellCommandRow(_ host: HostPage) {
      guard let command = shellCommand else { return }
      let place = command.place, name = "fox-app"
      let words = switch place {
      case .absent: NativeStrings.text("Use fox-app from any terminal.")
      case .ready: NativeStrings.format("Installed at %@. Open a new terminal to use it.", ShellCommand.shownPath)
      case .offPath where command.startup == nil:
        NativeStrings.format("Installed at %@, which is not on your PATH yet. Add its folder to your PATH to run fox-app.", ShellCommand.shownPath)
      case .offPath: NativeStrings.format("Installed at %@, which is not on your PATH yet.", ShellCommand.shownPath)
      case .other(let path): NativeStrings.format("Another fox-app at %@ runs first in a new terminal. Remove it to use the one of Fox.", path)
      }
      func act(_ title: String, _ failure: String, enabled: Bool = true, _ run: @escaping () throws -> Void) -> ActionButton {
        host.button(title, for: name, enabled: enabled) { [weak self] in
          do {
            try run()
            self?.commandProblem = nil
          } catch { self?.commandProblem = NativeStrings.text(failure) + ". " + error.localizedDescription }
          self?.redrawHostPage()
        }
      }
      var controls = [NSView]()
      if place == .offPath, command.startup != nil {
        controls.append(act("Add to PATH", "Could not add fox-app to PATH") { try command.addToPath() })
      }
      controls.append(command.installed ? act("Remove", "Could not remove fox-app") { try command.remove() }
        : act("Install", "Could not install fox-app", enabled: place == .absent) { try command.install() })
      host.rows.item("fox-app command", words, controls: controls, status: commandProblem)
    }
  #endif

  func licensesPage(_ host: HostPage) {
    guard let entries = hostState.licenses else {
      host.rows.item("Loading…")
      guard let resources = Bundle.main.resourceURL else { return }
      Task { [weak self] in
        let entries = await Task.detached { LicenseCatalog.read(resources) }.value
        guard let self else { return }
        hostState.licenses = entries
        if page == .licenses { redrawHostPage() }
      }
      return
    }
    guard !entries.isEmpty else {
      host.rows.item("License files aren’t available in this build.")
      return
    }
    host.rows.section("")
    host.rows.block(LicenseList(entries, style: workspace.s) { [weak self] entry in
      guard let self, let window, window.attachedSheet == nil else { return }
      LicenseList.text(entry, style: workspace.s, language: workspace.p.language).present(on: window)
    }, height: LicenseList.height, target: "Open source licenses")
  }

  // MARK: Browser & devices

  func browserPage(_ host: HostPage) {
    let rows = host.rows, scope = host.scope
    rows.section("Agent access")
    scope.toggle("enableAgentBrowserAccess", "Agent browser access",
      "The browser in Fox. A project can have its own choice.", default: true)
    #if !FOX_STORE
      rows.section("Browsing")
      rows.item("Open links in", controls: [
        host.choice("Open links in", BrowserLinkTarget.allCases.map { ($0.title, $0.rawValue) },
          selected: (workspace.p.browserLinkTarget ?? .system).rawValue) { [weak self] value in
          self?.change { $0.browserLinkTarget = BrowserLinkTarget(rawValue: value) }
        },
      ])
      let engines = BrowserSearchEngine.allCases
      let engine = workspace.p.browserSearchEngine ?? .duckduckgo
      rows.item("Search engine", "For words you type in the address bar.", controls: [
        host.choice("Search engine", engines.map { ($0.title, $0.rawValue) }, selected: engine.rawValue) { [weak self] value in
          self?.change { $0.browserSearchEngine = BrowserSearchEngine(rawValue: value) }
        },
      ])
      if engine == .custom {
        let field = host.field("Custom search URL", value: workspace.p.browserCustomSearchUrl ?? "",
          placeholder: "https://example.com/?q=%s", width: 280) { [weak self] text in
          self?.change { $0.browserCustomSearchUrl = text }
        }
        field.accepts = {
          $0.contains("%s") && webAddress($0.replacingOccurrences(of: "%s", with: "search")) != nil
        }
        rows.item("Custom search URL", "Use %s where the search terms should go.", controls: [field])
      }
      host.fold("Advanced", targets: ["Default browser zoom", "Default browser appearance"]) {
        let zooms: [Double] = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5]
        rows.item("Default browser zoom", "For new browser tabs.", controls: [
          host.choice("Default browser zoom", zooms.map { ("\(Int(($0 * 100).rounded()))%", String($0)) },
            selected: String(workspace.p.browserDefaultZoomFactor ?? 1), width: 112) { [weak self] value in
            self?.change { $0.browserDefaultZoomFactor = Double(value) }
          },
        ])
        rows.item("Default browser appearance", "For new browser tabs.", controls: [
          host.choice("Default browser appearance", [("System", "system"), ("Light", "light"), ("Dark", "dark")],
            selected: workspace.p.browserDefaultAppearance ?? "system", width: 112) { [weak self] value in
            self?.change { $0.browserDefaultAppearance = value }
          },
        ])
      }
    #endif
    rows.section("Devices")
    scope.toggle("enableDeviceSupport", "Use devices", "Simulators and emulators of this computer.")
    scope.toggle("enableAgentDeviceAccess", "Agents can use devices", "New chats can open and operate them.")
  }

  // MARK: Scheduled tasks

  func schedulesPage(_ host: HostPage) {
    let rows = host.rows
    let answer = host.answer("scheduledTasks.subscribe")
    let projects = host.target?.shell.projects ?? []
    let project = hostState.scheduleProject
    let staleProject = project.map { id in !projects.contains { $0.id == id } } ?? false
    let staleComputer = sourceControl.environment.map { id in !host.environments.contains { $0.id == id } } ?? false
    let tasks = (answer?["tasks"]?.elements ?? []).filter { project == nil || $0["projectId"]?.string == project }
    let editable = host.can("orchestration:operate")
    let offered = Self.scheduleOffers(host), zone = Self.scheduleZone(host)
    let canChooseFolder = host.target?.server is RemoteServer
    rows.section("Scheduled tasks", headerAction: host.button("New task", for: "schedule",
      enabled: !staleComputer && editable && (!projects.isEmpty || canChooseFolder)) { [weak self] in
      self?.editSchedule(host, task: nil, draft: nil)
    })
    if staleComputer {
      rows.item("Unavailable selection")
      return
    }
    if projects.count > 1 || project != nil {
      let names = distinctDisplayNames(projects.map(\.name))
      let titles = [ProjectScopeChoice.Option(title: "All projects")] + names.map { .init(title: $0) }
        + (staleProject ? [.init(title: "Unavailable selection", offline: true)] : [])
      let selection = staleProject ? titles.count - 1 : projects.firstIndex { $0.id == project }.map { $0 + 1 } ?? 0
      let filter = ProjectScopeChoice("Project", options: titles, selected: selection, style: workspace.s) { [weak self] index in
        guard let self, index >= 0, index <= projects.count else { return }
        hostState.scheduleProject = index == 0 ? nil : projects[index - 1].id
        redrawHostPage()
      }
      rows.item("Project", controls: [filter])
    }
    if staleProject {
      rows.item("Unavailable selection")
      return
    }
    if answer == nil {
      if let reason = host.failure("scheduledTasks.subscribe") { host.unavailable("Could not load scheduled tasks", reason) }
      else { rows.item("Loading scheduled tasks…") }
      return
    }
    for task in tasks {
      let title = task["title"]?.string ?? "Task", id = task["id"] ?? .null
      let on = task["enabled"]?.bool == true
      let last = settingsRelativeDate(task["lastRunAt"]?.string)
      let state = ["running": "Running", "succeeded": "Succeeded", "failed": "Failed"][task["lastRunStatus"]?.string ?? ""]
      let next = settingsDate(task["nextRunAt"]?.string).map { settingsMoment($0) }
      let webhook = task["schedule"]?["type"]?.string == "webhook"
      let project = projects.first { $0.id == task["projectId"]?.string }?.name
      var controls: [NSView] = [
        host.button("Delete", for: title, enabled: editable, destructive: true) {
          host.confirm(NativeStrings.format("Delete “%@”?", title), "This cannot be undone.", "Delete") {
            host.call("scheduledTasks.delete", ["id": id])
          }
        },
        webhook ? host.button("Deliveries", for: title) { [weak self] in self?.showDeliveries(host, task: task, title: title) }
          : host.button("Run now", for: title, enabled: editable) { host.call("scheduledTasks.runNow", ["id": id]) },
      ]
      if offered.contains("scheduledTaskWhenAsleep") {
        controls.append(host.button("History", for: title) { [weak self] in
          self?.showScheduleHistory(host, task: task, title: title)
        })
      }
      controls.append(host.button("Edit", for: title, enabled: editable) { [weak self] in
        self?.editSchedule(host, task: task, draft: nil)
      })
      controls.append(SettingsSwitch(NativeStrings.format("Enable %@", title), on: on, enabled: editable) {
        host.call("scheduledTasks.setEnabled", ["id": id, "enabled": .bool($0)])
      })
      rows.item(title, [NativeStrings.text(ScheduleText.timing(task["schedule"] ?? .null, zone: zone)), project].compactMap { $0 }.joined(separator: " · "),
        details: [!on ? "Paused" : webhook ? "Listening" : next.map { NativeStrings.format("Next run %@", $0) } ?? "Not scheduled",
          state.map { last == nil ? $0 : NativeStrings.format($0 + " %@", last!) } ?? "Never run",
          task["blockedByPolicy"]?.string ?? task["lastRunError"]?.string.map(ScheduleText.failure)].compactMap { $0 },
        controls: controls, target: id.string.map { "scheduled-task:" + $0 })
    }
    guard tasks.isEmpty else { return }
    if project != nil {
      rows.item("No tasks in this project")
      return
    }
    rows.item("No scheduled tasks yet",
      "A task runs a prompt on a schedule, and shows up in the sidebar as a chat when it runs.")
    rows.section("Start from an example")
    for example in ScheduleText.examples {
      rows.item(example.title, example.prompt, details: [ScheduleText.timing(example.schedule)], controls: [
        host.button("Use template", for: example.title, enabled: editable && (!projects.isEmpty || canChooseFolder)) { [weak self] in
          self?.editSchedule(host, task: nil, draft: example)
        },
      ])
    }
    rows.section("How a run works")
    rows.item("On schedule", "The task starts at its time as long as the computer is running.")
    rows.item("In its workspace", "A project folder or a fresh folder copy, with the model you chose.")
    rows.item("As a chat", "It lands in the sidebar as a chat, like any other run.")
  }

  private static func scheduleZone(_ host: HostPage) -> TimeZone? {
    host.answer("scheduledTasks.subscribe")?["timeZone"]?.string.flatMap(TimeZone.init(identifier:))
  }

  private static func scheduleOffers(_ host: HostPage) -> Set<String> {
    let capabilities = host.config["environment"]?["capabilities"]?.fields ?? [:]
    return Set(["scheduledTaskGateScripts", "scheduledTaskCheckChoice", "scheduledTaskWhenAsleep",
      "scheduledTaskThreadModes", "scheduledTaskSendMode"].filter { capabilities[$0] == .bool(true) })
  }

  private func editSchedule(_ host: HostPage, task: JSONValue?, draft: ScheduleText.Example?) {
    guard let window, let (form, save) = scheduleForm(host, task: task, draft: draft) else { return }
    form.present(on: window, save: save)
  }

  func scheduleForm(_ host: HostPage, task: JSONValue?, draft: ScheduleText.Example?,
    reusing existing: SettingsForm? = nil, carried: JSONValue? = nil
  ) -> (SettingsForm, () -> String?)? {
    guard let target = host.target else { return nil }
    var projects = target.shell.projects
    let remote = target.server as? RemoteServer
    let models = ProjectSettingsValues.models(
      providers: hostState.configs[target.id]?.providers ?? [], settings: host.settings)
    guard (!projects.isEmpty || remote != nil), !models.isEmpty || task != nil else {
      host.confirm("No agent is ready", "Set up an agent under Agents & accounts, then add a task.", "Open agent settings", destructive: false) {
        [weak self] in self?.select(.agents)
      }
      return nil
    }
    let schedule = task?["schedule"] ?? carried?["schedule"] ?? draft?.schedule
      ?? .object(["type": .string("fixed_time"), "timeOfDay": .string("09:00")])
    let title = task == nil ? "New task" : "Edit task"
    let form = existing ?? SettingsForm(workspace.s, title: title,
      verb: task == nil ? "Create task" : "Save task", language: workspace.p.language)
    existing?.rebuild(title)
    let name = form.field("Name", value: task?["title"]?.string ?? carried?["title"]?.string ?? draft?.title ?? "")
    let prompt = form.multiline("Prompt", value: task?["prompt"]?.string ?? carried?["prompt"]?.string ?? draft?.prompt ?? "")
    func picker(_ title: String, _ options: [String], _ index: Int?) -> Choice {
      let titles = distinctDisplayNames(options)
      let choice = Choice(title, titles, titles.isEmpty ? "" : titles[index ?? 0]) { _ in }
      form.add(title, choice, height: 28)
      return choice
    }
    let computers = host.environments.filter { target in
      guard host.can("orchestration:operate", on: target), !target.shell.projects.isEmpty || target.server is RemoteServer
      else { return false }
      let config = hostState.configs[target.id]
      return !ProjectSettingsValues.models(providers: config?.providers ?? [], settings: config?.settings ?? [:]).isEmpty
    }
    let runsOn = task == nil && computers.count > 1
      ? picker("Runs on", computers.map(\.label), computers.firstIndex { $0.id == target.id }) : nil
    let preferredProject = task?["projectId"]?.string ?? (carried == nil ? hostState.scheduleProject : nil)
    let project = picker("Project", projects.map(\.name), projects.firstIndex { $0.id == preferredProject })
    let selectedProject: () -> Project? = { [weak project] in
      guard let index = project?.indexOfSelectedItem, projects.indices.contains(index) else { return nil }
      return projects[index]
    }
    var projectChanged: () -> Void = {}
    if remote != nil {
      let button = workspace.s.button(NativeStrings.text("Choose a folder…")) { [weak self, weak form] in
        guard let self, let form, let container = form.dialog.panel.contentView else { return }
        guard let place = workspace.places.first(where: { workspace.environment(of: $0.id) == target.id }) else {
          form.tell(NativeStrings.format("%@ is disconnected.", target.label))
          return
        }
        workspace.showProjectPanel(place: place, in: container, failed: { [weak form] in form?.tell($0) }) { [weak form] picked in
          if !projects.contains(where: { $0.id == picked.id }) { projects.append(picked) }
          project.removeAllItems()
          project.addItems(withTitles: distinctDisplayNames(projects.map(\.name)))
          project.selectItem(at: projects.firstIndex { $0.id == picked.id } ?? 0)
          projectChanged()
          form?.tell("")
        }
      }
      form.block(button, height: 28)
    }
    let selection = task?["modelSelection"] ?? carried?["modelSelection"] ?? host.settings["defaultModelSelection"]
    var choices = models.map { entry in
      (name: entry.provider.title + " · " + entry.model.name, value: JSONValue.object([
        "instanceId": .string(entry.provider.instanceId), "model": .string(entry.model.slug)]))
    }
    var chosenModel = choices.firstIndex { $0.value["instanceId"] == selection?["instanceId"] && $0.value["model"] == selection?["model"] }
    if let chosenModel, let selection { choices[chosenModel].value = selection }
    // A saved model that is hidden, or whose agent is away for now, stays the model of the task.
    if chosenModel == nil, let saved = task?["modelSelection"], let agent = saved["instanceId"]?.string, let slug = saved["model"]?.string {
      let provider = hostState.configs[target.id]?.providers?.first { $0.instanceId == agent }
      choices.insert(((provider?.title ?? agent) + " · " + (provider?.models.first { $0.slug == slug }?.name ?? slug), saved), at: 0)
      chosenModel = 0
    }
    guard !choices.isEmpty else { return nil }
    let model = picker("Model", choices.map(\.name), chosenModel)
    /// A new task runs while nobody looks, so it stays out of the folder that the person works in.
    let strategy = task == nil ? carried?["workspaceStrategy"]
      ?? .object(["type": .string("worktree"), "startFromOrigin": .bool(true)]) : task?["workspaceStrategy"]
    let offers = Self.scheduleOffers(host)
    let place = picker("Workspace", ["Use the project folder", "Create a new folder copy", "Use another folder"],
      ScheduleFolder.place(strategy).rawValue)
    let server = target.host
    let folder = ScheduleFolder(strategy, kept: task != nil, style: workspace.s) { path in
      guard let server else { throw FoxClientError.disconnected }
      let (refs, isRepo) = try await ScheduleFolder.answer(path, from: server)
      guard isRepo == false, let id = projects.first(where: { $0.path == path })?.id else { return ScheduleFolder.Source(refs: refs) }
      let inside = try? await server.projectSettingsRequest("workspace.listFolders", ["projectId": .string(id)])
      return ScheduleFolder.Source(refs: refs, copies: inside.map { $0["folders"]?.elements.contains { $0["state"] == .string("git") } == true })
    }
    func stack(_ rows: FormRows) {
      form.block(rows, height: rows.wanted)
      rows.changed = { [weak rows, weak form] in if let rows { form?.resize(rows, to: rows.wanted) } }
    }
    stack(folder)
    let address = WebhookAddressRow(task, base: target.address, host: server, enabled: host.can("orchestration:operate"), style: workspace.s)
    let webhook = schedule["type"]?.string == "webhook"
    let denied = host.config["managedPolicy"]?["limits"]?["webhookTasks"] == .bool(false)
    let time = ScheduleTime(schedule, webhook: denied && !webhook ? nil : address == nil ? "The URL appears after you save." : "",
      saved: task != nil, paused: task?["enabled"] == .bool(false), zone: Self.scheduleZone(host), style: workspace.s)
    form.add("When", time, height: ScheduleTime.height)
    address?.replaced = { [weak self] endpoint in
      self?.hostChange("scheduledTasks.subscribe", on: target.id) { answer in
        var fields = answer.fields
        fields["tasks"] = .array((answer["tasks"]?.elements ?? []).map { entry in
          guard entry["id"] == task?["id"] else { return entry }
          return .object(entry.fields.merging(["webhook": endpoint]) { $1 })
        })
        return .object(fields)
      }
    }
    let hook = FormRows(workspace.s)
    if let address { hook.nest(address) { [weak time] in time?.isWebhook == true } }
    stack(hook)
    let options = ScheduleOptions(task ?? carried, offers: offers, style: workspace.s)
    form.block(options, height: options.wanted)
    options.changed = { [weak options, weak form] in if let options { form?.resize(options, to: options.wanted) } }
    let first = selectedProject()
    let destination = !offers.contains("scheduledTaskThreadModes") ? nil : ScheduleDestination(task, project: first?.id ?? "",
      sendsModes: offers.contains("scheduledTaskSendMode"), style: workspace.s, chats: { [weak self] in
        self?.projectTargets.first { $0.id == target.id }?.shell.chats ?? target.shell.chats
      }, search: { query in
        try await server?.projectSettingsRequest("orchestration.searchThreads", ["query": .string(query), "titlesOnly": .bool(true),
          "projectIds": .array(projects.map { .string($0.id) }), "limit": .number(30)]) ?? .null
      })
    let advanced = ScheduleAdvanced(task ?? carried, destination: destination, style: workspace.s)
    stack(advanced)
    func follow() { model.isEnabled = destination?.thread == nil }
    destination?.switched = follow
    follow()
    let saved = address != nil
    time.switched = { [weak form, weak options, weak time, weak advanced, weak hook, weak prompt] in
      guard let options, let time else { return }
      options.show(daily: time.isDaily, webhook: time.isWebhook)
      advanced?.show(webhook: time.isWebhook)
      hook?.refresh()
      let height = time.isWebhook && saved ? 28 : time.wanted
      time.setFrameSize(NSSize(width: time.frame.width, height: height))
      if let row = time.superview { form?.resize(row, to: 22 + height) }
      if time.isWebhook, prompt?.string.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == true {
        prompt?.string = "Handle this webhook:\n{{body}}"
      }
    }
    time.switched()
    place.choose = { [weak folder, weak place] _ in
      guard let place, let pick = selectedProject() else { return }
      folder?.show(ScheduleFolder.Place(rawValue: place.indexOfSelectedItem) ?? .project, in: pick.path)
    }
    place.autoenablesItems = false
    let style = workspace.s
    folder.learned = { [weak folder, weak place] in
      guard let folder, let place, let copy = place.item(at: ScheduleFolder.Place.copy.rawValue) else { return }
      copy.isEnabled = folder.canCopy
      copy.attributedTitle = NSAttributedString(string: copy.title, attributes: [
        .font: style.settingsRowFont, .foregroundColor: folder.canCopy ? style.text : style.muted])
      place.selectItem(at: folder.place.rawValue)
      place.needsDisplay = true
    }
    if let first { folder.show(folder.place, in: first.path) }
    destination?.left = { [weak folder] in
      guard let folder, folder.place == .project, let pick = selectedProject() else { return }
      folder.forget()
      folder.show(.copy, in: pick.path)
    }
    var current = first?.id
    projectChanged = { [weak folder, weak destination] in
      guard let folder, let next = selectedProject(), next.id != current else { return }
      current = next.id
      let home = next.id == task?["projectId"]?.string
      let bound = destination?.thread != nil
      destination?.move(to: next.id, saved: home)
      if home { folder.restore(strategy, kept: true) } else {
        folder.forget()
        if bound, folder.place == .project { folder.show(.copy, in: next.path) }
      }
      folder.show(folder.place, in: next.path)
    }
    project.choose = { _ in projectChanged() }
    options.run = { [weak host = target.host as AnyObject?] input in
      guard let host = host as? any ProjectSettingsHost else { throw FoxClientError.disconnected }
      return try await host.projectSettingsRequest("scheduledTasks.tryCheck", input)
    }
    options.tryButton.run = { [weak options] in
      guard let pick = selectedProject() else { return }
      Task { await options?.tryNow(project: pick.id,
        thread: destination.map { $0.thread.map(JSONValue.string) ?? .null } ?? task?["threadId"],
        strategy: folder.strategy) }
    }
    /// Everything that the dialog shows now, without a check.
    func shown(for pick: Project) -> [String: JSONValue] {
      var input: [String: JSONValue] = [
        "title": .string(name.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)),
        "prompt": .string(prompt.string.trimmingCharacters(in: .whitespacesAndNewlines)),
        "enabled": task?["enabled"] ?? .bool(true),
        "schedule": time.isWebhook ? advanced.webhook.schedule(whole: !webhook) : time.value ?? .null,
        "projectId": .string(pick.id),
        "workspaceStrategy": folder.strategy,
        "modelSelection": choices[model.indexOfSelectedItem].value,
        "runtimeMode": task?["runtimeMode"] ?? host.settings["defaultRuntimeMode"].flatMap { $0 == .null ? nil : $0 } ?? .string("full-access"),
        "interactionMode": task?["interactionMode"] ?? .string("default"),
      ]
      input.merge(options.fields) { $1 }
      input.merge(destination?.fields ?? [:]) { $1 }
      return input
    }
    runsOn?.choose = { [weak self, weak form, weak runsOn] _ in
      guard let self, let form, let runsOn, computers.indices.contains(runsOn.indexOfSelectedItem) else { return }
      let next = computers[runsOn.indexOfSelectedItem]
      guard next.id != target.id else { return }
      let nextDeniesWebhook = host.answer("server.getConfig", on: next.id)?["managedPolicy"]?["limits"]?["webhookTasks"] == .bool(false)
      let problem = time.isWebhook && nextDeniesWebhook ? "Webhooks are unavailable on this computer."
        : time.value == nil && !time.isWebhook ? time.problem : nil
      if form.isSaving || problem != nil {
        runsOn.selectItem(at: computers.firstIndex { $0.id == target.id } ?? 0)
        if let problem { form.tell(problem) }
        return
      }
      let scope = SourceControlScope(page: self, rows: host.rows, targets: [next],
        configs: hostState.configs, group: nil)
      let switched = HostPage(page: self, rows: host.rows, scope: scope, target: next, environments: host.environments)
      var preserved = options.fields
      preserved["title"] = .string(name.stringValue)
      preserved["prompt"] = .string(prompt.string)
      preserved["schedule"] = time.isWebhook ? advanced.webhook.schedule(whole: true) : time.value
      preserved["workspaceStrategy"] = folder.place == .project ? folder.strategy : nil
      if choices.indices.contains(model.indexOfSelectedItem) {
        preserved["modelSelection"] = choices[model.indexOfSelectedItem].value
      }
      guard let (_, save) = scheduleForm(switched, task: nil, draft: draft, reusing: form, carried: .object(preserved)) else {
        runsOn.selectItem(at: computers.firstIndex { $0.id == target.id } ?? 0)
        return
      }
      form.finish(save)
      form.dialog.layout()
    }
    let opened = first.map { shown(for: $0) } ?? [:]
    return (form, { [weak form] in
      let title = name.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      let text = prompt.string.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !title.isEmpty, !text.isEmpty, let pick = selectedProject() else {
        return "Add a title, prompt, project, and model."
      }
      if let problem = time.value == nil ? time.problem : folder.problem { return problem }
      if time.isWebhook, let problem = advanced.webhook.problem {
        advanced.reveal()
        return problem
      }
      let now = shown(for: pick), command = UUID().uuidString
      let path = pick.path
      let whole = advanced.webhook.schedule(whole: true)
      form?.send = { [weak self] in
        guard let server else { throw FoxClientError.disconnected }
        var input = now
        if let id = task?["id"] {
          let tasks = try await server.projectSettingsRequest("scheduledTasks.subscribe", [:])["tasks"]?.elements ?? []
          if let live = tasks.first(where: { $0["id"] == id }) { input = ScheduleText.changes(from: opened, to: now, on: live, webhook: whole) }
          input["id"] = id
          input["requireExisting"] = .bool(true)
        }
        if input["workspaceStrategy"]?["type"] == .string("worktree"), input["workspaceStrategy"]?["baseRef"] == nil {
          let refs = try await ScheduleFolder.answer(path, from: server).refs
          input["workspaceStrategy"] = .object((input["workspaceStrategy"]?.fields ?? [:]).merging(["baseRef": .string(ScheduleText.base(refs))]) { $1 })
        }
        input["commandId"] = .string(command)
        _ = try await server.projectSettingsRequest("scheduledTasks.upsert", input)
        if let self, page == .scheduling, let rows = subviews.compactMap({ $0 as? SettingsRows }).first { loadHostPage(rows, forced: true) }
      }
      return nil
    })
  }

  // MARK: Worktrees

  func worktreesPage(_ host: HostPage) {
    let rows = host.rows, scope = host.scope
    let everywhere = scope.group == nil
    rows.section("Creation")
    if everywhere {
      host.text(setting: "worktreesDirectory", "Folder copy location",
        "For new folder copies. The others stay where they are.", placeholder: "Default")
    }
    scope.toggle("newWorktreesStartFromOrigin", "Start from remote",
      "With the newest commit on the server, or your local branch if there is none.", default: true)
    host.fold("Advanced", id: "Submodules", targets: ["Submodules"]) {
      scope.choice("worktreeSubmodules", "Submodules", "What a new folder copy loads of the Git submodules.",
        choices: [("As the project sets it", .null), ("All, also nested", .string("recursive")),
          ("Only the first level", .string("top-level")), ("None", .string("none"))], default: .null, width: 208)
    }
    rows.section("Branches")
    let mode = scope.values("branchNamingMode", default: .string("static"))
    scope.choice("branchNamingMode", "Branch names",
      "How Fox names the branch of a new folder copy.",
      choices: [("Static prefix", .string("static")), ("Semantic", .string("semantic")), ("Custom", .string("custom"))],
      default: .string("static"))
    if mode.contains(.string("static")) {
      host.text(setting: "branchNamePrefix", "Branch prefix",
        "For example, t3 makes t3/add-search. Empty means no prefix.", placeholder: "No prefix", default: "t3")
    }
    if mode.contains(.string("custom")) {
      sourceInstructions(scope, key: "branchNameInstructions", title: "Branch naming instructions",
        description: "How the model names a branch from your first message.",
        example: "Start with the ticket number, then two or three words.")
    }
    rows.section("Cleanup")
    let cleanup = CleanupRules(host)
    if !everywhere {
      let modes = scope.values("worktreeCleanup", default: .null)
      let current = modes.first?["mode"]?.string ?? "inherit"
      let mixed = modes.contains { $0 != modes.first }
      rows.item("Automatic folder copy cleanup",
        current == "off" ? "Keep this project's folder copies until you delete them manually."
          : current == "custom" ? "Use these rules for this project." : "Use each computer's folder copy cleanup settings.",
        controls: [host.choice("Automatic folder copy cleanup", [("Inherit", "inherit"), ("Off", "off"), ("Custom", "custom")],
          selected: mixed ? nil : current, enabled: scope.reason("worktreeCleanup") == nil) { value in
          scope.save("worktreeCleanup", value == "inherit" ? nil : value == "off" ? .object(["mode": .string("off")])
            : .object(["mode": .string("custom"), "rules": .object([:])]))
        }], status: mixed ? "Mixed" : scope.reason("worktreeCleanup"))
      guard current == "custom", !mixed else { return }
    }
    cleanup.toggle("worktreeOnDelete", "Delete folder copies with deleted chats",
      "Copies with local changes stay.")
    cleanup.toggle("worktreeOnMerge", "Delete merged folder copies",
      "When the pull request is merged and all commits are in the main branch.")
    cleanup.days("worktreeAfterDays", "Delete inactive folder copies",
      "After this many days without activity. Branch and chat stay.")
    host.fold("Advanced", targets: ["Delete folder copies of done chats", "Delete unchanged folder copies", "Keep folder copies with local changes"]) {
      cleanup.days("worktreeSettledAfterDays", "Delete folder copies of done chats",
        "This many days after the chat is done. 0 means at the next cleanup.", minimum: 0)
      cleanup.toggle("worktreeUnchanged", "Delete unchanged folder copies",
        "When they have no commits of their own.")
      let keep = cleanup.value("worktreeKeepWhen")?.string ?? "uncommitted-changes"
      rows.item("Keep folder copies with local changes",
        keep == "any-local-files" ? "Includes ignored files, except node_modules. Kept folder copies lose only node_modules."
          : keep == "tracked-changes" ? "Deletes untracked and ignored files, including .env."
          : "Keeps edits and new files. Deletes files Git ignores, such as .env.",
        controls: [host.choice("Keep folder copies with local changes",
          [("Any local files", "any-local-files"), ("Uncommitted changes", "uncommitted-changes"),
            ("Edited tracked files", "tracked-changes")], selected: cleanup.mixed("worktreeKeepWhen") ? nil : keep,
          width: 208, enabled: cleanup.enabled) { cleanup.save("worktreeKeepWhen", .string($0)) }])
    }
  }

  // MARK: Secrets

  func secretsPage(_ host: HostPage) {
    let rows = host.rows, editable = host.can("providers:manage")
    let providers = host.settings["secretProviders"]?.fields ?? [:]
    rows.section("Secret providers", headerAction: host.button("Add provider", for: "secrets", enabled: editable) { [weak self] in
      self?.editSecretProvider(host, id: nil, entry: nil)
    })
    if providers.isEmpty {
      rows.item(host.waiting ? "Reading secret providers…" : "No secret providers configured.",
        host.waiting ? "" : "Add a 1Password account, then pick it as the source of a provider variable.")
    }
    for (id, entry) in providers.sorted(by: { ($0.value["label"]?.string ?? "") < ($1.value["label"]?.string ?? "") }) {
      let name = entry["label"]?.string ?? id, known = entry["kind"]?.string == "one_password"
      var controls: [NSView] = [host.button("Remove", for: name, enabled: editable, destructive: true) {
        host.confirm(NativeStrings.format("Remove %@?", name), "Provider variables that read from this account will be unset.", "Remove provider") {
          host.patch(["secretProviders": .object([id: .null])])
        }
      }]
      if known {
        controls.append(host.button("Edit", for: name, enabled: editable) { [weak self] in
          self?.editSecretProvider(host, id: id, entry: entry)
        })
      }
      rows.item(name, known ? "1Password" : NativeStrings.format("Unsupported provider (%@)", entry["kind"]?.string ?? ""), controls: controls)
    }
  }

  private func editSecretProvider(_ host: HostPage, id: String?, entry: JSONValue?) {
    guard let window else { return }
    let form = SettingsForm(workspace.s, title: entry == nil ? "Add secret provider" : "Edit secret provider",
      language: workspace.p.language)
    let label = form.field("Name", value: entry?["label"]?.string ?? "")
    let account = form.field("1Password account", value: entry?["config"]?["account"]?.string ?? "")
    form.note("Enter the account shorthand or sign-in address recognized by the 1Password CLI on this computer.")
    form.present(on: window) {
      let name = label.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      let address = account.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      guard (1...64).contains(name.count), !address.isEmpty, !address.hasPrefix("-") else {
        return "Enter an account and a name of up to 64 characters."
      }
      host.patch(["secretProviders": .object([id ?? UUID().uuidString.lowercased(): .object([
        "kind": .string("one_password"), "label": .string(name), "config": .object(["account": .string(address)])])])])
      return nil
    }
  }

  // MARK: Maintenance

  func maintenancePage(_ host: HostPage) {
    let rows = host.rows, scope = host.scope
    let everywhere = scope.group == nil
    rows.section("Updates")
    if everywhere {
      scope.toggle("enableProviderUpdateChecks", "Look for agent updates",
        "Looks for new versions and new models.", default: true)
    }
    scope.toggle("continueThreadsAfterServerUpdate", "Continue chats after restarts",
      "After an update, a crash or a restart of the computer.", default: true)
    guard everywhere else { return }
    if workspace.owner?.offersTerminals != false {
      scope.toggle("terminalHost", "Keep terminals running when Fox restarts",
        "For terminals you open from now on.")
    }
    rows.section("Background activity")
    let profiles = scope.values("backgroundActivity", field: "profile", default: .string("balanced"))
    let mixed = profiles.contains { $0 != profiles.first }
    let current = profiles.first?.string
    let reason = scope.reason("backgroundActivity")
    rows.item("Background activity", "How much Fox checks while nobody uses it.", controls: [
      host.choice("Background activity", [("Balanced", "balanced"), ("Performance", "performance"), ("Battery saver", "battery-saver")]
        + (current == "custom" ? [("Advanced", "custom")] : []), selected: mixed ? nil : current, enabled: reason == nil) {
        guard $0 != "custom" else { return }
        scope.save("backgroundActivity", .object(["schemaVersion": .number(1), "profile": .string($0), "overrides": .object([:])]))
      },
    ], status: mixed ? "Mixed" : reason)
    scope.toggle("keepAwakeWhileAgentsWork", "Keep awake while agents work",
      "Closing a laptop lid still puts the computer to sleep.", default: true)
    idleWorkRows(host)
    rows.section("Pictures and logs")
    let cleanup = CleanupRules(host)
    cleanup.days("browserArtifactsAfterDays", "Delete old browser pictures",
      "After this many days. Links to them stop working.")
    cleanup.days("logsAfterDays", "Delete old logs",
      "After this many days. The current ones stay.")
    rows.section("Cleanup")
    let rules = host.settings["storageCleanup"]?.fields ?? [:]
    let active = rules.contains { $0.value == .bool(true) || $0.value.number != nil }
    rows.item("Delete now", active ? NativeStrings.format("Apply the cleanup rules on %@ now.", host.target?.label ?? "")
      : "Turn on a cleanup rule to use this.", controls: [
      host.button("Delete now", for: "old files", enabled: active, destructive: true, reason: host.writeBlock("settings:write")) {
        host.confirm("Delete old files now?", [host.target?.label, NativeStrings.text("Fox applies the cleanup rules of this computer, including folder copies.")].compactMap { $0 }.joined(separator: "\n"), "Delete now") {
          host.call("server.runStorageCleanup")
        }
      },
    ])
    cleanupReportRows(host)
    for target in scope.targets { databaseRows(host, on: target) }
    rows.section("Diagnostics")
    scope.choice("agentFeedback", "Agent feedback",
      "Reports about problems. You read them before they are saved on this computer.",
      choices: [("Off", .string("off")), ("When I ask", .string("on-request")), ("Automatic", .string("auto"))],
      field: "mode", default: .string("on-request"))
    rows.item("Diagnostics", "What runs on this computer and what it uses.", controls: [
      host.button("View diagnostics", for: "this computer") { [weak self] in self?.select(.diagnostics) },
    ])
    if let logs = host.config["observability"]?["logsDirectoryPath"]?.string {
      rows.item("Logs", logs, controls: [host.isThisMac
        ? host.button("Open logs folder", for: "Fox") { Outside.open(URL(filePath: logs, directoryHint: .isDirectory)) }
        : host.button("Copy path", for: "logs") { SourceList.copy(logs) }])
    }
  }

  func diagnosticsPage(_ host: HostPage) {
    let rows = host.rows
    guard host.target?.host != nil else { return }
    liveProcessRows(host)
    defer {
      traceRows(host)
      measurementRows(host)
    }
    let input: [String: JSONValue] = ["windowMs": .number(300_000), "bucketMs": .number(30_000)]
    let method = "server.getResourceTelemetryHistory"
    let answer = host.answer(method, input)
    rows.section("Resource monitor", headerAction: host.button("Refresh", for: "resource use") { [weak self] in self?.loadHostPage(rows, forced: true) })
    if let reason = host.failure(method, input) { return host.unavailable("Could not read resource use", reason) }
    if answer == nil { return rows.item("Reading resource use…") }
    let processes = answer?["topProcesses"]?.elements ?? []
    rows.item("Current use", processes.isEmpty ? "No samples yet. Processes appear once the server collects resource data."
      : NativeStrings.format("%1$@ CPU, %2$@ memory", percent(processes.reduce(0) { $0 + ($1["avgCpuPercent"]?.number ?? 0) }),
        memory(processes.reduce(0) { $0 + ($1["currentRssBytes"]?.number ?? 0) })),
      details: [NativeStrings.format("%@ readings in the last 5 minutes", String(Int(answer?["retainedSampleCount"]?.number ?? 0)))])
    if !processes.isEmpty { rows.section("Processes") }
    for process in processes.prefix(12) {
      rows.item(process["name"]?.string ?? "Process",
        NativeStrings.format("%1$@ CPU on average, %2$@ memory", percent(process["avgCpuPercent"]?.number ?? 0), memory(process["currentRssBytes"]?.number ?? 0)))
    }
  }

  private func memory(_ bytes: Double) -> String { Int64(bytes).formatted(.byteCount(style: .memory).locale(NativeStrings.locale)) }
  private func percent(_ value: Double) -> String { value.formatted(.number.precision(.fractionLength(1)).locale(NativeStrings.locale)) + "%" }

  private func liveProcessRows(_ host: HostPage) {
    let rows = host.rows, method = "server.getProcessDiagnostics"
    rows.section("Live processes", headerAction: host.button("Refresh", for: "live processes") { [weak self] in self?.loadHostPage(rows, forced: true) })
    if let reason = host.failure(method) { return host.unavailable("Could not read resource use", reason) }
    guard let answer = host.answer(method) else { return rows.item("Reading resource use…") }
    func use(_ value: JSONValue, _ cpu: String, _ bytes: String) -> String {
      NativeStrings.format("%1$@ CPU, %2$@ memory", percent(value[cpu]?.number ?? 0), memory(value[bytes]?.number ?? 0))
    }
    if let problem = answer["error"]?["value"]?["message"]?.string { rows.item("Could not read resource use", problem) }
    rows.item("Programs started by Fox",
      String(Int(answer["processCount"]?.number ?? 0)) + " · " + use(answer, "totalCpuPercent", "totalRssBytes"),
      details: [settingsRelativeDate(answer["readAt"]?.string).map { NativeStrings.format("Checked %@", $0) }].compactMap { $0 })
    rows.item("Process number of Fox", answer["serverPid"]?.number.map { String(Int($0)) } ?? "")
    func order(_ process: JSONValue) -> (Double, Double) { (process["cpuPercent"]?.number ?? 0, process["rssBytes"]?.number ?? 0) }
    let processes = (answer["processes"]?.elements ?? []).sorted { order($0) > order($1) }
    func name(_ process: JSONValue) -> String {
      process["name"]?.string
        ?? process["command"]?.string?.split(separator: " ").first.map { URL(filePath: String($0)).lastPathComponent } ?? "Process"
    }
    let names = Dictionary(processes.map { ($0["pid"]?.number ?? 0, name($0)) }) { first, _ in first }
    for process in processes.prefix(hostState.showsAllProcesses ? processes.count : 12) {
      let number = process["pid"]?.number ?? 0, title = name(process)
      let parent = process["ppid"]?.number.flatMap { names[$0] }.map { NativeStrings.format("started by %@", $0) }
      rows.item(title, [use(process, "cpuPercent", "rssBytes"), NativeStrings.format("number %@", String(Int(number))), parent]
        .compactMap { $0 }.joined(separator: " · "), controls: process["startTimeMs"] == nil ? [] : [
          host.button("End…", for: title + " " + String(Int(number)), destructive: true,
            reason: host.writeBlock("environment:maintain")) { [weak self] in
            self?.askToEnd(process, title, host)
          },
        ])
    }
    if !hostState.showsAllProcesses, processes.count > 12 {
      rows.item(NativeStrings.format("%@ more", String(processes.count - 12)), controls: [
        host.button("Show all", for: "processes") { [weak self] in
          self?.hostState.showsAllProcesses = true
          self?.redrawHostPage()
        },
      ])
    }
  }

  /// The computer ends only programs that its Fox started, and checks the start time, so a reused number is safe.
  private func askToEnd(_ process: JSONValue, _ title: String, _ host: HostPage) {
    guard let window, window.attachedSheet == nil else { return }
    GeneralDialog.ask(workspace.s, title: NativeStrings.format("End “%@”?", title),
      message: [host.target?.label, process["pid"]?.number.map { NativeStrings.format("number %@", String(Int($0))) },
        NativeStrings.text("An agent that uses it may stop working. End now does not let it save first.")]
        .compactMap { $0 }.joined(separator: "\n"), symbol: "xmark.octagon", hue: .red,
      buttons: [("Cancel", .cancel), ("End now", .danger), ("End", .primary)]) { pressed in
      guard let pressed, pressed > 0 else { return }
      host.mutate(failing: "%1$@") { server in
        let answer = try await server.projectSettingsRequest("server.signalProcess", [
          "pid": process["pid"] ?? .null, "startTimeMs": process["startTimeMs"] ?? .null,
          "signal": .string(pressed == 1 ? "SIGKILL" : "SIGINT"),
        ])
        if answer["signaled"]?.bool != true { throw FoxClientError.rejected("Fox could not end it. It may have ended already.") }
      }
    }.present(on: window)
  }

  // MARK: Labs

  func labsPage(_ host: HostPage) {
    let rows = host.rows, scope = host.scope
    rows.section("", gapAfter: 24)
    rows.item("These are experimental features.", "They can change or go away at any time.")
    rows.section("Beta")
    if scope.group == nil {
      scope.toggle("threadGroupsEnabled", "Chat groups",
        "In the menu of a chat in the side list. Chats started by an agent join by themselves.")
      scope.toggle("guestSharingEnabled", "Guest links",
        "A guest watches a chat live. You approve each message. Needs Fox Connect.")
      scope.toggle("workflowsEnabled", "Workflows",
        "Runs the steps in the files of the workflows folder. Off means none of them runs.")
      if scope.values("workflowsEnabled", default: .bool(false)).contains(.bool(true)) {
        host.number(setting: "workflowSkippedRunsKept", "Skipped runs kept",
          "In the history.", range: 0...10_000, default: 500)
      }
    }
    scope.toggle("backgroundCompactionEnabled", "Shorten chats in the background",
      "While the agent works. For Codex, Claude, Pi and OpenCode 1.x.")
    if scope.group == nil {
      scope.toggle("fastWorktreeCheckout", "Fast folder copies",
        "On a Mac. Keeps one folder ready to copy from. Turning this off deletes it.")
      scope.toggle("deleteOldToolCalls", "Delete old tool calls",
        "With the thinking, for good. Messages and answers stay.")
    }
  }

  // MARK: Voice

  func voicePage(_ host: HostPage) {
    let rows = host.rows, scope = host.scope, editable = host.can()
    let answer = host.answer("voice.models")
    let models = answer?["models"]?.elements ?? []
    rows.section("Transcription")
    rows.item("Dictation in this app", "This Mac turns your voice into text.")
    if answer == nil {
      if let reason = host.failure("voice.models") { host.unavailable("Could not load transcription models", reason) }
      else { rows.item("Reading transcription models…") }
    }
    func show(_ model: JSONValue, title: String? = nil) {
      let name = model["name"]?.string ?? "", id = model["id"] ?? .null
      let state = model["state"]?.string ?? "", active = model["active"]?.bool == true
      let size = model["size"]?.number ?? 0, done = model["downloaded"]?.number ?? 0
      func act(_ action: String) { host.call("voice.models", ["action": .string(action), "id": id]) }
      var controls: [NSView] = []
      switch state {
      case "installed":
        controls.append(host.button("Delete", for: name, enabled: editable, destructive: true) {
          host.confirm(NativeStrings.format("Delete “%@”?", name), "You can download it again.", "Delete") { act("remove") }
        })
        if !active { controls.append(host.button("Use model", for: name, enabled: editable) { act("select") }) }
      case "downloading", "verifying": controls.append(host.button("Cancel", for: name + " download", enabled: editable) { act("cancel") })
      default: controls.append(host.button("Download", for: name, enabled: editable) { act("download") })
      }
      let label = switch state {
      case "installed": "Ready"
      case "verifying": "Verifying download…"
      case "downloading": NativeStrings.format("%@ percent downloaded", String(size > 0 ? min(100, Int(done / size * 100)) : 0))
      default: "Not downloaded"
      }
      let bytes = Int64(size).formatted(.byteCount(style: .file).locale(NativeStrings.locale))
      rows.item(title ?? name, ([title == nil ? nil : name, bytes, label] + [model["supportsTranslation"]?.bool == true ? "Translate" : nil])
        .compactMap { $0 }.joined(separator: " · "), controls: controls)
    }
    if let active = models.first(where: { $0["active"]?.bool == true }) {
      show(active, title: "Model for browsers and phones")
    }
    hostState.polls = models.contains { ["downloading", "verifying"].contains($0["state"]?.string) }
    rows.item("Microphone", workspace.live ? AVCaptureDevice.default(for: .audio)?.localizedName ?? "No input device available" : "System default",
      controls: [host.button("Sound settings", for: "microphone") {
        if let url = URL(string: "x-apple.systempreferences:com.apple.Sound-Settings.extension") { Outside.open(url) }
      }])
    host.fold("Advanced", targets: ["Model that tidies dictated text", "Shared dictionary", "Free the memory", "Run speech on"]) {
      sourceModel(scope, key: "speechPostProcessingModelSelection", title: "Model that tidies dictated text",
        description: "A small, fast model is enough.", agentsOnly: false)
      let words = host.settings["speechProjectCustomWords"]?.elements ?? []
      let field = host.field("Add words to the shared dictionary", value: "", placeholder: "Add words",
        width: 240, enabled: editable) { text in
        var known = Set(words.flatMap { [$0["term"]?.string ?? ""] + ($0["aliases"]?.elements.compactMap(\.string) ?? []) }.map { $0.lowercased() })
        let added = text.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }
          .filter { (1...50).contains($0.count) && known.insert($0.lowercased()).inserted }
          .map { JSONValue.object(["term": .string($0), "aliases": .array([])]) }
        host.patch(["speechProjectCustomWords": .array(Array((words + added).prefix(100)))])
      }
      rows.item("Shared dictionary", "Names and terms for everyone who dictates here, with commas between them.", controls: [field])
      for word in words {
        let term = word["term"]?.string ?? ""
        let aliases = word["aliases"]?.elements.compactMap(\.string) ?? []
        rows.item(term, aliases.isEmpty ? "" : NativeStrings.format("Also heard as %@", aliases.joined(separator: ", ")), controls: [
          host.button("Remove", for: term, enabled: editable) {
            host.patch(["speechProjectCustomWords": .array(words.filter { $0["term"]?.string != term })])
          },
        ])
      }
      scope.choice("speechModelUnloadTimeout", "Free the memory",
        "When the model is not used.",
        choices: [("Never", .string("never")), ("Immediately", .string("immediately")), ("After 2 minutes", .string("min_2")),
          ("After 5 minutes", .string("min_5")), ("After 10 minutes", .string("min_10")), ("After 15 minutes", .string("min_15")),
          ("After 1 hour", .string("hour_1"))], default: .string("min_15"))
      let hardware = scope.values("speechAcceleration", default: .string("auto")).first?.string
      scope.choice("speechAcceleration", "Run speech on", "Auto takes the graphics chip if there is one.",
        choices: [("Auto", .string("auto")), ("CPU", .string("cpu"))]
          + (hardware?.hasPrefix("gpu:") == true ? [("Selected GPU", .string(hardware ?? ""))] : []), default: .string("auto"))
      for model in models where model["active"]?.bool != true { show(model) }
    }
  }

  // MARK: Computer control

  func computerControlPage(_ host: HostPage) {
    let rows = host.rows
    let editable = host.can()
    let status = host.answer("computerControl.status")
    let on = host.settings["enableComputerControl"]?.bool == true
    let superAgent = host.config["superAgent"]?["on"]?.bool == true
    func turnOn() { host.call("computerControl.turnOn") }
    rows.section("")
    host.toggle("Computer control",
      "Agents with Full access can use the screen and apps. Stop on that computer ends it.",
      on: on, enabled: editable && !host.settings.isEmpty,
      status: on && status?["availability"]?.string == "no-desktop-app"
        ? "Computer control needs the desktop app running on the computer that agents control." : nil) {
      if $0 { turnOn() } else { host.patch(["enableComputerControl": .bool(false)]) }
    }
    if on || superAgent {
      if status == nil, let reason = host.failure("computerControl.status") { host.unavailable("Could not check permissions", reason) }
      if let status, status["approved"]?.bool != true, status["availability"]?.string == "ready" {
        rows.section("Not on yet")
        let here = host.isThisMac
        rows.item(here ? "Fox may not use this Mac yet" : "Needs your answer in the desktop app",
          "The setting is on, but nobody has allowed it on this computer. Agents cannot use it until then.",
          controls: [host.button(here ? "Allow" : "Ask in the desktop app", for: "computer control", enabled: editable) { turnOn() }])
      }
      if let controller = status?["controller"], controller != .null {
        rows.section("Now")
        rows.item(controller["app"]?.string.map { NativeStrings.format("Fox is controlling %@", $0) } ?? "Fox is controlling this computer",
          controller["title"]?.string ?? "", controls: [
            host.button("Stop", for: "computer control", enabled: host.can("orchestration:operate"), destructive: true) {
              host.call("computerControl.stop")
            },
          ])
      }
      if status?["platform"]?.string == "darwin" {
        let drivers = host.settings["ownComputerControl"]?.elements ?? []
        let own = drivers.contains(.string("codex"))
        rows.section("Agents with their own computer use")
        rows.item("Codex", own ? "Codex uses its own computer control. Press Stop in the chat to stop it."
          : "In chats with Full access, Codex uses the control of Fox.", controls: [
            host.choice("Computer control for Codex", [("Fox", "fox"), ("Codex's own", "own")], selected: own ? "own" : "fox",
              width: 144, enabled: editable) {
              host.patch(["ownComputerControl": .array(drivers.filter { $0 != .string("codex") }
                + ($0 == "own" ? [.string("codex")] : []))])
            },
          ])
      }
    }
    #if !FOX_STORE
      guard let setup = workspace.owner?.root.localSetup, host.target?.id == workspace.owner?.root.destination?.environmentID else { return }
      superAgentRow(rows, setup.superAgent)
      permissionRows(host, answers: hostState.permissions, setup: setup)
      setup.permissions.onSettings = { [weak self] in self?.refreshPermissions(again: true) }
      refreshPermissions()
    #endif
  }

  #if !FOX_STORE
    func permissionRows(_ host: HostPage, answers: [String: String], setup: EngineSetup?) {
      host.rows.section("Permissions", headerAction: host.button("Refresh", for: "macOS permissions") { [weak self] in
        self?.refreshPermissions(again: true)
      })
      for row in EnginePermissions.rows() {
        let state = answers[row.id]
        let granted = state == "Granted"
        host.rows.item(row.name, row.purpose, controls: state == nil || granted || state == "Managed" || setup == nil ? [] : [
          host.button(state == "Not in the list" ? "Show again" : state == "Refused" ? "Open System Settings" : "Allow", for: row.name) { setup?.permissions.walk([row.id]) },
        ], status: granted ? nil : state == "Unknown" ? "Could not check" : state == "Refused" ? state
          : EnginePermissions.hint(row, state: state, waits: false, plus: false), liveStatus: granted ? allowedMark() : nil)
      }
    }

    private func allowedMark() -> NSTextField {
      let words = NativeStrings.text("Allowed")
      let label = workspace.s.label("✓ " + words, -3, workspace.s.green, .medium)
      label.setAccessibilityLabel(words)
      return label
    }

    private func refreshPermissions(again: Bool = false) {
      guard workspace.live, hostState.permissions.isEmpty || again, let setup = workspace.owner?.root.localSetup else { return }
      Task { [weak self] in
        let states = await setup.permissions.states()
        guard let self, hostState.permissions != states else { return }
        hostState.permissions = states
        if page == .permissions { redrawHostPage() }
      }
    }

    // MARK: Snapshots

    func snapshotsPage(_ host: HostPage) {
      let rows = host.rows, p = workspace.p
      let enabled = p.snapShotEnabled == true
      func toggle(_ title: String, _ detail: String, _ key: WritableKeyPath<Preferences, Bool?>, _ fallback: Bool, _ enabled: Bool) {
        host.toggle(title, detail, on: p[keyPath: key] ?? fallback, enabled: enabled) { [weak self] on in
          self?.change { $0[keyPath: key] = on }
        }
      }
      rows.section("Snapshots")
      toggle("Snapshots", "Puts a picture of a window into your message.", \.snapShotEnabled, false, true)
      let allowed = workspace.live && CGPreflightScreenCaptureAccess()
      rows.item("Screen Recording", allowed ? "Allowed" : "Allow Fox to capture windows in System Settings.", controls: allowed ? [] : [
        host.button("Open System Settings", for: "Screen Recording") {
          if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture") {
            Outside.open(url)
          }
        },
      ])
      rows.item("Shortcut", "Press both Shift keys together.")
      toggle("Include app text in snapshots", "When the app allows it.",
        \.snapShotIncludeAccessibility, false, enabled)
      rows.item("Capture sound", controls: [
        host.choice("Capture sound", [("Off", "off"), ("Whoosh", "soft-pop"), ("Click", "click")],
          selected: p.snapShotPlaySound == false ? "off" : p.snapShotSound == "click" ? "click" : "soft-pop", width: 128,
          enabled: enabled) { [weak self] value in
          NativeSnapshots.play(value)
          self?.change {
            $0.snapShotPlaySound = value != "off"
            if value != "off" { $0.snapShotSound = value }
          }
        },
      ])
      toggle("Flash captured window", "A short light on the window.", \.snapShotFlash, true, enabled)
      toggle("Animate snapshots", "The flash fades out.", \.snapShotAnimations, true, enabled)
    }
  #endif
}

@MainActor
struct CleanupRules {
  let host: HostPage
  init(_ host: HostPage) { self.host = host }

  private var project: Bool { host.scope.group != nil }
  private var key: String { project ? "worktreeCleanup" : "storageCleanup" }
  var enabled: Bool { host.scope.reason(key) == nil }

  private func values(_ field: String) -> [JSONValue] {
    guard project else { return host.scope.values(key, field: field, default: .null) }
    let base = host.scope.targets.first.flatMap { host.scope.configs[$0.id]?.settings["storageCleanup"]?[field] } ?? .null
    return host.scope.values(key, default: .null).map { $0["rules"]?[field] ?? base }
  }

  func value(_ field: String) -> JSONValue? { values(field).first }
  func mixed(_ field: String) -> Bool { Set(values(field).map { "\($0)" }).count > 1 }

  func save(_ field: String, _ value: JSONValue) {
    guard project else { return host.scope.save(key, .object([field: value])) }
    var rules = host.scope.values(key, default: .null).first?["rules"]?.fields ?? [:]
    rules[field] = value
    host.scope.save(key, .object(["mode": .string("custom"), "rules": .object(rules)]))
  }

  func toggle(_ field: String, _ title: String, _ detail: String) {
    host.toggle(title, detail, on: !mixed(field) && value(field) == .bool(true), enabled: enabled,
      status: mixed(field) ? "Mixed" : host.scope.reason(key)) { save(field, .bool($0)) }
  }

  func days(_ field: String, _ title: String, _ detail: String, minimum: Int = 1) {
    let current = value(field)?.number.map { Int($0) }
    var controls: [NSView] = []
    if let current {
      controls.append(host.number(NativeStrings.format("%@, in days", NativeStrings.text(title)), value: mixed(field) ? nil : current, range: minimum...3650, enabled: enabled) {
        save(field, .number(Double($0)))
      })
      controls.append(SettingsUnit("days", style: host.style))
    }
    controls.append(SettingsSwitch(title, on: current != nil, enabled: enabled) { save(field, $0 ? .number(30) : .null) })
    host.rows.item(title, detail, controls: controls, status: mixed(field) ? "Mixed" : host.scope.reason(key))
  }
}

enum ScheduleText {
  struct Example {
    let title, prompt: String
    let schedule: JSONValue
  }
  static let days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
    static let examples = [
    Example(title: "Nightly dependency check", prompt: "Update outdated dependencies and open a PR if tests pass.",
      schedule: .object(["type": .string("fixed_time"), "timeOfDay": .string("02:00")])),
    Example(title: "Triage new issues", prompt: "Label and summarize issues opened since yesterday.",
      schedule: .object(["type": .string("fixed_time"), "timeOfDay": .string("09:30"),
        "weekdays": .array((1...5).map { .number(Double($0)) })])),
    Example(title: "Watch flaky tests", prompt: "Rerun the flaky suite and report tests that failed twice.",
      schedule: .object(["type": .string("interval"), "everyMs": .number(21_600_000)])),
  ]

  /// The server names a missing folder copy with the folder and a technical word.
  @MainActor static func failure(_ error: String) -> String {
    if error.wholeMatch(of: #/Project ".*" \(.*\) is not a Git repository\./#) != nil {
      return NativeStrings.text("No folder copy was made: this project has no Git repository.")
    }
    if let match = error.wholeMatch(of: #/Base ref "(.*?)" does not resolve to a commit in project .*/#) {
      return said("No folder copy was made: the branch %1$@ is missing.", String(match.output.1))
    }
    return error
  }

  /// What a person changed in the dialog, put on the task as the computer has it now.
  static func changes(from opened: [String: JSONValue], to now: [String: JSONValue], on live: JSONValue, webhook: JSONValue) -> [String: JSONValue] {
    var input = now
    func keep(_ keys: [String]) {
      guard keys.allSatisfy({ opened[$0] == now[$0] }) else { return }
      for key in keys { input[key] = live[key] ?? (key == "threadId" ? .null : now[key]) }
    }
    for key in ["title", "prompt", "enabled", "workspaceStrategy", "modelSelection", "runtimeMode", "interactionMode"] { keep([key]) }
    keep(["projectId", "threadId"] + (now["threadMode"] == nil ? [] : ["threadMode"]))
    for key in ["gateScript", "gateWhen", "whenAsleep"] where opened[key] == now[key] { input[key] = nil }
    guard let saved = live["schedule"], let before = opened["schedule"], let after = now["schedule"] else { return input }
    if before == after {
      // Left out, the computer keeps the keys and filters that it has.
      input["schedule"] = saved["type"] == .string("webhook") ? .object(saved.fields.filter { !["dedupe", "filters"].contains($0.key) }) : saved
    } else if after["type"] == .string("webhook"), saved["type"] != .string("webhook") {
      input["schedule"] = webhook
    } else if before["type"] == after["type"], saved["type"] == after["type"] {
      var fields = after.fields
      for key in Set(before.fields.keys).union(fields.keys).union(saved.fields.keys)
      where !["dedupe", "filters"].contains(key) && before[key] == after[key] { fields[key] = saved[key] }
      input["schedule"] = .object(fields)
    }
    return input
  }

  static func base(_ refs: [Branch]) -> String {
    let names = refs.map(\.name)
    return refs.first { $0.isDefault == true }?.name
      ?? ["main", "master"].lazy.compactMap { name in names.first { $0 == name || $0 == "origin/" + name } }.first ?? "main"
  }

  static func weekdays(_ schedule: JSONValue) -> [Int] {
    Array(Set((schedule["weekdays"]?.elements ?? []).compactMap(\.number).map { Int($0) })).filter { (0...6).contains($0) }.sorted()
  }

  @MainActor static func timing(_ schedule: JSONValue, zone: TimeZone? = nil) -> String {
    switch schedule["type"]?.string {
    case "interval":
      let seconds = Int((schedule["everyMs"]?.number ?? 60_000) / 1000)
      return NativeStrings.format("Every %@", Settings.duration(max(1, seconds / 60), seconds: seconds < 60 ? 0 : seconds % 60))
    case "once": return settingsDate(schedule["runAt"]?.string).map { NativeStrings.format("Once, %@", settingsMoment($0)) } ?? "Once"
    case "webhook": return "On webhook"
    default:
      let time = schedule["timeOfDay"]?.string ?? "", chosen = weekdays(schedule)
      let when = chosen.isEmpty || chosen.count == 7 ? "Daily" : chosen == [1, 2, 3, 4, 5] ? "Weekdays"
        : chosen == [0, 6] ? "Weekends" : short(chosen)
      return NativeStrings.format("%1$@ at %2$@", NativeStrings.text(when), time) + (Self.zone(zone).map { " (" + $0 + ")" } ?? "")
    }
  }
}
