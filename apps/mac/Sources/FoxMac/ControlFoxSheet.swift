import AppKit
import FoxKit

@MainActor final class ControlFoxSheet {
  let dialog: GeneralDialog
  private let style: Style
  private let server: any ProjectSettingsHost
  private let address: String?
  private let mayChange: Bool
  private let privateDetails: Bool
  private var enabled: Bool?
  private var access = AccessList()
  private var lastUseLabels: [String: NSTextField] = [:]
  private var otherClient = false
  private var copied = false
  private var problem: String?
  private var working = false
  private var polling: Task<Void, Never>?

  init(_ style: Style, width: CGFloat, server: any ProjectSettingsHost, address: String?, mayChange: Bool,
    enabled: Bool?, privateDetails: Bool)
  {
    self.style = style
    self.server = server
    self.address = address
    self.mayChange = mayChange
    self.enabled = enabled
    self.privateDetails = privateDetails
    dialog = GeneralDialog(style, width: width)
    draw()
  }

  func present(on window: NSWindow, closed: @escaping () -> Void) {
    dialog.present(on: window) { [self] in
      polling?.cancel()
      closed()
    }
    polling = Task { [weak self, server] in
      while !Task.isCancelled {
        if let access = try? await server.accessList(), !Task.isCancelled { self?.show(access) }
        try? await Task.sleep(for: .seconds(2))
      }
    }
  }

  func show(_ access: AccessList) {
    guard self.access != access else { return }
    let agents = access.outsideAgents
    let sameRows = self.access.received == access.received
      && self.access.outsideAgents.elementsEqual(agents) {
        $0.session == $1.session && $0.label == $1.label && $0.scopes == $1.scopes
      }
    self.access = access
    if sameRows {
      for agent in agents {
        lastUseLabels[agent.session]?.stringValue = lastUse(agent)
      }
    } else {
      draw()
    }
  }

  private func draw() {
    lastUseLabels.removeAll()
    dialog.clear()
    dialog.note("Let another agent control Fox", heading: true)
    let toggle = SettingsSwitch(dialog.text("Outside agents"), on: enabled == true,
      enabled: enabled != nil && mayChange && !working) { [weak self] on in
      self?.setEnabled(on)
    }
    toggle.useTheme(style)
    addRow("Outside agents", controls: [toggle])
    if enabled == true {
      if let url = Self.endpoint(address), !privateDetails {
        dialog.note("You choose what each agent may do when it signs in.")
        addSetup(url)
      }
      dialog.note("Connected", heading: true)
      addAgents()
    }
    if let problem { dialog.note(problem) }
    dialog.button("Done", footer: true) { [weak self] in self?.dialog.close() }
    dialog.layout()
  }

  private func addSetup(_ url: URL) {
    let other = dialog.text("Other")
    let picker = SourceSettingsChoice(dialog.text("Agent"), ["Codex", other], otherClient ? other : "Codex", width: 92) {
      [weak self] choice in
      guard let self else { return }
      otherClient = choice == other
      copied = false
      draw()
    }
    picker.useSettingsStyle(style)
    let copy = SoftButton(dialog.text(copied ? "Copied" : "Copy command"), style: style) { [weak self] in
      guard let self, let skillFile = AppResources.url("ControlFox", "md"),
        let skill = try? String(contentsOf: skillFile, encoding: .utf8) else { return }
      SourceList.copy(Self.setup(url, skill: skill, otherClient: otherClient))
      copied = true
      draw()
    }
    addRow("Set up", controls: [copy, picker])
  }

  private func addAgents() {
    guard access.received else {
      addRow("Checking who has access…")
      return
    }
    let agents = access.outsideAgents
    guard !agents.isEmpty else {
      addRow("No linked agents")
      return
    }
    let group = Surface()
    style.settingsCard(group)
    var y: CGFloat = 0
    for agent in agents {
      let name = privateDetails ? dialog.text("Outside agent") : agent.label ?? dialog.text("Outside agent")
      let rights = [
        agent.scopes.contains("orchestration:read") ? "Read chats" : nil,
        agent.scopes.contains("orchestration:operate") ? "Start and answer chats" : nil,
        agent.scopes.contains("settings:write") ? "Full access" : nil,
      ].compactMap { $0 }.map { dialog.text($0) }
      let used = style.label(lastUse(agent), -2, style.overlayMuted)
      lastUseLabels[agent.session] = used
      let remove = DangerButton(dialog.text("Remove"), filled: false, style: style) { [weak self] in
        self?.remove(agent.session)
      }
      remove.isEnabled = !working
      if y > 0 {
        let line = Surface()
        line.paint(style.settingsEdge, 0)
        group.put(line, 12, y, dialog.contentWidth - 24, 1)
      }
      let details = rights.map { style.label($0, -2, style.overlayMuted) } + [used]
      y += placeRow(in: group, y: y, title: name, details: details, controls: mayChange ? [remove] : [])
    }
    dialog.add(group, height: y)
  }

  private func lastUse(_ agent: ConnectedDevice) -> String {
    agent.lastConnected.map { NativeStrings.format("Last used %@", NativeStrings.menuAge($0)) }
      ?? dialog.text("Never used")
  }

  private func addRow(_ title: String, controls: [NSView] = []) {
    let row = Surface()
    style.settingsCard(row)
    let height = placeRow(in: row, y: 0, title: dialog.text(title), controls: controls)
    dialog.add(row, height: height)
  }

  private func placeRow(
    in row: Surface, y: CGFloat, title: String, details: [NSTextField] = [], controls: [NSView]
  ) -> CGFloat {
    let inset: CGFloat = 12
    let gap: CGFloat = 8
    let controlsWithWidths = controls.map { control in
      (control, (control as? SourceSettingsChoice)?.preferredWidth ?? control.intrinsicContentSize.width)
    }
    let controlWidth = controlsWithWidths.reduce(0) { $0 + $1.1 + gap }
    let width = dialog.contentWidth - 2 * inset
    let stackControls = controls.count > 1 && width - controlWidth < 72
    let labelWidth = max(1, stackControls ? width : width - controlWidth)
    let labels = [style.label(title, 0, style.text, .semibold)] + details
    var labelY: CGFloat = inset
    for label in labels {
      label.maximumNumberOfLines = 0
      label.lineBreakMode = .byWordWrapping
      label.cell?.wraps = true
      let naturalHeight = label.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: labelWidth, height: 3000)).height
      let height = ceil(naturalHeight ?? label.intrinsicContentSize.height)
      row.put(label, inset, y + labelY, labelWidth, height)
      labelY += height + 2
    }
    let height = stackControls ? labelY + SoftButton.height + inset : max(46, labelY + inset - 2)
    var right = dialog.contentWidth - inset
    for (control, controlWidth) in controlsWithWidths {
      let controlHeight = control is Choice ? 28 : max(SettingsSwitch.size.height, control.intrinsicContentSize.height)
      let controlY = stackControls ? labelY : (height - controlHeight) / 2
      row.put(control, right - controlWidth, y + controlY, controlWidth, controlHeight)
      right -= controlWidth + gap
    }
    return height
  }

  private func setEnabled(_ on: Bool) {
    update { server in
      _ = try await server.projectSettingsRequest("server.updateSettings", ["patch": .object(["enableOutsideAgents": .bool(on)])])
      return on
    }
  }

  private func remove(_ session: String) {
    update { server in
      _ = try await server.projectSettingsRequest("auth.revoke", ["sessionId": .string(session)])
      return nil
    }
  }

  private func update(_ run: @escaping (any ProjectSettingsHost) async throws -> Bool?) {
    guard !working else { return }
    working = true
    problem = nil
    draw()
    Task { [weak self, server] in
      do {
        if let on = try await run(server) { self?.enabled = on }
        if let access = try? await server.accessList() { self?.access = access }
      } catch {
        self?.problem = NativeStrings.format("Not saved: %1$@", error.localizedDescription)
      }
      self?.working = false
      self?.draw()
    }
  }

  static func endpoint(_ address: String?) -> URL? {
    guard let address, var parts = URLComponents(string: address), parts.host != nil else { return nil }
    if parts.scheme == "ws" { parts.scheme = "http" }
    if parts.scheme == "wss" { parts.scheme = "https" }
    guard parts.scheme == "http" || parts.scheme == "https" else { return nil }
    parts.user = nil
    parts.password = nil
    parts.query = nil
    parts.fragment = nil
    parts.path = "/mcp"
    return parts.url
  }

  static func setup(_ url: URL, skill: String, otherClient: Bool) -> String {
    func quote(_ value: String) -> String { "'" + value.replacingOccurrences(of: "'", with: "'\\''") + "'" }
    let folder = otherClient ? ".agents/skills/control-fox" : "$HOME/.codex/skills/control-fox"
    let file = "\"\(folder)/SKILL.md\""
    let configuration: String
    if otherClient {
      let json = JSONValue.object(["mcpServers": .object(["fox": .object(["type": .string("http"), "url": .string(url.absoluteString)])])])
      let bytes = (try? JSONEncoder().encode(json)) ?? Data()
      configuration = "(set -C; printf '%s\\n' \(quote(String(decoding: bytes, as: UTF8.self))) > .mcp.json)"
    } else {
      configuration = "codex mcp add fox --url \(quote(url.absoluteString))"
    }
    return [
      "mkdir -p \"\(folder)\"",
      "(test -f \(file) || (set -C; printf '%s' \(quote(skill)) > \(file)))",
      configuration,
    ].joined(separator: " && ")
  }
}
