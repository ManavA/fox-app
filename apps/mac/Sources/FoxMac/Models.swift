import AppKit
import FoxKit

extension Provider {
  var title: String { displayName ?? instanceId }
}
extension Conversation {
  func configureModels(_ providers: [Provider], _ selected: FoxModel?) {
    let usable = providers.filter { !$0.models.isEmpty }
    let selected = selected ?? draft.selection
    if catalog.map(\.instanceId) == usable.map(\.instanceId), draft.selection == selected,
      !catalog.isEmpty
    {
      return
    }
    catalog = usable
    draft.selection = selected
    agent.removeAllItems()
    model.removeAllItems()
    for provider in catalog {
      var title = provider.title
      if agent.itemTitles.contains(title) { title += " (\(provider.instanceId))" }
      agent.addItem(withTitle: title)
      agent.lastItem?.image = provider.icon
      agent.lastItem?.representedObject = provider.instanceId
    }
    if let i = catalog.firstIndex(where: { $0.instanceId == selected?.instanceId }) {
      agent.selectItem(at: i)
      for m in catalog[i].models {
        model.addItem(
          withTitle: model.itemTitles.contains(m.name) ? m.name + " (\(m.slug))" : m.name)
      }
      if let j = catalog[i].models.firstIndex(where: { $0.slug == selected?.model }) {
        model.selectItem(at: j)
      } else {
        model.insertItem(withTitle: selected?.model ?? "Choose model", at: 0)
        model.item(at: 0)?.isEnabled = false
        model.selectItem(at: 0)
      }
    } else {
      agent.insertItem(withTitle: "Choose agent", at: 0)
      agent.item(at: 0)?.isEnabled = false
      agent.selectItem(at: 0)
    }
    refresh()
  }
  var provider: Provider? { catalog.first { $0.instanceId == draft.selection?.instanceId } }
  var currentModel: Provider.Model? { provider?.models.first { $0.slug == draft.selection?.model } }
  func chooseModel(agentChanged: Bool) {
    guard let id = agent.selectedItem?.representedObject as? String,
      let p = catalog.first(where: { $0.instanceId == id })
    else { return }
    let j = agentChanged ? 0 : model.indexOfSelectedItem - (model.numberOfItems - p.models.count)
    guard p.models.indices.contains(j) else { return }
    changeModel(FoxModel(instanceId: p.instanceId, model: p.models[j].slug))
  }
  func changeModel(_ value: FoxModel) {
    guard online, !changingModel else { return }
    changingModel = true
    refresh()
    Task {
      defer {
        changingModel = false
        refresh()
      }
      do {
        try await server.send(.selectModel(id, value))
        configureModels(catalog, value)
      } catch {
        let list = catalog
        catalog = []
        configureModels(list, draft.selection)
        report?(error.localizedDescription)
      }
    }
  }
  func showOptions() {
    guard let selection = draft.selection, let m = currentModel else { return }
    let menu = NSMenu()
    for option in m.options {
      let root = menu.addItem(withTitle: option.label, action: nil, keyEquivalent: "")
      let sub = NSMenu()
      root.submenu = sub
      var choices = (option.options ?? []).map { ($0.label, ModelValue.choice($0.id)) }
      if option.type == "boolean" { choices = [("On", .toggle(true)), ("Off", .toggle(false))] }
      for (title, value) in choices {
        let item = sub.addItem(withTitle: title, action: #selector(applyOption), keyEquivalent: "")
        item.target = self
        item.representedObject = ModelSetting(option.id, value)
        let current =
          selection.options?.first(where: { $0.id == option.id })?.value ?? option.currentValue
        item.state = current == value ? .on : .off
      }
    }
    menu.popUp(positioning: nil, at: .zero, in: options)
  }
  @objc private func applyOption(_ sender: NSMenuItem) {
    guard let selection = draft.selection, let value = sender.representedObject as? ModelSetting
    else { return }
    let others = (selection.options ?? []).filter { $0.id != value.id }
    changeModel(
      .init(instanceId: selection.instanceId, model: selection.model, options: others + [value]))
  }
}
