import Foundation

package struct SetupAgent: Decodable, Sendable, Identifiable {
  package struct Auth: Decodable, Sendable {
    package let status: String
    package let canLogout: Bool?
    package let email: String?
    package let type: String?
    package var usesAPIKey: Bool { ["apiKey", "api-key", "api_key"].contains(type ?? "") }
  }
  package struct Capabilities: Decodable, Sendable {
    package let canAuthenticate: Bool
    package let canInstall: Bool?
    package let documentationUrl: URL?
  }
  package let instanceId, driver: String
  package let displayName, version, installedVersion, vendor: String?
  package let enabled, installed: Bool
  package let status, message: String?
  package struct Executable: Decodable, Sendable {
    package let path, source: String
  }
  package let executable: Executable?
  package let auth: Auth
  package let setup: Capabilities?
  package struct VersionAdvisory: Decodable, Sendable {
    package let canUpdate: Bool
    package let latestVersion: String?
  }
  package let versionAdvisory: VersionAdvisory?
  package struct CompatibilityAdvisory: Decodable, Sendable {
    package let status: String
    package let message: String?
  }
  package let compatibilityAdvisory: CompatibilityAdvisory?
  package var id: String { instanceId }
}

package struct AgentSignIn: Decodable, Sendable {
  package struct Method: Decodable, Sendable, Identifiable {
    package let id, name: String
    package let accountEmail: String?
  }
  package struct Interaction: Decodable, Sendable {
    package struct Field: Decodable, Sendable {
      package let name, label: String
      package let secret: Bool
    }
    package let id, type: String
    package let url: String?
    package let userCode, output, callbackKind: String?
    package let outputOffset: Int?
    package let requiresConsent, acceptsCallback: Bool?
    package let fields: [Field]?
  }
  package let phase: String
  package let flowId: String?
  /// The running sign-in of another window or device, which this one can only cancel.
  package var otherFlowId: String? = nil
  package let authorizationUrl, message: String?
  package let methods: [Method]?
  package let interaction: Interaction?
  package var cancels: String? { running ? flowId ?? otherFlowId : nil }
  package var running: Bool { ["starting", "waiting", "verifying"].contains(phase) }
  /// The person approves it in the browser, and the agent then goes on without an answer in Fox.
  /// The last page of another computer's sign-in does not load here, and its address is the answer.
  package func finishesInBrowser(here: Bool) -> Bool {
    guard phase == "waiting", page != nil else { return false }
    guard let interaction else { return true }
    return interaction.type == "deviceCode"
      || interaction.type == "browser" && interaction.requiresConsent != true
        && !(interaction.acceptsCallback == true && (interaction.callbackKind == "code" || !here))
  }
  /// Some agents name their page only in the state, not in the question.
  package var page: String? { interaction?.url ?? authorizationUrl }
  package static let idle = Self(phase: "idle", flowId: nil, authorizationUrl: nil, message: nil, methods: nil, interaction: nil)
}

package struct GitHubSetup: Decodable, Sendable {
  package struct Version: Decodable, Sendable { package let value: String? }
  package let kind, status: String
  package let version: Version?
  package let appSignIn: Bool?
  package let auth: SetupAgent.Auth
}

package struct GitHubSignIn: Decodable, Sendable {
  package let userCode, verificationUri: String
  package let expiresAt: Double
}

struct SetupInput: Encodable, Sendable {
  var instanceId: String?
  var omitKeybindings: Bool?
  var environmentThemes: Bool?
  var usageLimitSources: Bool?
  var workspaceSnapshotsOnDemand: Bool?
  var providerCatalogsOnDemand: Bool?
}

package struct AgentSignInReply: Encodable, Sendable {
  let type: String
  var values: [String: String]?
  var data: String?
  var binary: Bool?
  struct Size: Encodable, Sendable { let cols, rows: Int }
  var size: Size?
  var action: String?
  var allow: Bool?

  package static func credentials(_ values: [String: String]) -> Self {
    Self(type: "credentials", values: values)
  }
  package static func terminal(_ data: Data) -> Self {
    let units = data.map(UInt16.init)
    return Self(type: "terminal", data: String(decoding: units, as: UTF16.self), binary: true)
  }
  package static func terminalSize(_ size: TerminalSize) -> Self {
    Self(type: "terminal", data: "", size: Size(cols: size.cols, rows: size.rows))
  }
  package static func browser(_ allow: Bool) -> Self {
    Self(type: "browser", action: allow ? "accept" : "decline")
  }
  package static func plaintext(_ allow: Bool) -> Self {
    Self(type: "plaintextStorage", allow: allow)
  }
}

package struct DeepSeekHarnessSetup: Decodable, Sendable {
  package let status: String
  package let version: String?
  package let hasKey: Bool
  package let hasAccount: Bool?
}

extension RemoteServer {
  func setupStream<T: Decodable & Sendable>(
    _ tag: String, _ input: SetupInput, unpack: @escaping @Sendable (Data) throws -> [T]
  ) -> AsyncThrowingStream<T, Error> {
    decodedStream(tag, input, unpack: unpack)
  }

  func decodedStream<T: Sendable>(
    _ tag: String, _ input: any Encodable & Sendable, reconnect: Bool = true, unpack: @escaping @Sendable (Data) throws -> [T]
  ) -> AsyncThrowingStream<T, Error> {
    AsyncThrowingStream { sink in
      let frames = AsyncThrowingStream<Data, Error>.makeStream()
      let task = Task { [link] in
        await link.subscribe(.decoded(tag, input, reconnect: reconnect, frames.continuation))
        do {
          for try await frame in frames.stream {
            for value in try unpack(frame) { sink.yield(value) }
          }
          sink.finish()
        } catch { sink.finish(throwing: error) }
      }
      sink.onTermination = { _ in
        frames.continuation.finish()
        task.cancel()
      }
    }
  }

  package func setupAgents() -> AsyncThrowingStream<[SetupAgent], Error> {
    struct Payload: Decodable { let providers: [SetupAgent] }
    struct Event: Decodable {
      let config, payload: Payload?
      enum CodingKeys: String, CodingKey { case type, config, payload }
      init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        let type = try fields.decode(String.self, forKey: .type)
        config = type == "snapshot" ? try fields.decode(Payload.self, forKey: .config) : nil
        payload =
          type == "providerStatuses" ? try fields.decode(Payload.self, forKey: .payload) : nil
      }
    }
    return setupStream(
      "subscribeServerConfig",
      SetupInput(
        omitKeybindings: true, workspaceSnapshotsOnDemand: true, providerCatalogsOnDemand: true)
    ) { frame in
      try JSONDecoder().decode(Chunk<Event>.self, from: frame).values.compactMap {
        $0.config?.providers ?? $0.payload?.providers
      }
    }
  }

  package func refreshSetupAgent(_ instanceId: String? = nil) async throws {
    struct Input: Encodable {
      let instanceId: String?
      let fresh = true
      let workspaceSnapshotsOnDemand = true
      let providerCatalogsOnDemand = true
    }
    try await link.call("server.refreshProviders", Input(instanceId: instanceId))
  }

  /// Asks the agent itself who is signed in and what it offers. Needs no new login.
  package func checkSetupAgentAccount(_ instanceId: String) async throws {
    struct Input: Encodable {
      let instanceId: String
      let refreshModels = true
      let fresh = true
      let workspaceSnapshotsOnDemand = true
      let providerCatalogsOnDemand = true
    }
    _ = try await link.response("server.refreshProviders", Input(instanceId: instanceId), timeout: .seconds(120))
  }

  private func updateSetupInstance(
    _ instanceId: String, driver: String, operation: String = "upsert",
    update: (inout [String: JSONValue]) -> Void
  ) async throws {
    struct Settings: Decodable { let providerInstances: [String: [String: JSONValue]] }
    struct Input: Encodable {
      let patch: [String: String] = [:]
      let providerInstanceMutation: Mutation
      struct Mutation: Encodable {
        let operation: String
        let instanceId: String
        let instance: [String: JSONValue]
      }
    }
    let settings: Settings = try await read("server.getSettings", [String: String]())
    var instance = settings.providerInstances[instanceId] ?? ["driver": .string(driver)]
    update(&instance)
    try await link.call(
      "server.updateSettings",
      Input(
        providerInstanceMutation: .init(operation: operation, instanceId: instanceId, instance: instance)))
  }

  package func setUsageAccess(_ instanceId: String, driver: String, allowed: Bool) async throws {
    try await updateSetupInstance(instanceId, driver: driver) {
      $0["usageAccess"] = .string(allowed ? "allowed" : "denied")
    }
  }

  package func enableSetupAgent(_ instanceId: String, driver: String) async throws {
    try await updateSetupInstance(instanceId, driver: driver) { $0["enabled"] = .bool(true) }
  }

  package func refreshWorkspaceProvider(_ instanceId: String, cwd: String) async throws -> [Provider] {
    struct Result: Decodable, Sendable { let providers: [Provider] }
    let result: Result = try await read("server.refreshProviders", ["instanceId": instanceId, "cwd": cwd])
    return result.providers
  }

  package func addInstalledDeepSeek() async throws -> String {
    struct Input: Encodable, Sendable { let installedOnly = true }
    struct Result: Decodable, Sendable { let instanceId: String }
    let result: Result = try await read("server.saveDsh", Input())
    return result.instanceId
  }

  package func configureSettingsProvider(_ instanceId: String, driver: String, enabled: Bool) async throws {
    try await updateSetupInstance(instanceId, driver: driver) { $0["enabled"] = .bool(enabled) }
  }

  package func createSettingsProvider(_ instanceId: String, driver: String, name: String) async throws {
    try await updateSetupInstance(instanceId, driver: driver, operation: "create") {
      $0["displayName"] = .string(name)
    }
  }

  package struct ProviderSettingsSummary: Decodable, Sendable {
    package struct Instance: Decodable, Sendable {
      package let usageAccess: String?
      private let values: [String: JSONValue]?
      package var config: [String: String]? {
        values?.compactMapValues { if case .string(let value) = $0 { value } else { nil } }
      }
      private enum CodingKeys: String, CodingKey {
        case usageAccess
        case values = "config"
      }
    }
    package let providerInstances: [String: Instance]
  }

  package func providerSettingsSummary() async throws -> ProviderSettingsSummary {
    try await read("server.getSettings", [String: String]())
  }

  package func setProviderUsageAccess(_ id: String, driver: String, allowed: Bool) async throws {
    try await updateSetupInstance(id, driver: driver) { instance in
      instance["usageAccess"] = .string(allowed ? "allowed" : "denied")
    }
  }

  package func removeSettingsProvider(_ id: String) async throws {
    try await link.call("server.updateSettings", [
      "patch": [:],
      "providerInstanceMutation": ["operation": "remove", "instanceId": id],
    ])
  }

  package func providerLaunchFields(_ id: String) async throws -> [String: String] {
    struct Settings: Decodable, Sendable { let providerInstances: [String: [String: JSONValue]] }
    let settings: Settings = try await read("server.getSettings", [String: String]())
    guard case .object(let fields) = settings.providerInstances[id]?["config"] else { return [:] }
    return fields.compactMapValues { if case .string(let value) = $0 { value } else { nil } }
  }

  package func updateProviderLaunchFields(_ id: String, driver: String, values: [String: String]) async throws {
    try await updateSetupInstance(id, driver: driver) { instance in
      var config: [String: JSONValue] = [:]
      if case .object(let saved) = instance["config"] { config = saved }
      for (key, value) in values { config[key] = value.isEmpty ? nil : .string(value) }
      instance["config"] = .object(config)
    }
  }

  package func updateSettingsProvider(_ agent: SetupAgent) async throws {
    struct Result: Decodable, Sendable { let providers: [Provider] }
    var input = ["provider": agent.driver, "instanceId": agent.instanceId]
    input["targetVersion"] = agent.versionAdvisory?.latestVersion
    let _: Result = try await read("server.updateProvider", input)
  }

  package static func setupKeyName(_ driver: String) -> String? {
    switch driver {
    case "cursor": "CURSOR_API_KEY"
    case "kiro": "KIRO_API_KEY"
    case "githubCopilot": "COPILOT_GITHUB_TOKEN"
    default: nil
    }
  }

  package func saveSetupKey(_ instanceId: String, driver: String, value: String) async throws {
    guard let name = Self.setupKeyName(driver), !value.isEmpty else {
      throw FoxClientError.invalidFrame
    }
    try await setSetupKey(instanceId, driver: driver, name: name, value: value)
  }

  package func setupKeySaved(_ instanceId: String, name: String) async throws -> Bool {
    struct Settings: Decodable, Sendable { let providerInstances: [String: [String: JSONValue]] }
    let settings: Settings = try await read("server.getSettings", [String: String]())
    guard case .array(let variables) = settings.providerInstances[instanceId]?["environment"] else { return false }
    return variables.contains { if case .object(let fields) = $0 { fields["name"] == .string(name) } else { false } }
  }

  /// A nil value removes the key.
  package func setSetupKey(_ instanceId: String, driver: String, name: String, value: String?) async throws {
    try await updateSetupInstance(instanceId, driver: driver) { instance in
      var variables: [JSONValue] = []
      if case .array(let current) = instance["environment"] {
        variables = current.filter { entry in
          guard case .object(let fields) = entry, case .string(let key) = fields["name"] else {
            return true
          }
          return name != key
        }
      }
      if let value {
        variables.append(
          .object(["name": .string(name), "value": .string(value), "sensitive": .bool(true)]))
      }
      instance["environment"] = .array(variables)
    }
  }

  package func agentSignInStates(_ id: String) -> AsyncThrowingStream<AgentSignIn, Error> {
    setupStream("provider.auth.subscribe", SetupInput(instanceId: id)) { frame in
      try JSONDecoder().decode(Chunk<AgentSignIn>.self, from: frame).values
    }
  }

  /// `here` is false when the browser of this Mac cannot reach the server's own address.
  package func startAgentSignIn(_ id: String, method: String?, here: Bool = true) async throws -> AgentSignIn {
    struct Input: Encodable {
      let instanceId: String
      let methodId: String?
      let callbackMode: String
    }
    return try await read("provider.auth.start", Input(instanceId: id, methodId: method, callbackMode: here ? "server" : "client"))
  }

  package func respondToAgentSignIn(
    _ id: String, flow: String, interaction: String, reply: AgentSignInReply
  ) async throws {
    struct Input: Encodable {
      let instanceId, flowId, interactionId: String
      let response: AgentSignInReply
    }
    try await link.call(
      "provider.auth.respond",
      Input(instanceId: id, flowId: flow, interactionId: interaction, response: reply))
  }

  package func completeAgentSignIn(_ id: String, flow: String, callback: String) async throws {
    try await link.call(
      "provider.auth.complete", ["instanceId": id, "flowId": flow, "callbackUrl": callback])
  }

  package func cancelAgentSignIn(_ id: String, flow: String) async throws {
    try await link.call("provider.auth.cancel", ["instanceId": id, "flowId": flow])
  }

  package func signOutAgent(_ id: String) async throws {
    // The server stops the chats first and then waits for the vendor.
    _ = try await link.response("provider.auth.logout", ["instanceId": id], timeout: .seconds(120))
  }

  package func offersDeepSeekHarness() async throws -> Bool {
    struct Config: Decodable, Sendable {
      struct Policy: Decodable, Sendable {
        struct Limits: Decodable, Sendable {
          struct Providers: Decodable, Sendable { let allowedDrivers: [String]? }
          let providers: Providers?
        }
        let limits: Limits?
      }
      let dshSetup: Bool?
      let managedPolicy: Policy?
    }
    let config: Config = try await read("server.getConfig", [String: String]())
    return config.dshSetup == true && (config.managedPolicy?.limits?.providers?.allowedDrivers?.contains("acpRegistry") ?? true)
  }

  package func checkDeepSeekHarness() async throws -> DeepSeekHarnessSetup {
    try await read("server.checkDsh", [String: String]())
  }

  package func addDeepSeekHarness(key: String?) async throws -> Bool {
    struct Input: Encodable, Sendable { let key: String? }
    struct Result: Decodable, Sendable { let noCredit: Bool }
    let result: Result = try await read("server.saveDsh", Input(key: key))
    return result.noCredit
  }

  /// The server checks the key of DeepSeek Harness before it saves it.
  package func saveDeepSeekKey(_ id: String, key: String) async throws {
    try await link.call("server.saveDsh", ["instanceId": id, "key": key])
  }

  package func githubSetup() async throws -> GitHubSetup? {
    struct Discovery: Decodable { let sourceControlProviders: [GitHubSetup] }
    let result: Discovery = try await read("server.discoverSourceControl", [String: String]())
    return result.sourceControlProviders.first { $0.kind == "github" }
  }

  package func startGitHubSignIn() async throws -> GitHubSignIn {
    try await read("sourceControl.signInStart", Self.githubInput)
  }
  package func waitForGitHubSignIn() async throws {
    try await link.call("sourceControl.signInWait", Self.githubInput)
  }
  package func cancelGitHubSignIn() async throws {
    try await link.call("sourceControl.signInCancel", Self.githubInput)
  }
  package func saveGitHubSetupToken(_ value: String) async throws {
    let hosts = ["github": ["tokens": ["github.com": value]]]
    try await link.call("server.updateSettings", ["patch": ["sourceControlHosts": hosts]])
  }

  package func openSetupTerminal(
    _ ref: TerminalRef, cwd: String, size: TerminalSize, instanceID: String?
  ) async throws {
    struct Input: Encodable {
      let threadId, terminalId, cwd: String
      let cols, rows: Int
      let providerInstanceId: String?
    }
    try await link.call(
      Wire.open,
      Input(
        threadId: ref.chatID, terminalId: ref.terminalID, cwd: cwd, cols: size.cols,
        rows: size.rows,
        providerInstanceId: instanceID))
  }

  package func closeSetupTerminal(_ ref: TerminalRef) async throws {
    struct Input: Encodable {
      let threadId, terminalId: String
      let deleteHistory = true
    }
    try await link.call(Wire.close, Input(threadId: ref.chatID, terminalId: ref.terminalID))
  }

  package func turnOffMacComputerControl() async throws {
    try await link.call("server.updateSettings", ["patch": ["enableComputerControl": false]])
  }

  package func turnOnMacComputerControl() async throws -> Bool {
    struct Status: Decodable { let approved: Bool }
    let status: Status = try await read("computerControl.turnOn", [String: String]())
    return status.approved
  }
  package func stopMacComputerControl() async throws {
    try await link.call("computerControl.stop", [String: String]())
  }

  package struct MacControlStatus: Sendable {
    package struct Controller: Decodable, Sendable {
      package let title: String
      package let app: String?
    }
    package let enabled: Bool
    package let computerApproved: Bool
    package let availability: String?
    package let platform: String?
    package let controller: Controller?
    package let ownComputerControl: [String]
    package let superAgentOn: Bool
    package let superAgentAvailable: Bool

    package init(
      enabled: Bool, computerApproved: Bool = true, availability: String? = "ready", platform: String? = "darwin",
      controller: Controller? = nil, ownComputerControl: [String] = [], superAgentOn: Bool = false,
      superAgentAvailable: Bool = false
    ) {
      self.enabled = enabled
      self.computerApproved = computerApproved
      self.availability = availability
      self.platform = platform
      self.controller = controller
      self.ownComputerControl = ownComputerControl
      self.superAgentOn = superAgentOn
      self.superAgentAvailable = superAgentAvailable
    }
  }

  package func macControlStatus() async throws -> MacControlStatus {
    struct Computer: Decodable {
      let approved: Bool
      let availability, platform: String?
      let controller: MacControlStatus.Controller?
    }
    struct SuperAgent: Decodable { let on: Bool; let availability: String }
    struct Config: Decodable {
      struct Settings: Decodable {
        let enableComputerControl: Bool?
        let ownComputerControl: [String]?
      }
      let superAgent: SuperAgent?
      let settings: Settings?
    }
    let empty = [String: String]()
    async let computer: Computer = read("computerControl.status", empty)
    async let config: Config = read(Wire.config, empty)
    let (control, settings) = try await (computer, config)
    let mode = settings.superAgent
    return MacControlStatus(
      enabled: settings.settings?.enableComputerControl ?? control.approved,
      computerApproved: control.approved, availability: control.availability, platform: control.platform,
      controller: control.controller, ownComputerControl: settings.settings?.ownComputerControl ?? [],
      superAgentOn: mode?.on == true,
      superAgentAvailable: mode?.availability == "ready")
  }

  package func setCodexOwnComputerControl(_ enabled: Bool) async throws {
    struct Settings: Decodable { let ownComputerControl: [String]? }
    let settings: Settings = try await read("server.getSettings", [String: String]())
    var own = (settings.ownComputerControl ?? []).filter { $0 != "codex" }
    if enabled { own.append("codex") }
    try await link.call("server.updateSettings", ["patch": ["ownComputerControl": own]])
  }

  package func setMacSuperAgent(_ enabled: Bool) async throws {
    // Turning on waits for the person, who reads a long question and then touches the sensor.
    _ = try await link.response(enabled ? "superAgent.turnOn" : "superAgent.turnOff", [String: String](),
      timeout: enabled ? .seconds(3600) : .seconds(30))
  }

  private static let githubInput = ["provider": "github", "host": "github.com"]
}
