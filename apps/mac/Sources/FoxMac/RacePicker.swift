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
      alert.informativeText = "Choose two to four models. Each runs the task in its own worktree."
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
