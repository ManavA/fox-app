import Foundation

package protocol ProjectSettingsHost: Sendable {
  func projectSettingsRequest(_ method: String, _ input: [String: JSONValue]) async throws -> JSONValue
  func projectSettingsAsset(_ resource: [String: String]) async throws -> Data
  func projectRemovalSnapshot() async throws -> ProjectRemovalSnapshot
}

extension ProjectSettingsHost {
  package func changeProject(_ command: [String: JSONValue]) async throws {
    _ = try await projectSettingsRequest(Wire.mutate, command)
  }
}

package struct ProjectRemovalSnapshot: Decodable, Sendable {
  package struct Thread: Decodable, Sendable {
    struct Lineage: Decodable, Sendable {
      let relationshipToParent: String?
      let sideChat, workflowStep: Bool?
    }
    package let id, projectId: String
    let lineage: Lineage

    package var listed: Bool {
      lineage.relationshipToParent != "subagent" && lineage.sideChat != true && lineage.workflowStep != true
    }
  }

  package let snapshotSequence: Int
  package let threads: [Thread]
}

/// The server answers with a drawing of its own where a project has no picture.
package func isMissingProjectPicture(_ url: String) -> Bool {
  url.prefix { $0 != "?" && $0 != "#" }.split(separator: "/").last == "project-favicon-missing"
}

extension RemoteServer: ProjectSettingsHost {
  package func projectSettingsAsset(_ resource: [String: String]) async throws -> Data {
    struct Asset: Decodable { let relativeUrl: String }
    let asset: Asset = try await read("assets.createUrl", ["resource": resource])
    guard !isMissingProjectPicture(asset.relativeUrl) else { throw FoxClientError.rejected("No project picture") }
    return try await link.transfer(asset.relativeUrl)
  }

  package func projectSettingsRequest(_ method: String, _ input: [String: JSONValue]) async throws -> JSONValue {
    switch method {
    case "subscribeAuthAccess", "pairing.subscribe", "pairing.memory.subscribe", "scheduledTasks.subscribe",
      "server.getStorageCleanupReport", "server.getDatabaseStorage":
      let data = try await link.snapshot(method, input)
      guard let value = try JSONDecoder().decode(Chunk<JSONValue>.self, from: data).values.first else {
        throw FoxClientError.invalidFrame
      }
      return value
    case "auth.pairingToken": return .string(try await pairingToken())
    case "auth.revoke":
      guard let id = input["sessionId"]?.string else { throw FoxClientError.invalidFrame }
      try await revoke(sessionID: id)
      return .null
    case "auth.revokeDevice":
      guard let key = input["proofKeyThumbprint"]?.string else { throw FoxClientError.invalidFrame }
      try await link.revokeDevice(key)
      return .null
    case "voice.models":
      return try .encoded(await settingsVoiceModels(
        action: input["action"]?.string.flatMap(VoiceModelAction.init), id: input["id"]?.string))
    default: return try await read(method, input)
    }
  }

  package func importProjectChatPeriod(_ input: [String: JSONValue]) -> AsyncThrowingStream<ProjectImportProgress, Error> {
    decodedStream("agentSessions.importPeriod", input, reconnect: false) { data in
      try JSONDecoder().decode(Chunk<ProjectImportProgress>.self, from: data).values
    }
  }

  package func projectRemovalSnapshot() async throws -> ProjectRemovalSnapshot {
    struct Item: Decodable { let snapshot: ProjectRemovalSnapshot? }
    let stream = decodedStream(Wire.shell, [String: String](), reconnect: false) { data in
      try JSONDecoder().decode(Chunk<Item>.self, from: data).values.compactMap(\.snapshot)
    }
    return try await withThrowingTaskGroup(of: ProjectRemovalSnapshot.self) { group in
      group.addTask {
        for try await snapshot in stream { return snapshot }
        throw FoxClientError.disconnected
      }
      group.addTask {
        try await Task.sleep(for: .seconds(30))
        throw FoxClientError.rejected("Timed out reading the project chats.")
      }
      defer { group.cancelAll() }
      guard let snapshot = try await group.next() else { throw FoxClientError.disconnected }
      return snapshot
    }
  }
}

package struct ProjectImportProgress: Decodable, Sendable {
  package var total, done, importedCount, continuedCount, skippedCount: Int
}

extension JSONValue {
  package var fields: [String: Self] {
    if case .object(let value) = self { return value }
    return [:]
  }

  package var number: Double? {
    if case .number(let value) = self { return value }
    return nil
  }

  package var bool: Bool? {
    if case .bool(let value) = self { return value }
    return nil
  }

  package var elements: [Self] {
    if case .array(let value) = self { return value }
    return []
  }

  package var string: String? {
    if case .string(let value) = self { return value }
    return nil
  }

  package func decode<T: Decodable>(_ type: T.Type) -> T? {
    guard let data = try? JSONEncoder().encode(self) else { return nil }
    return try? JSONDecoder().decode(type, from: data)
  }

  package static func encoded<T: Encodable>(_ value: T) throws -> Self {
    try JSONDecoder().decode(Self.self, from: JSONEncoder().encode(value))
  }
}

package enum ProjectSettingsValues {
  package static func overrides(_ project: String, in settings: [String: JSONValue]) -> [String: JSONValue] {
    settings["projectSettingsOverrides"]?.fields[ComputerID.local(project)]?.fields ?? [:]
  }

  package static func effective(_ key: String, project: String?, in settings: [String: JSONValue]) -> JSONValue? {
    project.flatMap { overrides($0, in: settings)[key] } ?? settings[key]
  }

  package static func patch(
    _ key: String, value: JSONValue?, project: String?, in settings: [String: JSONValue]
  ) -> [String: JSONValue] {
    guard let project else { return [key: value ?? .null] }
    var entry = overrides(project, in: settings)
    entry[key] = value
    return ["projectSettingsOverrides": .object([ComputerID.local(project): entry.isEmpty ? .null : .object(entry)])]
  }

  package static func scripts(for project: Project?, in settings: [String: JSONValue]) -> [JSONValue] {
    let defaults = settings["defaultProjectScripts"]?.elements ?? []
    guard let project else { return defaults }
    if let scripts = overrides(project.id, in: settings)["defaultProjectScripts"] { return scripts.elements }
    if settings["projectSettingsFolded"] == .bool(true) { return defaults }
    if let legacy = settings["projectScriptOverrides"]?.fields[ComputerID.local(project.id)] {
      return legacy == .null ? defaults : legacy.elements
    }
    guard let scripts = project.scripts, !scripts.isEmpty else { return defaults }
    return scripts
  }

  package static func command(_ type: String, project: String, fields: [String: JSONValue]) -> [String: JSONValue] {
    var command = fields
    command["type"] = .string(type)
    command["projectId"] = .string(project)
    command["commandId"] = .string(UUID().uuidString)
    return command
  }

  package static func removal(project: String, chats: [String], sequence: Int? = nil) -> [String: JSONValue] {
    var fields: [String: JSONValue] = [
      "force": .bool(true), "expectedThreadIds": .array(chats.sorted().map(JSONValue.string)),
    ]
    fields["snapshotSequence"] = sequence.map { .number(Double($0)) }
    return command("project.delete", project: project, fields: fields)
  }

  package static func workspaceMode(for project: Project?, in settings: [String: JSONValue],
    file: [String: JSONValue]?
  ) -> String {
    let override = project.flatMap { overrides($0.id, in: settings)["defaultThreadEnvMode"]?.string }
    let legacy = settings["projectSettingsFolded"] == .bool(true) ? nil : project?.defaultThreadEnvMode
    return override ?? legacy ?? settings["defaultThreadEnvMode"]?.string
      ?? file?["defaultThreadEnvMode"]?.string ?? "local"
  }

  package static let scratchIcon: JSONValue = .object([
    "kind": .string("lucide"), "name": .string("message-square-dashed"), "color": .string("gray"),
  ])

  package static func defaultIcon(scratch: Bool) -> JSONValue { scratch ? scratchIcon : .null }

  package static func models(providers: [Provider], settings: [String: JSONValue], project: ProjectID? = nil)
    -> [(provider: Provider, model: Provider.Model)]
  {
    let overrides = project.map { Self.overrides($0, in: settings) } ?? [:]
    return providers.filter { provider in
      let id = provider.instanceId
      let instance = settings["providerInstances"]?.fields[id]?.fields
      let override = overrides["providerInstances"]?.fields[id]?.fields["enabled"]
      let disabled = instance?["enabled"] == .bool(false) || instance?["config"]?.fields["enabled"] == .bool(false)
      let enabled = override.map { $0 == .bool(true) } ?? (!disabled && provider.enabled != false)
      return enabled && provider.auth?.status != "unauthenticated" && provider.status != "error"
        && (provider.status != "disabled" || override == .bool(true))
    }.flatMap { provider in
      let preferences = settings["providerModelPreferences"]?.fields[provider.instanceId]?.fields
      let hidden = Set(preferences?["hiddenModels"]?.elements.compactMap(\.string) ?? [])
      let order = preferences?["modelOrder"]?.elements.compactMap(\.string) ?? []
      let builtIn = provider.models.filter { $0.isCustom != true }
      var seen = Set(builtIn.map(\.slug))
      let configured = settings["providerInstances"]?.fields[provider.instanceId]?.fields["config"]?
        .fields["customModels"]?.elements ?? []
      let custom: [Provider.Model] = provider.driver == "antigravity" ? [] : configured.compactMap { value in
        guard let slug = value.string ?? value.fields["slug"]?.string,
          !slug.isEmpty, slug.count <= 256, seen.insert(slug).inserted else { return nil }
        let model = provider.models.first { $0.slug == slug }
        return Provider.Model(isCustom: true, slug: slug, name: value.fields["name"]?.string ?? model?.name ?? slug,
          capabilities: model?.capabilities)
      }
      let choices = builtIn.filter { !hidden.contains($0.slug) } + custom
      return choices.enumerated().sorted { left, right in
        let lhs = order.firstIndex(of: left.element.slug) ?? Int.max
        let rhs = order.firstIndex(of: right.element.slug) ?? Int.max
        return lhs == rhs ? left.offset < right.offset : lhs < rhs
      }.map { (provider, $0.element) }
    }
  }

  package static func actionIDs(projects: [Project], in settings: [String: JSONValue]) -> [String] {
    let defaults = scripts(for: nil, in: settings)
    let overrides = settings["projectSettingsOverrides"]?.fields.values.flatMap {
      $0.fields["defaultProjectScripts"]?.elements ?? []
    } ?? []
    let projectScripts = projects.flatMap { scripts(for: $0, in: settings) }
    return (defaults + overrides + projectScripts).compactMap { $0.fields["id"]?.string }
  }

  package static func actionID(_ name: String, used: Set<String>) -> String {
    let slug = name.lowercased().split(whereSeparator: { !$0.isASCII || (!$0.isLetter && !$0.isNumber) })
      .joined(separator: "-")
    let limit = 24
    let trimmed = String(slug.prefix(limit)).trimmingCharacters(in: CharacterSet(charactersIn: "-"))
    let base = trimmed.isEmpty ? "script" : trimmed
    var id = base
    var index = 2
    while used.contains(id) {
      let suffix = "-\(index)"
      id = String(base.prefix(limit - suffix.count)).trimmingCharacters(in: CharacterSet(charactersIn: "-")) + suffix
      index += 1
    }
    return id
  }

  package static func savingAction(_ script: [String: JSONValue], in current: [JSONValue]) -> [JSONValue] {
    let id = script["id"]
    let updated = current.map { value -> JSONValue in
      var other = value.fields
      if other["id"] == id { return .object(script) }
      for role in ["runOnWorktreeCreate", "runOnSettle"] where script[role] == .bool(true) && other[role] == .bool(true) {
        other[role] = .bool(false)
      }
      return .object(other)
    }
    return current.contains { $0.fields["id"] == id } ? updated : updated + [.object(script)]
  }

  package static func groupName(_ projects: [Project], key: String) -> String {
    guard let first = projects.first else { return "" }
    let repository = first.repositoryKey
    if let repository, key.hasPrefix(repository + "::") { return first.name }
    func single(_ values: [String]) -> String? {
      let unique = Set(values.filter { !$0.isEmpty })
      return unique.count == 1 ? unique.first : nil
    }
    if let renamed = single(projects.filter { $0.hasCustomTitle == true }.map(\.name)) { return renamed }
    let names = projects.compactMap(\.repositoryName)
    let displayNames = projects.compactMap(\.repositoryDisplayName)
    if let shared = single(projects.map(\.name)), !names.contains(shared), !displayNames.contains(shared) {
      return shared
    }
    if let repository, key == repository {
      return single(displayNames) ?? single(names) ?? first.repositoryDisplayName ?? first.repositoryName
        ?? repository.split(separator: "/").last.map(String.init) ?? first.name
    }
    return first.name
  }

  package static func group(_ project: Project, environment: String, rule: String?) -> String {
    guard rule != "separate", let repository = project.repositoryKey else {
      return "\(environment):\(project.id)"
    }
    guard rule == "repository_path", let root = project.repositoryRootPath else { return repository }
    let windows = project.path.hasPrefix("\\\\") || project.path.dropFirst().hasPrefix(":")
    func normalized(_ path: String) -> String {
      let separators = windows ? path.replacingOccurrences(of: "\\", with: "/") : path
      let trimmed = separators.replacingOccurrences(of: "/+$", with: "", options: .regularExpression)
      return windows ? trimmed.lowercased() : trimmed
    }
    let path = normalized(project.path)
    let prefix = normalized(root) + "/"
    guard path.hasPrefix(prefix), path.count > prefix.count else { return repository }
    return repository + "::" + path.dropFirst(prefix.count)
  }
}
