import AppKit
import FoxKit

extension Workspace {
  func applySidebarCapabilities(_ capabilities: SidebarCapabilities?) {
    needsLayout = true
    sidebar.snoozePresets = capabilities?.settings?.snoozePresets ?? SidebarSnoozePreset.defaults
    sidebar.canGroupChats = capabilities?.settings?.threadGroupsEnabled ?? !live
    sidebar.canMoveChats = capabilities?.environment.capabilities.threadWorkspaceMoves == true
    sidebar.canHandOffChats = capabilities?.environment.capabilities.peerLinks == true
      && capabilities?.managedPolicy?.limits?.linkedEnvironments != false
    if let remote = server as? RemoteServer, capabilities?.settings?.guestSharingEnabled == true,
      capabilities?.managedPolicy?.limits?.connect != false {
      sidebar.guestShare = { [weak self] in self?.sharePaletteChat($0, via: remote) }
    } else {
      sidebar.guestShare = nil
    }
  }

  func moveChatToProject(_ chat: Chat, via remote: RemoteServer) {
    guard let window else { return }
    let projects = orderedSettingsProjects.filter {
      $0.id != chat.projectID && !isScratch($0) && ComputerID.computer($0.id) == ComputerID.computer(chat.id)
    }
    let scratch = shell.projects.contains { $0.id == chat.projectID && isScratch($0) }
    let targets = projects.map { (name: $0.name, project: Optional($0.id)) }
      + (scratch ? [] : [(name: "No project", project: nil)])
    let alert = NSAlert()
    alert.messageText = "Move to project"
    alert.informativeText = targets.isEmpty ? "No other projects are available." : "Choose a project for this chat."
    let picker = NSPopUpButton(frame: NSRect(x: 0, y: 0, width: 300, height: 28))
    picker.addItems(withTitles: targets.map(\.name))
    alert.accessoryView = picker
    alert.addButton(withTitle: "Move chat").isEnabled = !targets.isEmpty
    alert.addButton(withTitle: "Cancel")
    alert.beginSheetModal(for: window) { [weak self] response in
      guard let self, response == .alertFirstButtonReturn, targets.indices.contains(picker.indexOfSelectedItem) else { return }
      runSidebarRequest {
        try await remote.moveSidebarChat(chat.id, to: targets[picker.indexOfSelectedItem].project)
        self.report("Chat workspace updated")
      }
    }
  }

  func continueSidebarChat(_ chat: Chat, via remote: RemoteServer, preferring computer: String? = nil) {
    guard window != nil else { return }
    report("Asking linked computers…")
    runSidebarRequest {
      let options = try await remote.sidebarMachines(for: chat.id)
      self.report("")
      guard let window = self.window else { return }
      self.moveChatDialog(options, preferring: computer) { [weak self] machine, project in
        self?.runSidebarRequest {
          try await remote.handOffSidebarChat(chat.id, to: machine.environmentId, project: project)
        }
      }.present(on: window)
    }
  }

  func moveChatDialog(_ options: [SidebarMachine], preferring computer: String? = nil,
    move: @escaping (SidebarMachine, String?) -> Void) -> GeneralDialog {
    let dialog = GeneralDialog(s, language: p.language)
    let machines = options.filter { $0.reason == nil || $0.projectChoices?.isEmpty == false }
    guard var machine = machines.first(where: { $0.environmentId == computer }) ?? machines.first else {
      dialog.note("Continue on another computer", heading: true)
      let reasons = options.compactMap(\.reason)
      dialog.note(reasons.isEmpty ? "This computer has no linked computers." : reasons.joined(separator: "\n"))
      dialog.button("Cancel", footer: true) { [weak dialog] in dialog?.close() }.keyEquivalent = "\u{1b}"
      dialog.button("Link one in Settings", primary: true, footer: true) { [weak self, weak dialog] in
        dialog?.close()
        self?.owner?.root.openSettings(.computers)
      }
      return dialog
    }
    var project: String?
    func build() {
      dialog.clear()
      dialog.note("Continue on another computer", heading: true)
      dialog.note("The chat moves with its conversation and its code, including commits you have not pushed and uncommitted changes. This copy becomes read-only.")
      if machines.count > 1 {
        let names = machines.map(\.label)
        let picker = Choice(NativeStrings.text("Computer"), names, machine.label) { _ in }
        picker.selectItem(at: machines.firstIndex { $0.environmentId == machine.environmentId } ?? 0)
        picker.choose = { [weak picker] _ in
          guard let index = picker?.indexOfSelectedItem, machines.indices.contains(index) else { return }
          machine = machines[index]
          project = nil
          DispatchQueue.main.async { build(); dialog.layout() }
        }
        dialog.add(picker, height: 30)
      }
      let choices = machine.projectSelectionRequired == true ? machine.projectChoices ?? [] : []
      if let first = choices.first {
        project = project ?? first.id
        let picker = Choice(NativeStrings.text("Project"), [], "") { _ in }
        for choice in choices {
          picker.menu?.addItem(withTitle: choice.title + " · " + choice.workspaceRoot, action: nil, keyEquivalent: "")
        }
        picker.selectItem(at: choices.firstIndex { $0.id == project } ?? 0)
        picker.choose = { [weak picker] _ in
          guard let index = picker?.indexOfSelectedItem, choices.indices.contains(index) else { return }
          project = choices[index].id
        }
        dialog.add(picker, height: 30)
      }
      dialog.button("Cancel", footer: true) { [weak dialog] in dialog?.close() }.keyEquivalent = "\u{1b}"
      let action = dialog.button(said("Move to %1$@", machine.label), primary: true, footer: true) { [weak dialog] in
        dialog?.close()
        move(machine, project)
      }
      action.keyEquivalent = "\r"
    }
    build()
    dialog.layout()
    return dialog
  }

  func saveChatAsSidebarSkill(_ chat: Chat, via remote: RemoteServer) {
    guard window != nil else { return }
    let provider = facts(for: chat.id).providers.first { $0.instanceId == chat.model?.instanceId }?.displayName ?? "The agent"
    report(provider + " reads this chat and writes a draft. This can take a few minutes.")
    runSidebarRequest {
      let draft = try await remote.draftSidebarSkill(chat.id)
      self.report("")
      self.editSidebarSkill(draft, project: self.shell.projects.first { $0.id == chat.projectID && !self.isScratch($0) },
        allProjects: false, via: remote)
    }
  }

  private func editSidebarSkill(_ skill: SidebarSkill, project: Project?, allProjects: Bool, via remote: RemoteServer) {
    guard let window else { return }
    let form = NSStackView()
    form.orientation = .vertical
    form.alignment = .leading
    form.spacing = 6
    let name = LiteralTextField(string: skill.name)
    let description = NSTextField(wrappingLabelWithString: skill.description)
    let instructions = NSTextField(wrappingLabelWithString: skill.instructions)
    for (label, field) in [("Name", name), ("When agents use it", description), ("Instructions", instructions)] {
      form.addArrangedSubview(s.label(label, -1))
      field.isEditable = true
      field.isSelectable = true
      field.isBezeled = true
      field.drawsBackground = true
      field.setAccessibilityLabel(label)
      form.addArrangedSubview(field)
      field.widthAnchor.constraint(equalToConstant: 460).isActive = true
    }
    let scope = NSPopUpButton()
    if let project {
      scope.addItems(withTitles: ["Only in " + project.name, "In all projects"])
      scope.selectItem(at: allProjects ? 1 : 0)
      scope.setAccessibilityLabel("Where agents find it")
      form.addArrangedSubview(scope)
    }
    let alert = NSAlert()
    alert.messageText = "Save as skill"
    alert.informativeText = "A skill tells agents how to do this kind of work again. Nothing is saved until you press Save skill."
    alert.accessoryView = form
    alert.addButton(withTitle: "Save skill")
    alert.addButton(withTitle: "Cancel")
    alert.beginSheetModal(for: window) { [weak self] response in
      guard let self, response == .alertFirstButtonReturn else { return }
      let clean = { (string: String) in string.trimmingCharacters(in: .whitespacesAndNewlines) }
      let draft = SidebarSkill(name: clean(name.stringValue), description: clean(description.stringValue),
        instructions: clean(instructions.stringValue))
      let all = scope.indexOfSelectedItem == 1
      guard draft.isValid else {
        report("Use lowercase letters a to z, numbers and hyphens, such as release-notes. Enter a description and instructions.")
        editSidebarSkill(draft, project: project, allProjects: all, via: remote)
        return
      }
      writeSidebarSkill(draft, project: all ? nil : project?.id, replacing: nil, via: remote)
    }
  }

  private func writeSidebarSkill(_ skill: SidebarSkill, project: String?, replacing: SidebarSkill?, via remote: RemoteServer) {
    runSidebarRequest {
      let result = try await remote.saveSidebarSkill(skill, to: project, replacing: replacing)
      if result._tag == "Saved" {
        self.report("Skill saved")
      } else if let current = result.current, let window = self.window {
        let alert = NSAlert()
        alert.messageText = "Replace " + skill.name + "?"
        alert.informativeText = "Currently saved:\n" + current.description + "\n" + current.instructions
          + "\n\nReplacement:\n" + skill.description + "\n" + skill.instructions
        alert.addButton(withTitle: "Replace")
        alert.addButton(withTitle: "Cancel")
        alert.beginSheetModal(for: window) { [weak self] response in
          if response == .alertFirstButtonReturn {
            self?.writeSidebarSkill(skill, project: project, replacing: current, via: remote)
          }
        }
      } else {
        self.report("A skill with this name already exists. Choose another name.")
        self.editSidebarSkill(skill, project: self.shell.projects.first { $0.id == project },
          allProjects: project == nil, via: remote)
      }
    }
  }

  func runSidebarRequest(_ operation: @escaping @MainActor () async throws -> Void) {
    Task {
      do { try await operation() }
      catch { report(error.localizedDescription) }
    }
  }
}
