#if !FOX_STORE
  import AppKit
  import FoxKit
  import SwiftUI

  struct SetupCommand: Equatable {
    let text: String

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
      return command.map(Self.init)
    }

    static func login(_ driver: String) -> Self? {
      switch driver {
      case "muse": Self(text: "muse login")
      case "fx": Self(text: "fx login")
      case "opencode": Self(text: "opencode auth login")
      default: nil
      }
    }

    static let githubLogin = Self(text: "gh auth login --hostname github.com --web")
  }

  struct SetupRow: Identifiable {
    let id, driver, title: String
    let found, enabled: Bool
    let version, auth: String?
    let canSignIn, canAuthenticate: Bool
    var docs: URL?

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
    }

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
        case "unauthenticated": "Signed out"
        default: "Sign-in status unknown"
        }
      guard found else { return NativeStrings.text("Not installed") }
      return [NativeStrings.text("Found"), version, NativeStrings.text(login), enabled ? nil : NativeStrings.text("Off")]
        .compactMap { $0 }.joined(separator: ", ")
    }

    var ready: Bool { enabled && found && auth == "authenticated" }
    @MainActor var onboardingState: String {
      if ready { return "Ready" }
      if !enabled { return "Off" }
      if !found { return "Not set up" }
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
        if following == nil, let row = focused, let now = agents.first(where: { $0.id == row.id }), now.canAuthenticate { follow(now) }
      }
    }
    @Published var github: GitHubSetup?
    @Published var loaded = false
    @Published var githubLoaded = false
    @Published var failure: String?
    @Published var focused: SetupRow?
    @Published var auth: AgentSignIn?
    @Published var device: GitHubSignIn?
    @Published var review: SetupCommand?
    @Published var busy = false
    @Published var showingKey = false
    var runCommand: ((SetupCommand, SetupRow) -> Void)?
    var openURL: (URL) -> Bool = { NSWorkspace.shared.open($0) }
    /// The person pressed Sign in and has not seen the page yet.
    var wantsPage = false
    @Published private(set) var openedPage: URL?
    @Published private(set) var pageProblem = false
    @Published private(set) var signInProblem: String?
    @Published private(set) var confirmed = false
    private var sent: String?
    private var following: String?
    private var stopping: Task<Void, Error>?
    private var flowTask: Task<Void, Never>?
    private var actionTask: Task<Void, Never>?
    private var actionID = UUID()
    private var refreshedFlow: String?

    init(server: RemoteServer?, local: Bool = true) {
      self.server = server
      self.local = local
    }

    func watch() async {
      guard let server else { return }
      async let discovery: Void = refreshGitHub()
      do {
        for try await snapshot in server.setupAgents() {
          loaded = true
          agents = snapshot.map(SetupRow.init)
        }
      } catch  where !Task.isCancelled {
        failure = "Couldn’t load agents. Try again."
      } catch {}
      _ = await discovery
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
      let ending = focused?.driver == "github" ? nil : actionTask
      clear()
      focused = row
      guard row.driver != "github" else { return }
      guard row.canAuthenticate else {
        auth = .idle
        return
      }
      follow(row, signIn: signIn, after: ending)
    }

    private func follow(_ row: SetupRow, signIn: Bool = false, after ending: Task<Void, Never>? = nil) {
      following = row.id
      flowTask = Task { [weak self, server, stopping] in
        await ending?.value
        _ = await stopping?.result
        // The ended action can itself have cancelled a sign-in that started late.
        _ = await self?.stopping?.result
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
      if state.flowId != auth?.flowId { forgetPage() }
      if state.flowId != auth?.flowId || state.interaction?.id != auth?.interaction?.id { sent = nil }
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

    func cancelSignIn() {
      guard let row = focused, let flow = auth?.flowId else { return }
      stopAction()
      wantsPage = false
      let task = stop(row, flow)
      perform("Couldn’t cancel the sign-in. Try again.") { _ in try await task?.value }
    }

    /// Not tied to the page: leaving it must not leave the old sign-in running.
    @discardableResult private func stop(_ row: SetupRow, _ flow: String) -> Task<Void, Error>? {
      guard let server else { return nil }
      let task = Task { try await server.cancelAgentSignIn(row.id, flow: flow) }
      stopping = task
      return task
    }

    func cancelGitHub() {
      stopAction()
      device = nil
      Task { [server] in try? await server?.cancelGitHubSignIn() }
    }

    private func stopAction() {
      actionID = UUID()
      actionTask?.cancel()
      busy = false
    }

    func clear() {
      let row = focused
      let flow = auth?.running == true ? auth?.flowId : nil
      let cancelGitHub = row?.driver == "github" && (busy || device != nil)
      stopAction()
      flowTask?.cancel()
      following = nil
      confirmed = false
      sent = nil
      wantsPage = false
      forgetPage()
      signInProblem = nil
      focused = nil
      review = nil
      showingKey = false
      auth = nil
      device = nil
      failure = nil
      if let row, let flow { stop(row, flow) }
      if cancelGitHub { Task { [server] in try? await server?.cancelGitHubSignIn() } }
    }

    func start(_ row: SetupRow, method: String?) {
      guard !busy else { return }
      if following == nil { follow(row) }
      wantsPage = true
      perform("Couldn’t start sign-in.", explained: true) { [weak self, local] server in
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
        defer { if !Task.isCancelled { self?.device = nil } }
        let remaining = max(0, min(900, prompt.expiresAt / 1000 - Date().timeIntervalSince1970))
        let deadline = ContinuousClock.now + .seconds(remaining)
        repeat {
          do {
            try await server.waitForGitHubSignIn()
            await self?.refreshGitHub()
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
    }

    func reply(_ reply: AgentSignInReply, then: (() -> Void)? = nil) {
      guard let row = focused, let flow = auth?.flowId, let interaction = auth?.interaction else {
        return
      }
      perform("Couldn’t send the sign-in response.", inForm: true) { [weak self] server in
        try await server.respondToAgentSignIn(
          row.id, flow: flow, interaction: interaction.id, reply: reply)
        try Task.checkCancellation()
        if ["credentials", "plaintextStorage"].contains(interaction.type) { self?.markSent(flow, interaction.id) }
        then?()
      }
    }

    func complete(_ callback: String) {
      guard let row = focused, let flow = auth?.flowId, let interaction = auth?.interaction?.id else { return }
      perform("Couldn’t verify the sign-in response.", inForm: true) { [weak self] server in
        try await server.completeAgentSignIn(row.id, flow: flow, callback: callback)
        self?.markSent(flow, interaction)
      }
    }

    private func markSent(_ flow: String, _ interaction: String) {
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
          try await server.saveSetupKey(row.id, driver: row.driver, value: value)
          self?.showingKey = false
          try? await server.refreshSetupAgent(row.id)
        }
      }
    }

    func runReviewedCommand() {
      guard let row = focused, let command = review else { return }
      review = nil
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
                if !additionalAgents.isEmpty || model.loaded {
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
              if !model.loaded && model.failure == nil {
                ProgressView(NativeStrings.text("Checking agents…")).padding()
              }
              if model.loaded && model.agents.isEmpty {
                Text(NativeStrings.text("No agents are configured on this computer.")).padding()
              }
            }
            .padding(.horizontal, embedded ? 0 : 20)
          }
        }
        if let error = model.failure {
          Divider()
          HStack {
            Label(NativeStrings.text(error), systemImage: "exclamationmark.circle")
            Spacer()
            Button(NativeStrings.text("Try again")) {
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
        OnboardingAgentCatalogSheet(catalog: catalog, server: model.server) {
          self.catalog = nil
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

    private func catalogRow(_ item: OnboardingAgentCatalog, symbol: String) -> some View {
      VStack(spacing: 0) {
        rule
        HStack(spacing: 12) {
          Image(systemName: symbol).font(.system(size: 16)).frame(width: 22).foregroundStyle(muted)
          Text(item.title).font(words(13, .medium)).lineLimit(1)
          Spacer(minLength: 8)
          Button(NativeStrings.text(item == .registry ? "Browse" : "Add")) { catalog = item }.help(item.title)
        }
        .frame(height: FirstRunMeasures.agentRow)
      }
    }

    func icon(_ row: SetupRow, side: CGFloat = 22) -> some View {
      Group {
        if row.driver != "github" {
          let vendor = model.provider?(row.id)?.vendor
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
      if row.ready { return nil }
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
          if row.ready {
            HStack(spacing: 5) {
              Image(systemName: "checkmark.circle.fill").font(.system(size: 13, weight: .semibold))
              Text(NativeStrings.text("Ready")).font(words(12, .medium))
            }
            .foregroundStyle(Color(nsColor: model.style?.green ?? .systemGreen))
          } else {
            Button(NativeStrings.text(row.found || row.driver == "cursor" ? "Sign in" : "Set up")) { model.select(row, signIn: true) }
              .disabled(model.busy)
              .accessibilityLabel((row.found || row.driver == "cursor" ? NativeStrings.text("Sign in") : NativeStrings.text("Set up")) + ": " + row.title)
          }
        }
        .frame(height: FirstRunMeasures.agentRow)
      }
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
          Button(NativeStrings.text(row.actionTitle)) { model.select(row, signIn: true) }.disabled(model.busy)
        }
        .padding(.vertical, 10)
        Divider()
      }
    }

    func detail(_ row: SetupRow) -> some View {
      let current =
        row.driver == "github"
        ? SetupRow(github: model.github)
        : model.agents.first { $0.id == row.id } ?? row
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
          HStack(spacing: 12) {
            icon(current)
            VStack(alignment: .leading, spacing: 4) {
              Text(current.title).font(.title3.weight(.semibold))
              Text(current.status).foregroundStyle(.secondary)
            }
          }
          Divider()
          if !current.enabled {
            Button(NativeStrings.text("Turn On")) { model.enable(current) }.disabled(model.busy)
          }
          if let command = model.review {
            Text(NativeStrings.text("Fox will run this command in a terminal on this Mac."))
            Text(verbatim: command.text).font(.system(.body, design: .monospaced))
              .textSelection(.enabled)
              .padding(10)
              .frame(maxWidth: .infinity, alignment: .leading)
              .background(
                Color(nsColor: .textBackgroundColor), in: RoundedRectangle(cornerRadius: 6))
            HStack {
              Button(NativeStrings.text("Run in Terminal")) { model.runReviewedCommand() }.buttonStyle(
                .borderedProminent)
              Button(NativeStrings.text("Cancel")) { model.review = nil }
            }
          } else if model.showingKey {
            SetupKeyField(
              label: NativeStrings.text(current.driver == "github" ? "GitHub personal access token" : "API key"),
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
            installControls(current)
          } else if let auth = model.auth {
            let methods = auth.methods ?? []
            let login = SetupCommand.login(current.driver)
            if auth.running {
              AgentSignInForm(model: model, auth: auth, embedded: embedded).id(auth.interaction?.id ?? auth.phase)
            } else {
              if auth.phase == "failed" {
                SignInProblem(text: auth.message ?? "Sign-in failed. Start again.")
              }
              if auth.phase == "cancelled" { Text(NativeStrings.text("Sign-in stopped.")).foregroundStyle(.secondary) }
              let signedIn = current.auth == "authenticated" || model.confirmed
              if auth.phase == "succeeded", signedIn || current.auth != "unauthenticated" { Label(NativeStrings.text("Signed in"), systemImage: "checkmark.circle") }
              if signedIn, !methods.isEmpty { Text(NativeStrings.text("Switch account")) }
              else if methods.count > 1 { Text(NativeStrings.text("How do you want to sign in?")) }
              ForEach(methods) { method in
                Button(NativeStrings.text(method.name)) { model.start(current, method: method.id) }.disabled(model.busy)
              }
              if methods.isEmpty, current.canAuthenticate {
                Button(NativeStrings.text(signedIn ? "Switch account" : "Sign in")) { model.start(current, method: nil) }.disabled(model.busy)
              } else if methods.isEmpty, let login {
                if model.local {
                  Button(NativeStrings.text("Open Sign-in Terminal…")) { model.review = login }
                } else {
                  Text(said(AgentSignInWords.onThatComputer, login.text))
                  Button(NativeStrings.text("Check Again")) { model.refresh(current) }.disabled(model.busy)
                }
              } else if methods.isEmpty, !current.ready, RemoteServer.setupKeyName(current.driver) == nil {
                Text(said(AgentSignInWords.elsewhere, current.title)).fixedSize(horizontal: false, vertical: true)
              }
              if RemoteServer.setupKeyName(current.driver) != nil,
                !methods.contains(where: { $0.id == "apiKey" })
              {
                Button(NativeStrings.text("Use an API Key…")) { model.showingKey = true }.disabled(model.busy)
              }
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

    @ViewBuilder private func installControls(_ row: SetupRow) -> some View {
      if model.local, let command = SetupCommand.install(row.driver) {
        Button(NativeStrings.text("Install…")) { model.review = command }
      }
      if let docs = row.docs {
        Button(NativeStrings.text("Installation Instructions")) { model.open(docs.absoluteString) }
      }
      Button(NativeStrings.text("Check Again")) { model.refresh(row) }.disabled(model.busy)
    }
  }

  private struct SetupKeyField: View {
    let label: String
    let busy: Bool
    let save: (String) -> Void
    let cancel: () -> Void
    @State private var value = ""

    var body: some View {
      VStack(alignment: .leading, spacing: 10) {
        Text(label).font(.headline)
        SecureField(NativeStrings.text("Enter key"), text: $value).accessibilityLabel(label)
          .frame(maxWidth: 390)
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
