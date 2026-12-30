import AppKit
import FoxKit

extension Provider {
  var title: String { displayName ?? instanceId }
}
extension Provider.Model {
  @MainActor func triggerName(driver: String) -> String {
    if driver == "antigravity", name == "Gemini Neon" { return name }
    let prefixes = ["Claude ", "GPT-", "GPT ", "Gemini ", "Muse ", "Grok "]
    let variants = Set("""
      pro flash mini max lite nano ultra plus fast turbo preview latest thinking reasoning
      build code image vision audio live custom tools exp experimental chat tts stt non transcribe
      """.split(whereSeparator: \.isWhitespace).map(String.init))
    func words(_ text: String) -> [String] {
      text.replacingOccurrences(of: #"\(.*?\)"#, with: " ", options: .regularExpression)
        .split(whereSeparator: { $0.isWhitespace || $0 == "-" }).map(String.init)
        .filter { $0.range(of: #"(?i)^v?\d+(?:\.\d+)*[a-z]?$"#, options: .regularExpression) == nil }
    }
    func namesModel(_ text: String) -> Bool {
      words(text).contains { !variants.contains($0.lowercased()) }
    }
    var value = shortName ?? name
    if shortName == nil {
      let plain = name.replacingOccurrences(
        of: #"^[A-Z][\w.&\- ]{0,24}: (?=\S)"#, with: "", options: .regularExpression)
      if let prefix = prefixes.first(where: { plain.hasPrefix($0) }) {
        let rest = String(plain.dropFirst(prefix.count)).trimmingCharacters(in: .whitespaces)
        let native = ProviderLogo.modelFamilies[driver]?.contains(prefix) == true
        if native ? !words(rest).isEmpty : namesModel(rest) {
          value = rest.contains(where: \.isWhitespace) ? rest : rest.replacingOccurrences(of: "-", with: " ")
        }
      }
      if value == name && namesModel(plain) { value = plain }
    }
    if let subProvider {
      let prefix = NSRegularExpression.escapedPattern(for: subProvider)
      let stripped = value.replacingOccurrences(
        of: "(?i)^" + prefix + #"(?:\s*[.:/-]\s*|\s+)"#, with: "", options: .regularExpression
      ).trimmingCharacters(in: .whitespaces)
      if !stripped.isEmpty { value = stripped }
    }
    return value
  }

  func effort(_ selection: FoxModel) -> String? {
    guard let option = options.first(where: { $0.role == "reasoning" || $0.id == "effort" }),
      case .choice(let value) =
        selection.options?.first(where: { $0.id == option.id })?.value ?? option.currentValue
    else { return nil }
    return option.options?.first { $0.id == value }?.label ?? value.capitalized
  }
}

extension Conversation {
  func configureModels(_ providers: [Provider], _ selected: FoxModel?) {
    let usable = providers.filter(\.acceptsMessages)
    let selected = selected ?? draft.selection
    if catalog.elementsEqual(usable, by: {
      $0.instanceId == $1.instanceId && $0.driver == $1.driver && $0.title == $1.title
        && $0.vendor == $1.vendor && $0.models == $1.models
    }), draft.selection == selected,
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
      agent.lastItem?.image = provider.icon(s)
      agent.lastItem?.representedObject = provider.instanceId
    }
    if let i = catalog.firstIndex(where: { $0.instanceId == selected?.instanceId }) {
      agent.selectItem(at: i)
      let provider = catalog[i]
      for m in provider.models {
        let effort = selected.flatMap { $0.model == m.slug ? m.effort($0) : nil }
        let title = [m.triggerName(driver: provider.driver), effort].compactMap { $0 }.joined(separator: " ")
        model.addItem(withTitle: model.itemTitles.contains(title) ? title + " (\(m.slug))" : title)
        model.lastItem?.image = provider.icon(s, model: m.slug)
        model.lastItem?.toolTip = m.name
      }
      if let j = catalog[i].models.firstIndex(where: { $0.slug == selected?.model }) {
        model.selectItem(at: j)
      } else {
        model.insertItem(withTitle: selected?.model ?? "Choose model", at: 0)
        model.item(at: 0)?.image = provider.icon(s, model: selected?.model)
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
    guard online, !changingModel, !draft.sending, draft.pendingFirstMessage == nil else { return }
    if draft.newChat != nil {
      configureModels(catalog, value)
      return
    }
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
