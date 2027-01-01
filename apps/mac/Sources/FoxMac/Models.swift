import AppKit
import FoxKit
import SwiftUI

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
    guard let thinking = thinkingOption else { return nil }
    return thinking.pickerValues.first { $0.value == thinking.value(in: selection) }?.label
  }

  var thinkingOption: Provider.Option? {
    options.first { $0.role == "reasoning" || ["effort", "reasoningEffort", "reasoning", "variant", "reasoning_effort", "thinking_level", "thinking", "thought_level"].contains($0.id) }
  }

  func canChooseThinking(online: Bool, prompt: String, multiple: Bool = false) -> Bool {
    guard online, let option = thinkingOption, option.pickerValues.count > 1 else { return false }
    if multiple { return option.type == "select" }
    return ModelPickerPromptThinking(prompt: prompt, option: option)?.isInBody != true
  }

  func raceEffort(_ selection: FoxModel) -> RaceModelEffort? {
    guard let option = thinkingOption,
      case .choice(let value) = selection.options?.first(where: { $0.id == option.id })?.value,
      let item = option.pickerValues.first(where: { $0.value == .choice(value) }) else { return nil }
    return .init(id: option.id, value: value, label: item.label)
  }

  var speedOption: Provider.Option? {
    options.first { $0.id != thinkingOption?.id && $0.isSpeed && $0.pickerValues.count > 1 }
  }

  var moreOptions: [Provider.Option] {
    options.filter {
      $0.id != thinkingOption?.id && $0.id != speedOption?.id && $0.role != "mode" && $0.pickerValues.count > 1
    }
  }

  @MainActor func speedWords(_ selection: FoxModel) -> String {
    NativeStrings.text(speed(selection) ?? "Standard")
  }

  func speed(_ selection: FoxModel) -> String? {
    guard let option = speedOption,
      let item = option.pickerValues.first(where: { $0.value == option.value(in: selection) }),
      !item.isStandardSpeed
    else { return nil }
    return item.label
  }

  @MainActor func selecting(instance: String, replacing old: FoxModel?, previous: Provider.Model?,
    saved: [ModelSetting]? = nil) -> (model: FoxModel, adjustment: String?)
  {
    if let old, old.instanceId == instance, old.model == slug { return (old, nil) }
    var next = FoxModel(instanceId: instance, model: slug,
      options: saved?.filter { setting in
        options.contains { option in
          option.id == setting.id && option.pickerValues.contains { $0.value == setting.value }
        }
      })
    guard let old, let previous, let oldOption = previous.thinkingOption,
      let oldValue = oldOption.value(in: old),
      let oldStep = oldOption.pickerValues.first(where: { $0.value == oldValue }),
      let thinkingOption,
      let step = thinkingOption.nearestStep(to: oldStep)
    else { return (next, nil) }
    next = next.setting(thinkingOption.id, to: step.value)
    let adjustment = step.label == oldStep.label ? nil : said("Changed from %1$@ to %2$@ for this model.", oldStep.title, step.title)
    return (next, adjustment)
  }
}

struct ModelPickerPromptThinking {
  let label: String
  let remaining: String
  let isInBody: Bool

  init?(prompt: String, option: Provider.Option?) {
    guard let choice = option?.options?.first(where: { $0.id == "ultrathink" }),
      option?.promptInjectedValues?.contains(choice.id) == true,
      prompt.range(of: #"(?i)\bultrathink\b"#, options: .regularExpression) != nil
    else { return nil }
    label = choice.label
    remaining = prompt.replacingOccurrences(of: #"(?i)^ultrathink:\s*"#, with: "", options: .regularExpression)
    isInBody = remaining.range(of: #"(?i)\bultrathink\b"#, options: .regularExpression) != nil
  }
}

struct ModelPickerValue: Equatable {
  let value: ModelValue
  let label: String
  var detail: String? = nil

  @MainActor var title: String { NativeStrings.text(label) }

  var rank: Int? {
    if case .choice(let id) = value {
      let order = ["none", "minimal", "low", "medium", "high", "extrahigh", "max", "ultra"]
      func normalized(_ text: String) -> String {
        let plain = text.lowercased().filter(\.isLetter)
        return plain == "xhigh" ? "extrahigh" : plain
      }
      return order.firstIndex(of: normalized(id)) ?? order.firstIndex(of: normalized(label))
    }
    return nil
  }

  var isStandardSpeed: Bool {
    value == .toggle(false) || ["default", "standard", "false", "off", "normal"].contains { value == .choice($0) }
      || ["standard", "normal", "default"].contains(label.lowercased())
  }

  @MainActor var thinkingDetail: String {
    if let detail, !detail.isEmpty, rank == nil || NativeStrings.resolvedLanguage == "en" { return detail }
    switch rank {
    case 0, 1, 2: return NativeStrings.text("Less time and lower usage for quick tasks.")
    case 3: return NativeStrings.text("Balances response time and usage.")
    case 4: return NativeStrings.text("Takes more time and uses more of your limit.")
    case 5, 6, 7: return NativeStrings.text("Allows more time and increases usage for harder tasks.")
    default: return NativeStrings.text("Response time and usage vary with the task.")
    }
  }

  var speedDetail: String? {
    guard !isStandardSpeed, let detail else { return nil }
    let text = detail.lowercased()
    return ["limit", "more expensive", "usage", "cost"].contains(where: text.contains)
      ? "Uses your limit faster" : detail
  }
}

extension Provider.Option {
  var isSpeed: Bool {
    func plain(_ text: String) -> String { text.lowercased().filter(\.isLetter) }
    let names = ["servicetier", "fastmode", "fast", "speed", "speedtier", "responsespeed"]
    return names.contains(plain(id)) || names.contains(plain(label))
  }

  var pickerValues: [ModelPickerValue] {
    if type == "boolean" {
      let speed = isSpeed
      return [.init(value: .toggle(false), label: speed ? "Standard" : "Off"),
        .init(value: .toggle(true), label: speed ? "Fast" : "On", detail: description)]
    }
    return selectableChoices.map {
      .init(value: .choice($0.id), label: $0.label.localizedCaseInsensitiveCompare("extra high") == .orderedSame
        ? "Extra high" : speedLabel($0), detail: $0.description)
    }
  }

  private func speedLabel(_ choice: Provider.Choice) -> String {
    guard isSpeed else { return choice.label }
    return switch choice.id.lowercased() {
    case "false", "off": "Standard"
    case "true", "on": "Fast"
    default: choice.label
    }
  }

  func value(in selection: FoxModel) -> ModelValue? {
    let explicit = selection.options?.first { $0.id == id }?.value
    let markedDefault = options?.first { $0.isDefault == true }.map { ModelValue.choice($0.id) }
    let valid = pickerValues.map(\.value)
    return [explicit, currentValue, markedDefault].compactMap { $0 }.first(where: valid.contains) ?? valid.first
  }

  func nearestStep(to step: ModelPickerValue) -> ModelPickerValue? {
    let values = pickerValues
    if let same = values.first(where: { $0.value == step.value || $0.label == step.label }) { return same }
    if let rank = step.rank {
      return values.filter { $0.rank != nil }.min {
        let lhs = $0.rank ?? rank, rhs = $1.rank ?? rank
        return (abs(lhs - rank), lhs) < (abs(rhs - rank), rhs)
      } ?? preferredStep
    }
    return preferredStep
  }

  private var preferredStep: ModelPickerValue? {
    let fallback = value(in: FoxModel(instanceId: "", model: ""))
    return pickerValues.first { $0.value == fallback }
  }
}

extension FoxModel {
  var pickerKey: String { Self.pickerKey(instanceId, model) }

  static func pickerKey(_ instance: String, _ model: String) -> String {
    instance + "\u{1f}" + model
  }

  static func pickerFavorite(_ key: String) -> ProviderPickerPreferences.Favorite? {
    let parts = key.split(separator: "\u{1f}", maxSplits: 1)
    guard parts.count == 2 else { return nil }
    return .init(provider: String(parts[0]), model: String(parts[1]))
  }

  func setting(_ id: String, to value: ModelValue) -> Self {
    let settings = (options ?? []).filter { $0.id != id } + [ModelSetting(id, value)]
    return .init(instanceId: instanceId, model: model, options: settings.sorted { $0.id < $1.id })
  }
}

extension Provider {
  func pickerModel(_ slug: String) -> Model? {
    models.first { $0.slug == slug } ?? models.first { $0.aliases?.contains(slug) == true }
  }

  func scopedModels(cwd: String) -> Self {
    guard let snapshot = workspaceSnapshots?.first(where: { $0.cwd == cwd }), let models = snapshot.models
    else { return self }
    var scoped = self
    scoped.models = models
    return scoped
  }

  var pickerStatus: String? {
    if auth?.status == "unauthenticated" { return "Not signed in" }
    if enabled == false || status == "disabled" { return "Turned off" }
    if installed == false { return "Setup required" }
    if availability == "unavailable" || (status == "error" && modelsRetained != true) {
      return unavailableReason ?? "Unavailable"
    }
    return nil
  }
}

struct ModelPickerProviderLock {
  let active: Provider

  func includes(_ provider: Provider) -> Bool {
    if provider.instanceId == active.instanceId { return true }
    guard provider.driver == active.driver else { return false }
    if let group = active.continuation?.groupKey { return provider.continuation?.groupKey == group }
    return active.driver != "antigravity"
  }
}

enum ModelPickerShortcut: String, CaseIterable {
  case previous = ","
  case next = "."
  case fast = "f"

  var flags: NSEvent.ModifierFlags { [.control, .shift] }
  var title: String {
    switch self {
    case .previous: "Previous thinking step"
    case .next: "Next thinking step"
    case .fast: "Toggle Fast"
    }
  }

  var keys: String {
    switch self {
    case .previous: "⌃⇧,"
    case .next: "⌃⇧."
    case .fast: "⌃⇧F"
    }
  }

  @MainActor func help(in workspace: Workspace?) -> String {
    let keys = workspace?.commands.first { $0.title == title }?.shortcut ?? self.keys
    return keys.isEmpty ? title : "\(title) \(keys)"
  }

  @MainActor static func thinkingHelp(in workspace: Workspace? = nil) -> String {
    [previous.help(in: workspace), next.help(in: workspace)].joined(separator: " · ")
  }
}

struct ModelPickerButtonLabel {
  let common: String
  let traits: [String]

  var full: String { ([common] + traits).joined(separator: " ") }

  @MainActor static func bolt(_ style: Style, font: NSFont, ink: NSColor) -> NSAttributedString {
    let mark = NSTextAttachment()
    let image = style.symbol("bolt.fill", size: 10)
    mark.image = image?.withSymbolConfiguration(.init(paletteColors: [ink]))
    let size = image?.size ?? NSSize(width: 9, height: 12)
    mark.bounds = NSRect(x: 0, y: floor((font.capHeight - size.height) / 2), width: size.width, height: size.height)
    let text = NSMutableAttributedString(string: " ", attributes: [.font: font])
    text.append(NSAttributedString(attachment: mark))
    return text
  }

  func display(available: CGFloat, font: NSFont, compact: Bool = false) -> String {
    (compact ? [common] : [full, common]).first { text in
      ceil((text as NSString).size(withAttributes: [.font: font]).width) + 37 <= available
    } ?? ""
  }
}

extension Conversation {
  private var modelPreferences: Workspace? { workspace?.owner?.root.workspace ?? workspace }

  var allowsMultipleDraftModels: Bool {
    draft.newChat != nil && place.serverInfo?.requiredWorktreeBootstrap == true
  }

  func rememberedModel(_ model: FoxModel) -> FoxModel {
    guard model.options == nil,
      let options = modelPreferences?.p.modelOptions(agent: model.instanceId, model: model.model) else { return model }
    return FoxModel(instanceId: model.instanceId, model: model.model, options: options)
  }

  func selectDraftModels(_ models: [FoxModel]) {
    guard allowsMultipleDraftModels, online, !draft.sending, !draft.pendingLaunch, let first = models.first else { return }
    models.reversed().forEach(rememberModel)
    draft.newChat?.selectedModels = models.count > 1 ? models : nil
    if models.count > 1 { draft.newChat?.raceAgents = nil }
    configureModels(catalog, first)
    refresh()
  }

  func configureModels(_ providers: [Provider], _ selected: FoxModel?) {
    let selected = selected ?? draft.selection
    let catalogChanged = !catalog.elementsEqual(providers, by: {
      $0.instanceId == $1.instanceId && $0.driver == $1.driver && $0.title == $1.title && $0.vendor == $1.vendor
        && $0.supportedRuntimeModes == $1.supportedRuntimeModes
        && $0.installed == $1.installed && $0.message == $1.message
        && $0.models == $1.models && $0.pickerStatus == $1.pickerStatus && $0.subProviders == $1.subProviders
        && $0.updateRequiredModels == $1.updateRequiredModels && $0.workspaceSnapshots == $1.workspaceSnapshots
        && $0.slashCommands == $1.slashCommands && $0.skills == $1.skills
    })
    if !catalogChanged, draft.selection == selected, !catalog.isEmpty { return }
    if catalogChanged {
      pickerWorkspaceProviders.removeAll()
    }
    catalog = providers
    draft.selection = selected
    if catalogChanged, let panel = modelPopover, panel.isShown {
      if providers.isEmpty { panel.close() } else { panel.update(modelPicker(close: { [weak self] in self?.modelPopover?.close() })) }
    }
    refresh()
  }

  var provider: Provider? { catalog.first { $0.instanceId == draft.selection?.instanceId } }

  private var pickerDraftDirectory: String? {
    guard let choices = draft.newChat else { return nil }
    return choices.worktreePath ?? choices.folder
      ?? workspace?.shell.projects.first { $0.id == choices.projectID }?.path
  }

  private var pickerScope: String {
    if draft.newChat != nil { return "draft:" + (pickerDraftDirectory ?? "") }
    return "chat:" + (existingCheckout?.worktreePath ?? id)
  }

  func modelProvider(_ id: String) -> Provider? {
    if let scoped = pickerWorkspaceProviders[id], scoped.scope == pickerScope { return scoped.provider }
    return catalog.first { $0.instanceId == id }
  }

  var currentModel: Provider.Model? {
    guard let selection = draft.selection, let provider = modelProvider(selection.instanceId),
      let model = provider.pickerModel(selection.model),
      ModelPickerEntry(provider: provider, model: model).available else { return nil }
    return model
  }

  func updateModelButton(available: CGFloat = .greatestFiniteMagnitude, compact: Bool = false) {
    let font = s.font(-1)
    let several = (draft.newChat?.selectedModels).map { models in
      models.prefix(2).map { choice in
        let agent = modelProvider(choice.instanceId)
        return agent?.pickerModel(choice.model)?.triggerName(driver: agent?.driver ?? "") ?? choice.model
      }.joined(separator: ", ") + (models.count > 2 ? ", \(models.count - 2) more" : "")
    }
    let value = pendingPickerModel ?? requestedPickerModel ?? draft.selection
    let provider = value.flatMap { modelProvider($0.instanceId) }
    let model = value.flatMap { provider?.pickerModel($0.model) }
    let thinking = ModelPickerPromptThinking(prompt: draft.text, option: model?.thinkingOption)?.label
      ?? value.flatMap { model?.effort($0) }
    let speed = value.flatMap { model?.speed($0) }
    if s.terminal {
      terminalThinking.setAccessibilityValue(thinking.map { NativeStrings.text($0) })
      terminalThinking.toolTip = thinking.map { said("Thinking: %1$@", NativeStrings.text($0)) }
        ?? NativeStrings.text("Thinking")
    }
    let remembered = catalog.isEmpty ? rememberedModel : nil
    let label = ModelPickerButtonLabel(common: several ?? remembered?.common
      ?? model.map { $0.triggerName(driver: provider?.driver ?? "") } ?? NativeStrings.text("Choose a model"),
      traits: several != nil ? [] : [
        workspace?.p.effortDisplay == "bars" ? (remembered?.traits.first ?? thinking).map(Style.effortBars)
          : (remembered?.traits.first ?? thinking).map { NativeStrings.text($0) },
      ].compactMap { $0 })
    let fast = several == nil && (remembered.map { $0.traits.count > 1 } ?? (speed != nil))
    let word = fast ? (remembered?.traits.last ?? speed).map { NativeStrings.text($0) } ?? "" : ""
    let wordWidth = ceil((" " + word as NSString).size(withAttributes: [.font: font]).width)
    let roomy = label.display(available: available - 16 - wordWidth, font: font, compact: compact)
    let names = fast && !compact && roomy == label.full
    let title = names ? roomy : label.display(available: available - (fast ? 16 : 0), font: font, compact: compact)
    if modelControl.title != (fast && !title.isEmpty ? title + " \u{FFFC}" + (names ? " " + word : "") : title) {
      modelControl.title = title
      let attributed = NSMutableAttributedString(string: title, attributes: [.font: font, .foregroundColor: s.boxInk])
      let quiet = s.muted.readable(on: [s.boxFill])
      if title == label.full && !label.traits.isEmpty {
        attributed.addAttribute(.foregroundColor, value: quiet,
          range: NSRange(location: label.common.utf16.count, length: title.utf16.count - label.common.utf16.count))
      }
      if fast, !title.isEmpty { attributed.append(ModelPickerButtonLabel.bolt(s, font: font, ink: quiet)) }
      if names { attributed.append(NSAttributedString(string: " " + word, attributes: [.font: font, .foregroundColor: quiet])) }
      modelControl.attributedTitle = attributed
    }
    modelControl.image = provider?.icon(s)
      ?? remembered.map { s.providerIcon(driver: $0.driver, name: $0.title, vendor: $0.vendor) } ?? NSImage(systemSymbolName: "cpu", accessibilityDescription: nil)
    modelControl.imagePosition = title.isEmpty ? .imageOnly : .imageLeading
    let detail = several ?? remembered.map { ([$0.title, $0.common] + $0.traits).joined(separator: " · ") }
      ?? [provider?.title, model?.name, thinking.map { said("Thinking: %1$@", NativeStrings.text($0)) },
        value.flatMap { model?.speedWords($0) }.map { said("Speed: %1$@", $0) }].compactMap { $0 }.joined(separator: " · ")
    modelControl.setAccessibilityValue(detail)
    let help = [detail, thinking == nil ? nil : ModelPickerShortcut.thinkingHelp(in: workspace),
      model?.speedOption == nil ? nil : ModelPickerShortcut.fast.help(in: workspace)].compactMap { $0 }
    modelControl.toolTip = help.filter { !$0.isEmpty }.joined(separator: "\n")
  }

  @discardableResult func applyModelShortcut(_ shortcut: ModelPickerShortcut) -> Bool {
    guard mayReply, online, !draft.sending, let selection = pendingPickerModel ?? requestedPickerModel ?? draft.selection,
      let agent = modelProvider(selection.instanceId),
      let model = agent.pickerModel(selection.model), ModelPickerEntry(provider: agent, model: model).available,
      let option = shortcut == .fast ? model.speedOption : model.thinkingOption
    else { return false }
    let prompt = shortcut == .fast ? nil : ModelPickerPromptThinking(prompt: draft.text, option: option)
    if prompt?.isInBody == true { return false }
    let values = option.pickerValues
    guard values.count > 1, let index = values.firstIndex(where: { $0.value == option.value(in: selection) })
    else { return false }
    let next: ModelPickerValue
    if shortcut == .fast {
      guard let target = values.first(where: { $0.isStandardSpeed != values[index].isStandardSpeed })
      else { return false }
      next = target
    } else {
      next = values[min(values.count - 1, max(0, index + (shortcut == .next ? 1 : -1)))]
    }
    if let prompt { replaceComposerPrompt(prompt.remaining) }
    if next.value != values[index].value { changeModel(selection.setting(option.id, to: next.value)) }
    return true
  }

  func showModelMenu(focusThinking: Bool = false) {
    if modelPopover?.isShown == true { modelPopover?.close(); if !focusThinking { return } }
    if catalog.isEmpty { chooseAgent.performClick(nil); return }
    guard let content = window?.contentView else { return }
    closeDraftFloatingMenu()
    let panel = ModelPickerOverlay(anchor: modelControl, content: content, style: s,
      picker: modelPicker(close: { [weak self] in self?.modelPopover?.close() }, focusThinking: focusThinking))
    modelPopover = panel
    panel.show()
  }

  private func pickerProvider(_ instance: String) async -> Provider? {
    guard online, let remote = server as? RemoteServer, !Task.isCancelled else { return nil }
    let scope = pickerScope
    let cwd = draft.newChat == nil ? await remote.directory(id) : pickerDraftDirectory
    guard let cwd, !cwd.isEmpty, !Task.isCancelled, online else { return nil }
    do {
      let providers = try await remote.pickerProviders(instance: instance, cwd: cwd)
      guard !Task.isCancelled, online, pickerScope == scope,
        let agent = providers.first(where: { $0.instanceId == instance }) else { return nil }
      let scoped = agent.scopedModels(cwd: cwd)
      pickerWorkspaceProviders[instance] = (scope, scoped)
      return scoped
    } catch {
      return nil
    }
  }

  func modelPicker(close: @escaping () -> Void = {}, multiple: ModelPickerMultiple? = nil,
    focusThinking: Bool = false) -> ComposerModelPicker
  {
    let root = modelPreferences
    return ComposerModelPicker(baseCatalog: catalog, style: s, online: online,
      favorites: Set(root?.p.favoriteModels ?? []), recent: root?.p.recentModels ?? [],
      selection: multiple?.models.first ?? draft.selection, multiple: multiple, close: close,
      refreshProvider: { [weak self] in await self?.pickerProvider($0) },
      keybindings: workspace?.sharedKeybindings, prompt: draft.text,
      canWriteFavorites: !(server is RemoteServer) || place.permissions.contains("settings:write"),
      initiallyFocusThinking: focusThinking,
      thinkingHelp: ModelPickerShortcut.thinkingHelp(in: workspace), fastHelp: ModelPickerShortcut.fast.help(in: workspace),
      loadProviderLock: { [weak self] in
        guard let self, online, draft.newChat == nil, let provider, let remote = server as? RemoteServer,
          let session = try? await remote.pickerSession(threadID: id), !session.allowsProviderSwitching
        else { return nil }
        return .init(active: provider)
      },
      loadPreferences: { [weak self] in
        guard let self, online, let remote = server as? RemoteServer else { return nil }
        await pickerFavoriteTask?.value
        guard let settings = try? await remote.pickerPreferences(), !Task.isCancelled else { return nil }
        return settings
      },
      updatePrompt: { [weak self] in self?.replaceComposerPrompt($0) },
      notifyAdjustment: { [weak self] in self?.report?($0) },
      choose: { [weak self] value in
        guard let self else { return }
        if online, !draft.sending, !draft.pendingLaunch, draft.newChat?.selectedModels != nil {
          draft.newChat?.selectedModels = nil
          refresh()
        }
        changeModel(value)
      },
      setUp: { [weak self] in close(); self?.openAgentSettings?() },
      signIn: { [weak self] agent in self.map { AgentSignInWindow.open(agent.instanceId, from: $0) } },
      canSignIn: { [weak self] in self?.canSignIn($0) == true },
      setupWay: workspace?.setupWay(for: id),
      saveFavorites: { [weak self, weak root] favorites, key in
        guard let root else { return }
        let migration = (root.p.favoriteModels ?? []).compactMap(FoxModel.pickerFavorite)
        root.p.favoriteModels = favorites.sorted()
        root.changed?()
        guard let self, online, let remote = server as? RemoteServer,
          place.permissions.contains("settings:write"),
          let favorite = FoxModel.pickerFavorite(key) else { return }
        let previous = pickerFavoriteTask
        pickerFavoriteTask = Task { [weak self] in
          await previous?.value
          do {
            try await remote.setPickerFavorite(favorite, enabled: favorites.contains(key), migrating: migration)
          } catch {
            self?.report?(error.localizedDescription)
          }
        }
      },
      saveDefault: { [weak root] value, model in
        guard let root else { return }
        root.p.agent = value.instanceId
        root.p.model = value.model
        #if !FOX_STORE
          root.p.agentModels = (root.p.agentModels ?? [:]).merging([value.instanceId: value.model]) { _, new in new }
        #endif
        let resolved = model.options.reduce(value) { selection, option in
          guard option.role != "mode", let setting = option.value(in: selection) else { return selection }
          return selection.setting(option.id, to: setting)
        }
        var options = root.p.agentOptions ?? [:]
        options[value.instanceId, default: [:]][value.model] = resolved.options ?? []
        root.p.agentOptions = options
        root.changed?()
      }, savedOptions: { [weak root] instance, model in root?.p.modelOptions(agent: instance, model: model) },
      chooseSeveral: allowsMultipleDraftModels && multiple == nil ? { [weak self] in self?.selectDraftModels($0) } : nil,
      several: multiple == nil ? draft.newChat?.selectedModels : nil,
      continueElsewhere: draft.newChat == nil && lastAnswer != nil && server is any ComposerServer
        ? { [weak self] in self?.continueInCopy(with: $0) } : nil)
  }

  func rememberModel(_ value: FoxModel) {
    guard let root = modelPreferences else { return }
    if let options = value.options, root.p.rememberedModelOptions?[value.pickerKey] != options {
      root.p.rememberedModelOptions = (root.p.rememberedModelOptions ?? [:]).merging([value.pickerKey: options]) { $1 }
      root.changed?()
    }
    guard root.p.recentModels?.first != value.pickerKey else { return }
    root.p.recentModels = Array(([value.pickerKey] + (root.p.recentModels ?? []).filter { $0 != value.pickerKey }).prefix(4))
    root.changed?()
  }

  func changeModel(_ value: FoxModel) {
    guard mayReply, online, !draft.sending, !draft.pendingLaunch else { return }
    let value = rememberedModel(value)
    if let models = draft.newChat?.selectedModels {
      selectDraftModels(models.contains { $0.pickerKey == value.pickerKey }
        ? models.map { $0.pickerKey == value.pickerKey ? value : $0 } : [value])
      return
    }
    if draft.newChat != nil {
      configureModels(catalog, value)
      rememberModel(value)
      workspace?.rememberTerminalLaunchModel(value)
      return
    }
    if changingModel {
      pendingPickerModel = value
      updateModelButton(available: modelControl.frame.width)
      return
    }
    if value == draft.selection {
      rememberModel(value)
      return
    }
    changingModel = true
    requestedPickerModel = value
    refresh()
    Task {
      var next: FoxModel? = value
      defer {
        pendingPickerModel = nil
        requestedPickerModel = nil
        changingModel = false
        refresh()
      }
      while let selection = next {
        requestedPickerModel = selection
        do {
          try await server.send(.selectModel(id, selection))
          configureModels(catalog, selection)
          rememberModel(selection)
          workspace?.rememberTerminalLaunchModel(selection)
        } catch {
          modelPopover?.close()
          report?(error.localizedDescription)
          return
        }
        next = pendingPickerModel
        pendingPickerModel = nil
      }
    }
  }
}
