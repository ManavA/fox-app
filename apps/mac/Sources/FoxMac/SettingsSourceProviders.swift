import AppKit
import FoxKit

extension Settings {
  func toggleSourceDisclosure(_ key: String, rows: SettingsRows) {
    if sourceControl.expanded.remove(key) == nil { sourceControl.expanded.insert(key) }
    sourceControl.position = rows.contentView.bounds.minY
    sourceControl.redraw?()
  }

  func sourceMark(_ kind: String, ready: Bool) -> NSImage {
    let style = workspace.s
    let file = kind == "bitbucket-data-center" ? "bitbucket" : kind
    let url = Bundle.module.url(forResource: file, withExtension: "svg", subdirectory: "ProjectArtwork/SourceControl")
    let art = url.flatMap(NSImage.init(contentsOf:))
    let template = ["github", "cursor-origin", "tanstack-source", "linear", "jira"].contains(kind)
    return NSImage(size: NSSize(width: 22, height: 22), flipped: false) { _ in
      let rect = NSRect(x: 3, y: 1, width: 18, height: 18)
      art?.draw(in: rect)
      if template, art != nil {
        style.text.withAlphaComponent(0.80).setFill()
        rect.fill(using: .sourceIn)
      }
      style.panel.setFill()
      NSBezierPath(ovalIn: NSRect(x: 0, y: 12, width: 11, height: 11)).fill()
      (ready ? style.green : style.muted.withAlphaComponent(0.45)).setFill()
      NSBezierPath(ovalIn: NSRect(x: 1, y: 13, width: 8, height: 8)).fill()
      return true
    }
  }

  func sourceWebURL(_ value: String?) -> URL? {
    guard let value, let url = URL(string: value), url.scheme == "https", url.host != nil,
      url.user == nil, url.password == nil else { return nil }
    return url
  }

  func showSourceDiscovery(
    _ scope: SourceControlScope, host: SourceTarget, result: Result<JSONValue, Error>?, suffix: String, pending: Bool
  ) {
    let rows = scope.rows
    let rescan = workspace.s.button("", "arrow.clockwise") { [weak self, weak rows] in
      guard let self, let rows else { return }
      reloadSourceControl(rows.contentView.bounds.minY)
    }
    rescan.setAccessibilityLabel("Rescan server environment")
    rescan.toolTip = "Rescan Git and hosting integrations"
    rescan.isEnabled = !pending
    if pending {
      rows.section("Version Control" + suffix, gapAfter: 38, headerAction: rescan)
      rows.item("Loading…", icon: "")
      rows.section("Source control providers")
      rows.item("Loading…", icon: "")
      return
    }
    let data = try? result?.get()
    let systems = data?.fields["versionControlSystems"]?.elements ?? []
    let providers = data?.fields["sourceControlProviders"]?.elements ?? []
    guard !systems.isEmpty || !providers.isEmpty else {
      rows.section("Server environment")
      rows.item(data == nil ? "Could not scan the server environment" : "Nothing detected yet",
        data == nil ? "Check the connection and your access."
          : "Install Git on the server, add optional hosting integrations or credentials your workspace needs, then rescan.",
        icon: "", controls: [sourceRefresh(rows, label: "Scan")])
      return
    }
    if !systems.isEmpty {
      rows.section("Version Control" + suffix, gapAfter: 38, headerAction: rescan)
      for item in systems { sourceDiscoveryRow(scope, host: host, item: item.fields, provider: false) }
    }
    if !providers.isEmpty {
      rows.section("Source control providers" + (systems.isEmpty ? suffix : ""), headerAction: systems.isEmpty ? rescan : nil)
      for item in providers { sourceDiscoveryRow(scope, host: host, item: item.fields, provider: true) }
    }
  }

  private func sourceDiscoveryRow(_ scope: SourceControlScope, host: SourceTarget, item: [String: JSONValue], provider: Bool) {
    let rows = scope.rows
    guard let label = item["label"]?.string, let kind = item["kind"]?.string else { return }
    let available = item["status"] == .string("available")
    let coming = item["implemented"] == .bool(false)
    let auth = item["auth"]?.fields ?? [:]
    let authenticated = auth["status"] == .string("authenticated")
    let unauthenticated = auth["status"] == .string("unauthenticated")
    let key = host.id + ":provider:" + kind
    let open = sourceControl.expanded.contains(key)
    let account = sourceOption(auth["account"])
    let revealKey = key + ":reveal-account"
    let revealed = sourceControl.expanded.contains(revealKey)
    let supportsDetails = ["github", "gitcafe", "tanstack-source", "bitbucket", "bitbucket-data-center"].contains(kind)
    let hint = item["installHint"]?.string ?? ""
    let detail: String
    if coming { detail = "Support for \(label) is coming soon." }
    else if !available { detail = "Not available on this server: " + hint }
    else if !provider { detail = "Available" }
    else if authenticated {
      detail = (account.map { "Authenticated as " + (revealed ? $0 : "••••••") } ?? "Authenticated")
        + (sourceOption(auth["detail"]).map { " · " + $0 } ?? "")
    } else if unauthenticated, let command = item["executable"]?.string {
      let accounts = auth["accounts"]?.elements ?? []
      detail = accounts.contains { $0.fields["authenticated"] == .bool(true) }
        ? sourceOption(auth["detail"]) ?? "Every \(label) host is turned off."
        : "\(label) is not authenticated on this server. Sign in or configure credentials using the \(command) tool on the server host to enable change request features."
    } else if unauthenticated { detail = "Available. " + hint }
    else { detail = "Could not verify \(label). " + (sourceOption(auth["detail"]) ?? hint) }
    var controls: [NSView] = []
    if available && authenticated && account != nil {
      let reveal = workspace.s.button("", revealed ? "eye.slash" : "eye") { [weak self, weak rows] in
        guard let self, let rows else { return }
        toggleSourceDisclosure(revealKey, rows: rows)
      }
      reveal.setAccessibilityLabel(revealed ? "Click to hide account" : "Click to reveal account")
      controls.append(reveal)
    }
    if supportsDetails {
      let expand = sourceDisclosure("", open: open) { [weak self, weak rows] in
        guard let self, let rows else { return }
        toggleSourceDisclosure(key, rows: rows)
      }
      expand.setAccessibilityLabel("Toggle \(label) details")
      controls.append(expand)
    }
    let config = scope.configs[host.id]
    if provider {
      let offered = config?.settings["offeredSourceControlProviders"]?.fields[kind] ?? .bool(kind == "github")
      let enabled = host.permissions.contains("settings:write")
        && config != nil && config?.managedPolicy?.locks("offeredSourceControlProviders.\(kind)") != true
      controls.append(SettingsSwitch("Offer \(label)", on: offered == .bool(true), enabled: enabled) {
        [weak self, weak rows] value in
        guard let self, let rows else { return }
        sourceHostPatch(rows, host, "offeredSourceControlProviders", .object([kind: .bool(value)]))
      })
    } else if !coming {
      let status = SettingsSwitch(label, on: available, enabled: false) { _ in }
      status.reportsAvailability = true
      controls.append(status)
    }
    rows.item(label, detail, icon: "", image: sourceMark(kind, ready: available && (!provider || authenticated)),
      controls: controls, stateColor: workspace.s.muted.withAlphaComponent(coming ? 0.65 : 0.8),
      headingDetail: sourceOption(item["version"]),
      badge: coming ? "Coming Soon" : available && unauthenticated ? "Not authenticated" : nil)
    guard open, supportsDetails, let config else { return }
    let fields = config.settings["sourceControlHosts"]?.fields[kind]?.fields ?? [:]
    let writable = host.permissions.contains("settings:write") && config.managedPolicy?.locks("sourceControlHosts.\(kind)") != true
    if let login = SourceHostLogin(kind) {
      if item["appSignIn"] == .bool(true) {
        sourceAppSignIn(rows, target: host, fields: fields, account: account, writable: writable)
        rows.item("Or use your own credentials", icon: "")
      }
      sourceHostTokens(rows, host: host, kind: kind, label: label, login: login, fields: fields, writable: writable,
        secrets: config.settings["secretProviders"]?.fields ?? [:])
      if available {
        sourceHostAccounts(rows, target: host, label: label, kind: kind, login: login, auth: auth, config: fields, writable: writable)
      }
    } else {
      sourceCredentialSettings(rows, host: host, kind: kind, label: label, fields: fields, writable: writable,
        secrets: config.settings["secretProviders"]?.fields ?? [:])
    }
  }

  func sourceOption(_ value: JSONValue?) -> String? { value?.string ?? value?.fields["value"]?.string }

  func patchSourceHost(_ rows: SettingsRows, _ target: SourceTarget, _ kind: String, _ fields: [String: JSONValue]) {
    sourceHostPatch(rows, target, "sourceControlHosts", .object([kind: .object(fields)]))
  }

  private func sourceSecretField(_ form: SettingsForm, _ label: String, saved: JSONValue?,
    secrets: [String: JSONValue]) -> () -> JSONValue? {
    let input = NSSecureTextField()
    input.placeholderString = saved == nil || saved == .string("") ? nil : "Configured"
    input.setAccessibilityLabel(label)
    form.add(label, input, height: 26)
    let names = secrets.keys.sorted()
    guard !names.isEmpty else {
      return {
        let text = input.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        return text.isEmpty ? nil : .string(text)
      }
    }
    let plain = "Enter manually"
    let labels = distinctDisplayNames([plain] + names.map { secrets[$0]?.fields["label"]?.string ?? $0 })
    let selected = names.firstIndex { $0 == saved?.fields["provider"]?.string }.map { $0 + 1 } ?? 0
    let picker = Choice("Secret source", labels, labels[selected]) { _ in }
    picker.useSettingsStyle(workspace.s, general: true)
    form.add("Secret source", picker, height: 28)
    let reference = form.field("Secret reference", value: saved?.fields["reference"]?.string ?? "")
    return {
      if picker.indexOfSelectedItem > 0 {
        let path = reference.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        return path.isEmpty ? nil : .object(["provider": .string(names[picker.indexOfSelectedItem - 1]), "reference": .string(path)])
      }
      let text = input.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      return text.isEmpty ? nil : .string(text)
    }
  }

  private func sourceHostTokens(_ rows: SettingsRows, host: SourceTarget, kind: String, label: String,
    login: SourceHostLogin, fields: [String: JSONValue], writable: Bool, secrets: [String: JSONValue]) {
    let tokens = fields["tokens"]?.fields ?? [:]
    let hosts = tokens.keys.sorted().filter { tokens[$0] != .string("") }
    let summary = hosts.isEmpty ? "No token saved; the server uses \(login.variable) or the \(login.cli) login."
      : "Saved for \(hosts.joined(separator: ", "))."
    let save = rows.action("Save", for: label + " token") { [weak self, weak rows] in
      guard let self, let rows, let window else { return }
      let form = SettingsForm(title: label + " token")
      let hostField = form.field("Host", value: login.domain)
      let readToken = sourceSecretField(form, "Token", saved: tokens[login.domain], secrets: secrets)
      form.present(on: window) {
        let address = hostField.stringValue.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !address.isEmpty, let value = readToken() else { return "Enter a host and token." }
        var updated = tokens
        updated[address] = value
        self.patchSourceHost(rows, host, kind, ["tokens": .object(updated)])
        return nil
      }
    }
    save.isEnabled = writable
    var buttons: [NSView] = [save]
    if !hosts.isEmpty {
      let remove = rows.action("Remove", for: label + " token") { [weak self, weak rows] in
        guard let self, let rows, let window else { return }
        let form = SettingsForm(title: "Remove \(label) token", verb: "Remove")
        let choice = Choice("Host", hosts, hosts[0]) { _ in }
        form.add("Host", choice, height: 28)
        form.present(on: window) {
          guard let address = choice.titleOfSelectedItem else { return nil }
          var updated = tokens
          updated[address] = .string("")
          self.patchSourceHost(rows, host, kind, ["tokens": .object(updated)])
          return nil
        }
      }
      remove.isEnabled = writable
      buttons.insert(remove, at: 0)
    }
    let url = sourceWebURL("https://" + login.domain + login.tokenPath)
    let instructions = "A token saved here is used before \(login.variable) and the \(login.cli) login, so \(label) works without the \(login.cliLabel). Give it \(login.access)."
    rows.item("", instructions + (url == nil ? "" : " Create a token"), icon: "",
      link: url.map { ("Create a token", $0) })
    rows.item("Token", summary, icon: "", controls: buttons,
      status: writable ? nil : "This connection cannot change these settings.")
  }

  private func sourceCredentialSettings(_ rows: SettingsRows, host: SourceTarget, kind: String, label: String,
    fields: [String: JSONValue], writable: Bool, secrets: [String: JSONValue]) {
    let inputs: [(key: String, label: String, description: String, secret: Bool)]
    switch kind {
    case "bitbucket":
      inputs = [("accessToken", "Access token", "Scoped to one repository, project, or workspace. Create it in that item's Bitbucket settings.", true),
        ("email", "Atlassian account email", "With an API token instead of an access token.", false),
        ("apiToken", "API token", "Reaches every repository your Atlassian account can.", true)]
    case "bitbucket-data-center":
      inputs = [("serverUrl", "Server URL", "The address you open Bitbucket at, including any path below the host.", false),
        ("accessToken", "HTTP access token", "Create it in Bitbucket under Manage account → HTTP access tokens, with write access to repositories.", true)]
    default:
      inputs = [("token", "Token", "A git.cafe token, used before CAFE_TOKEN and the cafe login, so GitCafe works without the CLI signed in.", true)]
    }
    for input in inputs {
      let edit = rows.action("Edit", for: input.label) { [weak self, weak rows] in
        guard let self, let rows, let window else { return }
        let form = SettingsForm(title: input.label)
        form.note(input.description)
        let read: () -> JSONValue?
        if input.secret { read = sourceSecretField(form, input.label, saved: fields[input.key], secrets: secrets) }
        else {
          let field = form.field(input.label, value: fields[input.key]?.string ?? "")
          read = { .string(field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)) }
        }
        form.present(on: window) {
          if let value = read() { self.patchSourceHost(rows, host, kind, [input.key: value]) }
          return nil
        }
      }
      edit.isEnabled = writable
      var controls: [NSView] = [edit]
      if let saved = fields[input.key], saved != .string("") {
        let remove = rows.action("Remove", for: input.label) { [weak self, weak rows] in
          guard let self, let rows else { return }
          patchSourceHost(rows, host, kind, [input.key: .string("")])
        }
        remove.isEnabled = writable
        controls.insert(remove, at: 0)
      }
      rows.item(input.label, input.description, icon: "", controls: controls,
        status: input.secret ? nil : fields[input.key]?.string)
    }
  }
}

struct SourceHostLogin {
  let cli, domain, variable, tokenPath, cliLabel, access: String

  init?(_ kind: String) {
    switch kind {
    case "github":
      (cli, domain, variable, tokenPath, cliLabel, access) = ("gh", "github.com", "GH_TOKEN",
        "/settings/personal-access-tokens/new", "GitHub CLI", "read and write access to pull requests and contents")
    case "tanstack-source":
      (cli, domain, variable, tokenPath, cliLabel, access) = ("src", "source.tanstack.com", "SRC_TOKEN",
        "/settings/tokens", "TanStack Source CLI", "read and write access to repositories, issues and pull requests")
    default: return nil
    }
  }
}
