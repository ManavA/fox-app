import AppKit
import FoxKit

extension Settings {
  func toggleSourceDisclosure(_ key: String, rows: SettingsRows) {
    guard !sourceControl.inlineSaving else { return }
    if sourceControl.expanded.remove(key) == nil { sourceControl.expanded.insert(key) }
    sourceControl.position = rows.contentView.bounds.minY
    sourceControl.redraw?()
  }

  func sourceMark(_ kind: String, ready: Bool) -> NSImage {
    let style = workspace.s
    let file = kind == "bitbucket-data-center" ? "bitbucket" : kind
    let url = AppResources.url(file, "svg", in: "ProjectArtwork/SourceControl")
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
    let rescan = workspace.s.button("", "arrow.triangle.2.circlepath") { [weak self, weak rows] in
      guard let self, let rows else { return }
      reloadSourceControl(rows.contentView.bounds.minY)
    }
    rescan.setAccessibilityLabel("Rescan the server")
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
      rows.section("Server")
      rows.item(data == nil ? "Could not scan the server" : "Nothing detected yet",
        data == nil ? "Check the connection and your access."
          : "Install Git on this computer, then scan again.",
        icon: "", controls: [sourceRefresh(rows, label: "Scan")])
      return
    }
    func ready(_ item: JSONValue) -> Bool { item.fields["status"] == .string("available") }
    let offered = systems.filter { $0.fields["implemented"] != .bool(false) }
    let here = (systems: offered.filter(ready), providers: providers.filter(ready))
    let away = offered.filter { !ready($0) }.map { ($0, false) } + providers.filter { !ready($0) }.map { ($0, true) }
    rows.section("Version Control" + suffix, gapAfter: 38, headerAction: rescan)
    for item in here.systems { sourceDiscoveryRow(scope, host: host, item: item.fields, provider: false) }
    if here.systems.isEmpty { rows.item("Git is not installed on this computer", icon: "") }
    if !here.providers.isEmpty {
      rows.section("Source control providers")
      for item in here.providers { sourceDiscoveryRow(scope, host: host, item: item.fields, provider: true) }
    }
    guard !away.isEmpty else { return }
    let key = host.id + ":more-services"
    if let targetRow, away.contains(where: { $0.0.fields["label"]?.string == targetRow }) { sourceControl.expanded.insert(key) }
    let open = sourceControl.expanded.contains(key)
    rows.block(sourceDisclosure("More services", open: open) { [weak self, weak rows] in
      guard let self, let rows else { return }
      toggleSourceDisclosure(key, rows: rows)
    }, height: 40, target: "More services")
    if open { for (item, provider) in away { sourceDiscoveryRow(scope, host: host, item: item.fields, provider: provider) } }
  }

  private func sourceDiscoveryRow(_ scope: SourceControlScope, host: SourceTarget, item: [String: JSONValue], provider: Bool) {
    let rows = scope.rows
    guard let label = item["label"]?.string, let kind = item["kind"]?.string else { return }
    let available = item["status"] == .string("available")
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
    func plain(_ text: String) -> String { text.contains("`") ? "" : NativeStrings.text(text) }
    let detail: String
    if !available {
      detail = NativeStrings.text(hint.contains("another CPU architecture") ? "It does not run on this computer" : "Not installed")
    }
    else if !provider { detail = "Available" }
    else if authenticated {
      detail = (account.map { NativeStrings.format("Signed in as %@", revealed ? $0 : "••••••") } ?? NativeStrings.text("Signed in"))
        + (sourceOption(auth["detail"]).map { " · " + $0 } ?? "")
    } else if unauthenticated, item["executable"]?.string != nil {
      let accounts = auth["accounts"]?.elements ?? []
      detail = accounts.contains { $0.fields["authenticated"] == .bool(true) }
        ? sourceOption(auth["detail"]) ?? NativeStrings.format("Every %@ host is turned off.", label)
        : NativeStrings.text("Sign in on this computer to use its pull requests.")
    } else if unauthenticated { detail = plain(hint) }
    else { detail = NativeStrings.format("Could not verify %@.", label) + " " + plain(sourceOption(auth["detail"]) ?? hint) }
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
      expand.setAccessibilityLabel(NativeStrings.format("Toggle %@ details", label))
      controls.append(expand)
    }
    let config = scope.configs[host.id]
    if provider {
      let offered = config?.settings["offeredSourceControlProviders"]?.fields[kind] ?? .bool(kind == "github")
      let enabled = host.permissions.contains("settings:write")
        && config != nil && config?.managedPolicy?.locks("offeredSourceControlProviders.\(kind)") != true
      controls.append(SettingsSwitch(NativeStrings.format("Offer %@", label), on: offered == .bool(true), enabled: enabled) {
        [weak self, weak rows] value in
        guard let self, let rows else { return }
        sourceHostPatch(rows, host, "offeredSourceControlProviders", .object([kind: .bool(value)]))
      })
    } else {
      let status = SettingsSwitch(label, on: available, enabled: false) { _ in }
      status.reportsAvailability = true
      controls.append(status)
    }
    rows.item(label, detail, icon: "", image: sourceMark(kind, ready: available && (!provider || authenticated)),
      controls: controls, stateColor: workspace.s.muted.withAlphaComponent(0.8),
      headingDetail: sourceOption(item["version"]),
      badge: available && unauthenticated ? "Not signed in" : nil)
    guard open, supportsDetails, let config else { return }
    let fields = config.settings["sourceControlHosts"]?.fields[kind]?.fields ?? [:]
    let writable = host.permissions.contains("settings:write") && config.managedPolicy?.locks("sourceControlHosts.\(kind)") != true
    if let login = SourceHostLogin(kind) {
      if item["appSignIn"] == .bool(true) {
        sourceAppSignIn(rows, target: host, fields: fields, account: account, writable: writable)
        rows.item("Or use your own credentials", icon: "")
      }
      sourceHostTokens(rows, host: host, kind: kind, label: label, login: login, fields: fields, writable: writable,
        secrets: config.settings["secretProviders"]?.fields ?? [:],
        canCheck: config.environment?["capabilities"]?.fields["secretSourceCheck"] == .bool(true))
      if available {
        sourceHostAccounts(rows, target: host, label: label, kind: kind, login: login, auth: auth, config: fields, writable: writable)
      }
    } else {
      sourceCredentialSettings(rows, host: host, kind: kind, label: label, fields: fields, writable: writable,
        secrets: config.settings["secretProviders"]?.fields ?? [:],
        canCheck: config.environment?["capabilities"]?.fields["secretSourceCheck"] == .bool(true))
    }
  }

  func sourceOption(_ value: JSONValue?) -> String? { value?.string ?? value?.fields["value"]?.string }

  func patchSourceHost(_ rows: SettingsRows, _ target: SourceTarget, _ kind: String, _ fields: [String: JSONValue]) {
    sourceHostPatch(rows, target, "sourceControlHosts", .object([kind: .object(fields)]))
  }

  private func sourceHostTokens(_ rows: SettingsRows, host: SourceTarget, kind: String, label: String,
    login: SourceHostLogin, fields: [String: JSONValue], writable: Bool, secrets: [String: JSONValue], canCheck: Bool
  ) {
    let tokens = fields["tokens"]?.fields ?? [:]
    let savedHosts = tokens.keys.sorted().filter { SourceSecretRules.isSaved(tokens[$0]) }
    let caption = savedHosts.isEmpty ? NativeStrings.format("No token saved; the server uses %1$@ or the %2$@ login.", login.variable, login.cli)
      : NativeStrings.format("Saved for %@.", savedHosts.joined(separator: ", "))
    let instructions = NativeStrings.format("A token saved here is used before %1$@ and the %2$@ login, so %3$@ works without the %4$@.", login.variable, login.cli, label, login.cliLabel)
      + " " + NativeStrings.text(login.access)
    let editorKey = host.id + ":token-host:" + kind
    let editor = SourceHostTokenEditor(style: workspace.s, login: login, tokens: tokens, secrets: secrets,
      instructions: instructions, summary: caption, writable: writable, initialHost: sourceControl.tokenHosts[editorKey],
      check: sourceSecretCheck(host, supported: canCheck), open: { [weak self] address in
        if let url = self?.sourceWebURL("https://" + address + login.tokenPath) { Outside.open(url) }
      }, save: { [weak self, weak rows] address, value, controls, status in
        guard let self, let rows else { return }
        var updated = tokens
        updated[address] = value
        saveSourceCredentials(rows, host: host, kind: kind, patch: ["tokens": .object(updated)], controls: controls, status: status)
      })
    editor.onHostChange = { [weak self] in self?.sourceControl.tokenHosts[editorKey] = $0 }
    rows.block(editor, height: 166, target: "Token")
  }

  private func sourceSecretCheck(
    _ target: SourceTarget, supported: Bool
  ) -> ((JSONValue) async -> String)? {
    guard supported, let server = target.host else { return nil }
    return { value in
      guard target.permissions.contains("settings:write") else { return "You cannot check secrets on this computer" }
      do {
        let result = try await server.projectSettingsRequest("server.checkSecretSource", ["source": value]).fields
        if result["_tag"] == .string("Resolved") { return "Secret resolved" }
        return result["detail"]?.string ?? "Could not resolve the secret"
      } catch { return "Could not reach the server" }
    }
  }

  private func saveSourceCredentials(
    _ rows: SettingsRows, host: SourceTarget, kind: String, patch: [String: JSONValue],
    controls: [NSControl], status: NSTextField
  ) {
    guard let server = host.host, host.permissions.contains("settings:write") else { return }
    sourceInlineMutation(rows, controls: controls, status: status) {
      _ = try await server.projectSettingsRequest("server.updateSettings", [
        "patch": .object(["sourceControlHosts": .object([kind: .object(patch)])]),
      ])
    }
  }

  private func sourceCredentialSettings(_ rows: SettingsRows, host: SourceTarget, kind: String, label: String,
    fields: [String: JSONValue], writable: Bool, secrets: [String: JSONValue], canCheck: Bool
  ) {
    let inputs: [(key: String, label: String, description: String, placeholder: String?)]
    switch kind {
    case "bitbucket":
      inputs = [("accessToken", "Access token", "Scoped to one repository, project, or workspace. Create it in that item's Bitbucket settings.", nil),
        ("email", "Atlassian account email", "With an API token instead of an access token.", "you@example.com"),
        ("apiToken", "API token", "Reaches every repository your Atlassian account can.", nil)]
    case "bitbucket-data-center":
      inputs = [("serverUrl", "Server URL", "The address you open Bitbucket at, including any path below the host.", "https://bitbucket.example.com"),
        ("accessToken", "HTTP access token", "Create it in Bitbucket under Manage account → HTTP access tokens, with write access to repositories.", nil)]
    default:
      inputs = [("token", "Token", "A git.cafe token, used before CAFE_TOKEN and the cafe login, so GitCafe works without the CLI signed in.", nil)]
    }
    for input in inputs {
      let status = MaskingLabel(wrappingLabelWithString: "")
      status.textColor = workspace.s.muted
      status.font = workspace.s.font(-2)
      if let placeholder = input.placeholder {
        let field = NSTextField(string: fields[input.key]?.string ?? "")
        configureSourceField(field, input.label, enabled: writable)
        field.placeholderString = placeholder
        let commit = rows.action("Save", for: input.label) { [weak self, weak rows, weak field] in
          guard let self, let rows, let field else { return }
          let text = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
          saveSourceCredentials(rows, host: host, kind: kind, patch: [input.key: .string(text)], controls: [field], status: status)
        }
        commit.isEnabled = writable
        field.target = commit
        field.action = #selector(ActionButton.invoke)
        rows.item(input.label, input.description, icon: "", controls: [field, commit], liveStatus: status)
      } else {
        let url = input.key == "apiToken" ? SourceSecretRules.bitbucketTokenURL : nil
        let detail = input.description + (url == nil ? "" : " Create an API token")
        let editor = SourceSecretEditor(style: workspace.s, label: input.label, saved: fields[input.key], secrets: secrets,
          writable: writable, check: sourceSecretCheck(host, supported: canCheck)) { [weak self, weak rows] value, controls, feedback in
          guard let self, let rows else { return }
          saveSourceCredentials(rows, host: host, kind: kind, patch: [input.key: value], controls: controls, status: feedback)
        }
        var actions: [NSView] = []
        if SourceSecretRules.isSaved(fields[input.key]) {
          let clear = rows.action("Clear", for: input.label) { [weak self, weak rows, weak editor] in
            guard let self, let rows, let editor else { return }
            saveSourceCredentials(rows, host: host, kind: kind, patch: [input.key: .string("")],
              controls: editor.controls, status: editor.feedback)
          }
          clear.isEnabled = writable
          actions.append(clear)
        }
        rows.item(input.label, detail, icon: "", controls: actions, link: url.map { ("Create an API token", $0) })
        rows.block(editor, height: 66, target: input.label + " credentials")
      }
    }
    if fields.values.contains(where: { SourceSecretRules.isSaved($0) }) {
      let remove = rows.action("Remove", for: label) { [weak self, weak rows] in
        guard let self, let rows else { return }
        patchSourceHost(rows, host, kind, fields.mapValues { _ in .string("") })
      }
      remove.isEnabled = writable
      rows.item("", icon: "", controls: [remove])
    }
  }

}

struct SourceHostLogin {
  let cli, domain, variable, tokenPath, cliLabel, access: String

  init?(_ kind: String) {
    switch kind {
    case "github":
      (cli, domain, variable, tokenPath, cliLabel, access) = ("gh", "github.com", "GH_TOKEN",
        "/settings/personal-access-tokens/new", "GitHub CLI", "Give it read and write access to pull requests and contents.")
    case "tanstack-source":
      (cli, domain, variable, tokenPath, cliLabel, access) = ("src", "source.tanstack.com", "SRC_TOKEN",
        "/settings/tokens", "TanStack Source CLI", "Give it read and write access to repositories, issues and pull requests.")
    default: return nil
    }
  }
}
