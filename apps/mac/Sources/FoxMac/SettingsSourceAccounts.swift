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
    let token = fields["tokens"]?.fields["github.com"]
    let overridden = token != nil && token != .null && token != .string("")
    let revealKey = target.id + ":github-sign-in-account"
    let revealed = sourceControl.expanded.contains(revealKey)
    var controls = [button]
    var summary = "A far higher GitHub API rate limit than a personal token or gh login."
    if signedIn {
      summary = overridden ? "Signed in, but the token saved below is used while it can be read."
        : account.map { "Signed in as " + (revealed ? $0 : "••••••") } ?? "Signed in"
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
          if let url = self?.sourceWebURL(url) { NSWorkspace.shared.open(url) }
        }
      })
    }
  }

  private func startSourceGitHubSignIn(_ rows: SettingsRows, target: SourceTarget) {
    guard let host = target.host, let window, window.attachedSheet == nil else { return }
    let generation = hostGeneration
    let position = rows.contentView.bounds.minY
    let input: [String: JSONValue] = ["provider": .string("github"), "host": .string("github.com")]
    let alert = NSAlert()
    alert.messageText = "Sign in with GitHub"
    alert.informativeText = "Starting…"
    alert.addButton(withTitle: "Copy code & open GitHub").isEnabled = false
    alert.addButton(withTitle: "Copy code").isEnabled = false
    alert.addButton(withTitle: "Cancel")
    var prompt: GitHubSignIn?
    var wait: Task<Void, Never>?
    let flow = Task { [weak self] in
      do {
        let result = try await host.projectSettingsRequest("sourceControl.signInStart", input)
        guard let self, let decoded = result.decode(GitHubSignIn.self),
          let url = sourceWebURL(decoded.verificationUri), ["github.com", "www.github.com"].contains(url.host),
          !Task.isCancelled else {
          try? await host.cancelSourceSignIn(input)
          return
        }
        prompt = decoded
        let expires = Date(timeIntervalSince1970: decoded.expiresAt / 1_000)
        let expiry = expires.formatted(date: .omitted, time: .shortened)
        alert.informativeText = decoded.userCode + "\nApprove the app on GitHub to finish signing in."
          + "\nWaiting for approval · code expires at " + expiry
        alert.buttons[0].isEnabled = true
        alert.buttons[1].isEnabled = true
        alert.layout()
        wait = Task { [weak self] in
          do {
            try await host.waitForSourceSignIn(input, expiresAt: expires)
            guard !Task.isCancelled else { return }
            if let sheet = window.attachedSheet, sheet == alert.window { window.endSheet(sheet, returnCode: .OK) }
            guard let self, hostGeneration == generation else { return }
            reloadSourceControl(position)
          } catch {
            guard !Task.isCancelled else { return }
            alert.informativeText = "Could not sign in. Close this dialog to try again."
            alert.buttons[0].isEnabled = false
            alert.buttons[1].isEnabled = false
            alert.layout()
          }
        }
      } catch {
        guard !Task.isCancelled else { return }
        alert.informativeText = "Could not start sign-in. Close this dialog to try again."
        alert.layout()
      }
    }
    func present() {
      alert.beginSheetModal(for: window) { [weak self] response in
        if (response == .alertFirstButtonReturn || response == .alertSecondButtonReturn), let prompt {
          NSPasteboard.general.clearContents()
          NSPasteboard.general.setString(prompt.userCode, forType: .string)
          if response == .alertFirstButtonReturn, let url = self?.sourceWebURL(prompt.verificationUri) {
            NSWorkspace.shared.open(url)
          }
          present()
        } else if response != .OK {
          flow.cancel()
          wait?.cancel()
          Task { try? await host.cancelSourceSignIn(input) }
        }
      }
    }
    present()
  }

  func sourceHostAccounts(_ rows: SettingsRows, target: SourceTarget, label: String, kind: String,
    login: SourceHostLogin, auth: [String: JSONValue], config: [String: JSONValue], writable: Bool) {
    let hosts = config["hosts"]?.fields ?? [:]
    let accounts = (auth["accounts"]?.elements ?? []).map(\.fields)
    let groups = Dictionary(grouping: accounts) { $0["host"]?.string?.lowercased() ?? login.domain }
    let known = Set(hosts.keys).union(groups.keys).sorted()
    guard !known.isEmpty else {
      let command = kind == "github" ? "gh auth login" : "src auth login --web"
      rows.item("Sign in with \(command) on the server host, then rescan to choose accounts here.",
        icon: "", multilineTitle: true)
      return
    }
    let revealKey = target.id + ":accounts:" + kind
    let revealed = sourceControl.expanded.contains(revealKey)
    let reveal = rows.action(revealed ? "Hide accounts" : "Reveal accounts", for: label) { [weak self, weak rows] in
      guard let self, let rows else { return }
      toggleSourceDisclosure(revealKey, rows: rows)
    }
    rows.item("Accounts", "Choose which \(login.cli) login each \(label) host uses, or turn a host off.", icon: "", controls: [reveal])
    for domain in known {
      let entries = groups[domain] ?? []
      let available = entries.filter { $0["authenticated"] == .bool(true) }.compactMap { $0["account"]?.string }
      let state = hosts[domain]?.fields ?? [:]
      let enabled = state["enabled"] != .bool(false)
      let pinned = state["account"]?.string
      let environment = entries.first { $0["environmentVariable"]?.string != nil }?["environmentVariable"]?.string
      func save(_ patch: [String: JSONValue]) {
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
      let toggle = SettingsSwitch("Use \(label) on \(domain)", on: enabled, enabled: writable) { save(["enabled": .bool($0)]) }
      let signedInAs = available.count == 1 ? "Signed in as " + (revealed ? available[0] : "••••••") : ""
      rows.item(domain, signedInAs,
        icon: "", controls: [toggle])
      if available.count > 1 {
        sourceAccountPicker(rows, title: kind == "github" ? "Default account" : "Account",
          defaultTitle: "Active \(login.cli) account", accounts: available, current: pinned,
          enabled: enabled && writable, revealed: revealed, showStale: false) { value in save(["account": value ?? .null]) }
      }
      if let pinned, !available.contains(pinned) {
        let active = rows.action("Use active login", for: label) { save(["account": .null]) }
        active.isEnabled = writable
        rows.item("The chosen login is no longer signed in, so the active \(login.cli) login is used.",
          icon: "", controls: [active], multilineTitle: true)
      }
      for entry in entries where entry["authenticated"] != .bool(true) {
        let name = revealed ? entry["account"]?.string ?? "Account" : "••••••"
        let problem = entry["error"]?.string ?? "\(login.cli) reports this login as invalid."
        rows.item(name + " can't be used: " + problem, icon: "", multilineTitle: true)
      }
      if let environment {
        rows.item("\(environment) is set on the server, so it overrides this choice until it is unset.",
          icon: "", multilineTitle: true)
      }
      let hasRules = !(state["owners"]?.fields ?? [:]).isEmpty || !(state["repositories"]?.fields ?? [:]).isEmpty
      if kind == "github", available.count > 1 || hasRules {
        for (field, heading) in [("owners", "Repository owners"), ("repositories", "Repositories")] {
          let rules = state[field]?.fields ?? [:]
          for name in rules.keys.sorted() {
            sourceAccountPicker(rows, title: name, defaultTitle: "Default account", accounts: available,
              current: rules[name]?.string, enabled: enabled && writable, revealed: revealed) { value in
                var updated = rules
                updated[name] = value
                save([field: .object(updated)])
              }
          }
          let add = rows.action("Add override", for: heading) { [weak self] in
            guard let self, let window else { return }
            let form = SettingsForm(title: heading)
            let input = form.field(field == "owners" ? "Repository owner" : "Repository")
            let names = revealed ? available : available.indices.map { "Account \($0 + 1)" }
            let picker = Choice("Account", names, names[0]) { _ in }
            form.add("Account", picker, height: 28)
            form.present(on: window) {
              let name = input.stringValue.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
              guard !name.isEmpty else { return "Enter a name first." }
              var updated = rules
              updated[name] = .string(available[picker.indexOfSelectedItem])
              save([field: .object(updated)])
              return nil
            }
          }
          add.isEnabled = enabled && writable && !available.isEmpty
          rows.item(heading, icon: "", controls: [add])
        }
      }
    }
  }

  private func sourceAccountPicker(_ rows: SettingsRows, title: String, defaultTitle: String, accounts: [String],
    current: String?, enabled: Bool, revealed: Bool, showStale: Bool = true, change: @escaping (JSONValue?) -> Void) {
    let labels = distinctDisplayNames([defaultTitle] + (revealed ? accounts : accounts.indices.map { "Account \($0 + 1)" }))
    let index = accounts.firstIndex { $0 == current }.map { $0 + 1 } ?? 0
    let choice = SourceSettingsChoice(title, labels, labels[index], width: 224) { selected in
      guard let index = labels.firstIndex(of: selected) else { return }
      change(index == 0 ? nil : .string(accounts[index - 1]))
    }
    choice.isEnabled = enabled && !accounts.isEmpty
    let stale = showStale && current != nil && index == 0
    var controls: [NSView] = [choice]
    if stale {
      let clear = rows.action("Clear override", for: title) { change(nil) }
      clear.isEnabled = enabled
      controls.insert(clear, at: 0)
    }
    rows.item(title, stale ? "The chosen login is no longer signed in, so the default account is used." : "",
      icon: "", controls: controls)
  }

  func sourceProjectAccounts(_ scope: SourceControlScope, target: SourceTarget, discovery: JSONValue) {
    guard scope.group != nil,
      let github = discovery.fields["sourceControlProviders"]?.elements.first(where: { $0.fields["kind"] == .string("github") }),
      let config = scope.configs[target.id] else { return }
    let hosts = config.settings["sourceControlHosts"]?.fields["github"]?.fields["hosts"]?.fields ?? [:]
    let accounts = github.fields["auth"]?.fields["accounts"]?.elements ?? []
    let selected = Set(scope.projects(target))
    for project in target.shell.projects where selected.contains(project.id) {
      guard let identity = project.repositoryKey?.split(separator: "/", maxSplits: 1),
        identity.count == 2 else { continue }
      let domain = String(identity[0]), repository = identity[1].lowercased()
      let available = accounts.filter {
        $0.fields["host"]?.string == domain && $0.fields["authenticated"] == .bool(true)
      }.compactMap { $0.fields["account"]?.string }
      let state = hosts[domain]?.fields ?? [:]
      let rules = state["repositories"]?.fields ?? [:]
      let current = rules[repository]?.string
      guard available.count > 1 || current != nil else { continue }
      sourceAccountPicker(scope.rows, title: "GitHub account", defaultTitle: "Default", accounts: available,
        current: current, enabled: target.permissions.contains("settings:write")
          && state["enabled"] != .bool(false) && config.managedPolicy?.locks("sourceControlHosts.github") != true,
        revealed: false) { value in
          var rules = rules
          rules[repository] = value
          var state = state
          state["repositories"] = .object(rules)
          var hosts = hosts
          hosts[domain] = .object(state)
          self.patchSourceHost(scope.rows, target, "github", ["hosts": .object(hosts)])
        }
    }
  }
}
