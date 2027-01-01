import FoxKit
import Foundation

/// Pull requests and issues that belong to a chat.
extension Workspace {
  struct LinkTarget: Equatable { let host, repository: String, number: Int, url: String }

  /// An address, or a number such as #42 in the repository of the project.
  func linkTarget(_ input: String, chat: Chat) -> LinkTarget? {
    linkTarget(input, repository: shell.projects.first { $0.id == chat.projectID }?.repositoryKey, project: chat.projectID)
  }

  private func linkTarget(_ input: String, repository key: String?, project: String) -> LinkTarget? {
    let typed = input.trimmingCharacters(in: .whitespacesAndNewlines)
    var address = typed
    if let number = typed.firstMatch(of: /^#?(\d+)$/)?.1 {
      guard let key else { return nil }
      address = "https://\(key)/" + (key.lowercased().hasPrefix("gitlab") ? "-/merge_requests/" : "pull/") + number
    }
    guard let url = webAddress(address), case .pullRequest(let ref) = ChatLink.web(url).forgeItem(project: project) else { return nil }
    return LinkTarget(host: ref.host, repository: ref.repository, number: ref.number, url: url.absoluteString)
  }

  private func linkPullRequest(_ input: String, chat: Chat, repository: String?, host: any PagesHost) async {
    guard let target = linkTarget(input, repository: repository, project: chat.projectID) else {
      report("Enter the web address of a pull request, or its number.", in: chat.id)
      return
    }
    do {
      try await host.write("orchestration.dispatchCommand", [
        "type": .string("thread.pull-request.link"), "commandId": .string(UUID().uuidString), "threadId": .string(ComputerID.local(chat.id)),
        "host": .string(target.host), "repository": .string(target.repository), "number": .number(Double(target.number)),
        "url": .string(target.url), "source": .string("manual"),
      ])
      report("The pull request is linked to this chat.", in: chat.id)
    } catch { report(error.localizedDescription, in: chat.id) }
  }

  var linkCommands: [Command] {
    guard let chat = commandChat, facts(for: chat.id).connected else { return [] }
    var items = [Command]()
    if facts(for: chat.id).canOperate {
      items.append(Command("Actions", "Link a pull request to this chat…", icon: "link",
        searchTerms: "attach pr merge request connect") { [weak self] in
        guard let self, let chat = commandChat, facts(for: chat.id).canOperate,
          let host = commandServer(for: chat.id) as? any PagesHost else { return }
        let repo = shell.projects.first { $0.id == chat.projectID }?.repositoryKey
        prompt("Link a pull request", "Its web address, or its number in this project.", submit: "Link") { [weak self] input in
          Task { await self?.linkPullRequest(input, chat: chat, repository: repo, host: host) }
        }
      })
    }
    if !linkedItems(chat).isEmpty {
      items.append(Command("Actions", "Show linked items", icon: "link.circle",
        searchTerms: "pull requests issues linked attached prs") { [weak self] in
        let links = self?.commandChat.map { self?.linkedItems($0) ?? [] } ?? []
        return Palette.Level(prompt: "Linked items", commands: links)
      })
    }
    return items
  }

  func linkedItems(_ chat: Chat) -> [Command] {
    func open(_ address: String) {
      guard let url = webAddress(address) else { return }
      if !showForgeLink(url, chat: chat.id) { Outside.open(url) }
    }
    return (chat.sidebarPullRequests ?? []).map { entry in
      Command("Pull requests", "#\(entry.number)", icon: "arrow.triangle.pull", subtitle: entry.url) { open(entry.url) }
    } + (chat.sidebarIssues ?? []).map { entry in
      Command("Issues", entry.displayKey + " · " + entry.title, icon: "smallcircle.filled.circle", subtitle: entry.url) { open(entry.url) }
    }
  }
}
