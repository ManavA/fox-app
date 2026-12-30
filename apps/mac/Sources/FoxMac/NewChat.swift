import AppKit
import FoxKit

extension Provider {
  @MainActor var icon: NSImage? { providerIcon(driver: driver, title: title) }
}

@MainActor func providerIcon(driver: String, title: String, resources: URL? = Bundle.main.resourceURL) -> NSImage? {
    let allowed = [
      "codex", "claudeAgent", "cursor", "fx", "githubCopilot", "kiro", "muse", "opencode", "pi",
      "antigravity", "grok",
    ]
    let key = driver == "claude" ? "claudeAgent" : driver == "xai" ? "grok" : driver
    if allowed.contains(key),
      let url = resources?.appending(path: "provider-" + key + (key == "grok" ? ".svg" : ".png")),
      let image = NSImage(contentsOf: url)
    {
      image.isTemplate = key == "grok"
      image.size = NSSize(width: 17, height: 17)
      return image
    }
    return NSImage(
      systemSymbolName: driver == "devReplay" ? "play.circle" : "cpu",
      accessibilityDescription: title)
}

@MainActor final class NewChat {
  let projects: [Project], providers: [Provider]
  let project, branch, agent, model, mode: Choice
  let panel = NSAlert()
  let remote: RemoteServer
  var refs = [Branch]()
  var generation = 0
  let modes = ["approval-required", "auto-accept-edits", "auto", "full-access"]
  init(_ w: Workspace, _ server: RemoteServer, _ id: String) {
    projects = w.shell.projects
    providers = w.providers
    remote = server
    project = Choice("Project", [], "") { _ in }
    branch = Choice("Checkout", [], "") { _ in }
    agent = Choice("Agent", [], "") { _ in }
    model = Choice("Model", [], "") { _ in }
    mode = Choice(
      "Permissions", ["Ask for approval", "Accept edits", "Automatic", "Full access"],
      "Ask for approval"
    ) { _ in }
    #if !FOX_STORE
      if let index = modes.firstIndex(of: w.p.threadPermissions ?? "") {
        mode.selectItem(at: index)
      }
    #endif
    panel.messageText = "New Chat"
    panel.informativeText =
      "Choose a branch. Fox creates a worktree for branches without a checkout."
    panel.addButton(withTitle: "Create Chat")
    panel.addButton(withTitle: "Cancel")
    let form = Surface(frame: NSRect(x: 0, y: 0, width: 390, height: 195))
    for (i, field) in [project, branch, agent, model, mode].enumerated() {
      let y = CGFloat(i) * 38
      form.put(NSTextField(labelWithString: field.toolTip ?? ""), 0, y + 6, 105, 24)
      form.put(field, 108, y, 282, 30)
    }
    panel.accessoryView = form
    for p in projects {
      project.menu?.addItem(withTitle: p.name, action: nil, keyEquivalent: "").toolTip = p.path
    }
    project.selectItem(at: projects.firstIndex { $0.id == id } ?? 0)
    agent.autoenablesItems = false
    for p in providers {
      let item = NSMenuItem(title: p.title, action: nil, keyEquivalent: "")
      item.image = p.icon
      item.isEnabled = !p.models.isEmpty
      item.toolTip = p.status
      agent.menu?.addItem(item)
    }
    agent.selectItem(at: providers.firstIndex { $0.instanceId == w.defaultModel?.instanceId } ?? 0)
    agent.choose = { [weak self] _ in self?.models(nil) }
    project.choose = { [weak self] _ in self?.load() }
    models(w.defaultModel?.model)
    load()
  }
  func models(_ slug: String?) {
    model.removeAllItems()
    guard providers.indices.contains(agent.indexOfSelectedItem) else { return }
    let list = providers[agent.indexOfSelectedItem].models
    for m in list {
      model.menu?.addItem(withTitle: m.name, action: nil, keyEquivalent: "").toolTip = m.slug
    }
    model.selectItem(at: list.firstIndex { $0.slug == slug } ?? 0)
  }
  func load() {
    generation += 1
    let token = generation
    let cwd = projects[project.indexOfSelectedItem].path
    branch.removeAllItems()
    branch.addItem(withTitle: "Loading…")
    panel.buttons[0].isEnabled = false
    Task {
      let list = (try? await remote.branches(cwd)) ?? []
      guard token == generation else { return }
      refs = list
      branch.removeAllItems()
      branch.addItem(withTitle: "Project folder")
      for ref in list {
        let suffix =
          ref.current ? "Current" : ref.worktreePath == nil ? "Create worktree" : "Worktree"
        branch.addItem(withTitle: ref.name + " (" + suffix + ")")
      }
      branch.selectItem(at: list.firstIndex { $0.current }.map { $0 + 1 } ?? 0)
      panel.buttons[0].isEnabled = true
    }
  }
  func present(_ w: Workspace) {
    guard let window = w.window else { return }
    panel.beginSheetModal(for: window) { [self] result in
      guard result == .alertFirstButtonReturn, w.connected,
        providers.indices.contains(agent.indexOfSelectedItem)
      else { return }
      let provider = providers[agent.indexOfSelectedItem]
      guard provider.models.indices.contains(model.indexOfSelectedItem) else { return }
      let slug = provider.models[model.indexOfSelectedItem].slug
      #if FOX_STORE
        let selected = FoxModel(instanceId: provider.instanceId, model: slug)
      #else
        let selected = FoxModel(
          instanceId: provider.instanceId, model: slug,
          options: w.p.settingOptions(agent: provider.instanceId, model: slug))
      #endif
      let folder = projects[project.indexOfSelectedItem]
      let i = branch.indexOfSelectedItem - 1
      let ref = refs.indices.contains(i) ? refs[i] : nil
      let permission = modes[mode.indexOfSelectedItem]
      let id = UUID().uuidString
      w.pendingChats.insert(id)
      Task {
        defer { w.pendingChats.remove(id) }
        var path = ref?.current == true ? nil : ref?.worktreePath
        do {
          if let ref, !ref.current, path == nil {
            path = try await remote.createWorktree(folder.path, ref.name)
          }
          try await remote.startChat(
            project: folder.id, id: id, model: selected, mode: permission, branch: ref?.name,
            path: path)
          w.open(id)
        } catch { w.report(error.localizedDescription + (path.map { "\nWorktree: " + $0 } ?? "")) }
      }
    }
  }
}
