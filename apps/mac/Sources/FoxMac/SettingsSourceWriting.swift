import AppKit
import FoxKit

extension Settings {
  nonisolated static func sourceTextGenerators(_ settings: [String: JSONValue], host: any ProjectSettingsHost) async -> [Provider] {
    let configured = settings["textGenerators"]?.fields ?? [:]
    var providers: [Provider] = []
    for id in configured.keys.sorted() {
      guard !Task.isCancelled, let config = configured[id]?.fields, config["enabled"] != .bool(false),
        let base = config["baseUrl"]?.string else { continue }
      let result = try? await host.projectSettingsRequest("server.listTextGeneratorModels", ["id": .string(id)])
      let models = (result?.fields["models"]?.elements ?? []).compactMap { item -> JSONValue? in
        guard let id = item.fields["id"]?.string, let name = item.fields["name"]?.string else { return nil }
        return .object(["slug": .string(id), "name": .string(name)])
      }
      let url = URL(string: base)
      let domain = url?.host ?? ""
      let driver: String
      if config["kind"] == .string("anthropic") { driver = "anthropic" }
      else if domain == "openrouter.ai" || domain.hasSuffix(".openrouter.ai") { driver = "openrouter" }
      else if domain == "api.openai.com" { driver = "openai" }
      else if url?.port == 11434 || domain.contains("ollama") { driver = "ollama" }
      else { driver = "openaiCompatible" }
      let name = config["label"]?.string ?? (domain.isEmpty ? base : domain)
      let value: JSONValue = .object(["instanceId": .string(id), "driver": .string(driver),
        "displayName": .string(name), "models": .array(models), "investigatesCheckout": .bool(false)])
      if let provider = value.decode(Provider.self), !models.isEmpty { providers.append(provider) }
    }
    return providers
  }

  func showSourceWriting(_ scope: SourceControlScope) {
    let rows = scope.rows
    rows.section("Commits & pull requests", gapAfter: 48)
    let key = "sourceControlWritingStyle"
    let modes = scope.values(key, field: "mode", default: .string("repo_conventions"))
    let instructions = scope.values(key, field: "customInstructions", default: .string(""))
    let writingMixed = modes.contains { $0 != modes.first } || instructions.contains { $0 != instructions.first }
    let mode = modes.first?.string
    let detail: String
    switch mode {
    case "conventional_commits":
      detail = "Conventional Commit prefixes, with short pull request titles and descriptions."
    case "custom":
      detail = "Your instructions shape commit messages and pull request titles and descriptions."
    default:
      detail = "Commit messages and pull request titles and descriptions match each project's history."
    }
    scope.choice(key, "Commit and pull request writing", detail,
      choices: [("Repository conventions", .string("repo_conventions")),
        ("Conventional Commits", .string("conventional_commits")), ("Custom instructions", .string("custom"))],
      field: "mode", default: .string("repo_conventions"), width: 224)
    if writingMixed || mode == "custom" {
      sourceInstructions(scope, key: key, field: "customInstructions", title: "Custom commit and pull request instructions",
        description: "Keep commit subjects under 60 characters. Keep pull request descriptions short and plain.",
        applyCustomToAll: writingMixed)
    }
    scope.toggle("reviewGuidesEnabled", "Review guides (beta)",
      "Add a Guide tab to pull requests. An agent explains the changes and points out decisions that need review.")
    if scope.values("reviewGuidesEnabled", default: .bool(false)).contains(.bool(true)) {
      sourceModel(scope, key: "reviewGuideModelSelection", title: "Review guide model",
        description: "Must be a coding agent: it reads the pull request over many steps. Off uses the writer model, or Codex or Claude if that model is a text generator.",
        agentsOnly: true)
      sourceInstructions(scope, key: "reviewGuideInstructions", title: "Review guide instructions",
        description: "Your preferences for review guides: what to show first, dwell on, or skip. The guide's format and coverage stay the same.")
    }
    let fold = sourceDisclosure("Advanced", open: sourceControl.advanced) { [weak self, weak rows] in
      guard let self, let rows else { return }
      sourceControl.advanced.toggle()
      sourceControl.position = rows.contentView.bounds.minY
      sourceControl.redraw?()
    }
    rows.block(fold, height: 40, target: "Advanced")
    if sourceControl.advanced {
      scope.toggle(key, "Follow pull request templates",
        "Use the repository's pull request template when it has one.", field: "followChangeRequestTemplates", default: true)
      sourceModel(scope, key: "sourceControlWriterModelSelection", title: "Source control writer model",
        description: "Model for commit messages, pull request text, and branch or bookmark names. When disabled, use the text generation model configured for this computer.",
        agentsOnly: false)
    }
  }

  func sourceDisclosure(_ title: String, open: Bool, change: @escaping () -> Void) -> ActionButton {
    let symbol = title.isEmpty ? (open ? "chevron.up" : "chevron.down") : (open ? "chevron.down" : "chevron.right")
    let button = workspace.s.button(title, symbol, change)
    button.image = button.image?.withSymbolConfiguration(.init(pointSize: title.isEmpty ? 10 : 9, weight: .medium))
    button.imagePosition = .imageLeading
    button.alignment = .left
    button.font = workspace.s.font(-2)
    button.contentTintColor = workspace.s.muted
    if !title.isEmpty {
      button.settingsImageInsets = true
      button.attributedTitle = NSAttributedString(string: title, attributes: [
        .foregroundColor: workspace.s.muted, .font: workspace.s.font(-2),
      ])
    }
    button.setAccessibilityLabel(title)
    button.setAccessibilityValue(open ? "Expanded" : "Collapsed")
    return button
  }

  func sourceInstructions(
    _ scope: SourceControlScope, key: String, field: String? = nil, title: String, description: String,
    applyCustomToAll: Bool = false, example: String? = nil
  ) {
    let rows = scope.rows
    let reason = scope.reason(key)
    let values = scope.values(key, field: field, default: .string(""))
    let mixed = applyCustomToAll || values.contains { $0 != values.first }
    let text = mixed ? "" : values.first?.string ?? ""
    let expanded = sourceControl.expanded.contains("write-all-instructions")
    if applyCustomToAll && !expanded {
      let edit = rows.action("Write custom instructions for all", for: title) { [weak self, weak rows] in
        guard let self, let rows else { return }
        toggleSourceDisclosure("write-all-instructions", rows: rows)
      }
      edit.isEnabled = reason == nil
      let container = Surface()
      container.put(edit, 16, 6, edit.intrinsicContentSize.width + 14, 28)
      rows.block(container, height: 42, target: "Write custom instructions for all")
      return
    }
    let placeholder = applyCustomToAll ? "Write the instructions each selected computer should use."
      : field != nil ? description
      : mixed ? "Mixed. Enter instructions to apply to all selected targets."
      : example ?? "Show service interfaces before implementations. Skip test files unless they change behavior. Keep summaries to two sentences."
    if field == nil {
      let reset = scope.reset(key, title, to: .string(""))
      rows.item(title, description, icon: "", controls: [reset].compactMap { $0 }, status: reason,
        reset: scope.inheritance(key, title: title, fallback: .string("")) { $0.string.flatMap { $0.isEmpty ? nil : $0 } ?? "None" })
    }
    let generation = hostGeneration
    let editor = SourceInstructionEditor(style: workspace.s, title: title, value: text,
      placeholder: placeholder, enabled: reason == nil, applyToAll: applyCustomToAll) { [weak self, weak rows] text in
        guard let self, let rows, rows.superview === self, hostGeneration == generation else { return }
        let value = JSONValue.string(text)
        if applyCustomToAll {
          sourceControl.expanded.remove("write-all-instructions")
          scope.save(key, .object(["mode": .string("custom"), "customInstructions": value]))
        } else {
          scope.save(key, field.map { .object([$0: value]) } ?? value)
        }
      }
    rows.block(editor, height: applyCustomToAll ? 144 : 106, target: applyCustomToAll ? "Write custom instructions for all" : title)
  }

  func sourceModel(
    _ scope: SourceControlScope, key: String, title: String, description: String, agentsOnly: Bool,
    empty: String? = nil, fallback: JSONValue = .null
  ) {
    let rows = scope.rows
    let values = scope.values(key, default: fallback)
    let selected = values.first ?? .null
    let mixed = values.contains { $0 != selected }
    let choices = scope.targets.flatMap { target -> [(String, String?, [(provider: Provider, model: Provider.Model)])] in
      let config = scope.configs[target.id]
      let providers = config?.providers ?? (target.id == projectTargets.first?.id ? workspace.providers : [])
      let generators = config?.settings["textGenerators"]?.fields ?? [:]
      let available = providers.filter { generators[$0.instanceId] == nil }.filter {
        $0.availability != "unavailable" && $0.supportsTextGeneration != false
          && (!agentsOnly || $0.investigatesCheckout != false && $0.driver != "textGenerator")
      }
      let settings = config?.settings ?? [:]
      let projects: [String?] = scope.group == nil ? [nil] : scope.projects(target).map(Optional.some)
      return projects.map { id in
        let agents = ProjectSettingsValues.models(providers: available, settings: settings, project: id)
        let writers = agentsOnly ? [] : (config?.textGeneratorProviders ?? []).flatMap { provider in
          provider.models.map { (provider: provider, model: $0) }
        }
        return (target.id, id, agents + writers)
      }
    }
    func generator(_ environment: String, _ instance: String) -> [String: JSONValue]? {
      scope.configs[environment]?.settings["textGenerators"]?.fields[instance]?.fields
    }
    var identifiers = Set<[String]>()
    let models = choices.flatMap { environment, _, models in
      models.map { (environment: environment, provider: $0.provider, model: $0.model) }
    }.filter {
      let api = generator($0.environment, $0.provider.instanceId)
      let endpoint = [api?["kind"]?.string ?? "", api?["baseUrl"]?.string ?? ""]
      return identifiers.insert([$0.provider.driver, $0.provider.instanceId, $0.model.slug] + endpoint).inserted
    }
    func saveModel(_ value: JSONValue, origin: String? = nil, driver: String? = nil) {
      guard let instance = value.fields["instanceId"]?.string, let slug = value.fields["model"]?.string else {
        scope.save(key, value)
        return
      }
      let fallback = models.first { $0.provider.instanceId == instance && $0.model.slug == slug }
      let source = (origin ?? fallback?.environment).flatMap { generator($0, instance) }
      let expectedDriver = driver ?? fallback?.provider.driver
      scope.save(key, value, eligible: { target, project in
        let api = generator(target.id, instance)
        if source != nil || api != nil {
          return !agentsOnly && source != nil && api != nil && api?["enabled"] != .bool(false)
            && source?["kind"] == api?["kind"] && source?["baseUrl"] == api?["baseUrl"]
        }
        return choices.contains { environment, id, models in
          environment == target.id && id == project && models.contains {
            $0.provider.instanceId == instance && $0.model.slug == slug
              && (expectedDriver == nil || $0.provider.driver == expectedDriver)
          }
        }
      })
    }
    let preferred = (agentsOnly ? scope.values("sourceControlWriterModelSelection", default: .null).first?.fields : nil)
      .flatMap { $0.isEmpty ? nil : $0 }
      ?? scope.values("textGenerationModelSelection", default: .null).first?.fields
    let defaultModel = models.first { candidate in
      return preferred?["instanceId"]?.string == candidate.provider.instanceId
        && preferred?["model"]?.string == candidate.model.slug
    } ?? models.first
    let toggle = SettingsSwitch("Use a separate " + title.lowercased(), on: selected != .null && !mixed,
      enabled: scope.reason(key) == nil && (defaultModel != nil || selected != .null)) { enabled in
        if enabled, let defaultModel {
          var value: [String: JSONValue] = ["instanceId": .string(defaultModel.provider.instanceId), "model": .string(defaultModel.model.slug)]
          if preferred?["instanceId"] == value["instanceId"], preferred?["model"] == value["model"] {
            value["options"] = preferred?["options"]
          }
          saveModel(.object(value), origin: defaultModel.environment, driver: defaultModel.provider.driver)
        } else {
          saveModel(.null)
        }
      }
    var controls: [NSView] = []
    if selected != .null || mixed || empty != nil {
      let labels = (empty.map { [$0] } ?? []) + distinctDisplayNames(models.map { $0.provider.title + " · " + $0.model.name })
      let current = models.firstIndex {
        $0.provider.instanceId == selected.fields["instanceId"]?.string && $0.model.slug == selected.fields["model"]?.string
      }
      let shift = empty == nil ? 0 : 1
      let value = mixed ? "Mixed" : selected == .null ? empty ?? "Choose a model" : current.map { labels[$0 + shift] } ?? selected.fields["model"]?.string ?? "Choose a model"
      let items = labels.contains(value) ? labels : [value] + labels
      let picker = SourceSettingsChoice(title, items, value, width: 224) { label in
        guard let index = labels.firstIndex(of: label) else { return }
        if empty != nil, index == 0 {
          scope.save(key, .null)
          return
        }
        let choice = models[index - shift]
        saveModel(.object(["instanceId": .string(choice.provider.instanceId), "model": .string(choice.model.slug)]),
          origin: choice.environment, driver: choice.provider.driver)
      }
      for (index, label) in labels.dropFirst(shift).enumerated() {
        picker.item(withTitle: label)?.image = models[index].provider.icon(workspace.s)
      }
      picker.isEnabled = scope.reason(key) == nil && !models.isEmpty
      if let reset = scope.reset(key, title, to: fallback) { controls.append(reset) }
      controls.append(picker)
    }
    if empty == nil { controls.append(toggle) }
    let unavailable = scope.targets.isEmpty ? "Connect a computer to choose its \(title.lowercased())."
      : models.isEmpty ? (empty == nil ? "No text generation providers available." : "No providers available") : nil
    rows.item(title, description, icon: "", controls: controls, status: scope.reason(key) ?? unavailable,
      reset: scope.inheritance(key, title: title, fallback: fallback, apply: { saveModel($0, origin: $1) }) { value in
        value.fields["model"]?.string ?? empty ?? "Off"
      })
    if !mixed, let model = models.first(where: {
      $0.provider.instanceId == selected.fields["instanceId"]?.string && $0.model.slug == selected.fields["model"]?.string
    })?.model {
      let saved = selected.fields["options"]?.elements ?? []
      for option in model.options {
        let current = saved.first { $0.fields["id"]?.string == option.id }?.fields["value"]
          ?? option.currentValue.flatMap { try? JSONValue.encoded($0) }
        func set(_ value: JSONValue) {
          var model = selected.fields
          model["options"] = .array(saved.filter { $0.fields["id"]?.string != option.id }
            + [.object(["id": .string(option.id), "value": value])])
          saveModel(.object(model))
        }
        if let values = option.options, let first = values.first {
          let currentLabel = values.first { $0.id == current?.string }?.label ?? first.label
          let picker = SourceSettingsChoice(option.label, values.map(\.label), currentLabel, width: 160) { label in
            if let value = values.first(where: { $0.label == label }) { set(.string(value.id)) }
          }
          picker.isEnabled = scope.reason(key) == nil
          rows.item(option.label, icon: "", controls: [picker])
        } else if option.type == "boolean" || option.type == "bool" {
          let toggle = SettingsSwitch(option.label, on: current == .bool(true), enabled: scope.reason(key) == nil) {
            set(.bool($0))
          }
          rows.item(option.label, icon: "", controls: [toggle])
        }
      }
    }
  }
}

private final class SourceInstructionEditor: Surface, NSTextViewDelegate {
  private let scroll = NSTextView.scrollableTextView()
  private let input: NSTextView
  private let hint: NSTextField
  private let apply: ActionButton?
  private let save: (String) -> Void
  private var dirty = false

  init(style: Style, title: String, value: String, placeholder: String, enabled: Bool, applyToAll: Bool,
    save: @escaping (String) -> Void
  ) {
    input = scroll.documentView as! NSTextView
    hint = SourceInstructionHint(wrappingLabelWithString: placeholder)
    apply = applyToAll ? style.button("Apply instructions to all") {} : nil
    self.save = save
    super.init(frame: .zero)
    scroll.borderType = .noBorder
    scroll.paint(style.canvas, style.corner(8), style.line)
    scroll.drawsBackground = false
    input.drawsBackground = false
    input.isRichText = false
    input.isEditable = enabled
    input.string = value
    input.font = style.font(-1)
    input.textColor = style.text
    input.insertionPointColor = style.text
    input.textContainerInset = NSSize(width: 7, height: 8)
    input.setAccessibilityLabel(title)
    input.setAccessibilityHelp(placeholder)
    input.delegate = self
    hint.textColor = style.muted
    hint.font = style.font(-1)
    hint.isHidden = !value.isEmpty
    addSubview(scroll)
    input.addSubview(hint)
    if let apply {
      apply.paint(style.panel, style.corner(8), style.line)
      apply.isEnabled = false
      apply.run = { [weak self] in self?.commit() }
      addSubview(apply)
    }
  }

  required init?(coder: NSCoder) { fatalError() }

  override func layout() {
    super.layout()
    let width = max(0, min(672, bounds.width - 32))
    put(scroll, 16, 3, width, 89)
    hint.frame = NSRect(x: 10, y: 8, width: max(0, width - 24), height: 52)
    if let apply { put(apply, 16, 100, apply.intrinsicContentSize.width + 14, 28) }
  }

  func textDidChange(_ notification: Notification) {
    dirty = true
    hint.isHidden = !input.string.isEmpty
    apply?.isEnabled = true
  }

  func textDidEndEditing(_ notification: Notification) {
    if apply == nil { commit() }
  }

  private func commit() {
    guard dirty else { return }
    dirty = false
    save(input.string.trimmingCharacters(in: .whitespacesAndNewlines))
  }
}

private final class SourceInstructionHint: NSTextField {
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
}
