import AppKit
import FoxKit
import SwiftUI

extension Conversation {
  var canConfigureDraftRace: Bool {
    draft.newChat != nil && online && place.permissions.isSuperset(
      of: ["orchestration:operate", "source-control:write"])
  }

  func showDraftRace() {
    let chats = draft.newChat == nil
    guard chats ? canStartTeam && !working : canConfigureDraftRace, !draft.sending, !draft.pendingLaunch,
      let workspace else { return }
    let options = catalog.filter { $0.acceptsMessages && $0.status == "ready" }.flatMap { provider in
      provider.models.map { DraftRacePicker.Option(provider: provider, model: $0) }
    }
    let initial = draft.newChat?.raceAgents ?? {
      let first = options.first { $0.id == draft.selection?.pickerKey } ?? options.first
      let second = options.first { $0.id != first?.id }
      return [first, second].compactMap { $0?.agent }
    }()
    let width = min(460, workspace.bounds.width - 12)
    let height = min(CGFloat(options.count * 32 + (chats ? 272 : 222)), 620, workspace.bounds.height - 12)
    let picker = DraftRacePicker(style: s, options: options,
      unavailable: workspace.facts(for: id).providers.filter { $0.enabled != false && (!$0.acceptsMessages || $0.status != "ready") },
      width: width, height: height, task: chats ? draft.text : nil, selected: initial,
      openSettings: { [weak self] in
        self?.closeDraftFloatingMenu()
        self?.openAgentSettings?()
      }, dismiss: { [weak self] in self?.closeDraftFloatingMenu() },
      save: { [weak self] task, agents in
        guard let self else { return }
        if let task {
          closeDraftFloatingMenu()
          startRace(task, agents: agents)
          return
        }
        draft.newChat?.raceAgents = agents.isEmpty ? nil : agents
        if !agents.isEmpty { draft.newChat?.selectedModels = nil }
        closeDraftFloatingMenu()
        refresh()
        workspace.changed?()
      }, opened: initial)
    let controller = NSHostingController(rootView: picker)
    controller.view.frame.size = NSSize(width: width, height: height)
    showDraftFloatingMenu(controller, anchor: chats ? attach : composerOverflow,
      placement: chats ? .leading : .trailing)
  }
}

struct DraftRacePicker: View {
  struct Option: Identifiable {
    let provider: Provider
    let model: Provider.Model

    var id: String { FoxModel.pickerKey(provider.instanceId, model.slug) }
    var reasoning: Provider.Option? {
      model.thinkingOption.flatMap { $0.type == "select" ? $0 : nil }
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
  /// The task of a race in a chat that is already open. A new chat takes the message box.
  @State var task: String?
  @State var selected: [DraftRaceAgent]
  let openSettings: () -> Void
  let dismiss: () -> Void
  let save: (String?, [DraftRaceAgent]) -> Void
  let opened: [DraftRaceAgent]
  @State private var query = ""

  static func order(_ options: [Option], chosen: [DraftRaceAgent], query: String) -> [Option] {
    let words = query.lowercased().split(separator: " ")
    let sorted = options.filter { $0.index(in: chosen) != nil } + options.filter { $0.index(in: chosen) == nil }
    return words.isEmpty ? sorted : sorted.filter { option in
      let name = (option.provider.title + " " + option.model.name + " " + option.model.slug).lowercased()
      return words.allSatisfy(name.contains)
    }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        Text(NativeStrings.text("Race this task")).font(Font(style.soft(17, .semibold)))
        Spacer()
        Button(action: dismiss) { Image(systemName: "xmark") }
          .buttonStyle(.plain).accessibilityLabel("Close")
      }
      if task != nil {
        TeamTaskField(style: style, label: NativeStrings.text("Task for every agent"),
          text: SwiftUI.Binding(get: { task ?? "" }, set: { task = $0 }))
      }
      TextField(NativeStrings.text("Search models"), text: $query)
        .textFieldStyle(.plain)
        .padding(.horizontal, 10).frame(height: 30)
        .background(Color(nsColor: style.softFill), in: RoundedRectangle(cornerRadius: style.corner(8)))
      ScrollView {
        VStack(alignment: .leading, spacing: 2) {
          ForEach(Self.order(options, chosen: opened, query: query)) { option in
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
        Text(NativeStrings.text("%@ selected", String(selected.count))).foregroundStyle(Color(nsColor: style.muted))
        Spacer()
        if task == nil { control(NativeStrings.text("Clear race")) { save(nil, []) } }
        control(task == nil ? NativeStrings.text("Done") : NativeStrings.text("Start race"), primary: true) { save(task, selected) }
          .disabled(!ready)
          .opacity(ready ? 1 : 0.64)
      }
    }
    .padding(14)
    .frame(width: width, height: height)
    .font(Font(style.soft(14)))
    .foregroundStyle(Color(nsColor: style.text))
    .background(Color(nsColor: style.panel), in: RoundedRectangle(cornerRadius: style.corner(12)))
    .overlay { RoundedRectangle(cornerRadius: style.corner(12)).strokeBorder(Color(nsColor: style.windowLine), lineWidth: 0.5) }
  }

  private var ready: Bool {
    selected.count > 1 && task.map { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty } != false
  }

  private func control(_ title: String, primary: Bool = false, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Text(title)
        .foregroundStyle(Color(nsColor: primary ? style.messageActionForeground : style.text))
        .padding(.horizontal, 12).frame(height: 28)
        .background(Color(nsColor: primary ? style.messageAction : style.hover), in: RoundedRectangle(cornerRadius: style.corner(6)))
    }
    .buttonStyle(.plain)
  }
}
