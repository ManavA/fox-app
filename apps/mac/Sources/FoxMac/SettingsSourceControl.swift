import AppKit
import FoxKit

@MainActor
final class SourceControlPageState {
  struct Configuration: Decodable {
    let settings: [String: JSONValue]
    let managedPolicy: AppearanceTerminalPolicy?
    var providers: [Provider]?
    var textGeneratorProviders: [Provider]?
    var environment: [String: JSONValue]?
  }

  var environment: String?
  var project: String?
  var checkout: String?
  var trackerDrafts: [String: SourceTrackerDraft] = [:]
  var tokenHosts: [String: String] = [:]
  var inlineSaving = false
  var saving = false
  var inheritancePopover: NSPopover?
  var advanced = false
  var expanded: Set<String> = []
  var error: String?
  var position: CGFloat = 0
  var mutation: Task<Void, Never>?
  var targetSignature: [String] = []
  var redraw: (() -> Void)?
}

extension Settings {
  typealias SourceTarget = ProjectSettingsState.Target
  typealias SourceConfig = SourceControlPageState.Configuration

  func showSourceControl(_ rows: SettingsRows) {
    addSubview(rows)
    let targets = projectTargets
    sourceControl.targetSignature = sourceTargetSignature(targets)
    let selected = targets.filter { sourceControl.environment == nil || sourceControl.environment == $0.id }
    let connected = selected.filter { $0.host != nil }
    let inspected = inspectSourceEnvironment(connected)
    let repositoryTargets = sourceControl.project == nil ? [] : connected.filter { target in
      target.id != inspected?.id && target.shell.projects.contains {
        sourceProjectGroup(target, $0) == sourceControl.project
          && (sourceControl.checkout == nil || sourceControl.checkout == "\(target.id):\($0.id)")
      }
    }
    renderSourceControl(rows, targets: targets, loadingDiscovery: !connected.isEmpty)
    guard !connected.isEmpty else { return }
    let generation = hostGeneration
    hostTask = Task { [weak self, weak rows] in
      guard let self, let rows else { return }
      async let scan = sourceQuery(inspected, "server.discoverSourceControl")
      async let trackers = sourceQuery(inspected, "issueTrackers.list")
      async let peerDiscovery = sourceRepositoryDiscovery(repositoryTargets)
      var configurations: [String: SourceConfig] = [:]
      await withTaskGroup(of: (String, SourceConfig?).self) { group in
        for target in connected {
          group.addTask {
            guard let host = target.host,
              let result = try? await host.projectSettingsRequest("server.getConfig", [:]),
              var config = result.decode(SourceConfig.self) else { return (target.id, nil) }
            config.textGeneratorProviders = await Self.sourceTextGenerators(config.settings, host: host)
            return (target.id, config)
          }
        }
        for await (id, config) in group { configurations[id] = config }
      }
      guard !Task.isCancelled, hostGeneration == generation else { return }
      renderSourceControl(rows, targets: targets, configurations: configurations, loadingDiscovery: true)
      let discovery = await scan
      guard !Task.isCancelled, hostGeneration == generation else { return }
      renderSourceControl(rows, targets: targets, configurations: configurations, discovery: discovery, loadingTrackers: true)
      let issues = await trackers
      let accounts = await peerDiscovery
      guard !Task.isCancelled, hostGeneration == generation else { return }
      renderSourceControl(rows, targets: targets, configurations: configurations, discovery: discovery, issues: issues, repositoryDiscovery: accounts)
      revealSearchTarget(in: rows)
    }
  }

  var settingsTargetSignature: [String] { sourceTargetSignature(projectTargets) }

  private func sourceTargetSignature(_ targets: [SourceTarget]) -> [String] {
    targets.flatMap { target in
      [target.id, target.label, target.host == nil ? "offline" : "online"] + target.permissions.sorted()
        + target.shell.projects.flatMap { [$0.id, $0.name, $0.path, $0.repositoryKey ?? ""] }
    }
  }

  func refreshSourceControlEnvironments() {
    guard page == .sourceControl else {
      refreshHostEnvironments()
      return
    }
    guard !sourceControl.inlineSaving, sourceControl.targetSignature != sourceTargetSignature(projectTargets),
      let rows = subviews.compactMap({ $0 as? SettingsRows }).first, !rows.isHidden else { return }
    reloadSourceControl(rows.contentView.bounds.minY)
  }

  private func sourceQuery(_ target: SourceTarget?, _ method: String) async -> Result<JSONValue, Error>? {
    guard let host = target?.host else { return nil }
    do { return .success(try await host.projectSettingsRequest(method, [:])) }
    catch { return .failure(error) }
  }

  private func sourceRepositoryDiscovery(_ targets: [SourceTarget]) async -> [String: JSONValue] {
    await withTaskGroup(of: (String, JSONValue?).self) { group in
      for target in targets {
        group.addTask {
          let value = try? await target.host?.projectSettingsRequest("server.discoverSourceControl", [:])
          return (target.id, value)
        }
      }
      var results: [String: JSONValue] = [:]
      for await (id, value) in group { results[id] = value }
      return results
    }
  }

  private func inspectSourceEnvironment(_ targets: [SourceTarget]) -> SourceTarget? {
    guard let project = sourceControl.project else { return targets.first }
    return targets.first { target in
      target.shell.projects.contains {
        sourceProjectGroup(target, $0) == project
          && (sourceControl.checkout == nil || sourceControl.checkout == "\(target.id):\($0.id)")
      }
    }
  }

  func sourceProjectGroup(_ target: SourceTarget, _ project: Project) -> String {
    let key = project.groupingPreferenceKey(environment: target.id == "current" ? "" : target.id)
    return ProjectSettingsValues.group(project, environment: target.id,
      rule: (workspace.p.sidebarProjectGroupingOverrides?[key] ?? workspace.p.sidebarProjectGroupingMode)?.rawValue)
  }

  func settingsScope(_ rows: SettingsRows, single: Bool) {
    let targets = projectTargets
    sourceScope(rows, targets, selected: targets.filter {
      sourceControl.environment == nil || sourceControl.environment == $0.id
    }, single: single)
  }

  private func sourceScope(
    _ rows: SettingsRows, _ targets: [SourceTarget], selected: [SourceTarget], single: Bool = false
  ) {
    let state = sourceControl
    let members = selected.flatMap { target in target.shell.projects.map { (target, $0) } }
    let groups = Dictionary(grouping: members) { sourceProjectGroup($0.0, $0.1) }
    let keys = groups.keys.sorted {
      let left = groups[$0]?.first?.1.name ?? $0
      let right = groups[$1]?.first?.1.name ?? $1
      return left == right ? $0 < $1 : left.localizedStandardCompare(right) == .orderedAscending
    }
    let names = distinctDisplayNames(keys.map { key in
      ProjectSettingsValues.groupName(groups[key]?.map(\.1) ?? [], key: key)
    })
    let staleProject = state.project != nil && !keys.contains(state.project ?? "")
    let projectOptions: [ProjectScopeChoice.Option] = [.init(title: "All projects")] + names.map { .init(title: $0) }
      + (staleProject ? [.init(title: "Unavailable selection", offline: true)] : [])
    let selectedProject = staleProject ? projectOptions.count - 1 : keys.firstIndex { $0 == state.project }.map { $0 + 1 } ?? 0
    let project = ProjectScopeChoice("Project", options: projectOptions, selected: selectedProject,
      style: workspace.s) { [weak self] index in
        guard index <= keys.count else { return }
        guard let self else { return }
        state.project = index == 0 ? nil : keys[index - 1]
        state.checkout = nil
        reloadSourceControl()
      }
    let staleEnvironment = state.environment != nil && !targets.contains { $0.id == state.environment }
    if single {
      let exactAgent = page == .agents && hostState.exactProviderEnvironment == state.environment
      let stale = staleEnvironment && (page == .scheduling || exactAgent)
      let options = targets.map {
        ProjectScopeChoice.Option(title: $0.label, detail: $0.address ?? $0.id, offline: $0.host == nil)
      } + (stale ? [.init(title: "Unavailable selection", offline: true)] : [])
      let current = stale ? options.count - 1
        : state.environment.flatMap { id in targets.firstIndex { $0.id == id } } ?? targets.firstIndex { $0.host != nil } ?? 0
      let choice = ProjectScopeChoice("Computer", options: options, selected: current, style: workspace.s) { [weak self] index in
        guard let self, targets.indices.contains(index) else { return }
        state.environment = targets[index].id
        state.checkout = nil
        render()
      }
      rows.section("", framed: false, gapAfter: 36)
      rows.block(ProjectScopeBar([("Applying settings on", choice)], style: workspace.s), target: "Settings scope")
      return
    }
    let environmentOptions: [ProjectScopeChoice.Option] = [.init(title: "All computers")] + targets.map {
        .init(title: $0.label, detail: $0.address ?? $0.id, offline: $0.host == nil)
      } + (staleEnvironment ? [.init(title: "Unavailable selection", offline: true)] : [])
    let selectedEnvironment = staleEnvironment ? environmentOptions.count - 1
      : targets.firstIndex { $0.id == state.environment }.map { $0 + 1 } ?? 0
    let environment = ProjectScopeChoice("Computer", options: environmentOptions, selected: selectedEnvironment,
      style: workspace.s) { [weak self] index in
        guard let self, index <= targets.count else { return }
        state.environment = index == 0 ? nil : targets[index - 1].id
        state.checkout = nil
        reloadSourceControl()
      }
    var pairs: [(String, Choice)] = [("Applying settings for", project), (state.environment == nil ? "across" : "on", environment)]
    let matching = state.project.flatMap { groups[$0] } ?? []
    if matching.count > 1, let first = matching.first, matching.allSatisfy({ $0.0.id == first.0.id }) {
      let folders = matching.map { URL(filePath: $0.1.path).lastPathComponent }
      let checkout = ProjectScopeChoice("Folder", options: [.init(title: "All folders")] + zip(matching, folders).map { member, folder in
        let (target, project) = member
        return .init(title: folders.filter { $0 == folder }.count > 1 ? project.path : folder,
          detail: target.label + " · " + project.path, offline: target.host == nil)
      }, selected: matching.firstIndex { "\($0.0.id):\($0.1.id)" == state.checkout }.map { $0 + 1 } ?? 0,
      style: workspace.s) { [weak self] index in
        guard let self else { return }
        if index > 0 { state.environment = matching[index - 1].0.id }
        state.checkout = index == 0 ? nil : "\(matching[index - 1].0.id):\(matching[index - 1].1.id)"
        reloadSourceControl()
      }
      pairs.append(("", checkout))
    }
    rows.section("", framed: false, gapAfter: 36)
    rows.block(ProjectScopeBar(pairs, style: workspace.s), target: "Settings scope")
  }

  func renderSourceControl(
    _ rows: SettingsRows, targets: [SourceTarget], configurations: [String: SourceConfig] = [:],
    discovery: Result<JSONValue, Error>? = nil, issues: Result<JSONValue, Error>? = nil,
    repositoryDiscovery: [String: JSONValue] = [:], loadingDiscovery: Bool = false, loadingTrackers: Bool = false
  ) {
    let oldPosition = max(sourceControl.position, rows.contentView.bounds.minY)
    sourceControl.inheritancePopover?.close()
    sourceControl.inheritancePopover = nil
    rows.clear()
    sourceControl.position = oldPosition
    let selected = targets.filter { sourceControl.environment == nil || sourceControl.environment == $0.id }
    sourceScope(rows, targets, selected: selected)
    let active = selected.filter { $0.host != nil }
    let project = sourceControl.project
    let inspected = inspectSourceEnvironment(active)
    let unavailable: String?
    if selected.isEmpty, sourceControl.environment != nil {
      unavailable = "This computer is no longer available."
    } else if let project, inspectSourceEnvironment(selected) == nil {
      let projectExists = targets.contains { target in
        target.shell.projects.contains { sourceProjectGroup(target, $0) == project }
      }
      unavailable = !projectExists ? "This project is no longer available."
        : sourceControl.checkout == nil ? "This project has no folder on this computer."
        : "This folder is no longer available in the selected project and computer."
    } else {
      unavailable = nil
    }
    let context = SourceControlScope(page: self, rows: rows, targets: active, configs: configurations, group: project)
    if let unavailable {
      rows.section("", framed: false, gapAfter: 18)
      rows.item("Unavailable selection", unavailable, icon: "")
    }
    if let error = sourceControl.error {
      rows.section("", framed: false, gapAfter: 18)
      rows.item("Change unconfirmed", error, icon: "", controls: [sourceRefresh(rows, label: "Retry")])
    }
    if active.isEmpty || !selected.allSatisfy({ $0.host != nil }) && selected.count > 1 {
      let names = selected.filter { $0.host == nil }.map(\.label).joined(separator: ", ")
      rows.section("", framed: false, gapAfter: 18)
      rows.item(active.isEmpty ? "Computer disconnected" : "Some computers are disconnected",
        names, icon: "", controls: [sourceRefresh(rows, label: "Retry")])
    }
    rows.section("Repositories")
    if project != nil {
      for target in active {
        let value = target.id == inspected?.id ? try? discovery?.get() : repositoryDiscovery[target.id]
        if let value { sourceProjectAccounts(context, target: target, discovery: value) }
      }
    }
    context.toggle("defaultAutoPull", "Keep projects up to date", project == nil
      ? "Updates the main branch when the folder has no changes of yours. A project can have its own choice."
      : "Keeps this project's default branch current when the folder has no local changes or commits.")
    context.toggle("removeAgentCreditsOnMerge", "Remove agent credits when merging",
      "From merge and squash messages. People stay. Not in merge queues, and not in commits that exist.")
    context.choice("pullRequestMergeMethod", "Default merge method", project == nil
      ? "Pull requests start with it. Last selected takes your latest choice."
      : "Pull requests in this project start with this method.",
      choices: [("Last selected", .null), ("Merge", .string("merge")),
        ("Squash and merge", .string("squash")), ("Rebase and merge", .string("rebase"))], default: .null)
    if let host = inspected {
      let suffix = active.count > 1 ? " · " + host.label : ""
      showSourceDiscovery(context, host: host, result: discovery, suffix: suffix, pending: loadingDiscovery || discovery == nil)
      if issues != nil || loadingTrackers { showSourceIssueTrackers(context, host: host, result: issues) }
    } else {
      rows.section("Server")
      rows.item("Connect a computer to inspect its version control tools and hosting integrations.", icon: "",
        multilineTitle: true)
    }
    showSourceWriting(context)
    sourceControl.redraw = { [weak self, weak rows] in
      guard let self, let rows else { return }
      renderSourceControl(rows, targets: targets, configurations: configurations, discovery: discovery, issues: issues,
        repositoryDiscovery: repositoryDiscovery, loadingDiscovery: loadingDiscovery, loadingTrackers: loadingTrackers)
    }
    rows.layoutSubtreeIfNeeded()
    rows.contentView.scroll(to: NSPoint(x: 0, y: oldPosition))
    rows.reflectScrolledClipView(rows.contentView)
  }

  func sourceRefresh(_ rows: SettingsRows, label: String) -> ActionButton {
    rows.action(label, for: "server") { [weak self, weak rows] in
      guard let self, let rows else { return }
      reloadSourceControl(rows.contentView.bounds.minY)
    }
  }

  func reloadSourceControl(_ position: CGFloat = 0, error: String? = nil) {
    sourceControl.position = position
    sourceControl.error = error
    render()
  }

  func sourceMutation(_ rows: SettingsRows, _ run: @escaping () async throws -> Void) {
    guard page == .sourceControl else {
      hostMutation(rows, run)
      return
    }
    guard !sourceControl.inlineSaving, !sourceControl.saving else { return }
    sourceControl.saving = true
    let generation = hostGeneration
    sourceControl.mutation = Task { [weak self, weak rows] in
      defer { self?.sourceControl.saving = false }
      do {
        try await run()
        guard let self, let rows, hostGeneration == generation else { return }
        reloadSourceControl(rows.contentView.bounds.minY)
      } catch {
        guard let self, let rows, hostGeneration == generation else { return }
        // A remote credential error can contain the submitted secret.
        reloadSourceControl(rows.contentView.bounds.minY, error: "Check the connection and the values you entered, then try again.")
      }
    }
  }

  func configureSourceField(_ input: NSTextField, _ label: String, enabled: Bool) {
    input.setAccessibilityLabel(label)
    input.font = workspace.s.font(-1)
    input.textColor = workspace.s.text
    input.backgroundColor = workspace.s.panel
    input.isEnabled = enabled
  }

  func sourceInlineMutation(
    _ rows: SettingsRows, controls: [NSControl], status: NSTextField,
    run: @escaping () async throws -> Void, failure: @escaping (Error) -> String = { _ in "The request failed." },
    saved: @escaping () -> Void = {}
  ) {
    guard !sourceControl.inlineSaving else { return }
    sourceControl.inlineSaving = true
    let enabledBeforeSave = controls.map { ($0, $0.isEnabled) }
    for control in controls { control.isEnabled = false }
    let generation = hostGeneration
    status.stringValue = NativeStrings.text("Saving…")
    rows.needsLayout = true
    sourceControl.mutation = Task { [weak self, weak rows] in
      defer { self?.sourceControl.inlineSaving = false }
      do {
        try await run()
        saved()
        guard let self, let rows, hostGeneration == generation else { return }
        reloadSourceControl(rows.contentView.bounds.minY)
      } catch {
        status.stringValue = NativeStrings.text(failure(error))
        for (control, enabled) in enabledBeforeSave { control.isEnabled = enabled }
        rows?.needsLayout = true
      }
    }
  }

  func sourceHostPatch(_ rows: SettingsRows, _ host: SourceTarget, _ key: String, _ value: JSONValue) {
    guard let server = host.host, host.permissions.contains("settings:write") else { return }
    sourceMutation(rows) {
      _ = try await server.projectSettingsRequest("server.updateSettings", ["patch": .object([key: value])])
    }
  }
}

@MainActor
struct SourceControlScope {
  unowned let page: Settings
  unowned let rows: SettingsRows
  let targets: [Settings.SourceTarget]
  let configs: [String: Settings.SourceConfig]
  let group: String?

  func projects(_ target: Settings.SourceTarget) -> [String] {
    guard let group else { return [] }
    return target.shell.projects.filter { project in
      page.sourceProjectGroup(target, project) == group
        && (page.sourceControl.checkout ?? "\(target.id):\(project.id)") == "\(target.id):\(project.id)"
    }.map(\.id)
  }

  private var destinations: [Settings.SourceTarget] { targets.filter { group == nil || !projects($0).isEmpty } }

  func reason(_ key: String) -> String? {
    if group != nil, key == "reviewGuidesEnabled" {
      return "This setting applies to the whole computer and cannot be overridden by a project."
    }
    if let policy = destinations.compactMap({ configs[$0.id]?.managedPolicy }).first(where: { $0.locks(key) }) {
      return NativeStrings.format("Managed by %@.", policy.organization)
    }
    if destinations.isEmpty { return "Reconnect the selected computer to change this setting." }
    if destinations.contains(where: { configs[$0.id] == nil }) {
      if page.isHostPage, destinations.contains(where: { !page.hostState.loaded.contains($0.id) }) { return "" }
      return "Settings are unavailable on the selected computer."
    }
    if let target = destinations.first(where: { !$0.permissions.contains("settings:write") }) {
      return NativeStrings.format("This connection lacks permission to change settings on %@.", target.label)
    }
    return nil
  }

  func values(_ key: String, field: String? = nil, default fallback: JSONValue) -> [JSONValue] {
    destinations.flatMap { target -> [JSONValue] in
      let settings = configs[target.id]?.settings ?? [:]
      let ids: [String?] = group == nil ? [nil] : projects(target).map(Optional.some)
      return ids.map { id in
        let value = SourceControlSettingsValues.value(key, project: id, in: settings)
        if let field { return value?.fields[field] ?? fallback }
        return value ?? fallback
      }
    }
  }

  func save(
    _ key: String, _ value: JSONValue?, inheritFields: [String] = [],
    eligible: ((Settings.SourceTarget, String?) -> Bool)? = nil,
    clearing: [String: [String]]? = nil, with extra: [String: JSONValue] = [:]
  ) {
    guard reason(key) == nil else { return }
    let operations = destinations.compactMap { target -> ((any ProjectSettingsHost), [String])? in
      guard let host = target.host else { return nil }
      if let clearing {
        guard let ids = clearing[target.id], !ids.isEmpty else { return nil }
        return (host, ids)
      }
      if group == nil {
        return eligible?(target, nil) == false ? nil : (host, [])
      }
      let ids = projects(target).filter { eligible?(target, $0) != false }
      return ids.isEmpty ? nil : (host, ids)
    }
    guard !operations.isEmpty else { return }
    page.sourceMutation(rows) {
      var failed = false
      for (server, ids) in operations {
        do {
          let settings: [String: JSONValue] = ids.isEmpty ? [:]
            : try await server.projectSettingsRequest("server.getSettings", [:]).fields
          let patch = SourceControlSettingsValues.patch(key, value: value, projects: ids, in: settings,
            inheritFields: inheritFields, with: extra)
          _ = try await server.projectSettingsRequest("server.updateSettings", ["patch": .object(patch)])
        } catch { failed = true }
      }
      if failed { throw FoxClientError.disconnected }
    }
  }

  func hasOverride(_ key: String) -> Bool {
    destinations.contains { target in
      let settings = configs[target.id]?.settings ?? [:]
      return projects(target).contains { ProjectSettingsValues.overrides($0, in: settings)[key] != nil }
    }
  }

  func hasOverride(_ key: String, fields: [String]) -> Bool {
    destinations.contains { target in
      let settings = configs[target.id]?.settings ?? [:]
      let inherited = SourceControlSettingsValues.value(key, project: nil, in: settings)?.fields ?? [:]
      return projects(target).contains { project in
        let effective = SourceControlSettingsValues.value(key, project: project, in: settings)?.fields ?? [:]
        return fields.contains { effective[$0] != inherited[$0] }
      }
    }
  }

  func reset(_ key: String, _ title: String, to fallback: JSONValue) -> NSView? {
    let canReset = group == nil ? values(key, default: fallback).contains { $0 != fallback } : hasOverride(key)
    guard canReset, reason(key) == nil else { return nil }
    let name = group == nil ? "Reset" : "Inherit"
    return rows.action(name, for: title) { save(key, group == nil ? fallback : nil) }
  }

  func toggle(
    _ key: String, _ label: String, _ detail: String, field: String? = nil, default fallback: Bool = false
  ) {
    let reason = reason(key)
    let all = values(key, field: field, default: .bool(fallback))
    let on = all.first == .bool(true)
    let mixed = all.contains { $0 != all.first }
    let control = SettingsSwitch(label, on: mixed ? false : on, enabled: reason == nil) { enabled in
      save(key, field.map { .object([$0: .bool(enabled)]) } ?? .bool(enabled))
    }
    var controls: [NSView] = []
    if let field {
      if group == nil, all.contains(where: { $0 != .bool(fallback) }), reason == nil {
        controls.append(rows.action("Reset", for: label) { save(key, .object([field: .bool(fallback)])) })
      } else if reason == nil, hasOverride(key, fields: [field]) {
        controls.append(rows.action("Inherit", for: label) { save(key, nil, inheritFields: [field]) })
      }
    } else if let reset = reset(key, label, to: .bool(fallback)) { controls.append(reset) }
    controls.append(control)
    rows.item(label, detail, icon: "", controls: controls, status: reason ?? (mixed ? "Mixed" : nil),
      reset: inheritance(key, title: label, field: field, fallback: .bool(fallback)) { $0 == .bool(true) ? "On" : "Off" })
  }

  func choice(
    _ key: String, _ label: String, _ detail: String, choices: [(String, JSONValue)],
    field: String? = nil, default fallback: JSONValue, width: CGFloat = 160
  ) {
    let all = values(key, field: field, default: fallback)
    let first = all.first ?? fallback
    let mixed = all.contains { $0 != first }
    let title = mixed ? "Mixed" : choices.first { $0.1 == first }?.0 ?? choices[0].0
    let reason = reason(key)
    let options = choices.map(\.0)
    let control = SourceSettingsChoice(label, mixed ? ["Mixed"] + options : options, title, width: width) { name in
      guard let value = choices.first(where: { $0.0 == name })?.1 else { return }
      save(key, field.map { .object([$0: value]) } ?? value)
    }
    control.isEnabled = reason == nil
    if mixed { control.item(at: 0)?.isEnabled = false }
    var controls: [NSView] = []
    if field == nil, let reset = reset(key, label, to: fallback) { controls.append(reset) }
    if let field, reason == nil {
      let fields = [field, "customInstructions"]
      let instructions = values(key, field: "customInstructions", default: .string(""))
      if group == nil, all.contains(where: { $0 != fallback }) || instructions.contains(where: { $0 != .string("") }) {
        controls.append(rows.action("Reset", for: label) {
          save(key, .object([field: fallback, "customInstructions": .string("")]))
        })
      } else if group != nil, hasOverride(key, fields: fields) {
        controls.append(rows.action("Inherit", for: label) { save(key, nil, inheritFields: fields) })
      }
    }
    controls.append(control)
    rows.item(label, detail, icon: "", controls: controls, status: reason,
      reset: inheritance(key, title: label, field: field, fallback: fallback, relatedFields: field == "mode" ? ["customInstructions"] : []) { value in
        choices.first { $0.1 == value }?.0 ?? "Default"
      })
  }
}

extension WorkPlace {
  var title: String {
    switch self {
    case .folder: "Project folder"
    case .copyWhenTaken: "Project folder, or a copy when it is in use"
    case .copy: "New folder copy"
    }
  }

  /// A server from before the choice does not know the middle one.
  static func offered(_ settings: [[String: JSONValue]]) -> [WorkPlace] {
    settings.allSatisfy { $0[own] != nil } ? allCases : [.folder, .copy]
  }
}

extension SourceControlScope {
  func workPlace(_ detail: String) {
    let key = "defaultThreadEnvMode", label = "Where a chat works"
    let all = zip(values(key, default: .null), values(WorkPlace.own, default: .null)).map { WorkPlace(mode: $0.string, ownCopy: $1) }
    let offered = WorkPlace.offered(destinations.compactMap { configs[$0.id]?.settings })
    let first = all.first ?? .folder, mixed = all.contains { $0 != first }
    let reason = reason(key) ?? self.reason(WorkPlace.own)
    let titles = offered.map(\.title)
    let control = SourceSettingsChoice(label, mixed ? ["Mixed"] + titles : titles, mixed ? "Mixed" : first.title, width: 224) { name in
      guard let place = offered.first(where: { $0.title == name }) else { return }
      save(key, .string(place.mode), with: place.fields)
    }
    control.isEnabled = reason == nil
    if mixed { control.item(at: 0)?.isEnabled = false }
    var controls: [NSView] = [control]
    let usual: WorkPlace = offered.contains(.copyWhenTaken) ? .copyWhenTaken : .folder
    if reason == nil, group == nil ? all.contains(where: { $0 != usual }) : hasOverride(key) || hasOverride(WorkPlace.own) {
      controls.insert(rows.action(group == nil ? "Reset" : "Inherit", for: label) {
        let own: [String: JSONValue] = offered.contains(.copyWhenTaken) ? [WorkPlace.own: group == nil ? .bool(true) : .null] : [:]
        save(key, group == nil ? .string("local") : nil, with: own)
      }, at: 0)
    }
    rows.item(label, detail, icon: "", controls: controls, status: reason)
  }
}

final class SourceSettingsChoice: Choice {
  let preferredWidth: CGFloat
  init(_ label: String, _ choices: [String], _ selected: String, width: CGFloat, change: @escaping (String) -> Void) {
    preferredWidth = width
    super.init(label, choices, selected, change)
  }
  required init?(coder: NSCoder) { fatalError() }
}
