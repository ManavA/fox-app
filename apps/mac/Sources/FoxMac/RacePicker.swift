import AppKit
import FoxKit
import SwiftUI

extension Conversation {
  var canConfigureDraftRace: Bool {
    online && !working && draft.queueEdit == nil && place.permissions.isSuperset(
      of: ["orchestration:operate", "source-control:write"])
  }

  var startRace: ((String, [DraftRaceAgent], [FoxKit.Attachment]) async throws -> Void)? {
    guard let remote = server as? RemoteServer else { return nil }
    return { [id] task, agents, files in try await remote.raceChat(id, task: task, agents: agents, attachments: files) }
  }

  func showDraftRace() {
    guard canConfigureDraftRace, !draft.sending, !draft.pendingLaunch, let workspace else { return }
    let options = catalog.filter { $0.acceptsMessages && $0.status == "ready" }.flatMap { provider in
      provider.models.map { DraftRacePicker.Option(provider: provider, model: $0) }
    }
    let initial = draft.raceAgents ?? {
      let first = options.first { $0.id == (draft.selection ?? workspace.shell.chats.first { $0.id == id }?.model)?.pickerKey } ?? options.first
      let second = options.first { $0.id != first?.id }
      return [first, second].compactMap { $0?.agent }
    }()
    let width = min(460, workspace.bounds.width - 12)
    let height = min(620, workspace.bounds.height - 12)
    let picker = DraftRacePicker(style: s, options: options,
      unavailable: workspace.facts(for: id).providers.filter { $0.enabled != false && (!$0.acceptsMessages || $0.status != "ready") },
      width: width, height: height, selected: initial, opened: initial,
      openSettings: { [weak self] in
        self?.closeDraftFloatingMenu()
        self?.openAgentSettings?()
      }, dismiss: { [weak self] in self?.closeDraftFloatingMenu() },
      save: { [weak self] agents in
        guard let self else { return }
        draft.raceAgents = agents.isEmpty ? nil : agents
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
  @State var selected: [DraftRaceAgent]
  let opened: [DraftRaceAgent]
  let openSettings: () -> Void
  let dismiss: () -> Void
  let save: ([DraftRaceAgent]) -> Void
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
        Text(NativeStrings.text("Race this task")).font(.system(size: 17, weight: .semibold))
        Spacer()
        Button(action: dismiss) { Image(systemName: "xmark") }
          .buttonStyle(.plain).accessibilityLabel("Close")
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
        control(NativeStrings.text("Clear race")) { save([]) }
        control(NativeStrings.text("Done"), primary: true) { save(selected) }
          .disabled(selected.count < 2)
          .opacity(selected.count < 2 ? 0.64 : 1)
      }
    }
    .padding(14)
    .frame(width: width, height: height)
    .font(.system(size: 14))
    .foregroundStyle(Color(nsColor: style.text))
    .background(Color(nsColor: style.panel), in: RoundedRectangle(cornerRadius: style.corner(12)))
    .overlay { RoundedRectangle(cornerRadius: style.corner(12)).strokeBorder(Color(nsColor: style.windowLine), lineWidth: 0.5) }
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
