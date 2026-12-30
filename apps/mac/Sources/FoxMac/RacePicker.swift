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
