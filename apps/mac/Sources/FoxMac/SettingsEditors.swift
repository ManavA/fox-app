import AppKit

#if !FOX_STORE
  import FoxKit

  extension Settings {
    func editSkill(_ rows: SettingsRows, _ server: RemoteServer, skill: SettingsSkill?) {
      guard let window, workspace.live else { return }
      let form = SettingsForm(title: skill == nil ? "New skill" : "Edit skill")
      let name = form.field("Name", value: skill?.name ?? "")
      name.isEditable = skill == nil
      let description = form.field("When to use it", value: skill?.description ?? "")
      let instructions = form.multiline("Instructions", value: skill?.instructions ?? "")
      let projects = workspace.ownShell.projects
      let scope = Choice("Project", ["All projects"] + projects.map(\.name), "All projects") { _ in
      }
      if let skill {
        if let id = skill.projectId, let index = projects.firstIndex(where: { $0.id == id }) {
          scope.selectItem(at: index + 1)
        }
        scope.isEnabled = false
      }
      form.add("Project", scope, height: 26)
      form.present(on: window) { [weak self, weak rows] in
        guard let self, let rows else { return nil }
        let title = name.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        let what = description.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        let how = instructions.string.trimmingCharacters(in: .whitespacesAndNewlines)
        guard title.range(of: #"^[a-z0-9]+(?:-[a-z0-9]+)*$"#, options: .regularExpression) != nil,
          title.count <= 64
        else { return "Use up to 64 lowercase letters, numbers and hyphens for the name." }
        guard (1...1024).contains(what.count), (1...50000).contains(how.count) else {
          return "Enter a description and instructions within the allowed lengths."
        }
        let index = scope.indexOfSelectedItem - 1
        let project =
          skill == nil
          ? (projects.indices.contains(index) ? projects[index].id : nil) : skill?.projectId
        self.hostAction(rows) {
          try await server.settingsSaveSkill(
            projectID: project, name: title, description: what,
            instructions: how, replacing: skill)
        }
        return nil
      }
    }

    func editTool(_ rows: SettingsRows, _ server: RemoteServer, http: Bool) {
      guard let window, workspace.live else { return }
      let form = SettingsForm(title: http ? "Add HTTP server" : "Add command server")
      let name = form.field("Name")
      let target = form.field(http ? "URL" : "Command")
      let arguments = http ? nil : form.multiline("Arguments, one per line")
      if !http {
        form.note("Fox runs this command on the connected computer when an agent uses the server.")
      }
      form.present(on: window) { [weak self, weak rows] in
        guard let self, let rows else { return nil }
        let title = name.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard title.range(of: #"^[a-z][a-z0-9_-]*$"#, options: .regularExpression) != nil,
          title.count <= 48, title != "t3-code", title != "t3-code-direct"
        else {
          return
            "Start the name with a lowercase letter. Use up to 48 letters, numbers, hyphens or underscores."
        }
        let input = target.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        if http {
          guard let parts = URLComponents(string: input), let url = parts.url,
            let host = parts.host, !host.isEmpty, let scheme = parts.scheme?.lowercased(),
            ["http", "https"].contains(scheme), parts.user == nil, parts.password == nil,
            parts.query == nil, parts.fragment == nil
          else {
            return "Enter an HTTP or HTTPS server URL without credentials, a query or a fragment."
          }
          hostAction(rows) { try await server.settingsAddTool(title, url: url.absoluteString) }
        } else {
          guard !input.isEmpty else { return "Enter the command Fox should run." }
          let args = (arguments?.string ?? "").split(separator: "\n").map(String.init)
          hostAction(rows) {
            try await server.settingsAddTool(title, command: input, arguments: args)
          }
        }
        return nil
      }
    }
  }

  #endif

  @MainActor
  final class SettingsForm {
    private let alert = NSAlert()
    private let fields = Surface()
    private var y: CGFloat = 0
    private let error = NSTextField(wrappingLabelWithString: "")

    init(title: String, verb: String = "Save") {
      alert.messageText = title
      alert.addButton(withTitle: verb)
      if verb != "Done" { alert.addButton(withTitle: "Cancel") }
      alert.buttons[0].keyEquivalent = ""
      if alert.buttons.count > 1 { alert.buttons[1].keyEquivalent = "\u{1b}" }
    }

    func add(_ label: String, _ control: NSView, height: CGFloat) {
      fields.put(NSTextField(labelWithString: label), 0, y, 390, 19)
      fields.put(control, 0, y + 20, 390, height)
      y += height + 30
    }

    func block(_ control: NSView, height: CGFloat) {
      fields.put(control, 0, y, 390, height)
      y += height + 8
    }

    @discardableResult
    func field(_ label: String, value: String = "") -> NSTextField {
      let input = LiteralTextField(string: value)
      input.setAccessibilityLabel(label)
      add(label, input, height: 24)
      return input
    }

    func multiline(_ label: String, value: String = "") -> NSTextView {
      let scroll = NSTextView.scrollableTextView()
      let input = scroll.documentView as! NSTextView
      input.isRichText = false
      input.string = value
      input.font = .systemFont(ofSize: 13)
      input.setAccessibilityLabel(label)
      scroll.borderType = .lineBorder
      add(label, scroll, height: 100)
      return input
    }

    func note(_ value: String) {
      fields.put(NSTextField(wrappingLabelWithString: value), 0, y, 390, 36)
      y += 39
    }

    func dismiss() {
      alert.window.sheetParent?.endSheet(alert.window, returnCode: .cancel)
    }

    func present(on window: NSWindow, onClose: @escaping () -> Void = {}, save: @escaping () -> String?) {
      error.textColor = .systemRed
      fields.put(error, 0, y, 390, 39)
      fields.frame.size = NSSize(width: 390, height: y + 42)
      alert.accessoryView = fields
      alert.beginSheetModal(for: window) { [self] result in
        guard result == .alertFirstButtonReturn, let problem = save() else { onClose(); return }
        error.stringValue = problem
        Task { @MainActor in present(on: window, onClose: onClose, save: save) }
      }
    }
  }
