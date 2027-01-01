import AppKit
import FoxKit

extension Workspace {
  func applySidebarCapabilities(_ capabilities: SidebarCapabilities?) {
    needsLayout = true
    let own = Self.abilities(capabilities)
    sidebar.snoozePresets = capabilities?.settings?.snoozePresets ?? SidebarSnoozePreset.defaults
    sidebar.canGroupChats = capabilities?.settings?.threadGroupsEnabled ?? !live
    sidebar.canMoveChats = own.move
    sidebar.canHandOffChats = own.handOff
    let guestLinksHere = capabilities?.settings?.guestSharingEnabled == true && capabilities?.managedPolicy?.limits?.connect != false
    sidebar.guestShare = { [weak self] in self?.sharePaletteChat($0) }
    sidebar.showsGuestShare = { [weak self] chat in
      guard let self, commandServer(for: chat.id) is RemoteServer else { return false }
      if let peer = computer(for: chat.id) { return peer.facts.guestLinksEnabled == true }
      return guestLinksHere
    }
    sidebar.abilities = { [weak self] chat in self?.computer(for: chat.id).map { Self.abilities($0.facts.sidebar) } }
  }

  private static func abilities(_ value: SidebarCapabilities?) -> SourceList.Abilities {
    .init(group: value?.settings?.threadGroupsEnabled == true,
      move: value?.environment.capabilities.threadWorkspaceMoves == true,
      handOff: value?.environment.capabilities.peerLinks == true && value?.managedPolicy?.limits?.linkedEnvironments != false)
  }

  func moveChatToProject(_ chat: Chat, via remote: RemoteServer) {
    guard let window else { return }
    let projects = orderedSettingsProjects.filter {
      $0.id != chat.projectID && !isScratch($0) && ComputerID.computer($0.id) == ComputerID.computer(chat.id)
    }
    let scratch = shell.projects.contains { $0.id == chat.projectID && isScratch($0) }
    let targets = projects.map { (name: $0.name, project: Optional($0.id)) }
      + (scratch ? [] : [(name: "No project", project: nil)])
    let picker = Choice("Project", targets.map(\.name), targets.first?.name ?? "") { _ in }
    let dialog = GeneralDialog.ask(s, title: "Move to project",
      message: targets.isEmpty ? "No other projects are available." : "Choose a project for this chat.", symbol: "folder",
      buttons: [("Cancel", .cancel), ("Move chat", .primary)]) { [weak self] pressed in
      guard let self, pressed == 1, chatWriteBlock(chat.id) == nil, targets.indices.contains(picker.indexOfSelectedItem) else { return }
      runSidebarRequest {
        try await remote.moveSidebarChat(chat.id, to: targets[picker.indexOfSelectedItem].project)
        self.report("Chat workspace updated")
      }
    }
    dialog.answers[1].isEnabled = !targets.isEmpty
    if !targets.isEmpty { dialog.add(picker, height: 30) }
    dialog.present(on: window)
  }

  func continueSidebarChat(_ chat: Chat, via remote: RemoteServer, preferring computer: String? = nil) {
    guard window != nil else { return }
    report("Asking linked computers…")
    runSidebarRequest {
      let options = try await remote.sidebarMachines(for: chat.id)
      self.report("")
      guard let window = self.window else { return }
      self.moveChatDialog(options, preferring: computer) { [weak self] machine, project in
        guard let self, chatWriteBlock(chat.id) == nil else { return }
        runSidebarRequest {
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
    let form = SettingsForm(s, title: "Save as skill", verb: "Save skill", language: p.language)
    form.note("A skill tells agents how to do this kind of work again. Nothing is saved until you press Save skill.")
    let name = form.field("Name", value: skill.name)
    let description = form.multiline("When agents use it", value: skill.description)
    let instructions = form.multiline("Instructions", value: skill.instructions)
    var scope: Choice?
    if let project {
      let places = [said("Only in %1$@", project.name), NativeStrings.text("In all projects")]
      let choice = Choice(NativeStrings.text("Where agents find it"), places, places[allProjects ? 1 : 0]) { _ in }
      form.add("Where agents find it", choice, height: 30)
      scope = choice
    }
    form.present(on: window) { [weak self] in
      let clean = { (string: String) in string.trimmingCharacters(in: .whitespacesAndNewlines) }
      let draft = SidebarSkill(name: clean(name.stringValue), description: clean(description.string),
        instructions: clean(instructions.string))
      guard draft.isValid else {
        return "Use lowercase letters a to z, numbers and hyphens, such as release-notes. Enter a description and instructions."
      }
      let all = scope.map { $0.indexOfSelectedItem == 1 } ?? allProjects
      self?.writeSidebarSkill(draft, project: all ? nil : project?.id, replacing: nil, via: remote)
      return nil
    }
  }

  private func writeSidebarSkill(_ skill: SidebarSkill, project: String?, replacing: SidebarSkill?, via remote: RemoteServer) {
    runSidebarRequest {
      let result = try await remote.saveSidebarSkill(skill, to: project, replacing: replacing)
      if result._tag == "Saved" {
        self.report("Skill saved")
      } else if let current = result.current, let window = self.window {
        GeneralDialog.ask(self.s, title: said("Replace %1$@?", skill.name),
          message: said("Currently saved:\n%1$@\n\nReplacement:\n%2$@", current.description + "\n" + current.instructions,
            skill.description + "\n" + skill.instructions),
          symbol: "arrow.triangle.2.circlepath", width: 520,
          buttons: [("Cancel", .cancel), ("Replace", .primary)]) { [weak self] pressed in
          guard pressed == 1 else { return }
          self?.writeSidebarSkill(skill, project: project, replacing: current, via: remote)
        }.present(on: window)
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
