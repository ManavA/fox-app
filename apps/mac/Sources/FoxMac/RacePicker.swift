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
    let picker = DraftRacePicker(style: s, options: options,
      unavailable: workspace.facts(for: id).providers.filter { $0.enabled != false && (!$0.acceptsMessages || $0.status != "ready") },
      width: width, task: chats ? draft.text : nil, selected: initial,
      openSettings: workspace.setupWay(for: id) != nil ? nil : { [weak self] in
        self?.closeDraftFloatingMenu()
        self?.openAgentSettings?(nil)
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
    showTeamPanel(picker, width: width, anchor: chats ? attach : composerOverflow, placement: chats ? .leading : .trailing)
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
  let width: CGFloat
  /// The task of a race in a chat that is already open. A new chat takes the message box.
  @State var task: String?
  @State var selected: [DraftRaceAgent]
  let openSettings: (() -> Void)?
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
          .buttonStyle(.plain).accessibilityLabel(NativeStrings.text("Close"))
      }
      if task != nil {
        TeamTaskField(style: style, label: NativeStrings.text("Task for every agent"),
          text: SwiftUI.Binding(get: { task ?? "" }, set: { task = $0 }))
      }
      TextField(NativeStrings.text("Search models"), text: $query)
        .textFieldStyle(.plain)
        .padding(.horizontal, 10).frame(height: 30)
        .background(Color(nsColor: style.softFill), in: RoundedRectangle(cornerRadius: style.corner(8)))
      ViewThatFits(in: .vertical) {
        list
        ScrollView { list }
      }
      Divider()
      HStack {
        Text(said("%1$@ selected", String(selected.count))).foregroundStyle(Color(nsColor: style.overlayMuted))
        Spacer()
        if task == nil { TeamButton(style: style, title: NativeStrings.text("Clear race")) { save(nil, []) } }
        TeamButton(style: style, title: NativeStrings.text(task == nil ? "Done" : "Start race"), primary: true) { save(task, selected) }
          .disabled(!ready)
          .opacity(ready ? 1 : 0.64)
      }
    }
    .padding(14)
    .frame(width: width)
    .font(Font(style.soft(14)))
    .foregroundStyle(Color(nsColor: style.text))
    .background(Color(nsColor: style.overlaySurface), in: RoundedRectangle(cornerRadius: style.corner(Overlay.corner)))
    .overlay { RoundedRectangle(cornerRadius: style.corner(Overlay.corner)).strokeBorder(Color(nsColor: style.overlayEdge), lineWidth: 0.5) }
  }

  private var list: some View {
    VStack(alignment: .leading, spacing: 2) {
      ForEach(Self.order(options, chosen: opened, query: query)) { option in
        let index = option.index(in: selected)
        HStack(spacing: 8) {
          Button {
            if let index { selected.remove(at: index) }
            else { selected.append(option.agent) }
          } label: {
            HStack {
              Image(systemName: index == nil ? "circle" : "checkmark.circle.fill")
                .foregroundStyle(Color(nsColor: index == nil ? style.overlayMuted : style.accent))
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
            Text(NativeStrings.text(provider.auth?.status == "unauthenticated" ? "Sign in required" : "Unavailable"))
              .font(.caption)
          }
          .foregroundStyle(Color(nsColor: style.overlayMuted))
          Spacer()
          if let openSettings { Button(NativeStrings.text("Provider settings"), action: openSettings).buttonStyle(.plain) }
        }
        .padding(.vertical, 4)
      }
    }
  }

  private var ready: Bool {
    selected.count > 1 && task.map { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty } != false
  }
}
