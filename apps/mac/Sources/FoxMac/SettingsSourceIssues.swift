import AppKit
import FoxKit

extension Settings {
  func showSourceIssueTrackers(_ scope: SourceControlScope, host: SourceTarget, result: Result<JSONValue, Error>?) {
    let rows = scope.rows
    rows.section("Issue trackers")
    guard let result else {
      rows.item("Loading…", icon: "")
      return
    }
    guard let response = try? result.get() else {
      rows.item("Could not load issue trackers", icon: "", controls: [sourceRefresh(rows, label: "Retry")])
      return
    }
    let trackers = response.fields["trackers"]?.elements ?? []
    let accounts = response.fields["accounts"]?.elements ?? []
    let capabilities = scope.configs[host.id]?.environment?["capabilities"]?.fields ?? [:]
    let canAddAccounts = capabilities["issueTrackerAccounts"] == .bool(true)
    let bindings = (response.fields["bindings"]?.fields ?? [:])
      .merging(response.fields["accountBindings"]?.fields ?? [:]) { _, account in account }
    let ordered = trackers.flatMap { row in [row] + accounts.filter { $0.fields["tracker"] == row.fields["tracker"] } }
    for value in ordered {
      let tracker = value.fields
      guard let kind = tracker["tracker"]?.string, let title = tracker["displayName"]?.string else { continue }
      let accountID = tracker["accountId"]?.string
      let key = host.id + ":tracker:" + kind + ":" + (accountID ?? "")
      let account = tracker["account"]?.string
      let connected = tracker["connected"] == .bool(true)
      let credential = tracker["credential"]?.fields ?? [:]
      let label = credential["label"]?.string ?? "API token"
      let linked = bindings.values.filter {
        $0.fields["tracker"]?.string == kind && $0.fields["accountId"]?.string == accountID
      }.count
      let summary: String
      if !connected {
        let credentialName = label.split(separator: " ").map { word in
          word == word.uppercased() ? String(word) : word.lowercased()
        }.joined(separator: " ")
        summary = "Not connected. Add your \(credentialName) to list its issues."
      } else if let account {
        let noun = tracker["scopeNoun"]?.string ?? "project"
        summary = linked == 0
          ? "Connected as \(account) · no projects linked yet. Link one to a \(title) \(noun) to list its issues."
          : "Connected as \(account) · \(linked) \(linked == 1 ? "project" : "projects") linked"
      } else {
        summary = tracker["detail"]?.string ?? "The saved credential was rejected."
      }
      let open = sourceControl.expanded.contains(key)
      let expand = sourceDisclosure("", open: open) { [weak self, weak rows] in
        guard let self, let rows else { return }
        toggleSourceDisclosure(key, rows: rows)
      }
      expand.setAccessibilityLabel("Toggle \(title) details")
      rows.item(title, summary, icon: "", image: sourceMark(kind, ready: connected && account != nil), controls: [expand],
        stateColor: workspace.s.muted.withAlphaComponent(0.8),
        headingDetail: tracker["workspace"]?.string, badge: connected && account == nil ? "Credential rejected" : nil)
      guard open else { continue }
      let editable = host.permissions.contains("settings:write")
      let edit = rows.action(connected ? "Edit" : "Connect", for: title) { [weak self, weak rows] in
        guard let self, let rows else { return }
        editSourceTracker(rows, host: host, tracker: tracker, adding: false)
      }
      edit.isEnabled = editable
      var controls: [NSView] = [edit]
      if connected {
        let clear = rows.action("Disconnect", for: title, destructive: true) { [weak self, weak rows] in
          guard let self, let rows else { return }
          confirm("Disconnect \(title)?", message: "Projects bound to this account will be unbound.", action: "Disconnect") {
            guard let server = host.host else { return }
            var input: [String: JSONValue] = ["tracker": .string(kind), "token": .null]
            input["accountId"] = accountID.map(JSONValue.string)
            self.sourceMutation(rows) { _ = try await server.projectSettingsRequest("issueTrackers.connect", input) }
          }
        }
        clear.isEnabled = editable
        controls.append(clear)
      }
      let url = sourceWebURL(credential["helpUrl"]?.string)
      rows.item(label, url == nil ? "Stored on the server." : "Stored on the server. Create one", icon: "",
        controls: controls, link: url.map { ("Create one", $0) })
      if connected, account != nil {
        sourceIssueBindings(rows, host: host, tracker: tracker, bindings: bindings)
      }
      if canAddAccounts && accountID == nil && (connected || accounts.contains { $0.fields["tracker"] == .string(kind) }) {
        let add = rows.action("Add account", for: title) { [weak self, weak rows] in
          guard let self, let rows else { return }
          editSourceTracker(rows, host: host, tracker: tracker, adding: true)
        }
        add.isEnabled = editable
        rows.item("Another account", "Connect a second \(title) workspace or user.", icon: "", controls: [add])
      }
    }
  }

  private func editSourceTracker(_ rows: SettingsRows, host: SourceTarget, tracker: [String: JSONValue], adding: Bool) {
    guard let server = host.host, let kind = tracker["tracker"]?.string, let window else { return }
    let credential = tracker["credential"]?.fields ?? [:]
    let form = SettingsForm(title: adding ? "Another account" : tracker["displayName"]?.string ?? kind, verb: "Connect")
    let inputs = (credential["fields"]?.elements ?? []).compactMap { field -> (String, String, NSTextField)? in
      guard let key = field.fields["key"]?.string, let label = field.fields["label"]?.string else { return nil }
      let input = form.field(label, value: adding ? "" : tracker["fields"]?.fields[key]?.string ?? "")
      input.placeholderString = field.fields["placeholder"]?.string
      return (key, label, input)
    }
    let secret = NSSecureTextField()
    let label = credential["label"]?.string ?? "API token"
    secret.setAccessibilityLabel(label)
    form.add(label, secret, height: 26)
    form.present(on: window) {
      let token = secret.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !token.isEmpty else { return "Enter the \(label.lowercased()) first." }
      var fields: [String: JSONValue] = [:]
      for (key, label, field) in inputs {
        let value = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty else { return "Enter the \(label.lowercased()) first." }
        fields[key] = .string(value)
      }
      var input: [String: JSONValue] = ["tracker": .string(kind), "token": .string(token)]
      if adding { input["addAccount"] = .bool(true) }
      else { input["accountId"] = tracker["accountId"] }
      if !fields.isEmpty { input["fields"] = .object(fields) }
      self.sourceMutation(rows) { _ = try await server.projectSettingsRequest("issueTrackers.connect", input) }
      return nil
    }
  }

  private func sourceIssueBindings(
    _ rows: SettingsRows, host: SourceTarget, tracker: [String: JSONValue], bindings: [String: JSONValue]
  ) {
    guard let server = host.host, let kind = tracker["tracker"]?.string else { return }
    let title = tracker["displayName"]?.string ?? kind
    let noun = tracker["scopeNoun"]?.string ?? "project"
    let scopes = (tracker["scopes"]?.elements ?? []).compactMap { scope -> (String, String)? in
      guard let key = scope.fields["key"]?.string, let name = scope.fields["name"]?.string else { return nil }
      return (key, name)
    }
    let account = tracker["accountId"]?.string
    let hasBindings = bindings.values.contains { $0.fields["tracker"]?.string == kind && $0.fields["accountId"]?.string == account }
    guard !host.shell.projects.isEmpty, !scopes.isEmpty || hasBindings else { return }
    rows.item("Projects",
      "Pick one or more \(title) \(noun)s for each project. Their issues list beside the repository's own, and agents file new issues in the first one unless asked for another.", icon: "")
    for project in host.shell.projects {
      let binding = bindings[project.id]?.fields ?? [:]
      let bound = binding["tracker"]?.string == kind && binding["accountId"]?.string == account
      let primary = bound ? binding["scope"]?.string : nil
      let selected = primary.map { [$0] + (binding["additionalScopes"]?.elements.compactMap(\.string) ?? []) } ?? []
      let button = rows.action(selected.isEmpty ? "Not bound" : "\(selected.count) selected", for: project.name) { [weak self, weak rows] in
        guard let self, let rows, let window else { return }
        let form = SettingsForm(title: "\(title) \(noun) for \(project.name)")
        let names = Dictionary(scopes, uniquingKeysWith: { first, _ in first })
        let keys = scopes.map(\.0) + selected.filter { names[$0] == nil }
        let view = NSScrollView()
        let document = Surface()
        let checks = keys.enumerated().map { index, key in
          let check = NSButton(checkboxWithTitle: names[key] ?? key, target: nil, action: nil)
          check.state = selected.contains(key) ? .on : .off
          document.put(check, 0, CGFloat(index) * 25, 370, 25)
          return check
        }
        document.frame.size = NSSize(width: 370, height: CGFloat(checks.count) * 25)
        view.documentView = document
        view.hasVerticalScroller = true
        form.block(view, height: min(250, document.frame.height))
        form.present(on: window) {
          let checked = zip(keys, checks).compactMap { $1.state == .on ? $0 : nil }
          guard checked.count <= 251 else { return "Choose up to 251 scopes." }
          let input = SourceControlSettingsValues.binding(project: project.id, tracker: kind,
            account: account, existing: selected, selected: checked)
          self.sourceMutation(rows) { try await server.bindSourceIssueProject(input) }
          return nil
        }
      }
      button.isEnabled = host.permissions.contains("settings:write")
      rows.item(project.name, selected.compactMap { key in scopes.first { $0.0 == key }?.1 ?? key }.joined(separator: ", "),
        icon: "", controls: [button])
    }
  }
}
