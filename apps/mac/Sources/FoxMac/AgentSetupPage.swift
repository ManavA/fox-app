#if !FOX_STORE
  import AppKit
  import FoxKit
  import SwiftUI

  struct SetupCommand: Equatable {
    let text: String
    var reportsExit = false

    var terminalInput: String {
      guard reportsExit else { return text }
      let quoted = text.replacingOccurrences(of: "'", with: "'\"'\"'")
      return "exec /bin/bash -o pipefail -c '" + quoted + "'"
    }

    static func install(_ driver: String) -> Self? {
      let command: String?
      switch driver {
      case "claudeAgent": command = "curl -fsSL https://claude.ai/install.sh | bash"
      case "codex":
        command = "curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh"
      case "antigravity": command = "curl -fsSL https://antigravity.google/cli/install.sh | bash"
      case "kiro": command = "curl -fsSL https://cli.kiro.dev/install | bash"
      case "fx": command = "curl -fsSL https://fx.sh/setup.sh | bash"
      case "opencode": command = "curl -fsSL https://opencode.ai/install | bash"
      case "pi":
        command =
          #"npm install -g --prefix "$HOME/.local" --ignore-scripts @earendil-works/pi-coding-agent"#
      case "githubCopilot": command = #"npm install -g --prefix "$HOME/.local" @github/copilot"#
      case "github": command = "brew install gh"
      default: command = nil
      }
      return command.map { Self(text: $0, reportsExit: true) }
    }

    static func login(_ driver: String) -> Self? {
      switch driver {
      case "muse": Self(text: "muse login")
      case "fx": Self(text: "fx login")
      case "opencode": Self(text: "opencode auth login")
      default: nil
      }
    }

    /// Agents that sign in inside Fox and can also do it in a terminal.
    static let secondWay = ["claudeAgent", "codex"]

    /// The name of the program that shares its login with the terminal.
    static func sharedLogin(_ driver: String) -> String? {
      ["claudeAgent": "Claude Code", "codex": "Codex", "githubCopilot": "Copilot"][driver]
    }

    /// Nil for a path that one line of a terminal cannot hold.
    static func login(_ driver: String, program: String?) -> Self? {
      guard secondWay.contains(driver) else { return nil }
      let words = driver == "claudeAgent" ? ("claude", "auth login") : ("codex", "login")
      let program = program.flatMap { $0.isEmpty ? nil : $0 } ?? words.0
      guard !program.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains) else { return nil }
      return Self(text: quoted(program) + " " + words.1)
    }

    private static func quoted(_ path: String) -> String {
      if path.wholeMatch(of: /[A-Za-z0-9_.\/~][A-Za-z0-9_.\/:\-]*/) != nil { return path }
      let home = path.hasPrefix("~/") ? "~/" : ""
      return home + "'" + path.dropFirst(home.count).replacing("'", with: #"'"'"'"#) + "'"
    }

    static let githubLogin = Self(text: "gh auth login --hostname github.com --web")
  }

  struct SetupRow: Identifiable {
    let id, driver, title: String
    var found: Bool
    let enabled: Bool
    let version, auth: String?
    let canSignIn, canAuthenticate: Bool
    var docs: URL?
    var vendor: String?
    var canLogout: Bool?
    var accountEmail: String?
    var usesAPIKey = false
    var tooOld = false

    init(_ agent: SetupAgent) {
      id = agent.id
      driver = agent.driver
      title = agent.displayName ?? agent.id
      found = agent.installed
      enabled = agent.enabled
      version = agent.installedVersion ?? agent.version
      auth = agent.auth.status
      canAuthenticate = agent.setup?.canAuthenticate == true
      canSignIn =
        canAuthenticate || SetupCommand.login(agent.driver) != nil
        || RemoteServer.setupKeyName(agent.driver) != nil
      docs = agent.setup?.documentationUrl
      vendor = agent.vendor
      canLogout = agent.auth.canLogout
      accountEmail = agent.auth.email
      usesAPIKey = agent.auth.usesAPIKey
      tooOld = agent.installed && agent.compatibilityAdvisory?.status == "broken"
    }

    var signedIn: Bool { auth == "authenticated" }
    var unchecked: Bool { found && enabled && canAuthenticate && !signedIn && auth != "unauthenticated" }
    var canSignOut: Bool { driver != "github" && signedIn && (canLogout ?? (canAuthenticate && !usesAPIKey)) }
    var hasKeyAccount: Bool { usesAPIKey || keyName != nil || catalog != nil }
    /// Copilot without its own login uses the one of the GitHub CLI.
    var usesGitHubLogin: Bool { driver == "githubCopilot" && signedIn && canLogout == false && canAuthenticate }
    var catalog: OnboardingAgentCatalog? { vendor == "dsh" ? nil : vendor.flatMap(OnboardingAgentCatalog.init) }
    var keyName: String? { vendor == "dsh" ? "DEEPSEEK_API_KEY" : vendor == nil ? RemoteServer.setupKeyName(driver) : nil }
    var hasSecondWay: Bool { found && canAuthenticate && vendor == nil && SetupCommand.secondWay.contains(driver) }

    init(github: GitHubSetup?) {
      id = "source-control-github"
      driver = "github"
      title = "GitHub"
      found = github?.status == "available"
      enabled = true
      version = github?.version?.value
      auth = github?.auth.status
      canAuthenticate = false
      canSignIn = found || github?.appSignIn == true
      docs = URL(string: "https://cli.github.com/")
    }

    @MainActor var status: String {
      let login =
        switch auth {
        case "authenticated": "Signed in"
        case "unauthenticated": "Not signed in"
        default: "Sign-in status unknown"
        }
      guard found else { return NativeStrings.text("Not installed") }
      if tooOld { return oldVersion }
      return [NativeStrings.text("Found"), version, NativeStrings.text(login), enabled ? nil : NativeStrings.text("Off")]
        .compactMap { $0 }.joined(separator: ", ")
    }

    var ready: Bool { enabled && found && !tooOld && auth == "authenticated" }
    @MainActor var oldVersion: String {
      version.map { NativeStrings.format("Version %@ on this computer is too old.", $0) } ?? NativeStrings.text("The version on this computer is too old.")
    }
    @MainActor var onboardingState: String {
      if ready { return "Ready" }
      if !enabled { return "Off" }
      if !found { return "Not set up" }
      if tooOld { return oldVersion }
      if auth == "unauthenticated" { return "Sign in to use this agent" }
      return status
    }

    var actionTitle: String {
      if auth == "authenticated" { return "Manage" }
      if canSignIn && (found || driver == "github") { return "Sign in…" }
      return found ? "Details…" : "Set up…"
    }

    var symbol: String { driver == "github" ? "point.3.connected.trianglepath.dotted" : "cpu" }
  }

  @MainActor final class AgentSetupModel: ObservableObject {
    let server: RemoteServer?
    let local: Bool
    @Published var style: Style?
    @Published var width: CGFloat = 492
    var provider: ((String) -> Provider?)?
    var expandMoreAgents = false
    @Published var onboardingQueue = [SetupRow]()
    @Published var agents: [SetupRow] = [] {
      didSet {
        for row in agents where row.auth == "authenticated" && oldValue.first(where: { $0.id == row.id })?.auth != "authenticated" {
          forgetFailure(row)
        }
        if following == nil, let row = focused, let now = agents.first(where: { $0.id == row.id }), now.canAuthenticate { follow(now) }
      }
    }
    @Published var github: GitHubSetup?
    @Published var loaded = false
    @Published var githubLoaded = false
    @Published var offersDeepSeekHarness = false
    var command: ShellCommand?
    @Published private(set) var commandResult: String?
    @Published var failure: String?
    @Published var focused: SetupRow?
    @Published var auth: AgentSignIn?
    @Published var device: GitHubSignIn?
    @Published var review: SetupCommand?
    @Published var showsInstallCommand = false
    private var lastInstall: String?
    @Published var busy = false
    @Published var showingKey = false
    enum Question { case signOut, switchAccount, removeKey }
    @Published var hidePrivateDetails = false
    @Published private(set) var pendingSignOuts = Set<String>()
    @Published var confirming: Question?
    @Published var waysShown = false
    @Published var keySaved = false
    @Published var savedVendor: SavedVendor?
    /// Fox keeps the login of a managed Codex itself. Nil until the settings are read.
    @Published var managed: Bool?
    private var method: String?
    var runCommand: ((SetupCommand, SetupRow) -> Void)?
    var installDedicatedAgent: ((SetupCommand, String) -> Void)?
    /// Nil where Settings cannot show this agent.
    var openSettings: ((SetupRow) -> Void)?
    lazy var computer = local ? Host.current().localizedName ?? NativeStrings.text("this computer") : NativeStrings.text("this computer")
    var openURL: (URL) -> Bool = { Outside.open($0) }
    /// The person pressed Sign in and has not seen the page yet.
    var wantsPage = false
    @Published private(set) var openedPage: URL?
    @Published private(set) var pageProblem = false
    @Published private(set) var signInProblem: String?
    @Published private(set) var confirmed = false
    enum AccountCheck: Equatable {
      case running, browser, asks, elsewhere, failed(String)

      /// What goes on, in words. Nil after the end.
      var words: String? {
        switch self {
        case .running: "Checking your sign-in…"
        case .browser: AgentSignInWords.browser
        case .asks: AgentSignInWords.asks
        case .elsewhere: AgentSignInWords.elsewhereNow
        case .failed: nil
        }
      }
    }
    /// What goes on without the page, by agent.
    @Published var checks = [String: AccountCheck]() {
      didSet { if checks != oldValue { tell(github: checks[Self.github] != oldValue[Self.github]) } }
    }
    /// Why the last Cancel did not work, by agent.
    @Published private(set) var problems = [String: String]() {
      didSet { if problems != oldValue { tell(github: problems[Self.github] != oldValue[Self.github]) } }
    }
    private func tell(github: Bool) {
      NotificationCenter.default.post(name: .nativeAgentCheckChanged, object: nil, userInfo: ["github": github])
    }
    /// The server owns a running sign-in, so these only repeat its newest state.
    private var follows = [String: (task: Task<Void, Never>, state: AgentSignIn?)]()
    /// The flow whose answer is on its way to the server.
    private var answering: String?
    private var sent: String?
    /// The question of each flow that has its answer, also after the page was left.
    private var accepted = [String: String]()
    /// The newest account check of each agent: an older one no longer counts.
    private var accountChecks = [String: UUID]()
    private var following: String?
    static let github = "source-control-github"
    /// A GitHub sign-in that waits for the browser while its page is closed.
    private var waitingDevice: GitHubSignIn?
    private var githubWait: Task<Void, Never>?
    private var stopping = [String: Task<Void, Error>]()
    private var flowTask: Task<Void, Never>?
    private var actionTask: Task<Void, Never>?
    private var actionAgent: String?
    private var actionID = UUID()
    private var refreshedFlow: String?

    init(server: RemoteServer?, local: Bool = true) {
      self.server = server
      self.local = local
    }

    func watch() async {
      guard let server else { return }
      async let discovery: Void = refreshGitHub()
      async let dedicated: Void = checkDedicatedCatalog()
      do {
        for try await snapshot in server.setupAgents() {
          loaded = true
          agents = snapshot.map(SetupRow.init)
          pendingSignOuts.subtract(agents.filter { !$0.signedIn }.map(\.id))
          agents.forEach { attend($0) }
        }
      } catch  where !Task.isCancelled {
        failure = "Couldn’t load agents. Try again."
      } catch {}
      _ = await (discovery, dedicated)
    }

    private func checkDedicatedCatalog() async {
      guard let server else { return }
      offersDeepSeekHarness = (try? await server.offersDeepSeekHarness()) == true
    }

    /// Nil when terminals have the command already, or Fox cannot set it up.
    var commandOffer: String? {
      if let commandResult { return commandResult }
      guard let command, command.state == .missing, let startup = command.startup else { return nil }
      let use = NativeStrings.text("Use fox-app from any terminal.")
      return command.addsLine ? use + " " + NativeStrings.format("Adds one line to %@.", startup.name) : use
    }
    @Published private(set) var commandAdded = false

    func addCommand() {
      guard let command else { return }
      do {
        try command.add()
        commandAdded = true
        commandResult = NativeStrings.text("Open a new terminal to use fox-app.")
      } catch { commandResult = NativeStrings.text("Fox could not add the command.") + " " + error.localizedDescription }
    }

    func refreshGitHub() async {
      guard let server else { return }
      do {
        github = try await server.githubSetup()
        githubLoaded = true
      } catch  where !Task.isCancelled {
        failure = "Couldn’t check GitHub. Try again."
      } catch {}
    }

    func refresh(_ row: SetupRow? = nil) {
      perform("Couldn’t refresh the connection.") { [weak self] server in
        if row?.driver != "github" { try await server.refreshSetupAgent(row?.id) }
        if row == nil || row?.driver == "github" { await self?.refreshGitHub() }
      }
      if let row, row.id == focused?.id { loadSaved() }
    }

    /// Another login succeeded or starts, so the reason of an older one no longer counts.
    private func forgetFailure(_ row: SetupRow) {
      if case .failed = checks[row.id] { checks[row.id] = nil }
    }

    /// Asks the agent who is signed in, without a new login.
    func checkAccount(_ row: SetupRow) {
      guard let server, checks[row.id]?.words == nil else { return }
      checks[row.id] = .running
      let id = UUID()
      accountChecks[row.id] = id
      Task { [weak self, stopping] in
        _ = await stopping[row.id]?.result
        var result: AccountCheck?
        do { try await server.checkSetupAgentAccount(row.id) } catch FoxClientError.rejected(let reason) where reason != "RPC" {
          result = .failed(reason)
        } catch { result = .failed("Couldn’t refresh the connection.") }
        guard let self, accountChecks[row.id] == id else { return }
        accountChecks[row.id] = nil
        checks[row.id] = result
      }
    }

    /// Shows what the server says about this agent's sign-in while its page is closed.
    func attend(_ row: SetupRow, _ state: AgentSignIn? = nil) {
      guard let server, row.canAuthenticate, focused?.id != row.id, follows[row.id] == nil else { return }
      let task = Task { [weak self, ending = stopping[row.id]] in
        _ = await ending?.result
        guard !Task.isCancelled else { return }
        var shown = state?.running == true ? state : nil
        do {
          for try await state in server.agentSignInStates(row.id) {
            guard !Task.isCancelled else { return }
            self?.follows[row.id]?.state = state
            if state.running { shown = state; self?.show(row); continue }
            guard let last = shown else { continue }
            shown = nil
            if state.flowId != last.flowId || state.phase == "succeeded" || last.flowId == nil {
              try? await server.refreshSetupAgent(row.id)
              guard !Task.isCancelled else { return }
            }
            let failed = state.phase == "failed" && state.flowId != nil && state.flowId == last.flowId
            self?.ended(row, failed ? .failed(state.message ?? "Sign-in failed. Start again.") : nil)
          }
        } catch {}
        guard !Task.isCancelled else { return }
        self?.follows[row.id] = nil
        if shown != nil { self?.ended(row, .failed("Couldn’t refresh the connection.")) }
      }
      follows[row.id] = (task, state)
      show(row)
    }

    private func show(_ row: SetupRow) {
      guard let state = follows[row.id]?.state, state.running else { return }
      accountChecks[row.id] = nil
      let taken = state.flowId.flatMap { accepted[$0] }
      checks[row.id] = state.flowId == nil ? .elsewhere
        : state.phase != "waiting" || taken != nil && taken == state.interaction?.id ? .running
        : state.finishesInBrowser(here: local) ? .browser
        : state.interaction == nil ? .running : .asks
    }

    private func ended(_ row: SetupRow, _ result: AccountCheck?) {
      problems[row.id] = nil
      checks[row.id] = result
    }

    /// The page shows the sign-in itself again.
    private func takeBack(_ row: SetupRow) {
      guard let follow = follows.removeValue(forKey: row.id) else { return }
      follow.task.cancel()
      if follow.state?.running == true { ended(row, nil) }
    }

    /// The server of this model is gone.
    func retire() {
      follows.values.forEach { $0.task.cancel() }
      follows = [:]
    }

    func canCancel(_ row: SetupRow) -> Bool {
      row.driver == "github" ? waitingDevice != nil : follows[row.id]?.state?.cancels != nil
    }

    func enable(_ row: SetupRow) {
      perform("Couldn’t turn on the agent.") { server in
        try await server.enableSetupAgent(row.id, driver: row.driver)
        try await server.refreshSetupAgent(row.id)
      }
    }

    func select(_ row: SetupRow, signIn: Bool = false) {
      if signIn, focused?.id == row.id, let auth, auth.running, auth.flowId != nil {
        wantsPage = true
        take(auth)
        return
      }
      // A cancelled agent still needs a moment to stop, and refuses a new sign-in until then.
      let ending = actionAgent == row.id ? actionTask : nil
      clear()
      takeBack(row)
      focused = row
      if row.driver == "github" {
        if let prompt = waitingDevice { device = prompt }
        waitingDevice = nil
        checks[Self.github] = nil
        return
      }
      loadSaved()
      guard row.canAuthenticate else {
        auth = .idle
        return
      }
      follow(row, signIn: signIn, after: ending)
    }

    func loadSaved() {
      guard let server, let row = focused, row.catalog != nil || row.keyName != nil || row.canAuthenticate && row.vendor == nil else { return }
      Task { [weak self] in
        do {
          let vendor = row.catalog == nil ? nil : try await server.savedVendor(row.id)
          var key = false
          if let name = row.keyName { key = try await server.setupKeySaved(row.id, name: name) }
          let fields = row.hasSecondWay || row.driver == "codex" ? try await server.providerLaunchFields(row.id) : [:]
          guard let self, focused?.id == row.id else { return }
          managed = fields["setupMode"] == "managed"
          savedVendor = vendor
          keySaved = key
        } catch {
          if let self, focused?.id == row.id { failure = "Couldn’t refresh the connection." }
        }
      }
    }

    private func follow(_ row: SetupRow, signIn: Bool = false, after ending: Task<Void, Never>? = nil) {
      following = row.id
      flowTask = Task { [weak self, server, stopping] in
        await ending?.value
        _ = await stopping[row.id]?.result
        // The ended action can itself have cancelled a sign-in that started late.
        _ = await self?.stopping[row.id]?.result
        guard let server, !Task.isCancelled else { return }
        defer { if !Task.isCancelled { self?.following = nil } }
        var pressed = signIn && row.found && row.enabled && row.auth == "unauthenticated"
        do {
          for try await state in server.agentSignInStates(row.id) {
            guard let self, focused?.id == row.id, !Task.isCancelled else { return }
            if pressed && state.running { wantsPage = true }
            take(state)
            if pressed, let atOnce = Self.startsAtOnce(row.driver, state) {
              pressed = false
              if atOnce { start(row, method: state.methods?.first?.id) }
            }
            if state.phase == "succeeded", let flow = state.flowId, refreshedFlow != flow {
              refreshedFlow = flow
              pendingSignOuts.remove(row.id)
              confirmed = true
              try? await server.refreshSetupAgent(row.id)
              confirmed = false
            }
          }
        } catch  where !Task.isCancelled {
          self?.failure = "Couldn’t load sign-in methods."
        } catch {}
      }
    }

    /// An agent with one way to sign in needs no second press. Nil while its ways are not known.
    static func startsAtOnce(_ driver: String, _ state: AgentSignIn) -> Bool? {
      if state.running { return false }
      if let methods = state.methods { return methods.count == 1 }
      return ["antigravity", "cursor"].contains(driver) ? true : nil
    }

    /// The answer is on its way, and the agent has not moved on yet.
    var answered: Bool { sent != nil && sent == auth?.interaction?.id }

    func take(_ state: AgentSignIn, answer: Bool = false) {
      // The stream can be ahead of the answer to the start.
      if answer, let flow = state.flowId, flow == auth?.flowId { return }
      if state.flowId != auth?.flowId || state.phase != auth?.phase { signInProblem = nil }
      if state.flowId != auth?.flowId {
        forgetPage()
        waysShown = false
      }
      if state.flowId != auth?.flowId || state.interaction?.id != auth?.interaction?.id {
        sent = state.flowId.flatMap { accepted[$0] }.flatMap { $0 == state.interaction?.id ? $0 : nil }
      }
      auth = state
      guard wantsPage, state.phase == "waiting", state.interaction?.requiresConsent != true,
        state.interaction?.type != "deviceCode", page != nil else { return }
      wantsPage = false
      openPage()
    }

    private func forgetPage() {
      openedPage = nil
      pageProblem = false
    }

    var page: URL? { Self.webPage(auth?.page) }

    func openPage() { open(page: page) }
    func openGitHubPage() { open(page: Self.webPage(device?.verificationUri)) }

    private func open(page: URL?) {
      guard let page else { return }
      pageProblem = !openURL(page)
      openedPage = pageProblem ? nil : page
    }

    var otherWays: [AgentSignIn.Method] {
      let methods = auth?.methods ?? []
      let active = method ?? methods.first?.id
      return methods.filter { $0.id != active }
    }

    func switchWay(_ row: SetupRow, to method: String) {
      start(row, method: method, replacing: auth?.running == true ? auth?.flowId : nil)
    }

    func offersTerminal(_ row: SetupRow) -> Bool { local && row.hasSecondWay && managed == false }

    func useTerminal(_ row: SetupRow) {
      var command: SetupCommand?
      leaveSignIn("Couldn’t run the command in Fox.", first: { server in
        let fields = try await server.providerLaunchFields(row.id)
        guard fields["setupMode"] != "managed" else { throw FoxClientError.invalidFrame }
        command = SetupCommand.login(row.driver, program: fields["binaryPath"])
        if command == nil { throw FoxClientError.rejected(AgentSignInWords.badPath) }
      }) { [weak self] _ in
        if self?.focused?.id == row.id { self?.review = command }
      }
    }

    func offersSettings(_ row: SetupRow) -> Bool { row.driver == "antigravity" && openSettings != nil }

    func showSettings(_ row: SetupRow) {
      guard auth?.running == true, server != nil else { openSettings?(row); return }
      leaveSignIn("Couldn’t cancel the sign-in. Try again.") { [weak self] _ in self?.openSettings?(row) }
    }

    func steps(_ row: SetupRow) -> AgentSteps? { AgentSteps(row, auth, opened: openedPage != nil, answered: answered) }

    func useKey() {
      leaveSignIn("Couldn’t cancel the sign-in. Try again.") { [weak self] _ in self?.showingKey = true }
    }

    /// What can fail comes first, so that it costs nobody a running sign-in.
    private func leaveSignIn(_ problem: String, first: (@MainActor (RemoteServer) async throws -> Void)? = nil, then: @escaping @MainActor (RemoteServer) async throws -> Void) {
      guard let row = focused else { return }
      let flow = auth?.running == true ? auth?.flowId : nil
      perform(problem, explained: true) { [weak self] server in
        try await first?(server)
        self?.wantsPage = false
        if let flow { try await self?.stopped(row, flow) }
        try await then(server)
      }
    }

    /// Another way starts only after this one has ended.
    private func stopped(_ row: SetupRow, _ flow: String) async throws {
      do { try await stop(row, flow)?.value } catch {
        throw FoxClientError.rejected("Couldn’t cancel the sign-in. Try again.")
      }
      try Task.checkCancellation()
    }

    func signedIn(_ row: SetupRow) -> Bool {
      !pendingSignOuts.contains(row.id) && (row.signedIn || (focused?.id == row.id && confirmed))
    }

    func accountEmail(_ row: SetupRow) -> String? {
      guard !hidePrivateDetails, signedIn(row) else { return nil }
      return row.accountEmail ?? (focused?.id == row.id ? auth?.methods?.compactMap(\.accountEmail).first : nil)
    }

    func signOut(switchAccount: Bool = false) {
      guard let row = focused, row.canSignOut else { return }
      confirming = nil
      let ways = auth?.methods ?? []
      let next = ways.count == 1 ? ways.first?.id : nil
      perform("Could not sign out. Try again.", explained: true) { [weak self, local] server in
        try await server.signOutAgent(row.id)
        guard let self, !Task.isCancelled, focused?.id == row.id else { return }
        pendingSignOuts.insert(row.id)
        confirmed = false
        try? await server.refreshSetupAgent(row.id)
        guard switchAccount, ways.count <= 1, row.canAuthenticate, !Task.isCancelled else { return }
        guard focused?.id == row.id else { return }
        method = next
        wantsPage = true
        do {
          let state = try await server.startAgentSignIn(row.id, method: next, here: local)
          guard !Task.isCancelled, focused?.id == row.id else {
            if let flow = state.flowId { _ = await stop(row, flow)?.result }
            return
          }
          take(state, answer: true)
        } catch {
          if case FoxClientError.rejected(let reason) = error { throw FoxClientError.rejected(reason) }
          throw FoxClientError.rejected("Couldn’t start sign-in.")
        }
      }
    }

    func removeKey() {
      guard let row = focused, let name = row.keyName else { return }
      confirming = nil
      perform("Couldn’t remove the key. Try again.") { [weak self] server in
        try await server.setSetupKey(row.id, driver: row.driver, name: name, value: nil)
        self?.keySaved = false
        try? await server.refreshSetupAgent(row.id)
      }
    }

    func cancelSignIn() {
      guard let row = focused, let flow = auth?.cancels else { return }
      stopAction()
      wantsPage = false
      let task = stop(row, flow)
      perform("Couldn’t cancel the sign-in. Try again.") { _ in try await task?.value }
    }

    /// Not tied to the page: leaving it must not leave the old sign-in running.
    @discardableResult private func stop(_ row: SetupRow, _ flow: String) -> Task<Void, Error>? {
      guard let server else { return nil }
      let task = Task { try await server.cancelAgentSignIn(row.id, flow: flow) }
      stopping[row.id] = task
      return task
    }

    /// Stops a sign-in without its page. Only the server says that it ended.
    func cancelWaiting(_ row: SetupRow) {
      if row.driver == "github" { cancelGitHub(); return }
      guard let flow = follows[row.id]?.state?.cancels else { return }
      problems[row.id] = nil
      let task = stop(row, flow)
      Task { [weak self] in
        do { try await task?.value } catch {
          if self?.follows[row.id]?.state?.cancels == flow { self?.problems[row.id] = "Couldn’t cancel the sign-in. Try again." }
        }
      }
    }

    func cancelGitHub() {
      guard let server, let prompt = device ?? waitingDevice else { return }
      githubWait?.cancel()
      problems[Self.github] = nil
      failure = nil
      Task { [weak self] in
        do {
          try await server.cancelGitHubSignIn()
          guard let self else { return }
          waitingDevice = nil
          device = nil
          checks[Self.github] = nil
        } catch {
          guard let self else { return }
          let words = "Couldn’t cancel the sign-in. Try again."
          if device != nil { failure = words } else { problems[Self.github] = words }
          waitForGitHub(prompt, server)
        }
      }
    }

    private func stopAction(letFinish: Bool = false) {
      actionID = UUID()
      if !letFinish { actionTask?.cancel() }
      busy = false
    }

    func clear() {
      let row = focused, left = auth
      let flow = auth?.running == true ? auth?.flowId : nil
      let cancelGitHub = row?.driver == "github" && busy && device == nil
      let browser = auth?.finishesInBrowser(here: local) == true, prompt = device
      let sending = flow != nil && answering == flow
      let past = sending || answered || auth?.phase == "verifying"
      let question = auth?.interaction?.id
      if sending, let flow { accepted[flow] = question }
      stopAction(letFinish: sending)
      flowTask?.cancel()
      following = nil
      confirmed = false
      sent = nil
      wantsPage = false
      forgetPage()
      signInProblem = nil
      focused = nil
      review = nil
      showsInstallCommand = false
      lastInstall = nil
      showingKey = false
      confirming = nil
      waysShown = false
      keySaved = false
      savedVendor = nil
      managed = nil
      method = nil
      auth = nil
      device = nil
      failure = nil
      if let row {
        let ends = flow != nil && !past && !browser
        if ends, let flow { stop(row, flow) }
        attend(row, ends ? nil : left)
      }
      if row?.driver == "github", let prompt { waitingDevice = prompt; checks[Self.github] = .browser }
      if cancelGitHub { Task { [server] in try? await server?.cancelGitHubSignIn() } }
    }

    func start(_ row: SetupRow, method: String?, replacing flow: String? = nil) {
      guard !busy else { return }
      if following == nil { follow(row) }
      accountChecks[row.id] = nil
      checks[row.id] = nil
      wantsPage = flow == nil
      perform("Couldn’t start sign-in.", explained: true) { [weak self, local] server in
        if let flow {
          try await self?.stopped(row, flow)
          self?.wantsPage = true
        }
        self?.method = method
        let state = try await server.startAgentSignIn(row.id, method: method, here: local)
        guard !Task.isCancelled, self?.focused?.id == row.id else {
          if let flow = state.flowId { _ = await self?.stop(row, flow)?.result }
          return
        }
        self?.take(state, answer: true)
      }
    }

    func startGitHub() {
      guard github?.appSignIn == true else {
        if local { review = .githubLogin }
        return
      }
      perform("GitHub sign-in didn’t finish. Try again.") { [weak self] server in
        let prompt = try await server.startGitHubSignIn()
        try Task.checkCancellation()
        self?.forgetPage()
        self?.device = prompt
        self?.waitForGitHub(prompt, server)
      }
    }

    private func waitForGitHub(_ prompt: GitHubSignIn, _ server: RemoteServer) {
      githubWait?.cancel()
      githubWait = Task { [weak self] in
        var problem: String?
        do { try await self?.awaitGitHub(prompt, server) } catch { problem = "GitHub sign-in didn’t finish. Try again." }
        guard let self, !Task.isCancelled else { return }
        let away = waitingDevice != nil
        waitingDevice = nil
        device = nil
        problems[Self.github] = nil
        checks[Self.github] = away ? problem.map(AccountCheck.failed) : nil
        if !away { failure = problem }
      }
    }

    private func awaitGitHub(_ prompt: GitHubSignIn, _ server: RemoteServer) async throws {
        let remaining = max(0, min(900, prompt.expiresAt / 1000 - Date().timeIntervalSince1970))
        let deadline = ContinuousClock.now + .seconds(remaining)
        repeat {
          do {
            try await server.waitForGitHubSignIn()
            await refreshGitHub()
            NotificationCenter.default.post(name: .nativeGitHubStatusNeedsRefresh, object: nil)
            return
          } catch FoxClientError.disconnected {
            try Task.checkCancellation()
            try await Task.sleep(for: .seconds(1))
          }
        } while ContinuousClock.now < deadline
        try await server.cancelGitHubSignIn()
        throw FoxClientError.disconnected
    }

    func reply(_ reply: AgentSignInReply, then: (() -> Void)? = nil) {
      guard let row = focused, let flow = auth?.flowId, let interaction = auth?.interaction else {
        return
      }
      let last = ["credentials", "plaintextStorage"].contains(interaction.type)
      if last, !busy { answering = flow }
      perform("Couldn’t send the sign-in response.", inForm: true) { [weak self] server in
        let send = { try await server.respondToAgentSignIn(row.id, flow: flow, interaction: interaction.id, reply: reply) }
        if last { try await self?.answer(row, flow, send) } else { try await send() }
        try Task.checkCancellation()
        if last { self?.markSent(flow, interaction.id) }
        then?()
      }
    }

    func complete(_ callback: String) {
      guard let row = focused, let flow = auth?.flowId, let interaction = auth?.interaction?.id else { return }
      if !busy { answering = flow }
      perform("Couldn’t verify the sign-in response.", inForm: true) { [weak self] server in
        try await self?.answer(row, flow) { try await server.completeAgentSignIn(row.id, flow: flow, callback: callback) }
        self?.markSent(flow, interaction)
      }
    }

    private func answer(_ row: SetupRow, _ flow: String, _ send: () async throws -> Void) async throws {
      defer { if answering == flow { answering = nil } }
      do { try await send() } catch {
        guard case FoxClientError.rejected = error else {
          // The agent may have the answer: only its state can tell.
          accepted[flow] = nil
          show(row)
          throw error
        }
        if sent == accepted[flow] { objectWillChange.send(); sent = nil }
        accepted[flow] = nil
        if follows[row.id]?.state?.flowId == flow {
          var reason = "Couldn’t send the sign-in response."
          if case FoxClientError.rejected(let words) = error, words != "RPC" { reason = words }
          takeBack(row)
          checks[row.id] = .failed(reason)
          stop(row, flow)
          attend(row)
        }
        throw error
      }
    }

    private func markSent(_ flow: String, _ interaction: String) {
      accepted[flow] = interaction
      guard auth?.flowId == flow, auth?.interaction?.id == interaction else { return }
      objectWillChange.send()
      sent = interaction
    }

    func saveKey(_ value: String) {
      guard let row = focused else { return }
      perform("Couldn’t save the key. Enter it again to retry.") { [weak self] server in
        if row.driver == "github" {
          try await server.saveGitHubSetupToken(value)
          self?.showingKey = false
          await self?.refreshGitHub()
          NotificationCenter.default.post(name: .nativeGitHubStatusNeedsRefresh, object: nil)
        } else {
          if row.vendor == "dsh" { try await server.saveDeepSeekKey(row.id, key: value) }
          else { try await server.saveSetupKey(row.id, driver: row.driver, value: value) }
          self?.showingKey = false
          self?.keySaved = true
          self?.forgetFailure(row)
          try? await server.refreshSetupAgent(row.id)
        }
      }
    }

    func install(_ command: SetupCommand, for row: SetupRow) {
      guard local, !busy else { return }
      lastInstall = row.id
      failure = nil
      showsInstallCommand = false
      runCommand?(command, row)
    }

    func retryInstall(_ error: String) -> Bool {
      guard error == "Couldn’t run the command in Fox.", let row = focused,
        row.id == lastInstall, let command = SetupCommand.install(row.driver)
      else { return false }
      install(command, for: row)
      return true
    }

    func runReviewedCommand() {
      guard let row = focused, let command = review else { return }
      review = nil
      lastInstall = nil
      forgetFailure(row)
      runCommand?(command, row)
    }

    func open(_ address: String?) {
      if let url = Self.webPage(address) { _ = openURL(url) }
    }

    static func webPage(_ address: String?) -> URL? {
      guard let address, let url = URL(string: address), url.host != nil, url.user == nil, url.password == nil,
        url.scheme == "https" || (url.scheme == "http" && ["localhost", "127.0.0.1"].contains(url.host))
      else { return nil }
      return url
    }

    private func perform(
      _ errorMessage: String, inForm: Bool = false, explained: Bool = false, _ action: @escaping @MainActor (RemoteServer) async throws -> Void
    ) {
      guard let server, !busy else { return }
      failure = nil
      signInProblem = nil
      busy = true
      let id = UUID()
      actionID = id
      actionAgent = focused?.id
      actionTask = Task { [weak self] in
        defer { if self?.actionID == id { self?.busy = false } }
        do { try await action(server) } catch  where !Task.isCancelled && self?.actionID == id {
          var words = errorMessage
          if inForm || explained, case FoxClientError.rejected(let reason) = error, reason != "RPC" { words = reason }
          if inForm { self?.signInProblem = words } else { self?.failure = words }
        } catch {}
      }
    }
  }

  struct AgentSetupPage: View {
    @ObservedObject var model: AgentSetupModel
    var firstRun = false
    var focusedOnly = false
    var embedded = false
    @Environment(\.colorScheme) private var colorScheme
    var done: (() -> Void)?
    var openProject: (() -> Void)?
    var onSummary: ((Int, Bool) -> Void)?
    @State private var reload = 0
    @State private var moreAgents = false
    @State private var catalog: OnboardingAgentCatalog?
    private let featured = ["claudeAgent", "codex", "antigravity", "cursor"]

    private var featuredAgents: [SetupRow] {
      let first = featured.flatMap { driver in model.agents.filter { $0.driver == driver } }
      return first + model.agents.filter { $0.enabled && !featured.contains($0.driver) }
    }

    private var additionalAgents: [SetupRow] {
      model.agents.filter { !$0.enabled && !featured.contains($0.driver) }
    }


    var body: some View {
      let contents = setupContents
      if embedded {
        contents.buttonStyle(SoftButtonStyle(style: model.style)).font(words(13)).frame(width: model.width)
      }
      else { contents }
    }

    private var setupContents: some View {
      VStack(alignment: .leading, spacing: 0) {
        if !focusedOnly && !embedded {
          HStack {
            VStack(alignment: .leading, spacing: 4) {
              Text(firstRun ? "Set up agents" : "Agents").font(.title2.weight(.semibold))
              if firstRun {
                Text(NativeStrings.text("Sign in to the agents and GitHub accounts you want to use."))
                  .foregroundStyle(.secondary)
              }
            }
            Spacer()
            if let openProject { Button(NativeStrings.text("Open Project…"), action: openProject) }
            if let done { Button(NativeStrings.text("Done"), action: done) }
          }
          .padding(20)
          Divider()
        }
        if let row = model.focused {
          detail(row)
        } else {
          scrolling {
            VStack(alignment: .leading, spacing: 0) {
              if embedded {
                ForEach(featuredAgents) { row in line(row, first: row.id == featuredAgents.first?.id) }
                if !model.agents.isEmpty || model.offersDeepSeekHarness {
                  rule
                  Button {
                    moreAgents.toggle()
                  } label: {
                    HStack(spacing: 12) {
                      Image(systemName: "plus").font(.system(size: 13, weight: .semibold)).frame(width: 22)
                      Text(NativeStrings.text("Add more agents")).font(words(13, .medium))
                      Spacer(minLength: 8)
                      if !moreAgents {
                        HStack(spacing: 7) { ForEach(additionalAgents.prefix(6)) { row in icon(row, side: 15) } }
                      }
                      Image(systemName: moreAgents ? "chevron.up" : "chevron.down")
                        .font(.system(size: 10, weight: .semibold))
                    }
                    .frame(height: FirstRunMeasures.agentRow)
                    .contentShape(Rectangle())
                    .foregroundStyle(muted)
                  }
                  .buttonStyle(.plain)
                  .accessibilityValue(moreAgents ? "Expanded" : "Collapsed")
                  if moreAgents {
                    ForEach(additionalAgents) { row in line(row) }
                    if model.githubLoaded { line(SetupRow(github: model.github)) }
                    if model.agents.contains(where: { $0.driver == "claudeAgent" && $0.found }) {
                      catalogRow(.openrouter, symbol: "link.circle")
                      catalogRow(.deepseek, symbol: "circle.hexagongrid")
                      catalogRow(.opencode, symbol: "terminal")
                    if model.offersDeepSeekHarness && !model.agents.contains(where: { $0.vendor == "dsh" }) {
                      catalogRow(.dsh, symbol: "terminal")
                    }
                    }
                    catalogRow(.registry, symbol: "square.grid.2x2")
                  }
                  if model.loaded && !featuredAgents.contains(where: \.ready) && !featuredAgents.isEmpty {
                    rule
                    HStack {
                      Spacer()
                      Button(NativeStrings.text("Set up all")) {
                        model.onboardingQueue = featuredAgents.filter { !$0.ready }
                        advanceSetup()
                      }
                    }
                    .frame(height: FirstRunMeasures.agentRow)
                  }
                }
              } else {
                ForEach(model.agents) { row in line(row) }
                if model.githubLoaded { line(SetupRow(github: model.github)) }
              }
              if embedded, model.loaded, let offer = model.commandOffer { commandRow(offer) }
              if !model.loaded && model.failure == nil {
                ProgressView(NativeStrings.format("Checking %@…", model.computer)).padding()
              }
              if model.loaded && model.agents.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                  Text(NativeStrings.text("No agents are configured on this computer."))
                  Button(NativeStrings.text("Set up an agent")) { catalog = .registry }
                }
                .padding(embedded ? .vertical : .all)
              }
            }
            .padding(.horizontal, embedded ? 0 : 20)
          }
        }
        if let error = model.failure {
          Divider()
          HStack {
            Label(AgentSignInReasons.text(error), systemImage: "exclamationmark.circle")
            Spacer()
            Button(NativeStrings.text("Try again")) {
              if model.retryInstall(error) { return }
              model.failure = nil
              if !model.loaded { reload += 1 } else { model.refresh(model.focused) }
            }
            .disabled(model.busy)
          }
          .padding(12)
        }
      }
      .frame(maxWidth: .infinity, maxHeight: embedded ? nil : .infinity, alignment: .topLeading)
      .foregroundStyle(Color(nsColor: model.style?.text ?? .labelColor))
      .background(embedded ? Color.clear : Color(nsColor: model.style?.canvas ?? .windowBackgroundColor))
      .task(id: reload) {
        moreAgents = model.expandMoreAgents
        await model.watch()
      }
      .onChange(of: model.agents.filter(\.ready).count, initial: true) { _, ready in
        if model.loaded { onSummary?(ready, moreAgents) }
      }
      .onChange(of: model.loaded) { _, loaded in
        if loaded { onSummary?(model.agents.filter(\.ready).count, moreAgents) }
      }
      .onChange(of: moreAgents) { _, expanded in
        onSummary?(model.agents.filter(\.ready).count, expanded)
      }
      .sheet(item: $catalog) { catalog in
        OnboardingAgentCatalogSheet(catalog: catalog, server: model.server, saved: model.savedVendor,
          install: model.local ? model.installDedicatedAgent : nil) {
          self.catalog = nil
          model.loadSaved()
        }
      }
      .onReceive(NotificationCenter.default.publisher(for: .nativeGitHubStatusNeedsRefresh)) { _ in
        Task { await model.refreshGitHub() }
      }
    }

    private func advanceSetup() {
      if model.onboardingQueue.isEmpty { model.clear() }
      else { model.select(model.onboardingQueue.removeFirst()) }
    }

    private func words(_ points: CGFloat, _ weight: NSFont.Weight = .regular) -> Font {
      model.style.map { Font($0.soft(points, weight)) } ?? .system(size: points)
    }
    private var muted: Color { Color(nsColor: model.style?.muted ?? .secondaryLabelColor) }
    private var rule: some View {
      Rectangle().fill(Color(nsColor: model.style?.softLine ?? .separatorColor)).frame(height: 1)
    }

    /// The first start has its own scroll view.
    @ViewBuilder private func scrolling(@ViewBuilder _ content: () -> some View) -> some View {
      if embedded { content() } else { ScrollView { content().background(OverlayScrollers()) } }
    }

    private func commandRow(_ offer: String) -> some View {
      VStack(spacing: 0) {
        rule
        HStack(spacing: 12) {
          Image(systemName: "terminal").font(.system(size: 16)).frame(width: 22).foregroundStyle(muted).accessibilityHidden(true)
          Text(offer).font(words(12)).foregroundStyle(muted).lineLimit(2).fixedSize(horizontal: false, vertical: true)
          Spacer(minLength: 8)
          if !model.commandAdded { Button(NativeStrings.text("Add to PATH")) { model.addCommand() } }
        }
        .frame(minHeight: FirstRunMeasures.agentRow)
      }
    }

    private func catalogRow(_ item: OnboardingAgentCatalog, symbol: String) -> some View {
      VStack(spacing: 0) {
        rule
        HStack(spacing: 12) {
          Image(systemName: symbol).font(.system(size: 16)).frame(width: 22).foregroundStyle(muted)
          VStack(alignment: .leading, spacing: 1) {
            Text(item.title).font(words(13, .medium)).lineLimit(1)
            if item == .opencode {
              Text(NativeStrings.text("Go subscription or pay as you go"))
                .font(words(11)).foregroundStyle(muted).fixedSize(horizontal: false, vertical: true)
            }
          }
          Spacer(minLength: 8)
          Button(NativeStrings.text(item == .registry ? "Browse" : "Add")) { catalog = item }.help(item.title)
        }
        .frame(height: FirstRunMeasures.agentRow)
      }
    }

    func icon(_ row: SetupRow, side: CGFloat = 22) -> some View {
      Group {
        if row.driver != "github" {
          let vendor = row.vendor ?? model.provider?(row.id)?.vendor
          let image = model.style?.providerIcon(driver: row.driver, name: row.title, vendor: vendor)
            ?? ProviderLogo.image(
              ProviderLogo.key(driver: row.driver, vendor: vendor), name: row.title,
              ink: NSColor(rgb: colorScheme == .dark ? 0xf5f5f5 : 0x171717),
              dark: colorScheme == .dark)
          Image(nsImage: image).resizable().scaledToFit()
        } else {
          Image(systemName: row.symbol).font(.system(size: side * 0.8))
        }
      }
      .frame(width: embedded ? side : 16, height: embedded ? side : 16)
      .accessibilityHidden(true)
    }

    private func hint(_ row: SetupRow) -> String? {
      if let words = model.checks[row.id]?.words { return words }
      if row.ready { return nil }
      if row.tooOld { return row.oldVersion }
      switch row.driver {
      case "cursor": return "Runs on Cursor. Needs a paid Grok Build plan."
      case "antigravity": return "Use Gemini models with your Google account."
      default: return nil
      }
    }

    @ViewBuilder func line(_ row: SetupRow, first: Bool = false) -> some View {
      if embedded { embeddedLine(row, first: first) } else { fullLine(row) }
    }

    private func embeddedLine(_ row: SetupRow, first: Bool) -> some View {
      VStack(spacing: 0) {
        if !first { rule }
        HStack(spacing: 12) {
          icon(row)
          VStack(alignment: .leading, spacing: 1) {
            Text(row.title).font(words(13, .medium)).lineLimit(1)
            if let hint = hint(row) { Text(NativeStrings.text(hint)).font(words(11)).foregroundStyle(muted).lineLimit(1) }
          }
          Spacer(minLength: 8)
          if let now = model.checks[row.id]?.words {
            goingOn(row, now)
          } else if row.ready {
            HStack(spacing: 5) {
              Image(systemName: "checkmark.circle.fill").font(.system(size: 13, weight: .semibold))
              Text(NativeStrings.text("Signed in")).font(words(12, .medium))
            }
            .foregroundStyle(Color(nsColor: model.style?.green ?? .systemGreen))
            Button(NativeStrings.text("Manage")) { model.select(row) }.disabled(model.busy)
              .accessibilityLabel(NativeStrings.text("Manage") + ": " + row.title)
          } else if row.tooOld {
            Button(NativeStrings.text("Update")) { model.select(row) }.disabled(model.busy)
              .accessibilityLabel(NativeStrings.text("Update") + ": " + row.title)
          } else if row.found, !row.enabled {
            Button(NativeStrings.text("Turn on")) { model.enable(row) }.disabled(model.busy)
              .accessibilityLabel(NativeStrings.text("Turn on") + ": " + row.title)
          } else {
            if row.unchecked { checkAgain(row) }
            Button(NativeStrings.text(row.found || row.driver == "cursor" ? "Sign in" : "Set up")) { model.select(row, signIn: true) }
              .disabled(model.busy)
              .accessibilityLabel((row.found || row.driver == "cursor" ? NativeStrings.text("Sign in") : NativeStrings.text("Set up")) + ": " + row.title)
          }
        }
        .frame(height: FirstRunMeasures.agentRow)
        if let reason = failedCheck(row) { SignInProblem(text: reason).frame(maxWidth: .infinity, alignment: .leading).padding(.leading, 34).padding(.bottom, 10) }
      }
    }

    private func failedCheck(_ row: SetupRow) -> String? {
      if case .failed(let reason) = model.checks[row.id] { reason } else { model.problems[row.id] }
    }

    @ViewBuilder private func goingOn(_ row: SetupRow, _ now: String) -> some View {
      ProgressView().controlSize(.small)
      if !embedded { Text(NativeStrings.text(now)).font(words(12)).foregroundStyle(muted) }
      Button(NativeStrings.text("Details…")) { model.select(row) }
        .accessibilityLabel(NativeStrings.text("Details…") + " " + row.title)
      if model.canCancel(row) {
        Button(NativeStrings.text("Cancel")) { model.cancelWaiting(row) }
          .accessibilityLabel(NativeStrings.text("Cancel") + ": " + row.title)
      }
    }

    private func checkAgain(_ row: SetupRow) -> some View {
      Button(NativeStrings.text("Check Again")) { model.checkAccount(row) }.disabled(model.busy)
        .accessibilityLabel(NativeStrings.text("Check Again") + ": " + row.title)
    }

    private func fullLine(_ row: SetupRow) -> some View {
      VStack(spacing: 0) {
        HStack(spacing: 12) {
          icon(row)
          VStack(alignment: .leading, spacing: 3) {
            Text(row.title).fontWeight(.medium)
            Text(row.status).foregroundStyle(.secondary).font(.callout)
          }
          Spacer()
          if !row.enabled {
            Button(NativeStrings.text("Turn on")) { model.enable(row) }.disabled(model.busy)
          }
          if let now = model.checks[row.id]?.words {
            goingOn(row, now)
          } else {
            if row.unchecked { checkAgain(row) }
            Button(NativeStrings.text(row.actionTitle)) { model.select(row, signIn: true) }.disabled(model.busy)
          }
        }
        .padding(.vertical, 10)
        if let reason = failedCheck(row) {
          SignInProblem(text: reason).frame(maxWidth: .infinity, alignment: .leading).padding(.leading, 28).padding(.bottom, 10)
        }
        Divider()
      }
    }

    func detail(_ row: SetupRow) -> some View {
      let current =
        row.driver == "github"
        ? SetupRow(github: model.github)
        : model.agents.first { $0.id == row.id } ?? row
      let steps = model.review == nil && model.confirming == nil && !model.showingKey && !model.confirmed ? model.steps(current) : nil
      return scrolling {
        VStack(alignment: .leading, spacing: embedded ? 12 : 14) {
          if focusedOnly {
            Button(NativeStrings.text("Done")) { done?() }
          } else {
            HStack {
              Button {
                model.onboardingQueue.removeAll()
                model.clear()
              } label: {
                Label(NativeStrings.text("All Agents"), systemImage: "chevron.left")
              }
              Spacer()
              if !model.onboardingQueue.isEmpty {
                Button(NativeStrings.text("Next agent"), action: advanceSetup).disabled(model.busy)
              }
            }
          }
          if let next = model.onboardingQueue.first {
            Text(NativeStrings.format(next.found ? "Up next: %@ (installed)" : "Up next: %@", next.title))
              .foregroundStyle(.secondary)
              .fixedSize(horizontal: false, vertical: true)
          }
          HStack(spacing: 12) {
            icon(current)
            VStack(alignment: .leading, spacing: 4) {
              Text(current.title).font(.title3.weight(.semibold))
              Text(model.signedIn(current) ? NativeStrings.text("Signed in") :
                model.pendingSignOuts.contains(current.id) ? NativeStrings.text("Not signed in") : current.status)
                .foregroundStyle(.secondary)
              if let account = model.accountEmail(current) {
                Text(account).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
              }
            }
            if let steps {
              Spacer(minLength: 8)
              AgentStepCount(steps: steps, style: model.style)
            }
          }
          Divider()
          if !embedded, let steps, steps.installs, current.found {
            AgentStep(number: 1, done: true) { Text(NativeStrings.text("Installed")).foregroundStyle(.secondary) }
          }
          if !current.enabled {
            Button(NativeStrings.text("Turn On")) { model.enable(current) }.disabled(model.busy)
          }
          if current.tooOld, model.review == nil {
            SignInProblem(text: embedded
              ? NativeStrings.text("Installing a newer copy may leave the older one in place.")
              : current.oldVersion + " " + NativeStrings.text("Install a newer one"))
            installControls(current)
          }
          if let command = model.review {
            Text(NativeStrings.text("Fox will run this command in a terminal on this Mac."))
            commandText(command)
            HStack {
              Button(NativeStrings.text("Run in Terminal")) { model.runReviewedCommand() }.buttonStyle(
                .borderedProminent)
              Button(NativeStrings.text("Cancel")) { model.review = nil }
            }
          } else if let question = model.confirming {
            confirmation(question, current)
          } else if model.showingKey {
            SetupKeyField(
              label: NativeStrings.text(current.driver == "github" ? "GitHub personal access token" : "API key"),
              note: model.keySaved ? AgentSignInWords.savingStops : nil,
              busy: model.busy, save: model.saveKey, cancel: { model.showingKey = false })
          } else if current.driver == "github", let device = model.device {
            let page = AgentSetupModel.webPage(device.verificationUri)
            DeviceCodeForm(code: device.userCode, page: page, problem: model.pageProblem, style: model.style, embedded: embedded) { model.openGitHubPage() }
            Button(NativeStrings.text("Cancel")) { model.cancelGitHub() }
          } else if current.driver == "github" {
            if model.github?.appSignIn == true || (model.local && current.found) {
              Button(NativeStrings.text(current.auth == "authenticated" ? "Switch GitHub account…" : "Sign in to GitHub")) {
                model.startGitHub()
              }.disabled(model.busy)
            }
            Button(NativeStrings.text("Use a Personal Access Token…")) { model.showingKey = true }.disabled(model.busy)
            if !current.found { installControls(current) }
          } else if !current.found {
            AgentStep(number: steps == nil ? nil : 1) { installControls(current) }
            if steps != nil { AgentStep(number: 2) { Text(NativeStrings.text("Sign in")).foregroundStyle(.secondary) } }
          } else if let auth = model.auth {
            if auth.running {
              AgentSignInForm(model: model, auth: auth, embedded: embedded, first: steps?.first).id(auth.interaction?.id ?? auth.phase)
            } else {
              AgentStep(number: steps?.first) { choices(current, auth) }
            }
          } else if current.canSignIn && model.failure == nil {
            ProgressView(NativeStrings.text("Checking sign-in methods…"))
          }
        }
        .padding(.vertical, embedded ? 6 : 20)
        .padding(.horizontal, embedded ? 0 : 20)
        .frame(maxWidth: .infinity, alignment: .leading)
      }
    }

    private func settingsButton(_ row: SetupRow) -> some View {
      Button(NativeStrings.text(AgentSignInWords.otherAccounts)) { model.showSettings(row) }.disabled(model.busy)
    }

    /// What a person can do while no sign-in runs.
    @ViewBuilder private func choices(_ current: SetupRow, _ auth: AgentSignIn) -> some View {
      let methods = auth.methods ?? []
      let login = SetupCommand.login(current.driver)
      if auth.phase == "failed" {
        SignInProblem(text: auth.message ?? "Sign-in failed. Start again.")
      }
      if auth.phase == "cancelled" { Text(NativeStrings.text("Sign-in stopped.")).foregroundStyle(.secondary) }
      let signedIn = model.signedIn(current)
      if model.checks[current.id] == .running {
        HStack(spacing: 8) { ProgressView().controlSize(.small); Text(NativeStrings.text("Checking your sign-in…")) }
      } else {
        if let reason = failedCheck(current) { SignInProblem(text: reason) }
        if current.unchecked || auth.phase == "cancelled" && !signedIn && current.canAuthenticate { checkAgain(current) }
      }
      if auth.phase == "idle", auth.message == AgentSignInWords.notRevoked { SignInProblem(text: AgentSignInWords.notRevoked) }
      if let catalog = current.catalog {
        Text(said(AgentSignInWords.changeVendor, catalog.name)).fixedSize(horizontal: false, vertical: true)
        Button(NativeStrings.text("Change key and models…")) { self.catalog = catalog }
          .disabled(model.busy || model.savedVendor == nil)
      }
      if signedIn {
        if current.canSignOut {
          ViewThatFits(in: .horizontal) {
            HStack { accountActions(current) }
            VStack(alignment: .leading) { accountActions(current) }
          }
          .disabled(model.busy)
        } else if current.usesGitHubLogin {
          Text(NativeStrings.text("GitHub manages this sign-in. Switch accounts in GitHub."))
            .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        } else if current.hasKeyAccount {
          Text(NativeStrings.text("Remove or replace the API key to switch accounts."))
            .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        } else {
          Text(NativeStrings.text("Manage this sign-in in the agent’s command line."))
            .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }
      } else {
        if methods.count > 1 { Text(NativeStrings.text("How do you want to sign in?")) }
        ForEach(methods) { method in
          Button(NativeStrings.text(method.name)) { model.start(current, method: method.id) }.disabled(model.busy)
        }
        if methods.isEmpty, current.canAuthenticate {
          Button(NativeStrings.text("Sign in")) { model.start(current, method: nil) }.disabled(model.busy)
        } else if methods.isEmpty, let login {
          if model.local {
            Button(NativeStrings.text("Open Sign-in Terminal…")) { model.review = login }
          } else {
            Text(said(AgentSignInWords.onThatComputer, login.text))
            Button(NativeStrings.text("Check Again")) { model.refresh(current) }.disabled(model.busy)
          }
        } else if methods.isEmpty, !current.ready, current.keyName == nil, current.catalog == nil {
          Text(said(AgentSignInWords.elsewhere, current.title)).fixedSize(horizontal: false, vertical: true)
        }
        if model.offersTerminal(current) {
          Button(NativeStrings.text("Use a terminal")) { model.useTerminal(current) }.disabled(model.busy)
        }
        if model.offersSettings(current) { settingsButton(current) }
      }
      if current.keyName != nil, !methods.contains(where: { $0.id == "apiKey" }) {
        HStack {
          Button(NativeStrings.text(model.keySaved ? "Change API key…" : "Use an API Key…")) { model.showingKey = true }
          if model.keySaved { Button(NativeStrings.text("Remove API key")) { model.confirming = .removeKey } }
        }.disabled(model.busy)
      }
    }

    @ViewBuilder private func accountActions(_ current: SetupRow) -> some View {
      if current.canAuthenticate {
        Button(NativeStrings.text("Switch account")) { model.confirming = .switchAccount }
      }
      Button(NativeStrings.text("Sign out")) { model.confirming = .signOut }
    }

    private func confirmation(_ question: AgentSetupModel.Question, _ row: SetupRow) -> some View {
      let leaving = question != .removeKey
      return VStack(alignment: .leading, spacing: 8) {
        Text(leaving ? NativeStrings.format("Sign out of %@?", row.title) :
          said(AgentSignInWords.removeKey, row.title, model.computer))
          .fixedSize(horizontal: false, vertical: true)
        if leaving {
          Text(NativeStrings.text("This stops running chats that share this sign-in. Chat history is kept."))
            .fixedSize(horizontal: false, vertical: true)
        }
        if leaving, model.managed != true, let program = SetupCommand.sharedLogin(row.driver) {
          Text(model.local ? NativeStrings.format("This may also sign you out of %@ in the command line on this computer.", program)
            : NativeStrings.format("This may also sign you out of %@ in the command line on %@.", program, model.computer))
            .fixedSize(horizontal: false, vertical: true)
        }
        HStack {
          Button(NativeStrings.text(leaving ? "Sign out" : "Remove"), role: .destructive) {
            if leaving { model.signOut(switchAccount: question == .switchAccount) } else { model.removeKey() }
          }
          Button(NativeStrings.text("Cancel")) { model.confirming = nil }
        }
      }
    }

    private func commandText(_ command: SetupCommand) -> some View {
      Text(verbatim: command.text).font(.system(.body, design: .monospaced))
        .textSelection(.enabled)
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(nsColor: .textBackgroundColor), in: RoundedRectangle(cornerRadius: 6))
    }

    @ViewBuilder private func installControls(_ row: SetupRow) -> some View {
      if model.local, let command = SetupCommand.install(row.driver) {
        if embedded {
          ViewThatFits(in: .horizontal) {
            HStack { installButtons(command, row) }
            VStack(alignment: .leading) { installButtons(command, row) }
          }
          if model.showsInstallCommand { commandText(command) }
        } else {
          Button(NativeStrings.text("Install…")) { model.review = command }
        }
      }
      if let docs = row.docs {
        Button(NativeStrings.text("Installation Instructions")) { model.open(docs.absoluteString) }
      }
      Button(NativeStrings.text("Check Again")) { model.refresh(row) }.disabled(model.busy)
    }
    @ViewBuilder private func installButtons(_ command: SetupCommand, _ row: SetupRow) -> some View {
      Button(NativeStrings.text("Install")) { model.install(command, for: row) }.disabled(model.busy)
      Button(NativeStrings.text(model.showsInstallCommand ? "Hide command" : "Show command")) {
        model.showsInstallCommand.toggle()
      }
    }
  }

  private struct SetupKeyField: View {
    let label: String
    let note: String?
    let busy: Bool
    let save: (String) -> Void
    let cancel: () -> Void
    @State private var value = ""

    var body: some View {
      VStack(alignment: .leading, spacing: 10) {
        Text(label).font(.headline)
        SecureField(NativeStrings.text("Enter key"), text: $value).accessibilityLabel(label)
          .frame(maxWidth: 390)
        if let note { Text(NativeStrings.text(note)).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
        HStack {
          Button(NativeStrings.text("Save")) {
            let submitted = value.trimmingCharacters(in: .whitespacesAndNewlines)
            value = ""
            save(submitted)
          }.buttonStyle(.borderedProminent)
            .disabled(busy || value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
          Button(NativeStrings.text("Cancel"), action: cancel).disabled(busy)
        }
      }
    }
  }
#endif
