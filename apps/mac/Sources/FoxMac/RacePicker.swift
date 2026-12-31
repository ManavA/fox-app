#if !FOX_STORE
  import AppKit
  import FoxKit

  extension Conversation {
    func raceDraft(_ remote: RemoteServer) {
      guard let window, online, !working, !draft.sending, draft.loadingFiles == 0 else { return }
      let text = draft.text.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !text.isEmpty else {
        report?("Write a task in the composer first.")
        return
      }
      let providers = catalog.filter { !$0.models.isEmpty }
      let available = providers.reduce(0) { $0 + $1.models.count }
      guard available > 1 else {
        report?("A race needs at least two agent and model choices.")
        return
      }
      let alert = NSAlert()
      alert.messageText = "Race this task"
      alert.informativeText =
        "Choose two to four different agent and model combinations. Each runs the task in its own worktree."
      alert.addButton(withTitle: "Start Race")
      alert.addButton(withTitle: "Cancel")
      alert.buttons[0].keyEquivalent = ""
      let view = Surface(frame: NSRect(x: 0, y: 0, width: 440, height: 164))
      var pickers = [(Choice, Choice)]()
      let initial = providers.indices.flatMap { agent in
        providers[agent].models.indices.map { (agent, $0) }
      }
      let defaults = providers.count > 1 ? [(0, 0), (1, 0)] : Array(initial.prefix(2))
      for index in 0..<4 {
        let selection = defaults.indices.contains(index) ? defaults[index] : nil
        let names = ["None"] + distinctDisplayNames(providers.map(\.settingsName))
        let agent = Choice(
          "Agent \(index + 1)", names, names[selection.map { $0.0 + 1 } ?? 0]
        ) { _ in }
        for (item, provider) in zip(agent.itemArray.dropFirst(), providers) {
          item.image = provider.icon(s)
        }
        let model = Choice("Model \(index + 1)", [], "") { _ in }
        func reload() {
          let index = agent.indexOfSelectedItem - 1
          model.removeAllItems()
          if providers.indices.contains(index) {
            for item in providers[index].models {
              model.menu?.addItem(withTitle: item.settingsName, action: nil, keyEquivalent: "")
                .image = providers[index].icon(s, model: item.slug)
            }
            model.selectItem(at: 0)
          }
          model.isEnabled = providers.indices.contains(index)
        }
        agent.choose = { _ in reload() }
        reload()
        if let selection { model.selectItem(at: selection.1) }
        view.put(agent, 0, CGFloat(index) * 38, 168, 28)
        view.put(model, 178, CGFloat(index) * 38, 260, 28)
        pickers.append((agent, model))
      }
      alert.accessoryView = view
      alert.beginSheetModal(for: window) { [weak self] action in
        for picker in pickers { picker.0.choose = nil }
        guard let self, action == .alertFirstButtonReturn, online, !working, !draft.sending else {
          return
        }
        let selected = pickers.compactMap { agent, model -> FoxModel? in
          let index = agent.indexOfSelectedItem - 1
          guard providers.indices.contains(index),
            providers[index].models.indices.contains(model.indexOfSelectedItem)
          else { return nil }
          return FoxModel(
            instanceId: providers[index].instanceId,
            model: providers[index].models[model.indexOfSelectedItem].slug)
        }
        guard (2...4).contains(selected.count),
          Set(selected.map { [$0.instanceId, $0.model] }).count == selected.count
        else {
          report?("Choose two to four different agent and model combinations.")
          return
        }
        let original = draft.text
        let files = draft.files
        changeChat {
          self.draft.sending = true
          self.refresh()
          defer {
            self.draft.sending = false
            self.refresh()
          }
          var uploaded = [FoxKit.Attachment]()
          for file in files {
            uploaded.append(
              try await remote.upload(name: file.name, mime: file.mime, data: file.data))
          }
          try await remote.raceChat(self.id, task: text, agents: selected, attachments: uploaded)
          if self.draft.text == original {
            self.draft.text = ""
            self.editor.string = ""
          }
          if self.draft.files == files { self.draft.files = [] }
          self.report?("Race started. Open Groups and races to follow the results.")
        }
      }
    }
  }
#endif

import AppKit
import FoxKit
import SwiftUI

extension Conversation {
  var canConfigureDraftRace: Bool {
    draft.newChat != nil && online && workspace?.permissions.isSuperset(
      of: ["orchestration:operate", "source-control:write"]) == true
  }

  func showDraftRace() {
    guard canConfigureDraftRace, !draft.sending, !draft.pendingLaunch, let workspace else { return }
    let options = catalog.filter { $0.acceptsMessages && $0.status == "ready" }.flatMap { provider in
      provider.models.map { DraftRacePicker.Option(provider: provider, model: $0) }
    }
    let initial = draft.newChat?.raceAgents ?? {
      let first = options.first { $0.id == draft.selection?.pickerKey } ?? options.first
      let second = options.first { $0.id != first?.id }
      return [first, second].compactMap { $0?.agent }
    }()
    let width = min(460, workspace.bounds.width - 12)
    let height = min(620, workspace.bounds.height - 12)
    let picker = DraftRacePicker(style: s, options: options,
      unavailable: workspace.providers.filter { $0.enabled != false && (!$0.acceptsMessages || $0.status != "ready") },
      width: width, height: height, selected: initial,
      openSettings: { [weak self] in
        self?.closeDraftFloatingMenu()
        self?.openAgentSettings?()
      }, dismiss: { [weak self] in self?.closeDraftFloatingMenu() },
      save: { [weak self] agents in
        guard let self else { return }
        draft.newChat?.raceAgents = agents.isEmpty ? nil : agents
        if !agents.isEmpty { draft.newChat?.selectedModels = nil }
        closeDraftFloatingMenu()
        refresh()
        workspace.changed?()
      })
    let controller = NSHostingController(rootView: picker)
    controller.view.frame.size = NSSize(width: width, height: height)
    showDraftFloatingMenu(controller, anchor: composerOverflow, placement: .trailing)
  }
}

private struct DraftRacePicker: View {
  struct Option: Identifiable {
    let provider: Provider
    let model: Provider.Model

    var id: String { agent.instanceId + "\u{1f}" + agent.model }
    var reasoning: Provider.Option? {
      model.options.first { $0.type == "select" && ($0.role == "reasoning" || $0.id == "effort") }
    }
    var agent: DraftRaceAgent {
      let effort = reasoning.flatMap { option in
        let choice = option.selectableChoices.first { ModelValue.choice($0.id) == option.currentValue }
          ?? option.selectableChoices.first
        return choice.map { DraftRaceAgent.Effort(id: option.id, value: $0.id, label: $0.label) }
      }
      return .init(instanceId: provider.instanceId, model: model.slug, effort: effort)
    }

    func index(in selection: [DraftRaceAgent]) -> Int? {
      selection.firstIndex { $0.instanceId == provider.instanceId && $0.model == model.slug }
    }
  }

  let style: Style
  let options: [Option]
  let unavailable: [Provider]
  let width, height: CGFloat
  @State var selected: [DraftRaceAgent]
  let openSettings: () -> Void
  let dismiss: () -> Void
  let save: ([DraftRaceAgent]) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        Text("Race this task").font(.system(size: 17, weight: .semibold))
        Spacer()
        Button(action: dismiss) { Image(systemName: "xmark") }
          .buttonStyle(.plain).accessibilityLabel("Close")
      }
      ScrollView {
        VStack(alignment: .leading, spacing: 2) {
          ForEach(options) { option in
            let index = option.index(in: selected)
            HStack(spacing: 8) {
              Button {
                if let index { selected.remove(at: index) }
                else { selected.append(option.agent) }
              } label: {
                HStack {
                  Image(systemName: index == nil ? "square" : "checkmark.square")
                  Image(nsImage: option.provider.icon(style, model: option.model.slug))
                    .resizable().scaledToFit().frame(width: 14, height: 14)
                  Text(option.provider.title + " · " + option.model.name)
                }
              }
              .buttonStyle(.plain)
              .accessibilityAddTraits(index == nil ? [] : .isSelected)
              .disabled(index == nil && selected.count >= 4)
              Spacer()
              if let index, let reasoning = option.reasoning, let effort = selected[index].effort {
                Menu(effort.label) {
                  ForEach(reasoning.selectableChoices, id: \.id) { choice in
                    Button(choice.label) {
                      guard let index = option.index(in: selected) else { return }
                      selected[index].effort = .init(id: reasoning.id, value: choice.id, label: choice.label)
                    }
                  }
                }
                .menuStyle(.borderlessButton).fixedSize()
                .accessibilityLabel("Effort for " + option.model.name)
              }
            }
            .frame(minHeight: 30)
          }
          ForEach(unavailable, id: \.instanceId) { provider in
            HStack {
              VStack(alignment: .leading) {
                Text(provider.title)
                Text(provider.auth?.status == "unauthenticated" ? "Sign in required" : "Unavailable")
                  .font(.caption)
              }
              .foregroundStyle(Color(nsColor: style.muted))
              Spacer()
              Button("Provider settings", action: openSettings).buttonStyle(.plain)
            }
            .padding(.vertical, 4)
          }
        }
      }
      Divider()
      HStack {
        Text("\(selected.count) selected").foregroundStyle(Color(nsColor: style.muted))
        Spacer()
        control("Clear race") { save([]) }
        control("Done", primary: true) { save(selected) }
          .disabled(selected.count < 2)
          .opacity(selected.count < 2 ? 0.64 : 1)
      }
    }
    .padding(14)
    .frame(width: width, height: height)
    .font(.system(size: 14))
    .foregroundStyle(Color(nsColor: style.text))
    .background(Color(nsColor: style.panel), in: RoundedRectangle(cornerRadius: 12))
    .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(Color(nsColor: style.windowLine), lineWidth: 0.5) }
  }

  private func control(_ title: String, primary: Bool = false, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Text(title)
        .foregroundStyle(Color(nsColor: primary ? style.messageActionForeground : style.text))
        .padding(.horizontal, 12).frame(height: 28)
        .background(Color(nsColor: primary ? style.messageAction : style.hover), in: RoundedRectangle(cornerRadius: 6))
    }
    .buttonStyle(.plain)
  }
}
