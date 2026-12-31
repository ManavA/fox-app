import AppKit
import FoxKit

struct DraftLink: Equatable {
  struct Repository: Equatable {
    let url: URL
    let name, key: String

    init(_ input: String) throws {
      let value = input.contains("://") ? input : "https://github.com/" + input
      guard let parts = URLComponents(string: value), parts.scheme == "https",
        let host = parts.host?.lowercased(), !host.isEmpty, parts.user == nil, parts.password == nil,
        parts.query == nil, parts.fragment == nil, let original = parts.url
      else { throw Problem.repository }
      let path = original.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        .replacingOccurrences(of: "\\.git$", with: "", options: [.regularExpression, .caseInsensitive])
      let components = path.split(separator: "/", omittingEmptySubsequences: false)
      guard components.count >= 2, components.allSatisfy({
        !$0.isEmpty && $0 != "." && $0 != ".." &&
          $0.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || "._-".contains($0)) }
      }) else { throw Problem.repository }
      url = original
      name = host == "github.com" ? path : "\(host)/\(path)"
      key = "\(host)/\(path)".lowercased()
    }
  }

  enum Problem: LocalizedError {
    case invalid, missing, tooLong, repository, pullRequest
    var errorDescription: String? {
      switch self {
      case .invalid: "This is not a Fox prompt link."
      case .missing: "This link doesn’t contain a prompt."
      case .tooLong: "This link contains a prompt that is too long."
      case .repository: "This link names a repository Fox cannot read."
      case .pullRequest: "This link names a pull request Fox cannot read."
      }
    }
  }

  let prompt: String
  let removedHiddenCharacters: Bool
  let repository: Repository?
  let pullRequest: URL?
  let pullNumber: Int?
  let provider, model: String?

  static func handles(_ url: URL) -> Bool {
    guard let scheme = url.scheme else { return false }
    let app = scheme.range(of: "^(fox-app|t3code)(-[a-z]+)?$", options: .regularExpression) != nil
    return app && url.host == "new" && ["", "/"].contains(url.path)
      || scheme == "https" && url.path == "/new"
  }

  init(_ url: URL) throws {
    guard Self.handles(url), let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
    else { throw Problem.invalid }
    func value(_ name: String) -> String? { items.first { $0.name == name }?.value }
    let raw = value("prompt") ?? ""
    guard raw.utf16.count <= 8_000 else { throw Problem.tooLong }
    let lines = raw.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
      .replacingOccurrences(of: "[\\u2028\\u2029]", with: "\n", options: .regularExpression)
    let visible = lines.replacingOccurrences(
      of: #"[\x{0000}-\x{0008}\x{000B}\x{000C}\x{000E}-\x{001F}\x{007F}-\x{009F}\x{00AD}\x{034F}\x{061C}\x{115F}\x{1160}\x{17B4}\x{17B5}\x{180B}-\x{180F}\x{200B}-\x{200F}\x{202A}-\x{202E}\x{2060}-\x{206F}\x{3164}\x{FE00}-\x{FE0D}\x{FEFF}\x{FFA0}\x{FFF0}-\x{FFFB}\x{1BCA0}-\x{1BCA3}\x{1D173}-\x{1D17A}\x{E0000}-\x{E0FFF}]"#,
      with: "", options: .regularExpression)
    removedHiddenCharacters = visible != lines
    prompt = visible.trimmingCharacters(in: .whitespacesAndNewlines)
    provider = value("provider")?.lowercased()
    model = value("model")
    if let reference = value("pr") {
      let normalized = reference.contains("://") ? reference : reference.replacingOccurrences(of: "#", with: "/")
      let pieces = normalized.split(separator: "/")
      guard let suffix = pieces.last, let number = Int(suffix), number > 0 else { throw Problem.pullRequest }
      let long = reference.contains("://")
      if long {
        guard let full = URL(string: reference), full.pathComponents.count >= 5,
          let marker = full.pathComponents.dropLast().last, ["pull", "merge_requests"].contains(marker)
        else { throw Problem.pullRequest }
        let repositoryURL = full.deletingLastPathComponent().deletingLastPathComponent()
        let path = repositoryURL.lastPathComponent == "-" ? repositoryURL.deletingLastPathComponent() : repositoryURL
        repository = try Repository(path.absoluteString)
        pullRequest = full
      } else {
        guard pieces.count == 3 else { throw Problem.pullRequest }
        let repo = try Repository(pieces.dropLast().joined(separator: "/"))
        repository = repo
        pullRequest = repo.url.appending(path: "pull/\(number)")
      }
      pullNumber = number
    } else {
      guard !prompt.isEmpty else { throw Problem.missing }
      repository = try value("repo").map(Repository.init)
      pullRequest = nil
      pullNumber = nil
    }
  }
}

struct DraftLinkPort {
  let scratch: () async throws -> String
  let clone: (URL) async throws -> Project
  let checkout: (URL, String) async throws -> (branch: String, path: String?)
}

extension Workspace {
  func openDraftLink(_ url: URL, again: Bool = false) {
    newChat()
    guard let chat = focused else { return }
    if !again, openedDraftLinks.contains(url) {
      chat.showDraftFailure(.link("This link is open", "", "Open it again")) { [weak self] in
        self?.openDraftLink(url, again: true)
      }
      return
    }
    do {
      let link = try DraftLink(url)
      chat.applyDraftLink(link, url: url)
    } catch {
      chat.showDraftFailure(.link("Could not open the link", error.localizedDescription, nil))
    }
  }

  func askForDraftLink() {
    prompt("Open prompt link", "Paste a Fox prompt link.", submit: "Open") { [weak self] value in
      if let url = URL(string: value) { self?.openDraftLink(url) }
    }
  }
}

extension Conversation {
  @discardableResult
  func applyDraftLink(_ link: DraftLink, url: URL, scratch: Bool = false) -> Task<Void, Never>? {
    guard let workspace else { return nil }
    showDraftFailure(.link("Opening the link...", "", nil))
    return Task {
      if scratch {
        guard let port = linkPort else {
          showDraftFailure(.link("Could not open the link", "This computer cannot start a chat without a project.", nil))
          return
        }
        do {
          let project = try await port.scratch()
          draft.newChat?.projectID = project
          draft.newChat?.scratch = true
          draft.visible?.placeLinkedPrompt(link, url: url, includePullRequest: true)
        } catch {
          draft.visible?.showDraftFailure(.link("Could not open the link", error.localizedDescription, "Try again")) {
            [weak draft = self.draft] in draft?.visible?.applyDraftLink(link, url: url, scratch: true)
          }
        }
        return
      }
      if let repository = link.repository {
        guard let project = workspace.shell.projects.first(where: {
          $0.repositoryKey?.lowercased() == repository.key
        }) else {
          draft.visible?.showDraftFailure(.link("You don’t have \(repository.name)",
            "Clone the repository to start a chat there, or use the prompt without a project.",
            "Clone \(repository.name)")) { [weak draft = self.draft] in
              draft?.visible?.cloneDraftLink(link, url: url, repository: repository)
            }
          draft.visible?.showLinkAlternative("Use without project") { [weak draft = self.draft] in
            draft?.visible?.applyDraftLink(link, url: url, scratch: true)
          }
          return
        }
        draft.visible?.setDraftFolder(project.path)
        if let pr = link.pullRequest, let number = link.pullNumber {
          draft.visible?.showDraftFailure(.link("Check out \(repository.name)#\(number)?",
            "Fox creates a folder copy and runs the project’s setup script.", "Check out")) {
              [weak draft = self.draft] in draft?.visible?.checkoutDraftLink(link, url: url, pr: pr, project: project)
            }
          return
        }
      }
      draft.visible?.placeLinkedPrompt(link, url: url)
    }
  }

  private var linkPort: DraftLinkPort? {
    if let draftLinkPort { return draftLinkPort }
    guard let remote = server as? RemoteServer else { return nil }
    return DraftLinkPort(scratch: { try await remote.ensureScratchProject() }, clone: { [weak self] url in
      guard let self else { throw CancellationError() }
      let project = try await remote.cloneLinkedRepository(url)
      try await Self.waitForLinkedClone(project, remote: remote)
      var stream = remote.shell().makeAsyncIterator()
      for _ in 0..<32 {
        guard let snapshot = try await stream.next() else { break }
        if let row = snapshot.projects.first(where: { $0.id == project }) { return row }
      }
      throw FoxClientError.rejected("The cloned repository is unavailable.")
    }, checkout: { url, path in
      let prepared = try await remote.prepareLinkedCheckout(url, cwd: path)
      return (prepared.branch, prepared.worktreePath)
    })
  }

  @discardableResult
  func cloneDraftLink(_ link: DraftLink, url: URL, repository: DraftLink.Repository) -> Task<Void, Never>? {
    guard let port = linkPort else { return nil }
    showDraftFailure(.link("Cloning \(repository.name)...", "", nil))
    return Task {
      do {
        let row = try await port.clone(repository.url)
        if workspace?.shell.projects.contains(where: { $0.id == row.id }) == false {
          workspace?.shell.projects.append(row)
        }
        await draft.visible?.applyDraftLink(link, url: url)?.value
      } catch {
        draft.visible?.showDraftFailure(.link("Clone failed", error.localizedDescription, "Try again")) {
          [weak draft = self.draft] in draft?.visible?.cloneDraftLink(link, url: url, repository: repository)
        }
      }
    }
  }

  static func waitForLinkedClone(_ project: String, remote: RemoteServer, limit: Duration = .seconds(180),
    progress: ((String) -> Void)? = nil
  ) async throws {
    let clock = ContinuousClock()
    let deadline = clock.now + limit
    while clock.now < deadline {
      try Task.checkCancellation()
      if let state = try await remote.draftCloneProgress(project) {
        if state.phase == "done" { return }
        if state.phase == "failed" || state.phase == "cancelled" {
          throw FoxClientError.rejected(state.error ?? "The repository clone stopped.")
        }
        progress?(state.label)
      }
      try await clock.sleep(for: .seconds(1))
    }
    throw FoxClientError.rejected("The repository is still cloning. Open the prompt link again when it is ready.")
  }

  @discardableResult
  func checkoutDraftLink(_ link: DraftLink, url: URL, pr: URL, project: Project) -> Task<Void, Never>? {
    guard let port = linkPort else { return nil }
    showDraftFailure(.link("Checking out...", "", nil))
    return Task {
      do {
        let checkout = try await port.checkout(pr, project.path)
        draft.newChat?.branch = checkout.branch
        draft.newChat?.worktreePath = checkout.path
        draft.newChat?.worktree = checkout.path != nil
        draft.visible?.placeLinkedPrompt(link, url: url)
      } catch {
        draft.visible?.showDraftFailure(.link("Could not check out the pull request", error.localizedDescription, "Try again")) {
          [weak draft = self.draft] in draft?.visible?.checkoutDraftLink(link, url: url, pr: pr, project: project)
        }
      }
    }
  }

  private func placeLinkedPrompt(_ link: DraftLink, url: URL, includePullRequest: Bool = false) {
    guard let workspace else { return }
    var notices = [String]()
    if link.removedHiddenCharacters { notices.append("Hidden characters were removed from the linked prompt.") }
    if let requested = link.provider {
      if let agent = catalog.first(where: {
        $0.acceptsMessages && [$0.instanceId.lowercased(), $0.driver.lowercased()].contains(requested)
      }), let model = agent.models.first(where: { $0.slug == link.model }) ?? agent.models.first {
        draft.selection = FoxModel(instanceId: agent.instanceId, model: model.slug)
        if let wanted = link.model, wanted != model.slug {
          notices.append("The link asked for \(wanted), so the default model for \(agent.title) is used.")
        }
      } else {
        notices.append("The link asked for \(requested), which is not set up here, so your default model is used.")
      }
    }
    let text = [draft.text, link.prompt, includePullRequest ? link.pullRequest?.absoluteString ?? "" : ""]
      .filter { !$0.isEmpty }.joined(separator: "\n\n")
    editor.setPrompt(text, style: s)
    editor.didChangeText()
    workspace.openedDraftLinks.insert(url)
    showDraftFailure(notices.isEmpty ? nil : .notice(notices.joined(separator: "\n")))
  }
}
