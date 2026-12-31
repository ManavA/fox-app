import AppKit
import FoxKit

extension Workspace {
  func applySidebarCapabilities(_ capabilities: SidebarCapabilities?) {
    if let remote = server as? RemoteServer, capabilities?.environment.capabilities.issues == true {
      sidebarIssueFetch = { try await remote.sidebarIssues(state: $0, query: $1, cursors: $2) }
    } else {
      sidebarIssueFetch = nil
    }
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

  func continueSidebarChat(_ chat: Chat, via remote: RemoteServer) {
    guard window != nil else { return }
    report("Asking linked computers…")
    runSidebarRequest {
      let options = try await remote.sidebarMachines(for: chat.id)
      self.report("")
      guard let window = self.window else { return }
      let alert = NSAlert()
      alert.messageText = "Continue on another computer"
      alert.informativeText = "The chat moves with its conversation and its code, including commits you have not pushed and uncommitted changes. This copy becomes read-only."
      let machines = options.filter { $0.reason == nil || $0.projectSelectionRequired == true }
      guard !machines.isEmpty else {
        alert.informativeText = options.isEmpty ? "This computer has no linked computers." : options.compactMap(\.reason).joined(separator: "\n")
        alert.addButton(withTitle: "Link one in Settings")
        alert.addButton(withTitle: "Cancel")
        alert.beginSheetModal(for: window) { [weak self] result in
          if result == .alertFirstButtonReturn { self?.owner?.root.openSettings(.access) }
        }
        return
      }
      let picker = NSPopUpButton(frame: NSRect(x: 0, y: 0, width: 300, height: 28))
      picker.addItems(withTitles: machines.map(\.label))
      alert.accessoryView = picker
      alert.addButton(withTitle: "Move chat")
      alert.addButton(withTitle: "Cancel")
      alert.beginSheetModal(for: window) { [weak self] result in
        guard result == .alertFirstButtonReturn, machines.indices.contains(picker.indexOfSelectedItem) else { return }
        self?.chooseSidebarHandoffProject(chat, machine: machines[picker.indexOfSelectedItem], via: remote)
      }
    }
  }

  private func chooseSidebarHandoffProject(_ chat: Chat, machine: SidebarMachine, via remote: RemoteServer) {
    func move(_ project: String?) {
      runSidebarRequest { try await remote.handOffSidebarChat(chat.id, to: machine.environmentId, project: project) }
    }
    guard machine.projectSelectionRequired == true else { move(nil); return }
    guard let window else { return }
    let choices = machine.projectChoices ?? []
    let alert = NSAlert()
    alert.messageText = "Move to " + machine.label
    alert.informativeText = choices.isEmpty ? machine.reason ?? "No projects are available." : "Choose the project on the other computer."
    let picker = NSPopUpButton(frame: NSRect(x: 0, y: 0, width: 320, height: 28))
    for choice in choices { picker.addItem(withTitle: choice.title + " — " + choice.workspaceRoot) }
    if !choices.isEmpty { alert.accessoryView = picker }
    alert.addButton(withTitle: "Move chat").isEnabled = !choices.isEmpty
    alert.addButton(withTitle: "Cancel")
    alert.beginSheetModal(for: window) { result in
      guard result == .alertFirstButtonReturn, choices.indices.contains(picker.indexOfSelectedItem) else { return }
      move(choices[picker.indexOfSelectedItem].id)
    }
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
