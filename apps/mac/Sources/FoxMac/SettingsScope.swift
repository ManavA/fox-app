import AppKit
import FoxKit

extension Settings {
  #if !FOX_STORE
    var scopedProject: Project? {
      guard [.threads, .worktrees, .tools].contains(page) else { return nil }
      return workspace.ownShell.projects.first { $0.id == scopeProjectID }
    }

    private var scopeCheckouts: [Project] {
      guard let project = scopedProject else { return [] }
      guard let key = project.repositoryKey else { return [project] }
      return workspace.orderedSettingsProjects.filter { ComputerID.computer($0.id) == nil }.filter { $0.repositoryKey == key }
    }

    var scopedProjectIDs: [String] {
      let ids = scopeCheckouts.map(\.id)
      if let scopeCheckoutID, ids.contains(scopeCheckoutID) { return [scopeCheckoutID] }
      return ids
    }

  #endif

  func configureSettingsScope() {
    var scopePages: [Page] = [.voice, .agents]
    #if !FOX_STORE
      scopePages += [.threads, .worktrees, .tools, .learning, .permissions]
    #endif
    guard scopePages.contains(page) else { return }
    let style = workspace.s
    let device = workspace.owner?.destination?.base.host ?? "Connected environment"
    let singleEnvironment: Bool
    #if FOX_STORE
      singleEnvironment = page == .agents
    #else
      singleEnvironment = [.agents, .tools].contains(page)
      if [.threads, .worktrees, .tools].contains(page) {
        configureProjectSettingsScope(device)
        return
      }
    #endif
    let projects = Choice("Project", ["All projects"], "All projects") { _ in }
    projects.isEnabled = false
    let title = singleEnvironment ? device : "All environments"
    let computer = Choice("Environment", [title], title) { _ in }
    computer.isEnabled = false
    installScopeBar([
      style.label("Applying settings for", -2, style.muted), projects,
      style.label(singleEnvironment ? "on" : "across", -2, style.muted), computer,
    ])
  }

  private func installScopeBar(_ views: [NSView]) {
    let controls = SettingsScopeStack(views: views + [NSView()])
    controls.orientation = .horizontal
    controls.alignment = .centerY
    controls.spacing = 6
    scopeBar = controls
    addSubview(controls)
  }

  #if !FOX_STORE
    private func configureProjectSettingsScope(_ device: String) {
      let projects = workspace.orderedSettingsProjects.filter { ComputerID.computer($0.id) == nil }
      let names = ["All projects"] + distinctDisplayNames(projects.map(\.name))
      let selected = projects.firstIndex { $0.id == scopeProjectID }.map { $0 + 1 } ?? 0
      let project = Choice("Project", names, names[selected]) { [weak self] value in
        guard let self, let index = names.firstIndex(of: value) else { return }
        scopeProjectID = index == 0 ? nil : projects[index - 1].id
        scopeCheckoutID = nil
        render()
      }
      project.isEnabled = !projects.isEmpty
      let computer = Choice("Computer", [device], device) { _ in }
      computer.toolTip = "Settings for the environment connected to this window."
      computer.isEnabled = false
      let style = workspace.s
      var controls: [NSView] = [
        style.label("Applying settings for", -2, style.muted), project,
        style.label("on", -2, style.muted), computer,
      ]
      let checkouts = scopeCheckouts
      if !checkouts.isEmpty {
        let labels = ["All checkouts"] + distinctDisplayNames(checkouts.map { project in
          project.path.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? project.name
        })
        let current = checkouts.firstIndex { $0.id == scopeCheckoutID }.map { $0 + 1 } ?? 0
        let checkout = Choice(
          "Checkout", labels, labels[current]
        ) {
          [weak self] value in
          guard let self, let index = labels.firstIndex(of: value) else { return }
          scopeCheckoutID = index == 0 ? nil : checkouts[index - 1].id
          render()
        }
        for (item, project) in zip(checkout.itemArray.dropFirst(), checkouts) {
          item.toolTip = project.path
        }
        controls.append(checkout)
      }
      installScopeBar(controls)
    }
  #endif
}

final class SettingsScopeStack: NSStackView {
  private lazy var limits = arrangedSubviews.compactMap { view -> NSLayoutConstraint? in
    guard let choice = view as? Choice else { return nil }
    choice.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    return choice.widthAnchor.constraint(lessThanOrEqualToConstant: 0)
  }

  func fit(_ width: CGFloat) {
    let narrow = width < 420
    arrangedSubviews.first?.isHidden = narrow
    let share = (width - 24 - CGFloat(limits.count + 1) * spacing) / CGFloat(max(1, limits.count))
    for limit in limits {
      limit.constant = max(44, share)
      limit.isActive = narrow
    }
  }
}

func distinctDisplayNames(_ names: [String]) -> [String] {
  var used = Set<String>()
  return names.map { name in
    var title = name
    var index = 2
    while !used.insert(title).inserted {
      title = "\(name) (\(index))"
      index += 1
    }
    return title
  }
}
