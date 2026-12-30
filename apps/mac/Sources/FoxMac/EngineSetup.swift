#if !FOX_STORE
  import AppKit
  import FoxKit
  import FoxTerm
  import UserNotifications
  import WebKit

  @MainActor final class EngineSetup: NSObject, WKNavigationDelegate, WKUIDelegate, NSWindowDelegate
  {
    private weak var controller: Application?
    private let server: RemoteServer
    private let base: URL
    private let window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 980, height: 760),
      styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
    private let browser: WKWebView
    private var navigation: Task<Void, Never>?
    private let permissions = EnginePermissions()
    private var terminal: TerminalRef?
    private var terminalView: TerminalView?
    private var launchingTerminal = false

    init(_ controller: Application, server: RemoteServer, base: URL) {
      self.controller = controller
      self.server = server
      self.base = base
      let config = WKWebViewConfiguration()
      config.websiteDataStore = .nonPersistent()
      browser = WKWebView(frame: .zero, configuration: config)
      super.init()
      browser.navigationDelegate = self
      browser.uiDelegate = self
      window.isReleasedWhenClosed = false
      window.delegate = self
      window.minSize = NSSize(width: 670, height: 510)
    }

    func start() {
      guard let controller else { return }
      let card = NSAlert()
      card.messageText = "Set up Fox"
      card.informativeText =
        "Connect an agent, sign in to GitHub, or open a project folder. These options are also in Settings → Agents."
      card.addButton(withTitle: "Set up agents")
      card.addButton(withTitle: "Open project")
      card.addButton(withTitle: "Skip")
      card.beginSheetModal(for: controller.main) { [weak self] answer in
        if answer == .alertFirstButtonReturn { self?.agents(firstRun: true) }
        if answer == .alertSecondButtonReturn { self?.openProject() }
      }
    }

    func agents(firstRun: Bool = false) {
      if firstRun, let id = controller?.destination?.environmentID {
        var url = URLComponents(
          url: base.appending(path: "welcome"), resolvingAgainstBaseURL: false)
        url?.fragment = "agents:" + id
        if let target = url?.url { load(target, title: "Set up agents") }
      } else {
        load(base.appending(path: "settings/providers"), title: "Agents")
      }
    }

    func github() {
      navigation?.cancel()
      dismissTerminal()
      let view = Surface()
      let style = controller?.workspace.s ?? Style(Preferences())
      let root = NSStackView()
      root.orientation = .vertical
      root.alignment = .leading
      root.edgeInsets = NSEdgeInsets(top: 16, left: 16, bottom: 16, right: 16)
      root.addArrangedSubview(style.label("Sign in with GitHub CLI", 4))
      let command = "gh auth login"
      root.addArrangedSubview(style.label(command, 0))
      root.addArrangedSubview(
        style.button("Open Sign-in Terminal") { [weak self] in
          self?.githubTerminal(command)
        })
      root.addArrangedSubview(
        style.button("Source Control Settings") { [weak self] in
          guard let self else { return }
          load(base.appending(path: "settings/source-control"), title: "GitHub & Source Control")
        })
      root.addArrangedSubview(style.button("Back to Agents") { [weak self] in self?.agents() })
      root.translatesAutoresizingMaskIntoConstraints = false
      view.addSubview(root)
      NSLayoutConstraint.activate([
        root.leadingAnchor.constraint(equalTo: view.leadingAnchor),
        root.trailingAnchor.constraint(lessThanOrEqualTo: view.trailingAnchor),
        root.topAnchor.constraint(equalTo: view.topAnchor),
      ])
      window.contentView = view
      window.title = "GitHub"
      window.makeKeyAndOrderFront(nil)
    }

    private func githubTerminal(_ command: String) {
      guard !launchingTerminal else { return }
      launchingTerminal = true
      let ref = TerminalRef(
        chatID: "onboarding-agent-setup", terminalID: "onboarding-gh-" + UUID().uuidString)
      let view = TerminalView(frame: .zero)
      terminal = ref
      terminalView = view
      window.contentView = view
      window.makeFirstResponder(view)
      let session = server.terminal(ref, size: view.terminalSize)
      Task {
        defer { launchingTerminal = false }
        do {
          try await server.send(.openTerminal(ref, cwd: NSHomeDirectory(), size: view.terminalSize))
          guard terminal == ref else {
            try await server.send(.closeTerminal(ref))
            return
          }
          view.connect(session)
          // Put exactly the reviewed command at the prompt. Return runs it.
          try await session.write(Data(command.utf8))
        } catch {
          controller?.workspace.report("Couldn’t open the GitHub sign-in terminal.")
          github()
        }
      }
    }

    func windowWillClose(_ notification: Notification) {
      dismissTerminal()
    }

    private func dismissTerminal() {
      guard let ref = terminal else { return }
      terminal = nil
      terminalView?.disconnect()
      terminalView = nil
      Task { [server] in try? await server.send(.closeTerminal(ref)) }
    }

    func openProject() {
      guard let controller else { return }
      let panel = NSOpenPanel()
      panel.title = "Open Project"
      panel.canChooseFiles = false
      panel.canChooseDirectories = true
      panel.prompt = "Open"
      panel.beginSheetModal(for: controller.main) { [weak controller] answer in
        guard answer == .OK, let folder = panel.url, let controller else { return }
        let workspace = controller.workspace
        if let existing = workspace.shell.projects.first(where: { $0.path == folder.path }) {
          workspace.newChat(existing.id)
          return
        }
        let id = UUID().uuidString
        workspace.dispatch(.newProject(id: id, title: folder.lastPathComponent, path: folder.path))
        {
          workspace.newChat(id)
        }
      }
    }

    func permissionCard() { permissions.open() }

    private func load(_ url: URL, title: String) {
      navigation?.cancel()
      dismissTerminal()
      window.title = title
      let header = NSStackView()
      header.orientation = .horizontal
      header.edgeInsets = NSEdgeInsets(top: 8, left: 12, bottom: 8, right: 12)
      let style = controller?.workspace.s ?? Style(Preferences())
      header.addArrangedSubview(style.button("Agents") { [weak self] in self?.agents() })
      header.addArrangedSubview(style.button("GitHub") { [weak self] in self?.github() })
      header.addArrangedSubview(
        style.button("Mac Permissions") { [weak self] in self?.permissionCard() })
      header.addArrangedSubview(
        style.button("Open Project…") { [weak self] in
          self?.window.orderOut(nil)
          self?.openProject()
        })
      header.addArrangedSubview(style.button("Done") { [weak self] in self?.window.orderOut(nil) })
      let stack = NSStackView(views: [header, browser])
      stack.orientation = .vertical
      stack.alignment = .leading
      stack.spacing = 0
      browser.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
      stack.setClippingResistancePriority(.defaultLow, for: .vertical)
      window.contentView = stack
      window.center()
      window.makeKeyAndOrderFront(nil)
      navigation = Task { [weak self] in
        guard let self else { return }
        do {
          try await authorizeBrowser()
          try Task.checkCancellation()
          browser.load(URLRequest(url: url))
        } catch is CancellationError {
        } catch {
          browser.loadHTMLString(
            "<p>Fox couldn’t open the setup page. Choose Agents above to retry.</p>", baseURL: nil)
        }
      }
    }

    private func authorizeBrowser() async throws {
      let jar = browser.configuration.websiteDataStore.httpCookieStore
      if (await jar.allCookies()).contains(where: { $0.expiresDate.map { $0 > Date() } ?? true }) {
        return
      }
      for cookie in try await Self.browserCookies(server: server, base: base) {
        await jar.setCookie(cookie)
      }
    }

    static func browserCookies(server: RemoteServer, base: URL) async throws -> [HTTPCookie] {
      guard base.scheme == "http", base.host == "127.0.0.1" else {
        throw FoxClientError.invalidEndpoint
      }
      let credential = try await server.pairingToken()
      let target = base.appending(path: "api/auth/browser-session")
      var request = URLRequest(url: target, timeoutInterval: 10)
      request.httpMethod = "POST"
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = try JSONEncoder().encode(["credential": credential])
      let config = URLSessionConfiguration.ephemeral
      config.httpShouldSetCookies = false
      config.urlCredentialStorage = nil
      config.connectionProxyDictionary = [:]
      let session = URLSession(
        configuration: config, delegate: NoSetupRedirect(), delegateQueue: nil)
      defer { session.invalidateAndCancel() }
      let (_, response) = try await session.data(for: request)
      guard let http = response as? HTTPURLResponse, http.statusCode == 200,
        let fields = http.allHeaderFields as? [String: String]
      else { throw FoxClientError.needsPairing }
      let cookies = HTTPCookie.cookies(withResponseHeaderFields: fields, for: target)
      guard !cookies.isEmpty else { throw FoxClientError.needsPairing }
      return cookies
    }

    private func sameOrigin(_ url: URL) -> Bool {
      url.scheme == base.scheme && url.host == base.host && url.port == base.port
        && url.user == nil && url.password == nil
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async
      -> WKNavigationActionPolicy
    {
      guard let url = action.request.url else { return .cancel }
      if sameOrigin(url) || url.absoluteString == "about:blank" { return .allow }
      if action.navigationType == .linkActivated, ["https", "http"].contains(url.scheme) {
        NSWorkspace.shared.open(url)
      }
      return .cancel
    }

    func webView(
      _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
      for action: WKNavigationAction, windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
      guard let url = action.request.url, ["https", "http"].contains(url.scheme) else { return nil }
      if sameOrigin(url) { webView.load(action.request) } else { NSWorkspace.shared.open(url) }
      return nil
    }
  }

  private final class NoSetupRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(
      _ session: URLSession, task: URLSessionTask,
      willPerformHTTPRedirection response: HTTPURLResponse,
      newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) { completionHandler(nil) }
  }
#endif
