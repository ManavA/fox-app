import AppKit
import FoxKit

@MainActor final class ControlFoxSheet {
  let dialog: GeneralDialog
  private let server: any ProjectSettingsHost
  private let address: String?
  private let mayChange: Bool
  private let privateDetails: Bool
  private var enabled: Bool?
  private var access = AccessList()
  private var otherClient = false
  private var copied = false
  private var problem: String?
  private var working = false
  private var polling: Task<Void, Never>?

  init(_ style: Style, width: CGFloat, server: any ProjectSettingsHost, address: String?, mayChange: Bool,
    enabled: Bool?, privateDetails: Bool)
  {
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
    self.access = access
    draw()
  }

  private func draw() {
    dialog.clear()
    dialog.note("Let another agent control Fox", heading: true)
    dialog.note("You choose what each agent may do when it signs in.")
    dialog.note("Read only lets it see chats and work. More access lets it start work and reply.")
    if let enabled {
      let toggle = dialog.option("Outside agents", detail: nil, on: enabled) { [weak self] on in
        self?.setEnabled(on)
      }
      toggle.isEnabled = mayChange && !working
    }
    if enabled == true, let url = Self.endpoint(address), !privateDetails {
      let label = NativeStrings.text("Other")
      let picker = SourceSettingsChoice("Agent", ["Codex", label], otherClient ? label : "Codex", width: 180) { [weak self] choice in
        guard let self else { return }
        otherClient = choice == label
        copied = false
        draw()
      }
      dialog.add(picker, height: 28, width: 180)
      dialog.note(otherClient ? "Run in a project that uses .mcp.json. Sign in from your agent."
        : "Run the command where your agent runs. Sign in when asked.")
      dialog.button(copied ? "Copied" : "Copy command") { [weak self] in
        guard let self, let skillFile = AppResources.url("ControlFox", "md"),
          let skill = try? String(contentsOf: skillFile, encoding: .utf8) else { return }
        SourceList.copy(Self.setup(url, skill: skill, otherClient: otherClient))
        copied = true
        draw()
      }
    }
    if !access.received { dialog.note("Checking who has access…") }
    else if access.outsideAgents.isEmpty { dialog.note("No linked agents") }
    else {
      for agent in access.outsideAgents {
        dialog.note(privateDetails ? "Outside agent" : agent.label ?? "Outside agent", heading: true)
        let words = [agent.scopes.contains("orchestration:read") ? "Read chats" : nil,
          agent.scopes.contains("orchestration:operate") ? "Start and answer chats" : nil]
          .compactMap { $0 }.map { NativeStrings.text($0) }
        if !words.isEmpty { dialog.note(words.joined(separator: " · ")) }
        if mayChange {
          dialog.button("Remove", destructive: true) { [weak self] in self?.remove(agent.session) }
            .isEnabled = !working
        }
      }
    }
    if let problem { dialog.note(problem) }
    dialog.button("Done", footer: true) { [weak self] in self?.dialog.close() }
    dialog.layout()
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
