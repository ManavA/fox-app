#if FOX_STORE_ENGINE
  import AppKit
  import FoxKit

  /// Signs in the Codex that comes with the App Store edition.
  @MainActor final class StoreSignIn: NSStackView {
    enum Status: Equatable { case checking, signedOut, waiting(String?), ready, unavailable(String), failed(String) }

    private let style: Style
    private weak var server: RemoteServer?
    private let program: NSTextField
    private let state: NSTextField
    private let detail: NSTextField
    private lazy var button = SoftButton(NativeStrings.text("Sign in with ChatGPT"), .primary, style: style) { [weak self] in self?.press() }
    private var watch: Task<Void, Never>?
    private var flow: Task<Void, Never>?
    private var page: URL?
    var hasGit = Engine.hasGit(Engine.sandboxPath("")) { didSet { show() } }
    var open: (URL) -> Void = { Outside.open($0) }
    var changed: ((Bool) -> Void)?
    private(set) var status = Status.checking { didSet { show() } }

    init(_ style: Style, server: RemoteServer?) {
      self.style = style
      self.server = server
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
      for view in [row, detail] {
        addArrangedSubview(view)
        view.widthAnchor.constraint(equalTo: widthAnchor).isActive = true
      }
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
      found(agent.auth.status)
    }

    func found(_ auth: String) {
      if auth == "authenticated" {
        flow?.cancel()
        status = .ready
      } else if status == .checking || status == .ready {
        status = .signedOut
      }
    }

    func found(_ answer: AgentSignIn) {
      if answer.phase == "failed" {
        status = .failed(NativeStrings.text("The sign-in did not finish. Try again."))
      } else if let link = answer.interaction?.url.flatMap(URL.init(string:)), link.scheme == "https", link != page {
        page = link
        status = .waiting(answer.interaction?.userCode)
        open(link)
      }
    }

    private func press() {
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
      status = .waiting(nil)
      flow?.cancel()
      flow = Task { [weak self] in
        do {
          self?.found(try await server.startAgentSignIn("codex", method: "chatgpt"))
          for try await answer in server.agentSignInStates("codex") { self?.found(answer) }
        } catch { if !Task.isCancelled { self?.status = .failed(error.localizedDescription) } }
      }
    }

    private func show() {
      button.isHidden = status == .ready || status == .checking
      switch status {
      case .checking: (state.stringValue, detail.stringValue) = (NativeStrings.text("Checking…"), "")
      case .signedOut: (state.stringValue, detail.stringValue) = ("", Self.promise)
      case .waiting(let code):
        state.stringValue = code ?? ""
        detail.stringValue = NativeStrings.text("Finish the sign-in in your browser, then come back to Fox.")
      case .ready:
        state.stringValue = NativeStrings.text("Ready")
        detail.stringValue = hasGit ? Self.limits : Self.limits + "\n\n" + NativeStrings.text(Self.noGit)
      case .unavailable(let reason), .failed(let reason): (state.stringValue, detail.stringValue) = ("", reason)
      }
      if case .waiting = status { button.title = NativeStrings.text("Open the page again") }
      else if case .unavailable = status { button.title = NativeStrings.text("Try again") }
      else { button.title = NativeStrings.text("Sign in with ChatGPT") }
      changed?(status == .ready)
    }

    static var promise: String {
      NativeStrings.text("Codex comes with this edition of Fox. Use the ChatGPT account you already have.")
    }
    static var limits: String {
      NativeStrings.text("Codex works only in the folders you choose. Unless you give it full access, it asks before each step.")
    }

    static let noGit =
      "This Mac has no Git, because Apple's developer tools are not installed. To install them, run xcode-select --install in the Terminal app. Then open Fox again."

    static func present(_ style: Style, server: RemoteServer?, on window: NSWindow) {
      let dialog = GeneralDialog(style)
      dialog.note("Connect your agents", heading: true)
      let card = StoreSignIn(style, server: server)
      dialog.add(card, height: card.hasGit ? 92 : 170)
      dialog.button("Done", primary: true, footer: true) { [weak dialog] in dialog?.close() }
      dialog.present(on: window)
    }

    isolated deinit {
      watch?.cancel()
      flow?.cancel()
    }
  }
#endif
