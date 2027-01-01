import AppKit
import FoxKit

struct ProviderSummary {
  let id, driver, name, headline: String
  let detail, version: String?
  let executablePath, origin: String?
  let bundled: Bool
  let installed, enabled, signedIn, ready, canInstall: Bool
  let docs: URL?

  init(_ value: JSONValue, hidePrivateDetails: Bool = false) {
    id = value["instanceId"]?.string ?? ""
    driver = value["driver"]?.string ?? id
    name = value["displayName"]?.string ?? Self.names[driver] ?? driver
    installed = value["installed"]?.bool == true
    enabled = value["enabled"]?.bool != false
    let auth = value["auth"], login = auth?["status"]?.string
    signedIn = login == "authenticated"
    let status = value["status"]?.string
    let old = installed && value["compatibilityAdvisory"]?["status"]?.string == "broken"
    ready = enabled && installed && !old && status == "ready"
    canInstall = value["setup"]?["canInstall"]?.bool == true
    docs = value["setup"]?["documentationUrl"]?.string.flatMap(URL.init)
    version = (value["installedVersion"]?.string ?? value["version"]?.string).map { $0.hasPrefix("v") ? $0 : "v" + $0 }
    let executable = value["executable"]
    executablePath = executable?["path"]?.string
    let comesWithFox = executable?["source"]?.string == "bundled"
    bundled = comesWithFox
    origin = executablePath == nil ? nil : comesWithFox ? "Comes with Fox" : "From this computer"
    let message = value["message"]?.string
    let method = hidePrivateDetails ? "" : auth?["label"]?.string.map { " · " + $0 } ?? ""
    if value["availability"]?.string == "unavailable" {
      (headline, detail) = ("Unavailable", value["unavailableReason"]?.string ?? message ?? "The provider failed its startup checks.")
    } else if !enabled { (headline, detail) = ("Off", message ?? "Turn this provider on to use it in new chats.") }
    else if status == "disabled" { (headline, detail) = ("Not checked yet", nil) }
    else if bundled && status == "warning" && version == nil { (headline, detail) = ("Checking…", nil) }
    else if bundled && !installed { (headline, detail) = ("Unavailable", message ?? "Fox could not start this program.") }
    else if !installed { (headline, detail) = ("Not installed", message ?? "This provider's command-line tool wasn't found.") }
    else if old { (headline, detail) = ("Too old", "Update it to use it in new chats.") }
    else if login == "unauthenticated" { (headline, detail) = ("Not signed in" + method, message) }
    else if status == "warning" {
      (headline, detail) = ("Needs attention", message ?? "The provider is installed, but the server could not fully verify it.")
    } else if status == "error" {
      (headline, detail) = ("Unavailable", message ?? "The provider failed its startup checks.")
    } else if signedIn { (headline, detail) = ("Signed in" + method, message) }
    else {
      // With an account of its own, the list also has models that cost money.
      let own = (value["models"]?.elements ?? []).filter { $0["isCustom"]?.bool != true }
      let free = driver == "opencode" && !own.isEmpty && own.allSatisfy { model in
        let name = model["name"]?.string ?? ""
        return model["slug"]?.string?.hasPrefix("opencode/") == true && (Provider.Model.withoutFree(name) != name
          || model["inputPrice"]?.number == 0 && model["outputPrice"]?.number == 0)
      }
      (headline, detail) = (free ? "Ready, free models" : "Available", message)
    }
  }

  static func isNewer(_ candidate: String, than installed: String?) -> Bool {
    func parts(_ version: String) -> [Int]? {
      let core = version.hasPrefix("v") ? version.dropFirst() : version[...]
      let fields = core.split(separator: ".", omittingEmptySubsequences: false)
      let values = fields.compactMap { Int($0) }
      return fields.count == 3 && values.count == 3 ? values : nil
    }
    guard let current = installed.flatMap(parts), let latest = parts(candidate) else { return false }
    return current.lexicographicallyPrecedes(latest)
  }

  static let names = [
    "codex": "Codex", "claudeAgent": "Claude", "grok": "Grok Build", "antigravity": "Antigravity", "opencode": "OpenCode",
    "cursor": "Cursor", "githubCopilot": "GitHub Copilot", "kiro": "Kiro", "pi": "Pi", "muse": "Muse",
  ]
}

extension Settings {
  private struct LaunchField {
    let key, title, detail: String
  }

  private func launchFields(_ provider: ProviderSummary) -> [LaunchField] {
    let command = LaunchField(key: "binaryPath", title: "Command", detail: "Program to run, as a name or a full path.")
    let arguments = LaunchField(key: "launchArgs", title: "Launch arguments",
      detail: provider.driver == "codex" ? "Extra arguments for codex app-server." : "Extra arguments for the command.")
    let folder = LaunchField(key: "homePath", title: "Config folder",
      detail: NativeStrings.format("Where %@ keeps its settings, sign-in and sessions.", provider.name)
        + (provider.driver == "codex" ? " (CODEX_HOME)" : ""))
    switch provider.driver {
    case "codex": return [command, folder,
      LaunchField(key: "shadowHomePath", title: "Account folder", detail: "Separate sign-in for a second account."), arguments]
    case "claudeAgent": return [command, folder, arguments]
    case "pi": return [command, arguments]
    case "opencode", "muse", "antigravity": return [command]
    default: return []
    }
  }

  private static let antigravityMethods = [
    ("Google account", "oauth-personal"), ("Gemini Enterprise", "oauth-business"),
    ("Gemini API key", "gemini-api-key"), ("Agent Platform (Vertex AI)", "agent-platform"),
  ]

  static func antigravityFields(_ method: String) -> [String] {
    switch method {
    case "oauth-business": ["gcpProject", "gcpLocation"]
    case "gemini-api-key": ["apiKey"]
    case "agent-platform": ["apiKey", "gcpProject", "gcpLocation"]
    default: []
    }
  }

  private func antigravityRows(_ host: HostPage, _ provider: ProviderSummary, _ config: [String: JSONValue], editable: Bool) {
    let rows = host.rows, id = provider.id
    func save(_ key: String, _ text: String) {
      change(host, id, driver: provider.driver) { instance in
        var config = instance["config"]?.fields ?? [:]
        config[key] = text.isEmpty ? nil : .string(text)
        instance["config"] = .object(config)
      }
    }
    let method = config["authMethod"]?.string ?? "oauth-personal"
    let shown = Self.antigravityFields(method)
    rows.item("Sign-in method", "API key and Agent Platform charge per use.", controls: [
      host.choice("Sign-in method", Self.antigravityMethods, selected: method, width: 220, enabled: editable) { save("authMethod", $0) },
    ])
    if shown.contains("apiKey") {
      let saved = config["apiKey"].map { $0.string != "" } ?? false
      var controls: [NSView] = [host.button(saved ? "Change" : "Add key", for: "API key", enabled: editable) { [weak self] in
        guard let self, let window else { return }
        let form = SettingsForm(workspace.s, title: "API key", verb: "Save", language: workspace.p.language)
        let value = form.field("Key", secure: true)
        form.note("Fox keeps the value on the computer and does not show it again.")
        form.present(on: window) {
          let key = value.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
          if key.isEmpty { return "Enter an API key." }
          save("apiKey", key)
          return nil
        }
      }]
      if saved { controls.append(host.button("Remove", for: "API key", enabled: editable, destructive: true) { save("apiKey", "") }) }
      rows.item("API key", saved ? "Hidden" : "Gemini or Vertex AI express key.", controls: controls)
    }
    for (key, title, detail, example) in [
      ("gcpProject", "Google Cloud project", "The project's ID, not its name.", "my-project-id"),
      ("gcpLocation", "Google Cloud region", "Needed together with the project.", "us-central1"),
    ] where shown.contains(key) {
      rows.item(title, detail, controls: [
        host.field(title, value: config[key]?.string ?? "", placeholder: example, enabled: editable) { save(key, $0.trimmingCharacters(in: .whitespaces)) },
      ])
    }
  }

  private func usageDetail(_ driver: String) -> String? {
    switch driver {
    case "claudeAgent", "grok", "antigravity": "Counts its session history, and uses its sign-in to check limits."
    case "opencode": "Counts its usage history, and uses its Go key to check limits."
    case "cursor": "Gets your usage and limits from Grok Build."
    case "codex", "pi", "muse", "githubCopilot": "Counts its session history on your Usage page."
    default: nil
    }
  }

  private func change(
    _ host: HostPage, _ id: String, driver: String, operation: String = "upsert",
    _ update: @escaping @Sendable (inout [String: JSONValue]) -> Void
  ) {
    guard let server = host.target?.host else { return }
    hostMutation(host.rows) {
      let settings = try await server.projectSettingsRequest("server.getSettings", [:])
      var instance = settings["providerInstances"]?[id]?.fields ?? ["driver": .string(driver)]
      update(&instance)
      _ = try await server.projectSettingsRequest("server.updateSettings", ["patch": .object([:]),
        "providerInstanceMutation": .object(["operation": .string(operation), "instanceId": .string(id),
          "instance": .object(instance)])])
    }
  }

  func providersPage(_ host: HostPage) {
    let rows = host.rows
    let editable = host.can("providers:manage")
    let raw = host.config["providers"]?.elements ?? []
    let providers = raw.map { ProviderSummary($0, hidePrivateDetails: workspace.p.broadcastMode == true) }
    let selected = providers.first { $0.id == hostState.provider }
      ?? (hostState.requiresExactProvider ? nil : providers.first)
    let checked = raw.compactMap { settingsDate($0["checkedAt"]?.string) }.max()
      .flatMap { settingsRelativeDate($0.ISO8601Format()) }
    let bar = SettingsActions([
      host.button("Refresh", for: "provider status", enabled: host.target?.host != nil) {
        host.call("server.refreshProviders")
      },
      host.button("Add provider", for: "this computer", enabled: editable && !providers.isEmpty) { [weak self] in
        self?.addProvider(host, drivers: providers)
      },
    ])
    rows.section("Agents & accounts", subtitle: checked.map { NativeStrings.format("Checked %@", $0) }, headerAction: bar)
    if providers.isEmpty {
      rows.item(host.waiting ? "Reading providers…" : "No providers reported")
    } else {
      let tabs = ProviderTabs(workspace.s, providers: providers, selected: selected?.id) { [weak self] id in
        self?.hostState.provider = id
        self?.redrawHostPage()
      }
      rows.block(tabs, target: "Providers")
    }
    if let provider = selected, let value = raw.first(where: { $0["instanceId"]?.string == provider.id }) {
      providerDetail(host, provider, value, editable: editable)
    } else if hostState.requiresExactProvider, !host.waiting, !providers.isEmpty {
      rows.item("Unavailable")
    }
    serviceRows(host, Self.usageSources, editable: editable)
    serviceRows(host, Self.textGenerators, editable: editable)
    let scope = host.scope
    rows.section("")
    host.fold("Advanced", targets: ["Update agent programs by themselves", "Shorten long idle chats", "Check agents every"]) {
      let updates = host.settings["autoUpdateProviders"]?.bool == true
      host.toggle("Update agent programs by themselves",
        "While no agent works. Not for programs you installed yourself.",
        on: updates, enabled: editable) { host.patch(["autoUpdateProviders": .bool($0)]) }
      let work = IdleWork(host.settings["backgroundActivity"])
      rows.item("Check agents every",
        "In seconds. 0 turns it off.",
        controls: [host.number("Health check interval in seconds", value: work["providerHealthRefreshInterval"].number.map { Int($0 / 1000) }, range: 0...86_400,
          enabled: scope.reason("backgroundActivity") == nil) { seconds in
          host.patch(["backgroundActivity": work.setting("providerHealthRefreshInterval", .number(Double(seconds) * 1000))])
        }])
      scope.choice("idleCompaction", "Shorten long idle chats",
        "For Claude chats over 200,000 tokens.",
        choices: [("When you return", .string("onReturn")),
          ("Before the cache expires (beta)", .string("beforeCacheExpires")), ("Never", .string("off"))],
        default: .string("onReturn"), width: 240)
    }
    foxAgentRows(host)
  }

  /// The newer version, while the installed one is older. That Fox could update says nothing about that.
  static func updateOffer(_ provider: JSONValue) -> String? {
    guard let advice = provider["versionAdvisory"], advice["canUpdate"]?.bool == true,
      advice["status"]?.string == "behind_latest" else { return nil }
    return advice["latestVersion"]?.string
  }

  private func providerDetail(_ host: HostPage, _ provider: ProviderSummary, _ value: JSONValue, editable: Bool) {
    let rows = host.rows
    let instance = host.settings["providerInstances"]?[provider.id]?.fields ?? [:]
    let config = instance["config"]?.fields ?? [:]
    let (id, driver) = (provider.id, provider.driver)
    let store = host.isThisMac && workspace.owner?.runsInTheAppSandbox == true
    rows.section(provider.name)
    if value["limitedByAppEdition"]?.bool == true || (store && driver != "codex") {
      rows.item(store ? "Unavailable on this Mac" : "Unavailable", "This edition of Fox can run Codex. Connect another computer to use this agent.", controls: [
        host.button("Connect to another computer", for: provider.name) { [weak self] in self?.select(.computers) },
      ])
      return
    }
    rows.item(NativeStrings.parts(provider.headline), [provider.version, provider.origin.map(NativeStrings.text), provider.detail.map(NativeStrings.text)].compactMap { $0 }.joined(separator: " · "),
      image: workspace.s.providerIcon(driver: driver, name: provider.name),
      controls: [SettingsSwitch(NativeStrings.format("Enable %@", provider.name), on: provider.enabled, enabled: editable) { [weak self] on in
        self?.change(host, id, driver: driver) { $0["enabled"] = .bool(on) }
      }])
    if let path = provider.executablePath {
      rows.item("Program in use", path)
    }
    if !store, let alternatives = value["executable"]?["alternatives"]?.elements {
      for alternative in alternatives {
        guard let path = alternative["path"]?.string else { continue }
        let version = alternative["version"]?.string
        let title = version.map { NativeStrings.format(ProviderSummary.isNewer($0, than: provider.version)
          ? "Newer version %@" : "Version %@", $0) } ?? NativeStrings.text("Another installation")
        rows.item(title, path, controls: [
          host.button("Use this program", for: provider.name, enabled: editable) { [weak self] in
            self?.change(host, id, driver: driver) { instance in
              var config = instance["config"]?.fields ?? [:]
              config["binaryPath"] = .string(path)
              instance["config"] = .object(config)
            }
          },
        ])
      }
    }
    if provider.bundled && provider.headline == "Unavailable" {
      rows.item("Check the bundled Codex again", controls: [
        host.button("Try again", for: provider.name, enabled: host.target?.host != nil) {
          host.call("server.refreshProviders", ["instanceId": .string(id), "fresh": .bool(true)])
        },
      ])
    }
    var next: [NSView] = []
    var checking: String?
    #if FOX_STORE_ENGINE
      let builtInCodex = id == "codex" && host.isThisMac && host.target?.server is RemoteServer
    #elseif FOX_STORE
      let builtInCodex = false
    #endif
    if let docs = provider.docs {
      next.append(host.button("Open guide", for: provider.name) { Outside.open(docs) })
    }
    #if !FOX_STORE
      if let agent = value.decode(SetupAgent.self), let server = host.target?.server as? RemoteServer {
        let row = SetupRow(agent)
        checking = checkNote(server, id)
        let model = agentSetup(server)?.model
        model?.attend(row)
        if model?.canCancel(row) == true {
          next = [host.button("Cancel", for: provider.name, enabled: editable) { [weak self] in
            self?.agentSetup(server)?.model.cancelWaiting(row)
          }]
        } else if row.unchecked, model?.checks[id]?.words == nil {
          next = [host.button("Check Again", for: provider.name, enabled: editable) { [weak self] in
            self?.agentSetup(server)?.model.checkAccount(row)
          }]
        }
        if row.canSignOut {
          if row.canAuthenticate {
            next.append(host.button("Switch account", for: provider.name, enabled: editable) { [weak self] in
              self?.manageSetup(row, server: server, computer: host.target?.label, question: .switchAccount)
            })
          }
          next.append(host.button("Sign out", for: provider.name, enabled: editable, destructive: true) { [weak self] in
            self?.manageSetup(row, server: server, computer: host.target?.label, question: .signOut)
          })
        } else {
          next.append(host.button(provider.installed ? row.actionTitle : "Set up", for: provider.name, enabled: editable) { [weak self] in
            self?.manageSetup(row, server: server, computer: host.target?.label)
          })
        }
      }
    #else
      if !builtInCodex, provider.signedIn, let agent = value.decode(SetupAgent.self),
        let target = host.target, let remote = target.server as? RemoteServer, agent.auth.canLogout == true {
        next.append(host.button("Sign out", for: provider.name, enabled: editable, destructive: true) { [weak self] in
          let title = NativeStrings.format("Sign out of %@?", provider.name)
          let impact = NativeStrings.text("This stops running chats that share this sign-in. Chat history is kept.")
          let program = ["claudeAgent": "Claude Code", "codex": "Codex", "githubCopilot": "Copilot"][provider.driver]
          let warning = program.map {
            NativeStrings.format("This may also sign you out of %@ in the command line on %@.", $0, target.label)
          }
          host.confirm(title, [impact, warning].compactMap { $0 }.joined(separator: "\n\n"), "Sign out") {
            self?.hostMutation(rows) { [weak self] in
              guard let current = self?.projectTargets.first(where: { $0.id == target.id }),
                current.server as? RemoteServer === remote else {
                throw FoxClientError.rejected(NativeStrings.text("Computer disconnected"))
              }
              guard current.permissions.contains("providers:manage") else {
                throw FoxClientError.rejected(NativeStrings.text("This device may only read here."))
              }
              try await remote.signOutAgent(id)
              try? await remote.refreshSetupAgent(id)
            }
          }
        })
      }
    #endif
    if provider.enabled || provider.signedIn {
      if !provider.installed, provider.canInstall, next.count < 2 {
        next.append(host.button("Install", for: provider.name, enabled: editable) {
          host.call("provider.install.start", ["instanceId": .string(id)])
        })
      }
      let account = workspace.p.broadcastMode == true ? nil : value["auth"]?["email"]?.string
      var accountDetail = account ?? NativeStrings.text("Signed in")
      #if !FOX_STORE
        if let agent = value.decode(SetupAgent.self) {
          let row = SetupRow(agent)
          let guidance = row.usesGitHubLogin ? "GitHub manages this sign-in. Switch accounts in GitHub."
            : row.canSignOut ? nil : row.hasKeyAccount ? "Remove or replace the API key to switch accounts."
            : "Manage this sign-in in the agent’s command line."
          if let guidance { accountDetail += " · " + NativeStrings.text(guidance) }
        }
        let signInHelp = "Sign in, or use an API key."
      #else
        let elsewhere = "Set up agents with Fox on the computer that runs them."
        if !builtInCodex, let agent = value.decode(SetupAgent.self) {
          let guidance = provider.driver == "githubCopilot" && agent.auth.canLogout == false
            ? "GitHub manages this sign-in. Switch accounts in GitHub."
            : agent.auth.usesAPIKey ? "Remove or replace the API key to switch accounts." : elsewhere
          accountDetail += " · " + NativeStrings.text(guidance)
        }
        let signInHelp = builtInCodex ? "Sign in, or use an API key." : elsewhere
      #endif
      rows.item(provider.installed ? "Account" : NativeStrings.format("Set up %@", provider.name),
        checking ?? (!provider.installed ? "Install the command on this computer, then sign in."
          : provider.signedIn ? accountDetail : signInHelp),
        controls: next)
    }
    #if FOX_STORE_ENGINE
      if builtInCodex, let server = host.target?.server as? RemoteServer {
        let hidden = workspace.p.broadcastMode == true
        let signIn: StoreSignIn
        if let known = hostState.storeSignIn, known.server === server {
          signIn = known
          signIn.configure(hidePrivateDetails: hidden, canEdit: editable)
        } else {
          signIn = StoreSignIn(workspace.s, server: server, hidePrivateDetails: hidden, canEdit: editable)
          hostState.storeSignIn = signIn
        }
        signIn.changed = { [weak rows] _ in rows?.needsLayout = true }
        rows.block(signIn)
      }
    #endif
    if let latest = Self.updateOffer(value) {
      rows.item("Update available", latest, controls: [host.button("Update", for: provider.name, enabled: editable) {
        host.call("server.updateProvider", ["provider": .string(driver), "instanceId": .string(id)]
          .merging(["targetVersion": .string(latest)]) { $1 })
      }])
    }
    if let detail = usageDetail(driver) {
      host.toggle("Show in Usage", detail, on: instance["usageAccess"]?.string == "allowed", enabled: editable) { [weak self] on in
        self?.change(host, id, driver: driver) { $0["usageAccess"] = .string(on ? "allowed" : "denied") }
      }
    }
    if driver == "antigravity" { antigravityRows(host, provider, config, editable: editable) }
    let fields = launchFields(provider)
    rows.section("Launch settings")
    for field in fields {
      rows.item(field.title, field.detail, controls: [
        host.field(field.title, value: config[field.key]?.string ?? "", placeholder: "Default", enabled: editable) { [weak self] text in
          self?.change(host, id, driver: driver) { instance in
            var config = instance["config"]?.fields ?? [:]
            config[field.key] = text.isEmpty ? nil : .string(text)
            instance["config"] = .object(config)
          }
        },
      ])
    }
    let variables = instance["environment"]?.elements ?? []
    rows.item("Environment variables",
      "Set each time this provider starts, for example an API key or a base URL.",
      controls: [host.button("Add variable", for: provider.name, enabled: editable) { [weak self] in
        self?.addVariable(host, provider)
      }])
    for variable in variables {
      let name = variable["name"]?.string ?? ""
      let hidden = variable["sensitive"]?.bool == true || variable["secret"] != nil
      rows.item(name, hidden ? "Hidden" : variable["value"]?.string ?? "", controls: [
        host.button("Remove", for: name, enabled: editable, destructive: true) { [weak self] in
          self?.change(host, id, driver: driver) { instance in
            instance["environment"] = .array((instance["environment"]?.elements ?? []).filter { $0["name"]?.string != name })
          }
        },
      ])
    }
    rows.section("Appearance")
    rows.item("Display name", "Shown in the model picker and in chats.", controls: [
      host.field("Display name", value: instance["displayName"]?.string ?? "",
        placeholder: ProviderSummary.names[driver] ?? "Provider name", enabled: editable) { [weak self] text in
        self?.change(host, id, driver: driver) { $0["displayName"] = text.isEmpty ? nil : .string(text) }
      },
    ])
    modelRows(host, provider, value, editable: editable)
    if !instance.isEmpty {
      let own = id == driver
      let label = own ? "Reset provider" : "Remove provider"
      rows.section("")
      rows.item(label, own ? "Go back to the settings this provider starts with." : "Chats keep their history.", controls: [
        host.button(own ? "Reset" : "Remove", for: provider.name, enabled: editable, destructive: true) {
          host.confirm(label + "?", provider.name, own ? "Reset" : "Remove") {
            host.call("server.updateSettings", ["patch": .object([:]),
              "providerInstanceMutation": .object(["operation": .string("remove"), "instanceId": .string(id)])])
          }
        },
      ])
    }
  }

  private func modelRows(_ host: HostPage, _ provider: ProviderSummary, _ value: JSONValue, editable: Bool) {
    let rows = host.rows
    let models = value["models"]?.elements ?? []
    let preferences = host.settings["providerModelPreferences"]?[provider.id]?.fields ?? [:]
    let hidden = preferences["hiddenModels"]?.elements.compactMap(\.string) ?? []
    rows.section("Models")
    if models.isEmpty { rows.item("No models yet. They appear here once this provider is set up.") }
    let shown = hostState.open.contains("models|" + provider.id) ? models : Array(models.prefix(8))
    for model in shown {
      let slug = model["slug"]?.string ?? "", name = model["name"]?.string ?? slug
      host.toggle(name, name == slug ? "" : slug, on: !hidden.contains(slug), enabled: editable) { on in
        var next = preferences
        next["hiddenModels"] = .array((hidden.filter { $0 != slug } + (on ? [] : [slug])).map(JSONValue.string))
        if next["modelOrder"] == nil { next["modelOrder"] = .array([]) }
        host.patch(["providerModelPreferences": .object([provider.id: .object(next)])])
      }
    }
    let config = host.settings["providerInstances"]?[provider.id]?["config"]?.fields ?? [:]
    let custom = config["customModels"]?.elements ?? []
    func save(_ edit: @escaping @Sendable ([JSONValue]) -> [JSONValue]) {
      change(host, provider.id, driver: provider.driver) { instance in
        var config = instance["config"]?.fields ?? [:]
        config["customModels"] = .array(edit(config["customModels"]?.elements ?? []))
        instance["config"] = .object(config)
      }
    }
    for model in custom {
      let slug = model.string ?? model["slug"]?.string ?? ""
      rows.item(slug, "Custom model", controls: [
        host.button("Remove", for: slug, enabled: editable, destructive: true) { save { $0.filter { $0 != model } } },
      ])
    }
    if ["codex", "claudeAgent", "opencode"].contains(provider.driver) {
      let field = host.field("Add custom model", value: "", placeholder: "Model ID", enabled: editable) { slug in
        save { $0 + [.string(slug)] }
      }
      field.accepts = { slug in
        !slug.isEmpty && !models.contains { $0["slug"]?.string == slug } && !custom.contains { ($0.string ?? $0["slug"]?.string) == slug }
      }
      rows.item("Add custom model", "The ID that the provider uses for the model.", controls: [field])
    }
    #if !FOX_STORE
      modelOptions(host, provider)
    #endif
    if shown.count < models.count {
      rows.item(NativeStrings.format("Showing %1$@ of %2$@", String(shown.count), String(models.count)), controls: [host.button("Show all", for: "models") { [weak self] in
        self?.hostState.open.insert("models|" + provider.id)
        self?.redrawHostPage()
      }])
    }
  }

  #if !FOX_STORE
    private func modelOptions(_ host: HostPage, _ provider: ProviderSummary) {
      guard let agent = workspace.providers.first(where: { $0.instanceId == provider.id }) else { return }
      let models = agent.models.filter { !$0.options.isEmpty }
      let wanted = hostState.optionModel ?? workspace.p.agentModels?[agent.instanceId]
      guard let model = models.first(where: { $0.slug == wanted }) ?? models.first else { return }
      host.fold("Model options") {
        host.rows.item("Model", "Options that new chats with this model start with.", controls: [
          host.choice("Model to configure", models.map { ($0.name, $0.slug) }, selected: model.slug, width: 224) { [weak self] in
            self?.hostState.optionModel = $0
            self?.redrawHostPage()
          },
        ])
        let saved = workspace.p.settingOptions(agent: agent.instanceId, model: model.slug) ?? []
        for option in model.options {
          let values: [(String, ModelValue)] = option.type == "boolean" ? [("On", .toggle(true)), ("Off", .toggle(false))]
            : (option.options ?? []).map { ($0.label, .choice($0.id)) }
          guard !values.isEmpty else { continue }
          let current = saved.first { $0.id == option.id }?.value
          host.rows.item(option.label, controls: [
            host.choice(option.label, [("Default", "")] + values.enumerated().map { ($0.element.0, String($0.offset)) },
              selected: current.flatMap { value in values.firstIndex { $0.1 == value } }.map(String.init) ?? "") { [weak self] choice in
              self?.change { preferences in
                var next = saved.filter { $0.id != option.id }
                if let index = Int(choice) { next.append(ModelSetting(option.id, values[index].1)) }
                var agents = preferences.agentOptions ?? [:]
                agents[agent.instanceId, default: [:]][model.slug] = next.isEmpty ? nil : next
                preferences.agentOptions = agents
              }
            },
          ])
        }
      }
    }
  #endif

  struct Service {
    let key, secret, title, detail, empty, add, removal: String
    let kinds: [(title: String, kind: String, url: String)]
  }

  static let usageSources = Service(key: "usageLimitSources", secret: "managementKey", title: "Usage sources",
    detail: "Other places to read subscription limits from. They show in Usage → Limits.", empty: "No usage sources yet",
    add: "Add source", removal: "Its limits no longer show in Usage. Its stored key is deleted.",
    kinds: [("CLIProxyAPI hub", "cliproxy", ""), ("HTTP quota source", "http", "")])
  static let textGenerators = Service(key: "textGenerators", secret: "apiKey", title: "Text generators",
    detail: "Model APIs that write chat titles, commit messages, and other short text without starting a coding agent.",
    empty: "No text generators yet", add: "Add generator", removal: "Its stored key is deleted.",
    kinds: [("OpenAI", "openaiCompatible", "https://api.openai.com/v1"), ("OpenRouter", "openaiCompatible", "https://openrouter.ai/api/v1"),
      ("Anthropic", "anthropic", "https://api.anthropic.com/v1"), ("Ollama", "openaiCompatible", "http://localhost:11434/v1"),
      ("LM Studio", "openaiCompatible", "http://localhost:1234/v1"), ("On this computer", "local", ""),
      ("Custom (OpenAI-compatible)", "openaiCompatible", "")])

  static func serviceProblem(kind: String, address: String, secret: String, keepsKey: Bool, taken: Bool) -> String? {
    if kind == "local" { return nil }
    guard let parts = URLComponents(string: address), ["http", "https"].contains(parts.scheme?.lowercased()),
      parts.host?.isEmpty == false, parts.user == nil, parts.password == nil
    else { return "Enter an http:// or https:// URL without a user name or password." }
    if taken { return "Another entry already uses this URL." }
    return kind == "cliproxy" && secret.isEmpty && !keepsKey ? "Enter the management key." : nil
  }

  private func serviceRows(_ host: HostPage, _ service: Service, editable: Bool) {
    let entries = host.settings[service.key]?.fields ?? [:]
    host.rows.section(service.title, subtitle: service.detail,
      headerAction: host.button(service.add, for: service.title, enabled: editable && !host.settings.isEmpty) { [weak self] in
        self?.editService(host, service, id: nil, entry: nil)
      })
    if entries.isEmpty { host.rows.item(service.empty) }
    for (id, entry) in entries.sorted(by: { $0.key < $1.key }) {
      let url = entry["url"]?.string ?? entry["baseUrl"]?.string ?? "", kind = entry["kind"]?.string ?? ""
      let known = service.kinds.first { $0.kind == kind && ($0.url == url || service.key == "usageLimitSources") }
      let name = entry["label"]?.string ?? (service.key == "textGenerators" ? known?.title : nil) ?? URL(string: url)?.host ?? id
      host.rows.item(name, [service.key == "usageLimitSources" ? known?.title : nil, url].compactMap { $0 }
        .filter { !$0.isEmpty }.joined(separator: " · "), controls: [
        host.button("Remove", for: name, enabled: editable, destructive: true) {
          host.confirm(NativeStrings.format("Remove %@?", name), service.removal, "Remove") { host.patch([service.key: .object([id: .null])]) }
        },
        host.button("Edit", for: name, enabled: editable) { [weak self] in self?.editService(host, service, id: id, entry: entry) },
        SettingsSwitch(NativeStrings.format("Enable %@", name), on: entry["enabled"]?.bool != false, enabled: editable) { on in
          var next = entry.fields
          next["enabled"] = .bool(on)
          host.patch([service.key: .object([id: service.key == "textGenerators" ? .object(["update": .object(next)]) : .object(next)])])
        },
      ])
    }
  }

  private func editService(_ host: HostPage, _ service: Service, id: String?, entry: JSONValue?) {
    guard let window else { return }
    let field = service.key == "textGenerators" ? "baseUrl" : "url"
    let old = entry?[field]?.string ?? ""
    let form = SettingsForm(workspace.s, title: entry == nil ? service.add : NativeStrings.format("Edit %@", entry?["label"]?.string ?? NativeStrings.text(service.title)),
      language: workspace.p.language)
    var picker: Choice?
    let address: NSTextField
    if entry == nil {
      weak var target: NSTextField?
      let choice = Choice("Service", service.kinds.map(\.title), service.kinds[0].title) { title in
        target?.stringValue = service.kinds.first { $0.title == title }?.url ?? ""
      }
      form.add("Service", choice, height: 28)
      picker = choice
      address = form.field("Address", value: service.kinds[0].url)
      target = address
    } else { address = form.field("Address", value: old) }
    let secret = form.field("Key", secure: true)
    let label = form.field("Name (optional)", value: entry?["label"]?.string ?? "")
    form.note(entry == nil ? "The key is stored on the computer." : "Leave the key empty to keep the saved one. A new address needs its key again.")
    form.present(on: window) {
      let kind = entry?["kind"]?.string ?? service.kinds[max(0, picker?.indexOfSelectedItem ?? 0)].kind
      let url = address.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      let key = secret.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      let entries = host.settings[service.key]?.fields ?? [:]
      let keeps = entry != nil && url == old
      let taken = service.key == "usageLimitSources"
        && entries.contains { $0.key != id && $0.value["url"]?.string == url && $0.value["kind"]?.string == kind }
      if let problem = Self.serviceProblem(kind: kind, address: url, secret: key, keepsKey: keeps, taken: taken) { return problem }
      var next = entry?.fields ?? ["enabled": .bool(true)]
      next["kind"] = .string(kind)
      next[field] = .string(kind == "local" ? "" : url)
      if kind == "local" { next[service.secret] = .string("") }
      else if !key.isEmpty || !keeps { next[service.secret] = .string(key) }
      let name = label.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      next["label"] = name.isEmpty ? nil : .string(name)
      let value = JSONValue.object(next)
      let place = id ?? (service.key == "textGenerators" ? "text-" : kind + "-") + UUID().uuidString.prefix(8).lowercased()
      host.patch([service.key: .object([place: entry != nil && service.key == "textGenerators" ? .object(["update": value]) : value])])
      return nil
    }
  }

  private func foxAgentRows(_ host: HostPage) {
    let rows = host.rows
    let editable = host.can()
    let foxEnabled = host.settings["foxdbForAgents"]?.bool
    rows.section("FoxDB")
    host.toggle("Use FoxDB", "FoxDB searches indexed project files and saved decisions. Ask your agent as usual.",
      on: foxEnabled == true, enabled: editable && foxEnabled != nil) { host.patch(["foxdbForAgents": .bool($0)]) }
    let foxStatus = host.answer("foxdb.status")
    let foxSelection = foxStatus?["selection"]
    let repairable = foxSelection?["repairable"]?.bool == true
    let answer = host.answer("fox.agents")
    let agents = answer?.elements ?? answer?["agents"]?.elements ?? []
    let toolFailed = agents.contains { ["missing", "broken"].contains($0["foxdb"]?.string ?? "") }
    if repairable && (foxStatus?["fox"]?.bool != true || foxStatus?["foxd"]?.bool != true
      || foxStatus?["version"]?["state"]?.string != "ok" || toolFailed) {
      rows.item("FoxDB unavailable", "Fox could not start its bundled FoxDB.", controls: [
        host.button("Repair", for: "FoxDB", enabled: host.can("providers:manage")) { host.call("foxdb.update") },
      ])
    }
    if foxEnabled == true, let conversation = workspace.primary,
      (ComputerID.computer(conversation.id) ?? workspace.owner?.destination?.environmentID ?? "current") == host.target?.id {
      let example = "Where is project setup handled?"
      rows.item("Try a question", controls: [host.button(example, for: "FoxDB") { [weak self, weak conversation] in
        self?.window?.close()
        conversation?.insertPrompt(NativeStrings.text(example))
      }])
    }
    rows.section("Fox in your agents")
    for (key, title, detail) in [
      ("claudeFoxDevEnabled", "Fox skills", "Ways of working for planning, building and checking."),
      ("nativeTerminalFoxTools", "Fox tools in native tabs", "Agents that you start in a terminal tab get them too."),
    ] {
      host.toggle(title, detail, on: host.settings[key]?.bool ?? true, enabled: editable && !host.settings.isEmpty) {
        host.patch([key: .bool($0)])
      }
    }
    let answer = host.answer("fox.agents")
    let providers = (host.config["providers"]?.elements ?? []).map { ProviderSummary($0, hidePrivateDetails: workspace.p.broadcastMode == true) }
    let foxdb = ["fox": "FoxDB on", "hints": "FoxDB context only", "settings": "FoxDB from Fox settings", "own": "Own FoxDB",
      "off": "FoxDB off", "missing": repairable ? "FoxDB unavailable" : "FoxDB missing",
      "broken": "FoxDB unavailable", "away": "FoxDB folder missing",
      "external": "Own OpenCode server"]
    let skills = ["fox": "Fox skills on", "own": "Own Fox skills", "off": "Fox skills off", "other-pack": "Fox skills off",
      "unsupported": "Fox skills unavailable"]
    if answer == nil, let reason = host.failure("fox.agents") { host.unavailable("Could not check agents.", reason) }
    let order = host.settings["foxSkillsByAgent"]?.fields ?? [:]
    let canChoose = editable && host.settings["claudeFoxDevEnabled"]?.bool != false
    func choose(_ id: String, _ value: JSONValue) {
      var next = order
      next[id] = value
      host.patch(["foxSkillsByAgent": .object(next)])
    }
    for agent in agents {
      let id = agent["instanceId"]?.string ?? ""
      let name = providers.first { $0.id == id }?.name ?? ProviderSummary.names[id] ?? id
      let state = agent["skills"]?.string ?? ""
      let text = [foxdb[agent["foxdb"]?.string ?? ""], skills[state]].compactMap { $0.map(NativeStrings.text) }.joined(separator: " · ")
      var controls: [NSView] = []
      if let pack = agent["skillPack"]?.string, ["fox", "off", "other-pack"].contains(state) {
        controls.append(host.choice(NativeStrings.format("Fox skills for %@", name),
          [("Fox first", "fox-first"), (NativeStrings.format("Only %@", pack), "only-pack"), ("Both, no order", "both")],
          selected: agent["skillOrder"]?.string ?? (state == "other-pack" ? "only-pack" : nil), enabled: canChoose) {
          choose(id, .string($0))
        })
      } else if ["fox", "off"].contains(state) {
        controls.append(SettingsSwitch(NativeStrings.format("Fox skills for %@", name), on: state == "fox", enabled: canChoose) { choose(id, .bool($0)) })
      }
      rows.item(name, text, controls: controls)
    }
    if let saved = host.answer("savedSkills.list")?.elements {
      rows.item("Saved skills", "Ways of working you saved from a chat with Save as skill.")
      let operates = host.can("orchestration:operate")
      for skill in saved {
        let name = skill["name"]?.string ?? ""
        let project = skill["projectId"]?.string
        let place = project.map { id in host.target?.shell.projects.first { $0.id == id }?.name ?? "A removed project" }
          ?? "All projects"
        rows.item(name, skill["description"]?.string ?? "", details: [place], controls: [
          host.button("Remove", for: name, enabled: operates, destructive: true) {
            host.confirm(NativeStrings.format("Remove the skill %@?", name), "It goes to the trash of the computer that runs Fox.", "Remove") {
              host.call("savedSkills.remove", ["projectId": skill["projectId"] ?? .null, "name": .string(name)])
            }
          },
          host.button("Edit", for: name, enabled: operates) { [weak self] in self?.editSkill(host, skill) },
        ])
      }
    }
    rows.item("Learning", controls: [host.button("Open", for: "Learning") { [weak self] in self?.select(.learning) }])
  }

  private func editSkill(_ host: HostPage, _ skill: JSONValue) {
    guard let window else { return }
    let form = SettingsForm(workspace.s, title: "Edit skill", language: workspace.p.language)
    let detail = form.field("When to use it", value: skill["description"]?.string ?? "")
    let steps = form.multiline("Instructions", value: skill["instructions"]?.string ?? "")
    form.present(on: window) {
      let what = detail.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      let how = steps.string.trimmingCharacters(in: .whitespacesAndNewlines)
      guard (1...1024).contains(what.count), (1...50_000).contains(how.count) else {
        return "Enter a description and instructions within the allowed lengths."
      }
      let old = ["name", "description", "instructions"].reduce(into: [String: JSONValue]()) { $0[$1] = skill[$1] }
      host.call("savedSkills.save", ["projectId": skill["projectId"] ?? .null,
        "skill": .object(["name": skill["name"] ?? .string(""), "description": .string(what), "instructions": .string(how)]),
        "replaces": .object(old)])
      return nil
    }
  }

  private func addProvider(_ host: HostPage, drivers: [ProviderSummary]) {
    guard let window else { return }
    var seen = Set<String>()
    let kinds = drivers.filter { seen.insert($0.driver).inserted }.map { ($0.driver, ProviderSummary.names[$0.driver] ?? $0.name) }
    guard let first = kinds.first else { return }
    let form = SettingsForm(workspace.s, title: "Add provider", verb: "Add", language: workspace.p.language)
    let choice = Choice("Provider", distinctDisplayNames(kinds.map(\.1)), first.1) { _ in }
    form.add("Provider", choice, height: 28)
    let name = form.field("Name")
    form.present(on: window) { [weak self] in
      let title = name.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      guard (1...100).contains(title.count) else { return "Enter a name of up to 100 characters." }
      let id = "provider-" + UUID().uuidString.lowercased()
      self?.hostState.provider = id
      self?.change(host, id, driver: kinds[max(0, choice.indexOfSelectedItem)].0, operation: "create") {
        $0["displayName"] = .string(title)
      }
      return nil
    }
  }

  private func addVariable(_ host: HostPage, _ provider: ProviderSummary) {
    guard let window else { return }
    let form = SettingsForm(workspace.s, title: "Add variable", verb: "Add", language: workspace.p.language)
    let name = form.field("Name")
    let value = form.field("Value", secure: true)
    form.note("Fox keeps the value on the computer and does not show it again.")
    form.present(on: window) { [weak self] in
      let key = name.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      guard key.range(of: #"^[A-Za-z_][A-Za-z0-9_]*$"#, options: .regularExpression) != nil else {
        return "Use letters, numbers and underscores for the name."
      }
      let entry = JSONValue.object(["name": .string(key), "value": .string(value.stringValue), "sensitive": .bool(true)])
      self?.change(host, provider.id, driver: provider.driver) { instance in
        instance["environment"] = .array((instance["environment"]?.elements ?? []).filter { $0["name"]?.string != key } + [entry])
      }
      return nil
    }
  }

  #if !FOX_STORE
    func agentSetup(_ server: RemoteServer) -> EngineSetup? { workspace.owner?.root.setup(for: server) }

    func checkNote(_ server: RemoteServer, _ id: String) -> String? {
      guard let model = agentSetup(server)?.model, let check = model.checks[id] else { return nil }
      if let problem = model.problems[id] { return AgentSignInReasons.text(problem) }
      if case .failed(let reason) = check { return AgentSignInReasons.text(reason) }
      return check.words.map { NativeStrings.text($0) }
    }

    func manageSetup(_ row: SetupRow, github: GitHubSetup? = nil, server chosen: RemoteServer? = nil, computer: String? = nil,
      question: AgentSetupModel.Question? = nil) {
      guard workspace.live, let server = chosen ?? workspace.server as? RemoteServer else { return }
      agentSetup(server)?.manage(row, github: github, computer: computer, question: question)
    }
  #endif
}

final class ProviderTabs: Surface {
  private var buttons: [ActionButton] = []

  init(_ style: Style, providers: [ProviderSummary], selected: String?, choose: @escaping (String) -> Void) {
    super.init(frame: .zero)
    for provider in providers {
      let on = provider.id == selected
      let button = SettingsTabButton()
      button.run = { choose(provider.id) }
      button.target = button
      button.action = #selector(ActionButton.invoke)
      button.title = ""
      button.isBordered = false
      button.paint(on ? style.sidebarSelected : .clear, style.corner(10))
      button.setAccessibilityRole(.radioButton)
      button.setAccessibilityLabel([provider.name, provider.version, provider.headline].compactMap { $0 }.joined(separator: ", "))
      button.setAccessibilityValue(on ? 1 : 0)
      button.setAccessibilitySelected(on)
      let logo = NSImageView(image: style.providerIcon(driver: provider.driver, name: provider.name))
      logo.imageScaling = .scaleProportionallyUpOrDown
      button.put(logo, 10, 11, 28, 28)
      button.name = style.label(provider.name, -1, style.text, .medium)
      button.status = style.label(NativeStrings.parts(provider.headline), -2.5, provider.ready || !provider.enabled ? style.muted : style.text.withAlphaComponent(0.85))
      for label in [button.name, button.status].compactMap({ $0 }) {
        label.lineBreakMode = .byTruncatingTail
        button.addSubview(label)
      }
      buttons.append(button)
      addSubview(button)
    }
    setAccessibilityElement(true)
    setAccessibilityRole(.radioGroup)
    setAccessibilityLabel(NativeStrings.text("Agents & accounts"))
  }

  required init?(coder: NSCoder) { fatalError() }

  private func columns(_ width: CGFloat) -> Int { max(1, min(4, Int((width - 12) / 164))) }

  func height(for width: CGFloat) -> CGFloat {
    CGFloat((buttons.count + columns(width) - 1) / columns(width)) * 54 + 12
  }

  override func layout() {
    super.layout()
    let count = columns(bounds.width)
    let width = floor((bounds.width - 12) / CGFloat(count))
    for (index, button) in buttons.enumerated() {
      put(button, 6 + CGFloat(index % count) * width, 6 + CGFloat(index / count) * 54, width - 4, 50)
    }
  }
}

private final class SettingsTabButton: ActionButton {
  var name, status: NSTextField?
  override var canBecomeKeyView: Bool { !isHiddenOrHasHiddenAncestor }

  override func layout() {
    super.layout()
    if let name { put(name, 46, 7, bounds.width - 52, 19) }
    if let status { put(status, 46, 25, bounds.width - 52, 17) }
  }

  override func hitTest(_ point: NSPoint) -> NSView? { super.hitTest(point) == nil ? nil : self }
}

extension Provider {
  var settingsName: String {
    instanceId == "devReplay" && (displayName == nil || displayName == instanceId) ? "Replay" : title
  }
}
