#if !FOX_STORE
  import AppKit
  import FoxKit
  import SwiftUI

  extension Conversation {
    func raceDraft(_ remote: RemoteServer) {
      guard let window, online, !working, !draft.sending, draft.loadingFiles == 0 else { return }
      let text = draft.text.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !text.isEmpty else {
        report?("Write a task in the composer first.")
        return
      }
      let providers = catalog.filter(\.acceptsMessages)
      let entries = ModelPickerCatalog(providers: providers).entries.filter(\.available)
      guard entries.count > 1 else {
        report?("A race needs at least two agent and model choices.")
        return
      }
      let first = entries[0]
      let second = entries.first { $0.provider.instanceId != first.provider.instanceId } ?? entries[1]
      let choices = ModelPickerMultiple([first, second].map { entry in
        entry.model.selecting(instance: entry.provider.instanceId, replacing: nil, previous: nil).model
      })
      let alert = NSAlert()
      alert.messageText = "Race this task"
      alert.informativeText = "Choose two to four models. Each runs the task in its own folder copy."
      alert.addButton(withTitle: "Start Race")
      alert.addButton(withTitle: "Cancel")
      alert.buttons[0].keyEquivalent = ""
      alert.buttons[1].keyEquivalent = "\u{1b}"
      let view = NSHostingView(rootView: modelPicker(close: { [weak window, weak alert] in
        if let sheet = alert?.window { window?.endSheet(sheet, returnCode: .alertSecondButtonReturn) }
      }, multiple: choices))
      view.appearance = s.appearance
      view.sizingOptions = []
      view.frame.size = CGSize(width: ModelPickerPlacement.width, height: ModelPickerPlacement.height)
      alert.accessoryView = view
      alert.beginSheetModal(for: window) { [weak self] action in
        guard let self, action == .alertFirstButtonReturn, online, !working, !draft.sending else { return }
        let selected = choices.models
        guard (2...4).contains(selected.count) else {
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
          let efforts = selected.map { value in
            entries.first { $0.id == value.pickerKey }?.model.raceEffort(value)
          }
          try await remote.raceChat(self.id, task: text, agents: selected, attachments: uploaded, efforts: efforts)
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
    draft.newChat != nil && online && place.permissions.isSuperset(
      of: ["orchestration:operate", "source-control:write"])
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
      unavailable: workspace.facts(for: id).providers.filter { $0.enabled != false && (!$0.acceptsMessages || $0.status != "ready") },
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
