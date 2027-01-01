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
    let response: JSONValue
    do { response = try result.get() } catch {
      rows.item("Could not load issue trackers", settingsRefusal(error), icon: "", controls: [sourceRefresh(rows, label: "Retry")])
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
        summary = NativeStrings.format("Not connected. To list its issues, add: %@.", NativeStrings.text(label))
      } else if let account {
        let noun = tracker["scopeNoun"]?.string ?? "project"
        summary = linked == 0
          ? NativeStrings.format("Connected as %1$@. Link a project to a %2$@ to list its issues.", account, title + " " + noun)
          : NativeStrings.format("Connected as %1$@. Linked projects: %2$@.", account, String(linked))
      } else {
        summary = tracker["detail"]?.string ?? "The saved credential was rejected."
      }
      let open = sourceControl.expanded.contains(key)
      let expand = sourceDisclosure("", open: open) { [weak self, weak rows] in
        guard let self, let rows else { return }
        toggleSourceDisclosure(key, rows: rows)
      }
      expand.setAccessibilityLabel(NativeStrings.format("Toggle %@ details", title))
      rows.item(title, summary, icon: "", image: sourceMark(kind, ready: connected && account != nil), controls: [expand],
        stateColor: workspace.s.muted.withAlphaComponent(0.8),
        headingDetail: tracker["workspace"]?.string, badge: connected && account == nil ? "Credential rejected" : nil)
      guard open else { continue }
      sourceTrackerCredentials(rows, host: host, tracker: tracker, key: key, adding: false)
      if connected, account != nil {
        sourceIssueBindings(rows, host: host, tracker: tracker, bindings: bindings)
      }
      if canAddAccounts && accountID == nil && (connected || accounts.contains { $0.fields["tracker"] == .string(kind) }) {
        let addKey = key + ":add"
        if sourceControl.expanded.contains(addKey) {
          sourceTrackerCredentials(rows, host: host, tracker: tracker, key: addKey, adding: true)
        } else {
          let add = rows.action("Add account", for: title) { [weak self, weak rows] in
            guard let self, let rows else { return }
            toggleSourceDisclosure(addKey, rows: rows)
          }
          add.isEnabled = host.permissions.contains("settings:write")
          rows.item("Another account", NativeStrings.format("Connect a second %@ workspace or user.", title), icon: "", controls: [add])
        }
      }
    }
  }

  private func sourceTrackerCredentials(
    _ rows: SettingsRows, host: SourceTarget, tracker: [String: JSONValue], key: String, adding: Bool
  ) {
    guard let server = host.host, let kind = tracker["tracker"]?.string else { return }
    let credential = tracker["credential"]?.fields ?? [:]
    let title = tracker["displayName"]?.string ?? kind
    let connected = !adding && tracker["connected"] == .bool(true)
    let editable = host.permissions.contains("settings:write")
    let label = credential["label"]?.string ?? "API token"
    let draft = sourceControl.trackerDrafts[key] ?? SourceTrackerDraft()
    sourceControl.trackerDrafts[key] = draft
    var inputs: [(key: String, label: String, field: NSTextField)] = []
    for field in credential["fields"]?.elements ?? [] {
      guard let name = field.fields["key"]?.string, let title = field.fields["label"]?.string else { continue }
      let input = draft.fields[name] ?? NSTextField()
      if draft.fields[name] == nil {
        input.stringValue = adding ? "" : tracker["fields"]?.fields[name]?.string ?? ""
        draft.fields[name] = input
      }
      input.placeholderString = field.fields["placeholder"]?.string
      configureSourceField(input, title, enabled: editable)
      inputs.append((name, title, input))
      rows.item(title, icon: "", controls: [input])
    }
    let secret = draft.token
    configureSourceField(secret, label, enabled: editable)
    secret.placeholderString = connected ? "Saved, type to replace" : "Not set"
    let status = draft.status
    status.textColor = workspace.s.red
    status.font = workspace.s.font(-2)
    status.lineBreakMode = .byWordWrapping
    status.maximumNumberOfLines = 0
    var controls: [NSControl] = [secret]
    let submit: (String?, SettingsRows) -> Void = { [weak self] token, rows in
      guard let self, editable else { return }
      let values = inputs.map { (key: $0.key, label: $0.label,
        value: $0.field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)) }
      if let token {
        guard !token.isEmpty else { return }
        if let missing = values.first(where: { $0.value.isEmpty }) {
          status.stringValue = NativeStrings.format("Enter this first: %@.", NativeStrings.text(missing.label))
          rows.needsLayout = true
          return
        }
      }
      var input: [String: JSONValue] = ["tracker": .string(kind), "token": token.map(JSONValue.string) ?? .null]
      if adding { input["addAccount"] = .bool(true) }
      else { input["accountId"] = tracker["accountId"] }
      if token != nil, !values.isEmpty {
        input["fields"] = .object(Dictionary(uniqueKeysWithValues: values.map { ($0.key, .string($0.value)) }))
      }
      sourceInlineMutation(rows, controls: inputs.map(\.field) + [secret], status: status, run: {
        _ = try await server.projectSettingsRequest("issueTrackers.connect", input)
      }, failure: { error in
        guard case FoxClientError.rejected(let detail) = error, detail != "RPC" else { return "The request failed." }
        return values.map(\.value).filter { !$0.isEmpty }.reduce(
          token.map { detail.replacingOccurrences(of: $0, with: "••••••") } ?? detail
        ) { $0.replacingOccurrences(of: $1, with: "••••••") }
      }, saved: { [weak self] in
        guard let self else { return }
        self.sourceControl.trackerDrafts[key] = nil
        if adding { self.sourceControl.expanded.remove(key) }
      })
    }
    let save = rows.action("Save", for: title + " " + label) { [weak rows] in
      guard let rows else { return }
      submit(secret.stringValue.trimmingCharacters(in: .whitespacesAndNewlines), rows)
    }
    secret.target = save
    secret.action = #selector(ActionButton.invoke)
    (secret.cell as? NSTextFieldCell)?.sendsActionOnEndEditing = true
    save.isEnabled = editable
    controls.append(save)
    if connected {
      let clear = rows.action("Disconnect", for: title, destructive: true) { [weak rows] in
        if let rows { submit(nil, rows) }
      }
      clear.isEnabled = editable
      controls.append(clear)
    }
    let url = adding ? nil : sourceWebURL(credential["helpUrl"]?.string)
    let detail = adding ? NativeStrings.format("For the new %@ account.", title) : url == nil ? "Stored on the server." : "Stored on the server. Create one"
    rows.item(label, detail, icon: "", controls: controls, link: url.map { ("Create one", $0) }, liveStatus: status)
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
      NativeStrings.format("For each project, pick where its %@ issues come from. They list beside the repository’s own. Agents file new issues in the first place you pick.", title), icon: "")
    for project in host.shell.projects {
      let binding = bindings[project.id]?.fields ?? [:]
      let bound = binding["tracker"]?.string == kind && binding["accountId"]?.string == account
      let primary = bound ? binding["scope"]?.string : nil
      let selected = primary.map { [$0] + (binding["additionalScopes"]?.elements.compactMap(\.string) ?? []) } ?? []
      let names = Dictionary(scopes, uniquingKeysWith: { first, _ in first })
      let keys = scopes.map(\.0) + selected.filter { names[$0] == nil }
      let summary = selected.map { names[$0] ?? $0 }.joined(separator: ", ")
      let button = rows.action(summary.isEmpty ? "Not bound" : summary, for: project.name) {}
      button.setAccessibilityLabel("\(title) \(noun) for \(project.name)")
      button.isEnabled = host.permissions.contains("settings:write")
      button.run = { [weak self, weak rows, weak button] in
        guard let self, let rows, let button else { return }
        let menu = NSMenu()
        menu.autoenablesItems = false
        let actions = keys.map { key in
          let action = rows.action("\(names[key] ?? key) (\(key))", for: project.name) { [weak self, weak rows] in
            guard let self, let rows else { return }
            let next = selected.contains(key) ? selected.filter { $0 != key } : selected + [key]
            let input = SourceControlSettingsValues.binding(project: project.id, tracker: kind,
              account: account, existing: selected, selected: next)
            self.sourceMutation(rows) { try await server.bindSourceIssueProject(input) }
          }
          let item = NSMenuItem(title: action.title, action: #selector(ActionButton.invoke), keyEquivalent: "")
          item.target = action
          item.state = selected.contains(key) ? .on : .off
          item.isEnabled = selected.contains(key) || selected.count < 251
          menu.addItem(item)
          return action
        }
        _ = withExtendedLifetime(actions) { menu.popUp(positioning: nil, at: NSPoint(x: 0, y: button.bounds.maxY), in: button) }
      }
      rows.item(project.name, icon: "", controls: [button])
    }
  }
}

@MainActor
final class SourceTrackerDraft {
  var fields: [String: NSTextField] = [:]
  let token = NSSecureTextField()
  let status = MaskingLabel(labelWithString: "")
}
