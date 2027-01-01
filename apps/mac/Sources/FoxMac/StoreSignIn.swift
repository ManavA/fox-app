#if FOX_STORE_ENGINE
  import AppKit
  import FoxKit

  /// Signs in the Codex that comes with the App Store edition.
  @MainActor final class StoreSignIn: NSStackView, Fitted {
    enum Status: Equatable { case checking, signedOut, waiting(String?), ready, unavailable(String), failed(String) }

    private let style: Style
    private(set) weak var server: RemoteServer?
    private let program: NSTextField
    private let state: NSTextField
    private let detail: NSTextField
    private let actions = NSStackView()
    private var hidePrivateDetails: Bool
    private var canEdit: Bool
    private var account: String?
    private var keyAccount = false
    private var canLogout = false
    private var confirmation: Bool?
    private var signingOut = false
    private var problem: String?
    private var ignoreOldAccount = false
    private lazy var change = SoftButton(NativeStrings.text("Switch account"), .second, style: style) { [weak self] in self?.ask(switching: true) }
    private lazy var leave = SoftButton(NativeStrings.text("Sign out"), .second, style: style) { [weak self] in self?.ask(switching: false) }
    private lazy var confirm = SoftButton(NativeStrings.text("Sign out"), .primary, style: style) { [weak self] in self?.signOut() }
    private lazy var cancel = SoftButton(NativeStrings.text("Cancel"), .plain, style: style) { [weak self] in self?.confirmation = nil; self?.show() }
    private lazy var button = SoftButton(NativeStrings.text("Sign in with ChatGPT"), .primary, style: style) { [weak self] in self?.press() }
    private var watch: Task<Void, Never>?
    private var flow: Task<Void, Never>?
    private var logout: Task<Void, Never>?
    private var page: URL?
    var hasGit = Engine.hasGit(Engine.sandboxPath("")) { didSet { show() } }
    var open: (URL) -> Void = { Outside.open($0) }
    var changed: ((Bool) -> Void)?
    private(set) var status = Status.checking { didSet { show() } }

    init(_ style: Style, server: RemoteServer?, hidePrivateDetails: Bool = false, canEdit: Bool = true) {
      self.style = style
      self.server = server
      self.hidePrivateDetails = hidePrivateDetails
      self.canEdit = canEdit
      program = style.softLabel("Codex", 13, .medium)
      state = style.softLabel("", 12, .medium, muted: true)
      detail = style.softLabel("", 12, muted: true, wraps: true)
      super.init(frame: .zero)
      orientation = .vertical
      alignment = .leading
      spacing = 10
      edgeInsets = NSEdgeInsets(top: 12, left: 0, bottom: 12, right: 0)
      let space = Surface()
      space.setContentHuggingPriority(.init(1), for: .horizontal)
      let row = NSStackView(views: [program, space, state, button])
      row.spacing = 12
      actions.spacing = 8
      for action in [change, leave, confirm, cancel] { actions.addArrangedSubview(action) }
      for view in [row, detail] {
        addArrangedSubview(view)
        view.widthAnchor.constraint(equalTo: widthAnchor).isActive = true
      }
      addArrangedSubview(actions)
      show()
      if let server { follow(server) }
    }

    required init?(coder: NSCoder) { fatalError() }

    private func follow(_ server: RemoteServer) {
      watch = Task { [weak self] in
        do {
          for try await agents in server.setupAgents() {
            guard let codex = agents.first(where: { $0.id == "codex" }) else { continue }
            self?.found(codex)
          }
        } catch { if !Task.isCancelled { self?.status = .failed(error.localizedDescription) } }
      }
    }

    func found(_ agent: SetupAgent) {
      program.stringValue = (agent.installedVersion ?? agent.version).map { "Codex " + $0 } ?? "Codex"
      if agent.auth.status == "unknown" {
        if agent.status == "error" {
          status = .unavailable(agent.message ?? NativeStrings.text("Fox could not start its bundled Codex."))
        }
        return
      }
      if case .unavailable = status { status = .checking }
      found(agent.auth.status, email: agent.auth.email, key: agent.auth.usesAPIKey,
        logout: agent.auth.canLogout ?? (agent.setup?.canAuthenticate == true && !agent.auth.usesAPIKey))
    }

    func found(_ auth: String, email: String? = nil, key: Bool = false, logout: Bool? = nil) {
      if let logout { canLogout = logout }
      if auth != "authenticated" { ignoreOldAccount = false }
      guard !signingOut else { return }
      if auth != "authenticated" || account != email || !canLogout { confirmation = nil }
      if auth == "authenticated" {
        guard !ignoreOldAccount else { return }
        account = email
        keyAccount = key
        flow?.cancel()
        status = .ready
      } else if status == .checking || status == .ready {
        account = nil
        status = .signedOut
      }
    }

    func found(_ answer: AgentSignIn) {
      guard status != .ready else { return }
      if answer.phase == "succeeded" {
        ignoreOldAccount = false
        found("authenticated", email: answer.methods?.compactMap(\.accountEmail).first)
      } else if answer.phase == "failed" {
        status = .failed(NativeStrings.text("The sign-in did not finish. Try again."))
      } else if let link = answer.interaction?.url.flatMap(URL.init(string:)), link.scheme == "https", link != page {
        page = link
        status = .waiting(answer.interaction?.userCode)
        open(link)
      }
    }

    private func press() {
      guard canEdit, !signingOut else { return }
      if case .waiting = status, let page { open(page); return }
      guard let server else { return }
      if case .unavailable = status {
        status = .checking
        flow?.cancel()
        flow = Task { [weak self] in
          do { try await server.refreshSetupAgent("codex") }
          catch { if !Task.isCancelled { self?.status = .unavailable(error.localizedDescription) } }
        }
        return
      }
      page = nil
      problem = nil
      status = .waiting(nil)
      flow?.cancel()
      flow = Task { [weak self] in
        do {
          self?.found(try await server.startAgentSignIn("codex", method: "chatgpt"))
          for try await answer in server.agentSignInStates("codex") { self?.found(answer) }
        } catch { if !Task.isCancelled { self?.status = .failed(error.localizedDescription) } }
      }
    }

    private func ask(switching: Bool) {
      guard canEdit, canLogout, status == .ready else { return }
      problem = nil
      confirmation = switching
      show()
    }

    private func signOut() {
      guard canEdit, canLogout, status == .ready, let server, let switching = confirmation, !signingOut else { return }
      confirmation = nil
      signingOut = true
      show()
      flow?.cancel()
      logout = Task { [weak self] in
        do {
          try await server.signOutAgent("codex")
          guard let self, !Task.isCancelled else { return }
          ignoreOldAccount = true
          account = nil
          try? await server.refreshSetupAgent("codex")
          guard !Task.isCancelled else { return }
          signingOut = false
          status = .signedOut
          if switching { press() }
        } catch {
          guard let self, !Task.isCancelled else { return }
          signingOut = false
          problem = error.localizedDescription
          show()
        }
      }
    }

    private func show() {
      change.isHidden = status != .ready || !canLogout || confirmation != nil
      leave.isHidden = change.isHidden
      change.isEnabled = canEdit && !signingOut
      leave.isEnabled = canEdit && !signingOut
      button.isEnabled = canEdit && !signingOut
      confirm.isHidden = confirmation == nil
      cancel.isHidden = confirmation == nil
      actions.isHidden = change.isHidden && confirm.isHidden
      button.isHidden = status == .ready || status == .checking
      switch status {
      case .checking: (state.stringValue, detail.stringValue) = (NativeStrings.text("Checking…"), "")
      case .signedOut: (state.stringValue, detail.stringValue) = (NativeStrings.text("Not signed in"), Self.promise)
      case .waiting(let code):
        state.stringValue = code ?? ""
        detail.stringValue = NativeStrings.text("Finish the sign-in in your browser, then come back to Fox.")
      case .ready:
        state.stringValue = NativeStrings.text("Signed in")
        let limits = hasGit ? Self.limits : Self.limits + "\n\n" + NativeStrings.text(Self.noGit)
        let help = canLogout ? nil : NativeStrings.text(keyAccount ? "Remove or replace the API key to switch accounts."
          : "Manage this sign-in in the agent’s command line.")
        detail.stringValue = [hidePrivateDetails ? nil : account, help, limits].compactMap { $0 }.joined(separator: "\n")
      case .unavailable(let reason), .failed(let reason): (state.stringValue, detail.stringValue) = ("", reason)
      }
      if confirmation != nil {
        detail.stringValue = [
          NativeStrings.format("Sign out of %@?", "Codex"),
          NativeStrings.text("This stops running chats that share this sign-in. Chat history is kept."),
          NativeStrings.format("This may also sign you out of %@ in the command line on this computer.", "Codex"),
        ].joined(separator: "\n")
      }
      if let problem { detail.stringValue = [detail.stringValue, problem].joined(separator: "\n") }
      if case .waiting = status { button.title = NativeStrings.text("Open the page again") }
      else if case .unavailable = status { button.title = NativeStrings.text("Try again") }
      else { button.title = NativeStrings.text("Sign in with ChatGPT") }
      changed?(status == .ready)
    }

    func configure(hidePrivateDetails: Bool, canEdit: Bool) {
      if self.canEdit && !canEdit { confirmation = nil }
      self.hidePrivateDetails = hidePrivateDetails
      self.canEdit = canEdit
      show()
    }

    func height(for width: CGFloat) -> CGFloat {
      let available = NSRect(x: 0, y: 0, width: width, height: 10_000)
      let textHeight = detail.cell?.cellSize(forBounds: available).height ?? 0
      let controls = actions.isHidden ? 0 : SoftButton.height + spacing
      return edgeInsets.top + SoftButton.height + spacing + ceil(textHeight) + controls + edgeInsets.bottom
    }

    static var promise: String {
      NativeStrings.text("Codex comes with this edition of Fox. Use the ChatGPT account you already have.")
    }
    static var limits: String {
      NativeStrings.text("Codex works only in the folders you choose. Unless you give it full access, it asks before each step.")
    }

    static let noGit =
      "This Mac has no Git, because Apple's developer tools are not installed. To install them, run xcode-select --install in the Terminal app. Then open Fox again."

    static func present(_ style: Style, server: RemoteServer?, hidePrivateDetails: Bool = false, on window: NSWindow) {
      let dialog = GeneralDialog(style)
      dialog.note("Connect your agents", heading: true)
      let card = StoreSignIn(style, server: server, hidePrivateDetails: hidePrivateDetails)
      dialog.add(card, height: card.hasGit ? 148 : 210)
      dialog.button("Done", primary: true, footer: true) { [weak dialog] in dialog?.close() }
      dialog.present(on: window)
    }

    isolated deinit {
      watch?.cancel()
      flow?.cancel()
      logout?.cancel()
    }
  }
#endif
