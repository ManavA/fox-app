import Foundation

package protocol DraftWorktreeSettingsReader: FoxServer {
  func draftWorktreesStartFromOrigin(project: String?) async throws -> Bool
}

extension RemoteServer: DraftWorktreeSettingsReader {
  package func draftWorktreesStartFromOrigin(project: String?) async throws -> Bool {
    let preferences = try await hostPreferences()
    return project.flatMap { preferences.overrideValue(.newWorktreesStartFromOrigin, project: $0) }
      ?? preferences.newWorktreesStartFromOrigin ?? true
  }
}

extension RemoteServer {
  package func pinProject(_ project: String, pinned: Bool) async throws {
    struct Update: Encodable {
      let type = "project.update"
      let commandId = UUID().uuidString
      let projectId: String
      let pinned: Bool
    }
    try await link.call(Wire.mutate, Update(projectId: project, pinned: pinned))
  }
}

extension RemoteServer {
  package func prepareTriage() async throws -> String {
    struct Input: Encodable {
      let client = ["os": "macOS", "deviceType": "desktop"]
    }
    struct Result: Decodable { let prompt: String }
    let result: Result = try await read("server.prepareTriage", Input())
    return result.prompt
  }
}

extension RemoteServer {
  package func draftProjectsRoot() async throws -> String? {
    struct Config: Decodable { let newProjectsRoot: String? }
    let config: Config = try await read(Wire.config, [String: String]())
    return config.newProjectsRoot
  }

  package func newProjectPlace() async throws -> (folder: String?, canChange: Bool) {
    struct Config: Decodable {
      let newProjectsRoot: String?
      let environment: Environment?
      struct Environment: Decodable { let capabilities: Capabilities? }
      struct Capabilities: Decodable { let newProjectPlace: Bool? }
    }
    let config: Config = try await read(Wire.config, [String: String]())
    return (config.newProjectsRoot, config.environment?.capabilities?.newProjectPlace == true)
  }

  package func projectFolderSettings() async throws -> (root: String?, supported: Bool) {
    struct Config: Decodable {
      let newProjectsRoot: String?
      let environment: Environment?
      struct Environment: Decodable { let capabilities: Capabilities? }
      struct Capabilities: Decodable { let projectFolderCreation: Bool? }
    }
    let config: Config = try await read(Wire.config, [String: String]())
    return (config.newProjectsRoot, config.environment?.capabilities?.projectFolderCreation == true)
  }

  package func projectFolderRoot() async throws -> String? {
    let settings = try await projectFolderSettings()
    guard settings.supported else { throw FoxClientError.unknownRequest }
    return settings.root
  }

  package func cloneLinkedRepository(_ url: URL) async throws -> String {
    guard let root = try await draftProjectsRoot() else {
      throw FoxClientError.rejected("This computer cannot clone from a link.")
    }
    let name = url.lastPathComponent.replacingOccurrences(of: "\\.git$", with: "", options: [.regularExpression, .caseInsensitive])
    return try await clonePaletteProject(remoteURL: url.absoluteString, to: root + "/" + name)
  }

  package struct LinkedCheckout: Decodable {
    package let branch: String
    package let worktreePath: String?
  }

  package func prepareLinkedCheckout(_ url: URL, cwd: String) async throws -> LinkedCheckout {
    try await prepareDraftCheckout(url.absoluteString, cwd: cwd, worktree: true)
  }

  package struct DraftPullRequest: Decodable, Sendable {
    package let title, headBranch, baseBranch, state: String
    package let number: Int
  }

  package func resolveDraftPullRequest(_ reference: String, cwd: String) async throws -> DraftPullRequest {
    struct Result: Decodable, Sendable { let pullRequest: DraftPullRequest }
    let result: Result = try await read("git.resolvePullRequest", ["reference": reference, "cwd": cwd])
    return result.pullRequest
  }

  package func prepareDraftCheckout(_ reference: String, cwd: String, worktree: Bool) async throws -> LinkedCheckout {
    try await read("git.preparePullRequestThread", [
      "reference": reference, "cwd": cwd, "mode": worktree ? "worktree" : "local"
    ])
  }

  package func createDraftRef(_ name: String, cwd: String) async throws -> String {
    struct Input: Encodable {
      let cwd, refName: String
      let switchRef = true
    }
    struct Result: Decodable, Sendable { let refName: String }
    let result: Result = try await read("vcs.createRef", Input(cwd: cwd, refName: name))
    return result.refName
  }
}

extension RemoteServer {
  package func openDraftEditor(_ cwd: String, editor: String) async throws {
    try await link.call("shell.openInEditor", ["cwd": cwd, "projectRoot": cwd, "editor": editor])
  }

  package func storeComposerSecret(_ text: String, thread: String) async throws -> String {
    struct Result: Decodable { let file: String }
    let result: Result = try await read("secrets.storePasted", ["threadId": thread, "value": text])
    return result.file
  }

  package func composerSecretAvailability() async throws -> Bool {
    struct Result: Decodable { let pastedSecretFiles: Bool? }
    let result: Result = try await read(Wire.config, [String: String]())
    return result.pastedSecretFiles == true
  }
}

package struct ComposerContextUsage: Decodable, Sendable, Equatable {
  package let usedTokens: Int
  package let maxTokens: Int?
  /// When the agent last worked with this history.
  package var updatedAt: Date?
  package var promptCacheTtlMs: Int? = nil
  package var providerInstanceId: String? = nil
  private enum CodingKeys: String, CodingKey { case usedTokens, maxTokens, promptCacheTtlMs, providerInstanceId }
  package init(usedTokens: Int, maxTokens: Int? = nil, updatedAt: Date? = nil) {
    self.usedTokens = usedTokens
    self.maxTokens = maxTokens
    self.updatedAt = updatedAt
  }
  package var promptCacheLifetime: TimeInterval {
    guard let promptCacheTtlMs, promptCacheTtlMs > 0 else { return 70 * 60 }
    return TimeInterval(promptCacheTtlMs) / 1000
  }

  package var percent: Int? {
    guard let maxTokens, maxTokens > 0, usedTokens >= 0 else { return nil }
    return Int(min(100, (100 * Double(usedTokens) / Double(maxTokens)).rounded()))
  }
}

struct ComposerContextProjection: Decodable {
  struct Chat: Decodable { let activeProviderThreadId: String? }
  struct ProviderThread: Decodable {
    let id: String?
    let providerInstanceId: String?
    let updatedAt: String
    let contextUsage: ComposerContextUsage?
  }
  struct ProviderTurn: Decodable {
    struct Usage: Decodable {
      let usedTokens: Int
      let maxTokens: Int?
      let updatedAt: String
      let promptCacheTtlMs: Int?
    }
    let providerThreadId: String
    let tokenUsage: Usage?
  }
  struct TurnItem: Decodable {
    let type: String
    let status, providerThreadId, completedAt, updatedAt: String?
    let afterTokenCount: Int?
    var completedCompactionDate: Date? {
      guard type == "compaction", status == "completed", afterTokenCount != nil,
        let at = completedAt ?? updatedAt else { return nil }
      return date(at)
    }
  }

  let thread: Chat?
  let providerThreads: [ProviderThread]
  let providerTurns: [ProviderTurn]?
  let turnItems: [TurnItem]?

  var contextUsage: ComposerContextUsage? {
    let activeID = thread?.activeProviderThreadId
    let providerThread: ProviderThread? = if let activeID {
      providerThreads.first { $0.id == activeID }
    } else {
      providerThreads.max { date($0.updatedAt) < date($1.updatedAt) }
    }
    let providerThreadID = activeID ?? providerThread?.id
    let latest = providerThreadID.flatMap { id in
      providerTurns?.lazy.filter { $0.providerThreadId == id }.compactMap(\.tokenUsage)
        .filter { date($0.updatedAt) != .distantPast }.max { date($0.updatedAt) < date($1.updatedAt) }
    }
    let aggregate = providerThread?.contextUsage
    let reportedAt = latest.map { date($0.updatedAt) } ?? providerThread.map { date($0.updatedAt) }
    let compaction = turnItems?.lazy
      .filter { $0.providerThreadId == nil || $0.providerThreadId == providerThreadID }
      .compactMap { item in item.completedCompactionDate.map { (item, $0) } }
      .max { $0.1 < $1.1 }
    let count: Int?
    let updatedAt: Date?
    if let (compaction, at) = compaction, at > (reportedAt ?? .distantPast) {
      count = compaction.afterTokenCount
      updatedAt = at
    } else {
      count = latest?.usedTokens ?? aggregate?.usedTokens
      updatedAt = reportedAt
    }
    guard let count else { return nil }
    var usage = ComposerContextUsage(usedTokens: count, maxTokens: latest?.maxTokens ?? aggregate?.maxTokens,
      updatedAt: updatedAt == .distantPast ? nil : updatedAt)
    usage.promptCacheTtlMs = latest?.promptCacheTtlMs
    usage.providerInstanceId = providerThread?.providerInstanceId
    return usage
  }
}

extension RemoteServer {
  package func composerContextUsage(_ threadId: String) async throws -> ComposerContextUsage? {
    struct Input: Encodable {
      let threadId: String
      let fields = ["providerThreads", "providerTurns", "turnItems"]
    }
    let result: ComposerContextProjection = try await read("orchestration.getThreadProjection", Input(threadId: threadId))
    return result.contextUsage
  }
}

package struct ComposerMachine: Decodable, Sendable, Equatable {
  package let environmentId, label: String
  package let access, status: String?
  package init(environmentId: String, label: String, access: String?, status: String?) {
    self.environmentId = environmentId
    self.label = label
    self.access = access
    self.status = status
  }
}

extension RemoteServer {
  package func composerMachines() async throws -> [ComposerMachine] {
    try await settingsComputers().computers.map {
      ComposerMachine(environmentId: $0.environmentId, label: $0.label, access: $0.access, status: $0.status)
    }
  }

  package struct ComposerPairing: Decodable, Sendable {
    package let type, environmentId: String
    package let urls: [URL]
    package let credential: String?
  }

  package func pairComposerMachine(_ id: String) async throws -> ComposerPairing {
    try await read("peerLinks.pairClient", ["environmentId": id])
  }
}

package struct ComposerProjectScript: Codable, Sendable, Equatable {
  package let id: String
  package var name, command: String
  package var icon = "play"
  package var runOnWorktreeCreate = false
  package var runOnSettle, stopOnSettle, async: Bool?
  package var previewUrl: String?
  package var autoOpenPreview: Bool?

  package init(id: String, name: String, command: String) {
    self.id = id
    self.name = name
    self.command = command
  }

  package var terminalInput: Data {
    let lines = command.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\n", with: "\r")
    return Data((" " + lines + "\r").utf8)
  }
}

package func decodeDraftCheckoutScripts(_ text: String) throws -> [ComposerProjectScript] {
  struct File: Decodable {
    struct Entry: Decodable {
      let name, command: String
      let icon: String?
      let runOnWorktreeCreate, runOnSettle, stopOnSettle, async: Bool?
      let previewUrl: String?
      let autoOpenPreview: Bool?
    }
    let scripts: [Entry]?
  }
  let file = try JSONDecoder().decode(File.self, from: Data(text.utf8))
  return (file.scripts ?? []).compactMap { entry in
    let name = entry.name.trimmingCharacters(in: .whitespacesAndNewlines)
    let command = entry.command.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !name.isEmpty, !command.isEmpty else { return nil }
    var script = ComposerProjectScript(id: UUID().uuidString, name: name, command: command)
    script.icon = entry.icon ?? "play"
    script.runOnWorktreeCreate = entry.runOnWorktreeCreate ?? false
    script.runOnSettle = entry.runOnSettle
    script.stopOnSettle = entry.stopOnSettle
    script.async = entry.async
    script.previewUrl = entry.previewUrl
    script.autoOpenPreview = entry.autoOpenPreview
    return script
  }
}

package struct ComposerProjectTools: Decodable, Sendable {
  package struct Override: Codable, Sendable {
    package var defaultProjectScripts: [ComposerProjectScript]?
  }
  package struct Settings: Decodable, Sendable {
    package let defaultProjectScripts: [ComposerProjectScript]?
    package let projectScriptOverrides: [String: [ComposerProjectScript]?]?
    package let projectSettingsOverrides: [String: Override]?
    package let projectSettingsFolded: Bool?
  }
  package let availableEditors: [String]?
  package let settings: Settings?

  package func scripts(_ project: Project) -> [ComposerProjectScript] {
    let projectScripts = project.scripts?.compactMap { $0.decode(ComposerProjectScript.self) } ?? []
    if let settings {
      let id = ComputerID.local(project.id)
      if let scripts = settings.projectSettingsOverrides?[id]?.defaultProjectScripts { return scripts }
      let fallback = settings.defaultProjectScripts ?? []
      if settings.projectSettingsFolded == true { return fallback }
      if let entry = settings.projectScriptOverrides?[id] { return entry ?? fallback }
      if !projectScripts.isEmpty { return projectScripts }
      return fallback
    }
    return projectScripts
  }
}

extension RemoteServer {
  package func draftCheckoutFileScripts(_ cwd: String) async throws -> [ComposerProjectScript] {
    struct File: Decodable, Sendable { let contents: String; let truncated: Bool }
    let file: File = try await read("projects.readFile", ["cwd": cwd, "relativePath": "t3.json"])
    guard !file.truncated else { return [] }
    return try decodeDraftCheckoutScripts(file.contents)
  }

  package func composerProjectTools() async throws -> ComposerProjectTools {
    try await read(Wire.config, [String: String]())
  }

  package func setComposerScripts(_ scripts: [ComposerProjectScript], project: String,
    selected: ComposerProjectTools
  ) async throws {
    struct Patch: Encodable {
      let projectSettingsOverrides: [String: ComposerProjectTools.Override]?
      let projectScriptOverrides: [String: [ComposerProjectScript]]?
    }
    struct Input: Encodable { let patch: Patch }
    let current = selected.settings?.projectSettingsOverrides?[ComputerID.local(project)] ?? .init()
    var override = current
    override.defaultProjectScripts = scripts
    let modern = selected.settings?.projectSettingsOverrides != nil
    let patch = Patch(projectSettingsOverrides: modern ? [project: override] : nil,
      projectScriptOverrides: modern ? nil : [project: scripts])
    try await link.call("server.updateSettings", Input(patch: patch))
  }
}

extension SidebarPullRequest {
  package struct Snapshot: Codable, Sendable, Equatable {
    package let state: String
    package let isDraft: Bool?
    package let mergeability, checksState, reviewDecision: String?
    package let rebaseRequired: Bool?
    package var title: String? = nil
    package var headBranch: String? = nil
    package var baseBranch: String? = nil
    package var updatedAt: String? = nil
  }
  package var readyToMerge: Bool {
    guard let snapshot else { return false }
    return snapshot.state == "open" && snapshot.isDraft != true && snapshot.mergeability == "mergeable"
      && snapshot.checksState == "passing" && snapshot.reviewDecision != "changes-requested"
      && snapshot.reviewDecision != "review-required" && snapshot.rebaseRequired != true
  }
}

package struct ComposerRunProof: Decodable, Sendable {
  struct Checkpoint: Decodable, Sendable {
    let runId, scopeId, status, completedAt: String?
    let sharedCheckoutChangedAt: String?
  }
  struct Scope: Decodable, Sendable { let id, cwd: String }
  struct Item: Decodable, Sendable {
    let type, runId, status, completedAt, cwd: String?
    let input, toolNonExecutionKind, deferredWork: JSONValue?
    let exitCode: Int?
  }
  let checkpoints: [Checkpoint]
  let checkpointScopes: [Scope]
  let turnItems: [Item]

  package func label(for run: String) -> String? {
    guard let checkpoint = checkpoints.last(where: {
      $0.runId == run && $0.status != "stale" && $0.sharedCheckoutChangedAt == nil
    }), let checkout = checkpointScopes.first(where: { $0.id == checkpoint.scopeId })?.cwd,
      let completion = checkpoint.completedAt else { return nil }
    let rows = turnItems.filter { $0.runId == run }
    let lastEdit = rows.filter { $0.type == "file_change" && $0.toolNonExecutionKind == nil }
      .compactMap(\.completedAt).max()
    let checks = rows.compactMap { item -> (String, Int, String)? in
      guard item.type == "command_execution", item.toolNonExecutionKind == nil,
        let cwd = item.cwd, cwd == checkout || cwd.hasPrefix(checkout + "/"),
        let completed = item.completedAt, completed <= completion,
        let exit = item.exitCode, case .string(let input) = item.input,
        let kind = Self.checkKind(input) else { return nil }
      return (kind, exit, completed)
    }
    if rows.contains(where: { $0.deferredWork != nil }) { return "Result not known" }
    if checks.isEmpty { return "No checks ran" }
    let recent = checks.filter { lastEdit == nil || $0.2 >= (lastEdit ?? "") }
    if recent.isEmpty { return "Tests ran before the last change" }
    let name = recent.count == 1 ? recent[0].0 : "Checks"
    return name + (recent.contains { $0.1 != 0 } ? " failed" : " passed")
  }

  private static func checkKind(_ command: String) -> String? {
    guard !command.contains(where: { ";|&<>\r\n".contains($0) }) else { return nil }
    let words = command.split(whereSeparator: \.isWhitespace)
    guard let executable = words.first?.split(separator: "/").last else { return nil }
    switch executable {
    case "pytest", "vitest", "jest": return "Tests"
    case "tsc", "mypy": return "Type check"
    case "eslint", "oxlint", "ruff", "shellcheck": return "Lint"
    case "swift", "npm", "pnpm", "bun", "cargo", "vp", "go":
      let verb = words.dropFirst().first { $0 != "run" }
      switch verb {
      case "test": return "Tests"
      case "lint", "clippy": return "Lint"
      case "typecheck": return "Type check"
      case "build": return "Build"
      default: return nil
      }
    default: return nil
    }
  }
}

extension RemoteServer {
  package func composerRunProof(_ threadId: String, run: String) async throws -> String? {
    struct Input: Encodable {
      let threadId: String
      let fields = ["checkpoints", "checkpointScopes", "turnItems"]
      let omitCheckpointFiles = true
    }
    let result: ComposerRunProof = try await read("orchestration.getThreadProjection", Input(threadId: threadId))
    return result.label(for: run)
  }

  package func draftCloneProgress(_ project: String) async throws -> DraftCloneProgress? {
    let data = try await link.snapshot("subscribeProjectClones")
    let clones = try JSONDecoder().decode(Chunk<[DraftCloneProgress]>.self, from: data).values.flatMap { $0 }
    return clones.first(where: { $0.projectId == project })
  }

  package func cancelDraftClone(_ project: String) async throws {
    try await link.call("projectClone.cancel", ["projectId": project])
  }
}

package struct DraftCloneProgress: Decodable, Sendable {
  let projectId: String
  package let phase: String
  let stage: String?
  let percent: Int?
  let detail: String?
  let stalled: Bool?
  package let error: String?

  package var label: String {
    let names = ["connecting": "Connecting", "counting": "Counting objects", "receiving": "Receiving objects",
      "resolving": "Resolving deltas", "checkout": "Checking out files"]
    return [names[stage ?? ""] ?? "Cloning repository…", percent.map { "\($0)%" }, stalled == true ? "Stalled" : detail]
      .compactMap { $0 }.joined(separator: " · ")
  }
}

package struct DraftPermissionPolicy: Decodable, Sendable {
  package struct Limits: Decodable, Sendable {
    package let maxRuntimeMode: String?
    package init(maxRuntimeMode: String?) { self.maxRuntimeMode = maxRuntimeMode }
  }

  package let organization: String
  package let limits: Limits?

  package init(organization: String, limits: Limits?) {
    self.organization = organization
    self.limits = limits
  }
}

package struct DraftPermissionLimit: Decodable, Sendable {
  package let mode, reason: String
  package init(mode: String, reason: String) {
    self.mode = mode
    self.reason = reason
  }
}

extension RemoteServer {
  package func draftPermissionPolicy() async throws -> DraftPermissionPolicy? {
    struct Result: Decodable, Sendable { let managedPolicy: DraftPermissionPolicy? }
    let result: Result = try await read(Wire.config, [String: String]())
    return result.managedPolicy
  }

  package func draftPermissionLimits(_ instance: String, cwd: String) async throws -> [DraftPermissionLimit] {
    struct Result: Decodable, Sendable { let limits: [DraftPermissionLimit] }
    let result: Result = try await read("server.getProviderRuntimeModeLimits", ["instanceId": instance, "cwd": cwd])
    return result.limits
  }
}

package struct DraftRepository: Decodable, Sendable {
  package let path, name, state: String
  package let hasCommits: Bool?
  package init(path: String, name: String, state: String, hasCommits: Bool?) {
    self.path = path
    self.name = name
    self.state = state
    self.hasCommits = hasCommits
  }
}

extension RemoteServer {
  package func draftRepositories(_ project: String?) async throws -> [DraftRepository] {
    guard let project else { return [] }
    struct Result: Decodable, Sendable { let folders: [DraftRepository] }
    let result: Result = try await read("workspace.listFolders", ["projectId": project])
    return result.folders
  }
}

package struct DraftForge: Decodable, Sendable, Equatable {
  package struct Auth: Decodable, Sendable, Equatable {
    package struct Account: Decodable, Sendable, Equatable {
      package let value: String?
      package init(value: String?) { self.value = value }
    }
    package let status: String
    package let account: Account?
    package init(status: String, account: Account?) {
      self.status = status
      self.account = account
    }
  }
  package let kind, label, status: String
  package let auth: Auth
  package init(kind: String, label: String, status: String, auth: Auth) {
    self.kind = kind
    self.label = label
    self.status = status
    self.auth = auth
  }

  package var canRead: Bool { status == "available" && auth.status != "unauthenticated" }
  package var canPublish: Bool { status == "available" && auth.status == "authenticated" }
}

package struct DraftForgeRepository: Decodable, Sendable {
  package let provider, nameWithOwner, url, sshUrl: String
  package init(provider: String, nameWithOwner: String, url: String, sshUrl: String) {
    self.provider = provider
    self.nameWithOwner = nameWithOwner
    self.url = url
    self.sshUrl = sshUrl
  }
  package var cloneURL: String {
    ["github", "forgejo", "tanstack-source", "cursor-origin"].contains(provider) ? url : sshUrl
  }
}

extension RemoteServer {
  package func draftForges() async throws -> (forges: [DraftForge], ghq: Bool) {
    struct Result: Decodable, Sendable { let sourceControlProviders: [DraftForge] }
    struct Config: Decodable, Sendable {
      struct Settings: Decodable, Sendable {
        let offeredSourceControlProviders: [String: Bool]?
        let ghqCloneLayout: Bool?
      }
      let settings: Settings?
    }
    async let configuration: Config = read(Wire.config, [String: String]())
    let discovery: Result = try await read("server.discoverSourceControl", [String: String]())
    let settings = try await configuration.settings
    let offered = discovery.sourceControlProviders.filter {
      settings?.offeredSourceControlProviders?[$0.kind] ?? ($0.kind == "github")
    }
    return (offered, settings?.ghqCloneLayout == true)
  }

  package func draftLookupRepository(_ provider: String, repository: String) async throws -> DraftForgeRepository {
    try await read("sourceControl.lookupRepository", ["provider": provider, "repository": repository])
  }

  package func draftPublishRepository(_ provider: String, cwd: String, repository: String) async throws {
    struct Result: Decodable, Sendable { let repository: DraftForgeRepository }
    let _: Result = try await read("sourceControl.publishRepository", [
      "provider": provider, "cwd": cwd, "repository": repository, "visibility": "private",
    ])
  }
}
