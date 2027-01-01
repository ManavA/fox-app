import AppKit
import FoxKit

extension Settings {
  func sourceAppSignIn(_ rows: SettingsRows, target: SourceTarget, fields: [String: JSONValue],
    account: String?, writable: Bool
  ) {
    let signIns = fields["signIns"]?.fields ?? [:]
    let signedIn = signIns["github.com"] != nil && signIns["github.com"] != .string("")
    let button = rows.action(signedIn ? "Sign out" : "Sign in with GitHub", for: "T3 Code for GitHub") { [weak self, weak rows] in
      guard let self, let rows else { return }
      if signedIn {
        var values = signIns
        values["github.com"] = .string("")
        patchSourceHost(rows, target, "github", ["signIns": .object(values)])
      } else {
        startSourceGitHubSignIn(rows, target: target)
      }
    }
    button.isEnabled = writable
    #if !FOX_STORE
      if let server = target.host as? RemoteServer, sourceSignInLeft(rows, server, writable: writable) { return }
    #endif
    let token = fields["tokens"]?.fields["github.com"]
    let overridden = token != nil && token != .null && token != .string("")
    let revealKey = target.id + ":github-sign-in-account"
    let revealed = sourceControl.expanded.contains(revealKey)
    var controls = [button]
    var summary = "A far higher GitHub API rate limit than a personal token or gh login."
    if signedIn {
      summary = overridden ? "Signed in, but the token saved below is used while it can be read."
        : account.map { NativeStrings.format("Signed in as %@", revealed ? $0 : "••••••") } ?? "Signed in"
      if account != nil, !overridden {
        controls.insert(rows.action(revealed ? "Hide account" : "Show account", for: "GitHub") { [weak self, weak rows] in
          guard let self, let rows else { return }
          toggleSourceDisclosure(revealKey, rows: rows)
        }, at: 0)
      }
    }
    rows.item("T3 Code for GitHub", summary, icon: "", image: sourceMark("github", ready: signedIn), controls: controls)
    if signedIn {
      let links = [("Install on an organization", "https://github.com/apps/t3-code-for-github/installations/new"),
        ("Manage on GitHub", "https://github.com/settings/apps/authorizations")]
      rows.item("Reaches repositories in accounts and organizations that installed the app.", icon: "", controls: links.map { label, url in
        rows.action(label, for: "T3 Code for GitHub") { [weak self] in
          if let url = self?.sourceWebURL(url) { Outside.open(url) }
        }
      })
    }
  }

  #if !FOX_STORE
    /// A sign-in that was started on the first-start page and still waits. It ends here too.
    func sourceSignInLeft(_ rows: SettingsRows, _ server: RemoteServer, writable: Bool) -> Bool {
      guard let setup = agentSetup(server), setup.model.checks[AgentSetupModel.github] == .browser else { return false }
      let row = SetupRow(github: setup.model.github)
      let cancel = rows.action("Cancel", for: "T3 Code for GitHub") { setup.model.cancelWaiting(row) }
      let details = rows.action("Details…", for: "T3 Code for GitHub") { setup.manage(row, github: setup.model.github) }
      cancel.isEnabled = writable
      details.isEnabled = writable
      rows.item("T3 Code for GitHub", checkNote(server, row.id) ?? "", icon: "", image: sourceMark("github", ready: false), controls: [cancel, details])
      return true
    }
  #endif

  private func startSourceGitHubSignIn(_ rows: SettingsRows, target: SourceTarget) {
    guard let host = target.host, let window, window.attachedSheet == nil else { return }
    let generation = hostGeneration
    let position = rows.contentView.bounds.minY
    let input: [String: JSONValue] = ["provider": .string("github"), "host": .string("github.com")]
    let dialog = GeneralDialog(workspace.s, language: workspace.p.language)
    var wait: Task<Void, Never>?
    var signedIn = false
    func show(_ text: String, code: GitHubSignIn? = nil) {
      dialog.clear()
      dialog.icon("person.badge.key", .blue)
      dialog.note("Sign in with GitHub", heading: true)
      if let code { dialog.note(code.userCode, heading: true).isSelectable = true }
      dialog.note(text)
      dialog.button("Cancel", footer: true) { [weak dialog] in dialog?.close() }
      if let code {
        let copy = {
          NSPasteboard.general.clearContents()
          NSPasteboard.general.setString(code.userCode, forType: .string)
        }
        dialog.button("Copy code", footer: true, copy)
        dialog.button("Copy code & open GitHub", primary: true, footer: true) { [weak self] in
          copy()
          if let url = self?.sourceWebURL(code.verificationUri) { Outside.open(url) }
        }
      }
      dialog.layout()
    }
    show("Starting…")
    let flow = Task { [weak self] in
      do {
        let result = try await host.projectSettingsRequest("sourceControl.signInStart", input)
        guard let self, let decoded = result.decode(GitHubSignIn.self),
          let url = sourceWebURL(decoded.verificationUri), ["github.com", "www.github.com"].contains(url.host),
          !Task.isCancelled else {
          try? await host.cancelSourceSignIn(input)
          return
        }
        let expires = Date(timeIntervalSince1970: decoded.expiresAt / 1_000)
        show(NativeStrings.text("Approve the app on GitHub to finish signing in.") + "\n"
          + NativeStrings.format("The code expires at %@.", settingsMoment(expires, day: .omitted)), code: decoded)
        wait = Task { [weak self] in
          do {
            try await host.waitForSourceSignIn(input, expiresAt: expires)
            guard !Task.isCancelled else { return }
            signedIn = true
            dialog.close()
            guard let self, hostGeneration == generation else { return }
            reloadSourceControl(position)
          } catch {
            guard !Task.isCancelled else { return }
            show("Could not sign in. Close this dialog to try again.")
          }
        }
      } catch {
        guard !Task.isCancelled else { return }
        show("Could not start sign-in. Close this dialog to try again.")
      }
    }
    dialog.present(on: window) {
      guard !signedIn else { return }
      flow.cancel()
      wait?.cancel()
      Task { try? await host.cancelSourceSignIn(input) }
    }
  }

  func sourceHostAccounts(_ rows: SettingsRows, target: SourceTarget, label: String, kind: String,
    login: SourceHostLogin, auth: [String: JSONValue], config: [String: JSONValue], writable: Bool) {
    let hosts = config["hosts"]?.fields ?? [:]
    let accounts = (auth["accounts"]?.elements ?? []).map(\.fields)
    let groups = Dictionary(grouping: accounts) { $0["host"]?.string?.lowercased() ?? login.domain }
    let known = Set(hosts.keys).union(groups.keys).sorted()
    guard !known.isEmpty else {
      let command = kind == "github" ? "gh auth login" : "src auth login --web"
      rows.item(NativeStrings.format("Sign in with %@ on the server host, then rescan to choose accounts here.", command),
        icon: "", multilineTitle: true)
      return
    }
    let revealKey = target.id + ":accounts:" + kind
    let revealed = sourceControl.expanded.contains(revealKey)
    let reveal = rows.action(revealed ? "Hide accounts" : "Reveal accounts", for: label) { [weak self, weak rows] in
      guard let self, let rows else { return }
      toggleSourceDisclosure(revealKey, rows: rows)
    }
    rows.item("Accounts", NativeStrings.format("Choose which %1$@ login each %2$@ host uses, or turn a host off.", login.cli, label), icon: "", controls: [reveal])
    for domain in known {
      let entries = groups[domain] ?? []
      let available = SourceAccountRules.selectable(entries)
      let active = entries.first {
        $0["active"] == .bool(true) && $0["environmentVariable"]?.string == nil && $0["authenticated"] == .bool(true)
      }?["account"]?.string ?? available.first
      let state = hosts[domain]?.fields ?? [:]
      let enabled = state["enabled"] != .bool(false)
      let pinned = state["account"]?.string
      let environment = entries.first { $0["environmentVariable"]?.string != nil }?["environmentVariable"]?.string
      let save: ([String: JSONValue]) -> Void = { [weak self, weak rows] patch in
        guard let self, let rows else { return }
        var updated = hosts
        var changed = state.merging(patch) { _, newest in newest }
        changed = changed.filter { $0.value != .null }
        if changed["owners"]?.fields.isEmpty == true { changed["owners"] = nil }
        if changed["repositories"]?.fields.isEmpty == true { changed["repositories"] = nil }
        if changed["enabled"] != .bool(false), changed["account"] == nil,
          changed["owners"] == nil, changed["repositories"] == nil { updated[domain] = nil }
        else {
          if changed["enabled"] == nil { changed["enabled"] = .bool(true) }
          updated[domain] = .object(changed)
        }
        patchSourceHost(rows, target, kind, ["hosts": .object(updated)])
      }
      let toggle = SettingsSwitch(NativeStrings.format("Use %1$@ on %2$@", label, domain), on: enabled, enabled: writable) { save(["enabled": .bool($0)]) }
      let signedInAs = available.count == 1 ? NativeStrings.format("Signed in as %@", revealed ? available[0] : "••••••") : ""
      rows.item(domain, signedInAs,
        icon: "", controls: [toggle])
      if available.count > 1 {
        sourceAccountPicker(rows, title: kind == "github" ? "Default account" : "Account",
          defaultTitle: NativeStrings.format("Active %@ account", login.cli), accounts: available, current: pinned,
          enabled: enabled && writable, revealed: revealed, showStale: false) { value in save(["account": value ?? .null]) }
      }
      if let pinned, !available.contains(pinned) {
        let active = rows.action("Use active login", for: label) { save(["account": .null]) }
        active.isEnabled = writable
        rows.item(NativeStrings.format("The chosen login is no longer signed in, so the active %@ login is used.", login.cli),
          icon: "", controls: [active], multilineTitle: true)
      }
      for entry in entries where entry["authenticated"] != .bool(true) && entry["environmentVariable"]?.string == nil {
        let name = revealed ? entry["account"]?.string ?? "Account" : "••••••"
        let problem = entry["error"]?.string ?? NativeStrings.format("%@ reports this login as invalid.", login.cli)
        rows.item(NativeStrings.format("%1$@ can’t be used: %2$@", name, problem), icon: "", multilineTitle: true)
      }
      if let environment {
        rows.item(NativeStrings.format("%@ is set on the server, so it overrides this choice until it is unset.", environment),
          icon: "", multilineTitle: true)
      }
      let hasRules = !(state["owners"]?.fields ?? [:]).isEmpty || !(state["repositories"]?.fields ?? [:]).isEmpty
      if kind == "github", available.count > 1 || hasRules {
        let groups = [("owners", "Repository owners"), ("repositories", "Repositories")]
        let candidates = groups.map { field, title in
          (field, title, SourceAccountRules.candidates(repositories: target.shell.projects.compactMap(\.repositoryKey),
            host: domain, owners: field == "owners", rules: state[field]?.fields ?? [:]))
        }
        let add = rows.action("Add override", for: domain) {}
        add.isEnabled = enabled && writable && available.count > 1 && candidates.contains { !$0.2.isEmpty }
        add.run = { [weak add, weak rows] in
          guard let add, let rows else { return }
          let menu = NSMenu()
          menu.autoenablesItems = false
          var actions: [ActionButton] = []
          for (field, title, names) in candidates where !names.isEmpty {
            let heading = NSMenuItem(title: title, action: nil, keyEquivalent: "")
            heading.isEnabled = false
            menu.addItem(heading)
            for name in names {
              let action = rows.action(name, for: title) {
                let owner = name.split(separator: "/").first.map(String.init) ?? name
                let existing = [state["owners"]?.fields[owner]?.string, pinned, active]
                  .compactMap { $0 }.first(where: available.contains)
                guard let account = available.first(where: { $0 != existing }) else { return }
                var updated = state[field]?.fields ?? [:]
                updated[name] = .string(account)
                save([field: .object(updated)])
              }
              let item = NSMenuItem(title: name, action: #selector(ActionButton.invoke), keyEquivalent: "")
              item.target = action
              menu.addItem(item)
              actions.append(action)
            }
          }
          _ = withExtendedLifetime(actions) { menu.popUp(positioning: nil, at: NSPoint(x: 0, y: add.bounds.maxY), in: add) }
        }
        rows.item("Overrides", icon: "", controls: [add])
        for (field, _) in groups {
          let rules = state[field]?.fields ?? [:]
          for name in rules.keys.sorted() {
            sourceAccountPicker(rows, title: name, defaultTitle: "Default account", accounts: available,
              current: rules[name]?.string, enabled: enabled && writable, revealed: revealed,
              detail: field == "owners" ? "All of this owner's repositories" : "") { value in
                var updated = rules
                updated[name] = value
                save([field: .object(updated)])
              }
          }
        }
      }
    }
  }

  private func sourceAccountPicker(_ rows: SettingsRows, title: String, defaultTitle: String, accounts: [String],
    current: String?, enabled: Bool, revealed: Bool, showStale: Bool = true, canClear: Bool? = nil, leading: [NSView] = [], detail: String = "", change: @escaping (JSONValue?) -> Void) {
    let labels = distinctDisplayNames([defaultTitle] + (revealed ? accounts : accounts.indices.map { NativeStrings.format("Account %@", String($0 + 1)) }))
    let index = accounts.firstIndex { $0 == current }.map { $0 + 1 } ?? 0
    let choice = SourceSettingsChoice(title, labels, labels[index], width: 224) { selected in
      guard let index = labels.firstIndex(of: selected) else { return }
      change(index == 0 ? nil : .string(accounts[index - 1]))
    }
    choice.isEnabled = enabled && !accounts.isEmpty
    let stale = showStale && current != nil && index == 0
    var controls: [NSView] = leading + [choice]
    if stale {
      let clear = rows.action("Clear override", for: title) { change(nil) }
      clear.isEnabled = canClear ?? enabled
      controls.insert(clear, at: 0)
    }
    rows.item(title, stale ? "The chosen login is no longer signed in, so the default account is used." : detail,
      icon: "", controls: controls)
  }

  func sourceProjectAccounts(_ scope: SourceControlScope, target: SourceTarget, discovery: JSONValue) {
    guard scope.group != nil,
      let github = discovery.fields["sourceControlProviders"]?.elements.first(where: { $0.fields["kind"] == .string("github") }),
      let config = scope.configs[target.id] else { return }
    let hosts = config.settings["sourceControlHosts"]?.fields["github"]?.fields["hosts"]?.fields ?? [:]
    let accounts = (github.fields["auth"]?.fields["accounts"]?.elements ?? []).map(\.fields)
    let selected = Set(scope.projects(target))
    for project in target.shell.projects where selected.contains(project.id) {
      guard let identity = project.repositoryKey?.split(separator: "/", maxSplits: 1),
        identity.count == 2 else { continue }
      let domain = identity[0].lowercased(), repository = identity[1].lowercased()
      guard repository.contains("/") else { continue }
      let available = SourceAccountRules.selectable(accounts.filter { $0["host"]?.string?.lowercased() == domain })
      let state = hosts[domain]?.fields ?? [:]
      let rules = state["repositories"]?.fields ?? [:]
      let current = rules[repository]?.string
      guard available.count > 1 || current != nil else { continue }
      let key = target.id + ":repository-account:" + domain + "/" + repository
      let revealed = sourceControl.expanded.contains(key)
      let rows = scope.rows
      let reveal = rows.action(revealed ? "Hide GitHub accounts" : "Reveal GitHub accounts", for: repository) { [weak self, weak rows] in
        guard let self, let rows else { return }
        toggleSourceDisclosure(key, rows: rows)
      }
      let owner = repository.split(separator: "/").first.map(String.init) ?? ""
      let active = accounts.first {
        $0["host"]?.string?.lowercased() == domain && $0["environmentVariable"]?.string == nil
          && $0["active"] == .bool(true) && $0["authenticated"] == .bool(true)
      }?["account"]?.string ?? available.first
      let inherited = [state["owners"]?.fields[owner]?.string, state["account"]?.string, active]
        .compactMap { $0 }.first(where: available.contains)
      let defaultTitle = inherited.map { NativeStrings.format("Default (%@)", revealed ? $0 : "••••••") } ?? "Default"
      let writable = target.permissions.contains("settings:write")
        && config.managedPolicy?.locks("sourceControlHosts.github") != true
      sourceAccountPicker(rows, title: "GitHub account", defaultTitle: defaultTitle, accounts: available,
        current: current, enabled: writable && state["enabled"] != .bool(false),
        revealed: revealed, canClear: writable, leading: [reveal], detail: repository + " · " + target.label) { [weak self, weak rows] value in
          guard let self, let rows else { return }
          var rules = rules
          rules[repository] = value
          var state = state
          state["repositories"] = .object(rules)
          var hosts = hosts
          if rules.isEmpty { state["repositories"] = nil }
          if state["enabled"] != .bool(false) && state["account"] == nil && state["owners"]?.fields.isEmpty != false && rules.isEmpty {
            hosts[domain] = nil
          } else {
            state["enabled"] = state["enabled"] ?? .bool(true)
            hosts[domain] = .object(state)
          }
          patchSourceHost(rows, target, "github", ["hosts": .object(hosts)])
        }
      return
    }
  }
}


enum SourceAccountRules {
  static func selectable(_ entries: [[String: JSONValue]]) -> [String] {
    entries.filter { $0["environmentVariable"]?.string == nil && $0["authenticated"] == .bool(true) }
      .compactMap { $0["account"]?.string }
  }

  static func candidates(repositories: [String], host: String, owners: Bool, rules: [String: JSONValue]) -> [String] {
    let names = repositories.compactMap { key -> String? in
      let parts = key.lowercased().split(separator: "/")
      guard parts.count == 3, parts[0] == host else { return nil }
      let name = owners ? String(parts[1]) : parts.dropFirst().joined(separator: "/")
      return rules[name] == nil ? name : nil
    }
    return Set(names).sorted { $0.localizedStandardCompare($1) == .orderedAscending }
  }
}
