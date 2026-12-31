import AppKit
import FoxKit

struct AppearanceTerminalTarget: Sendable {
  let id, label: String
  let host: (any AppearanceTerminalHost)?
  let writable: Bool

  private enum SaveOutcome: Sendable {
    case saved(String, AppearanceTerminalSettings)
    case failed(String, String)
  }

  static func save(
    _ patch: AppearanceTerminalSettings, to targets: [Self]
  ) async -> (saved: [String: AppearanceTerminalSettings], failed: [String: String]) {
    await withTaskGroup(of: SaveOutcome.self) { group in
      for target in targets {
        group.addTask {
          guard let host = target.host else { return .failed(target.id, "Disconnected") }
          guard target.writable else {
            return .failed(target.id, "This connection lacks permission to change these settings.")
          }
          do { return .saved(target.id, try await host.updateAppearanceTerminalSettings(patch)) }
          catch { return .failed(target.id, error.localizedDescription) }
        }
      }
      var saved: [String: AppearanceTerminalSettings] = [:]
      var failed: [String: String] = [:]
      for await outcome in group {
        switch outcome {
        case .saved(let id, let value): saved[id] = value
        case .failed(let id, let message): failed[id] = message
        }
      }
      return (saved, failed)
    }
  }
}

extension Settings {
  private var appearanceTargets: [AppearanceTerminalTarget] {
    let owner = workspace.owner
    let destination = owner?.destination
    let currentID = destination?.environmentID ?? "current"
    let root = owner?.root
    let primary = AppearanceTerminalTarget(
      id: currentID, label: destination?.base.host ?? "Connected computer",
      host: workspace.connected ? workspace.server as? any AppearanceTerminalHost : nil,
      writable: workspace.permissions.contains("settings:write"))
    let peers = (root?.pairedEnvironments ?? []).filter { $0.environmentID != currentID }.map { peer in
      AppearanceTerminalTarget(id: peer.environmentID, label: peer.base.host ?? "Paired computer",
        host: root?.pairedPermissions[peer.environmentID] != nil ? root?.pairedServers[peer.environmentID] : nil,
        writable: root?.pairedPermissions[peer.environmentID]?.contains("settings:write") == true)
    }
    return [primary] + peers
  }

  func refreshAppearanceTerminalHosts() {
    appearanceTerminalLoad?.cancel()
    let targets = appearanceTargets
    appearanceTerminalLoaded = false
    appearanceTerminalLoad = Task { [weak self] in
      let result = await withTaskGroup(of: (String, AppearanceTerminalSettings?, String?, AppearanceTerminalPolicy?).self) { group in
        for target in targets {
          group.addTask {
            guard let host = target.host else { return (target.id, nil, "Disconnected", nil) }
            async let policy = try? (host as? RemoteServer)?.appearanceTerminalPolicy()
            do { return (target.id, try await host.appearanceTerminalSettings(), nil, await policy ?? nil) }
            catch { return (target.id, nil, error.localizedDescription, await policy ?? nil) }
          }
        }
        var rows: [String: AppearanceTerminalSettings] = [:]
        var failures: [String: String] = [:]
        var policies: [String: AppearanceTerminalPolicy] = [:]
        for await (id, settings, failure, policy) in group {
          rows[id] = settings
          failures[id] = failure
          policies[id] = policy
        }
        return (rows, failures, policies)
      }
      guard let self, !Task.isCancelled, page == .appearance else { return }
      appearanceTerminalHosts = result.0
      if let id = targets.first?.id, let value = result.0[id] { workspace.terminalAppearance = value }
      appearanceTerminalFailures = result.1
      appearanceTerminalPolicies = result.2
      appearanceTerminalLoaded = true
      redrawAppearance()
    }
  }

  func showAppearanceTerminalScope(_ rows: SettingsRows) {
    let targets = appearanceTargets
    let style = workspace.s
    let environments = ["All computers"] + distinctDisplayNames(targets.map(\.label))
    let selected = targets.firstIndex { $0.id == appearanceTerminalEnvironment }
    let environment = Choice("Computer", environments, environments[selected.map { $0 + 1 } ?? 0]) {
      [weak self] value in
      guard let self, let index = environments.firstIndex(of: value) else { return }
      appearanceTerminalEnvironment = index == 0 ? nil : targets[index - 1].id
      appearanceTerminalCheckout = nil
      redrawAppearance()
    }
    let local = workspace.ownShell.projects
    let projectLists = targets.enumerated().map { index, target in
      index == 0 ? local : (workspace.owner?.root.workspace ?? workspace).pairedProjectShells[target.id]?.1.projects ?? []
    }
    let candidates = selected.map { projectLists[$0] } ?? projectLists.flatMap { $0 }
    var seen: Set<String> = []
    let selectedElsewhere = projectLists.lazy.flatMap { $0 }.first {
      ($0.repositoryKey ?? $0.id) == appearanceTerminalProject
    }
    let visible = candidates + (selectedElsewhere.map { [$0] } ?? [])
    let projects = visible.filter { seen.insert($0.repositoryKey ?? $0.id).inserted }
    let labels = ["All projects"] + distinctDisplayNames(projects.map(\.name))
    let projectIndex = projects.firstIndex { ($0.repositoryKey ?? $0.id) == appearanceTerminalProject }
    let project = Choice("Project", labels, labels[projectIndex.map { $0 + 1 } ?? 0]) {
      [weak self] value in
      guard let self, let index = labels.firstIndex(of: value) else { return }
      appearanceTerminalProject = index == 0 ? nil : projects[index - 1].repositoryKey ?? projects[index - 1].id
      appearanceTerminalCheckout = nil
      redrawAppearance()
    }
    var controls: [NSView] = [
      style.label(NativeStrings.text("Applying settings for"), -2, style.muted), project,
      style.label(NativeStrings.text(selected == nil ? "across" : "on"), -2, style.muted), environment,
    ]
    if let key = appearanceTerminalProject {
      let matchingGroups = projectLists.enumerated().filter { index, projects in
        (selected == nil || selected == index) && projects.contains { ($0.repositoryKey ?? $0.id) == key }
      }
      let checkouts = matchingGroups.first?.element.filter { ($0.repositoryKey ?? $0.id) == key } ?? []
      if matchingGroups.count == 1 && checkouts.count > 1 {
        let titles = ["All folders"] + distinctDisplayNames(checkouts.map {
          ($0.path as NSString).lastPathComponent
        })
        let active = checkouts.firstIndex { $0.id == appearanceTerminalCheckout }
        let checkout = Choice("Folder", titles, titles[active.map { $0 + 1 } ?? 0]) {
          [weak self] value in
          guard let self, let index = titles.firstIndex(of: value) else { return }
          appearanceTerminalCheckout = index > 0 ? checkouts[index - 1].id : nil
          redrawAppearance()
        }
        controls += [style.label(NativeStrings.text("in"), -2, style.muted), checkout]
      }
    }
    rows.block(AppearanceTerminalScopeBar(controls, style: style), target: "Terminal settings scope")
  }

  func showAppearanceTerminalHostRows(_ rows: SettingsRows) {
    let targets = appearanceTargets.filter { appearanceTerminalEnvironment == nil || $0.id == appearanceTerminalEnvironment }
    let available = targets.filter { appearanceTerminalHosts[$0.id] != nil }
    let enabled = appearanceTerminalProject == nil && !appearanceTerminalPending && appearanceTerminalLoaded
      && !available.isEmpty && available.allSatisfy(\.writable)
    let status: String?
    if appearanceTerminalProject != nil { status = "Applies to the whole computer. Select All projects to change it." }
    else if appearanceTerminalPending { status = "Saving…" }
    else if let appearanceTerminalError { status = appearanceTerminalError }
    else if !appearanceTerminalLoaded { status = "Loading…" }
    else if available.isEmpty {
      let errors = targets.compactMap { target in appearanceTerminalFailures[target.id] }
      status = errors.first == "Disconnected" || errors.isEmpty
        ? "Reconnect the selected computer to change this setting." : errors.first
    } else if !enabled && !available.isEmpty { status = "This connection lacks permission to change these settings." }
    else {
      let failed = targets.compactMap { target in
        appearanceTerminalFailures[target.id].flatMap { $0 == "Disconnected" ? nil : NativeStrings.format("Could not load from %1$@: %2$@", target.label, NativeStrings.text($0)) }
      }
      status = failed.isEmpty ? nil : failed.joined(separator: "\n")
    }

    func managed(_ key: String) -> String? {
      targets.lazy.compactMap { self.appearanceTerminalPolicies[$0.id] }
        .first { $0.locks(key) }.map { NativeStrings.format("Managed by %@.", $0.organization) }
    }
    let marksPolicy = managed("terminalCommandMarks")
    let highlightPolicy = managed("terminalInputHighlighting")
    let historyPolicy = managed("terminalHistoryLines")
    func reset(_ label: String, _ show: Bool, _ patch: AppearanceTerminalSettings) -> ActionButton? {
      guard enabled, show else { return nil }
      return workspace.s.resetButton(label) { [weak self] in
        self?.saveAppearanceTerminal(patch, targets: available)
      }
    }
    let marks = Set(available.map { appearanceTerminalHosts[$0.id]?.terminalCommandMarks ?? true })
    let markSwitch = SettingsSwitch("Mark passed and failed commands", on: marks != [false], enabled: enabled && marksPolicy == nil) {
      [weak self] value in self?.saveAppearanceTerminal(.init(terminalCommandMarks: value), targets: available)
    }
    rows.item("Mark passed and failed commands",
      "Also lets you jump between commands and copy what one printed. For zsh, bash and fish, in new terminals.",
      controls: [markSwitch], status: marksPolicy ?? status ?? (marks.count > 1 ? "Mixed" : nil),
      reset: reset("Mark passed and failed commands", marksPolicy == nil && marks.contains(false), .init(terminalCommandMarks: true)))

    let highlighting = Set(available.map { appearanceTerminalHosts[$0.id]?.terminalInputHighlighting ?? true })
    rows.item("Color what you type", controls: [
      SettingsSwitch("Color what you type", on: highlighting != [false], enabled: enabled && highlightPolicy == nil) {
        [weak self] value in self?.saveAppearanceTerminal(.init(terminalInputHighlighting: value), targets: available)
      },
    ], status: highlightPolicy ?? status ?? (highlighting.count > 1 ? "Mixed" : nil))

    let lines = Set(available.map { appearanceTerminalHosts[$0.id]?.terminalHistoryLines ?? 5_000 })
    let options = Set([5_000, 10_000, 25_000, 50_000]).union(lines).sorted()
    let labels = options.map { NativeStrings.format("%@ lines", $0.formatted(.number.locale(Locale(identifier: NativeStrings.resolvedLanguage)))) }
    let selected = lines.count > 1 ? "Mixed" : labels[options.firstIndex(of: lines.first ?? 5_000) ?? 0]
    let history = Choice("Lines kept in a terminal", (lines.count > 1 ? ["Mixed"] : []) + labels, selected) {
      [weak self] value in
      guard let index = labels.firstIndex(of: value) else { return }
      self?.saveAppearanceTerminal(.init(terminalHistoryLines: options[index]), targets: available)
    }
    history.isEnabled = enabled && historyPolicy == nil
    rows.item("Lines kept in a terminal", "How far back you can scroll. More lines use more memory in each terminal. New terminals follow a change.",
      controls: [history], status: historyPolicy ?? status, reset: reset("Lines kept in a terminal", historyPolicy == nil && !lines.isEmpty && lines != [5_000],
        .init(terminalHistoryLines: 5_000)))
  }

  private func saveAppearanceTerminal(_ patch: AppearanceTerminalSettings, targets: [AppearanceTerminalTarget]) {
    guard !appearanceTerminalPending else { return }
    appearanceTerminalPending = true
    appearanceTerminalError = nil
    redrawAppearance()
    Task { [weak self] in
      let result = await AppearanceTerminalTarget.save(patch, to: targets)
      guard let self else { return }
      appearanceTerminalPending = false
      appearanceTerminalHosts.merge(result.saved) { _, new in new }
      if let id = appearanceTargets.first?.id, let value = result.saved[id] { workspace.terminalAppearance = value }
      if !result.failed.isEmpty {
        appearanceTerminalError = targets.compactMap { target in
          result.failed[target.id].map { NativeStrings.format("Could not save on %1$@: %2$@", target.label, NativeStrings.text($0)) }
        }.joined(separator: "\n")
      }
      if page == .appearance { redrawAppearance() }
    }
  }
}

@MainActor
final class AppearanceTerminalScopeBar: Surface, Fitted {
  private let pairs: [[NSView]]

  init(_ controls: [NSView], style: Style) {
    pairs = stride(from: 0, to: controls.count, by: 2).map { Array(controls[$0..<$0 + 2]) }
    super.init(frame: .zero)
    for control in controls {
      if let choice = control as? Choice {
        choice.useSettingsStyle(style)
      }
      addSubview(control)
    }
  }

  required init?(coder: NSCoder) { fatalError() }

  private func fit(_ width: CGFloat, place: Bool) -> CGFloat {
    let left = SettingsMeasures.inset
    let gap: CGFloat = 6
    var x = left
    var y: CGFloat = 0
    for pair in pairs {
      let label = pair[0], picker = pair[1]
      let labelWidth = ceil(label.intrinsicContentSize.width) + 4
      let minimum: CGFloat = 72
      let pickerWidth = min(max(minimum, (picker as? Choice)?.titleWidth ?? picker.intrinsicContentSize.width + 10),
        max(minimum, width - labelWidth - 30))
      if x > left && x + labelWidth + gap + pickerWidth > width - 8 {
        x = left
        y += 33
      }
      if place {
        put(label, x, y + 4, labelWidth, 18)
        put(picker, x + labelWidth + gap, y, pickerWidth, 26)
      }
      x += labelWidth + pickerWidth + gap * 2
    }
    return y + 26
  }

  func height(for width: CGFloat) -> CGFloat { fit(width, place: false) }

  override func layout() {
    super.layout()
    _ = fit(bounds.width, place: true)
  }
}
