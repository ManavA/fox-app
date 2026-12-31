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
        && $0.supportedRuntimeModes == $1.supportedRuntimeModes
    }), draft.selection == selected,
      !catalog.isEmpty
    {
      return
    }
    catalog = usable
    draft.selection = selected
    refresh()
  }
  var provider: Provider? { catalog.first { $0.instanceId == draft.selection?.instanceId } }
  var currentModel: Provider.Model? { provider?.models.first { $0.slug == draft.selection?.model } }

  func showModelMenu() {
    if catalog.isEmpty { chooseAgent.performClick(nil); return }
    if modelPopover?.isShown == true { modelPopover?.close(); return }
    guard window != nil else { return }
    if draft.newChat != nil {
      let controller = NSHostingController(rootView: modelPicker())
      controller.view.frame.size = NSSize(width: 554, height: 392)
      showDraftFloatingMenu(controller, anchor: modelControl, placement: .trailing)
      return
    }
    let popover = NSPopover()
    popover.behavior = .transient
    popover.animates = !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    popover.appearance = appearance ?? s.appearance
    popover.contentViewController = NSHostingController(rootView: modelPicker())
    modelPopover = popover
    popover.show(relativeTo: modelControl.bounds, of: modelControl, preferredEdge: .minY)
  }

  func modelPicker() -> ComposerModelPicker {
    ComposerModelPicker(catalog: catalog, style: s, choose: { [weak self] model in
      guard let self else { return }
      if draft.selection != model {
        changeModel(model)
        if draft.newChat == nil { modelPopover?.close() }
      }
    }, setUp: { [weak self] in
      self?.closeDraftFloatingMenu()
      self?.modelPopover?.close()
      self?.openAgentSettings?()
    }, saveFavorites: { [weak self] favorites in
      guard let workspace = self?.workspace else { return }
      let root = workspace.owner?.root.workspace ?? workspace
      root.p.favoriteModels = favorites.sorted()
      root.changed?()
    }, permissionNames: permission.isEnabled ? availableDraftPermissions.filter { draftPermissionDenial($0) == nil }
      .map { NewChatChoices.permissionNames[$0] } : [],
      changePermission: { [weak self] name in
        if let index = NewChatChoices.permissionNames.firstIndex(of: name) {
          self?.selectDraftPermission(index)
        }
      }, favorites: Set((workspace?.owner?.root.workspace ?? workspace)?.p.favoriteModels ?? []),
      permission: permission.title, selection: draft.selection)
  }

  func changeModel(_ value: FoxModel) {
    guard online, !changingModel, !draft.sending, draft.pendingFirstMessage == nil else { return }
    if draft.newChat != nil {
      configureModels(catalog, value)
      workspace?.rememberTerminalLaunchModel(value)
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
        workspace?.rememberTerminalLaunchModel(value)
      } catch {
        let list = catalog
        catalog = []
        configureModels(list, draft.selection)
        report?(error.localizedDescription)
      }
    }
  }
}
