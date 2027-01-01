import FoxKit
import Foundation

/// Pull requests and issues that belong to a chat.
extension Workspace {
  struct LinkTarget: Equatable { let host, repository: String, number: Int, url: String }

  /// An address, or a number such as #42 in the repository of the project.
  func linkTarget(_ input: String, chat: Chat) -> LinkTarget? {
    let typed = input.trimmingCharacters(in: .whitespacesAndNewlines)
    let key = shell.projects.first { $0.id == chat.projectID }?.repositoryKey
    var address = typed
    if let number = typed.firstMatch(of: /^#?(\d+)$/)?.1 {
      guard let key else { return nil }
      address = "https://\(key)/" + (key.lowercased().hasPrefix("gitlab") ? "-/merge_requests/" : "pull/") + number
    }
    guard let url = webAddress(address), case .pullRequest(let ref) = ChatLink.web(url).forgeItem(project: chat.projectID) else { return nil }
    return LinkTarget(host: ref.host, repository: ref.repository, number: ref.number, url: url.absoluteString)
  }

  func linkPullRequest(_ input: String, chat: Chat) async {
    guard let target = linkTarget(input, chat: chat) else {
      report("Enter the web address of a pull request, or its number.")
      return
    }
    guard let host = server(for: chat.id) as? any PagesHost else { return }
    do {
      try await host.write("orchestration.dispatchCommand", [
        "type": .string("thread.pull-request.link"), "commandId": .string(UUID().uuidString), "threadId": .string(ComputerID.local(chat.id)),
        "host": .string(target.host), "repository": .string(target.repository), "number": .number(Double(target.number)),
        "url": .string(target.url), "source": .string("manual"),
      ])
      report("The pull request is linked to this chat.")
    } catch { report(error.localizedDescription) }
  }

  var linkCommands: [Command] {
    guard let chat = contextChat, facts(for: chat.id).connected else { return [] }
    var items = [Command("Actions", "Link a pull request to this chat…", icon: "link",
      searchTerms: "attach pr merge request connect") { [weak self] in
      self?.prompt("Link a pull request", "Its web address, or its number in this project.", submit: "Link") { input in
        Task { await self?.linkPullRequest(input, chat: chat) }
      }
    }]
    let links = linkedItems(chat)
    if !links.isEmpty {
      items.append(Command("Actions", "Show linked items", icon: "link.circle",
        searchTerms: "pull requests issues linked attached prs") {
        Palette.Level(prompt: "Linked items", commands: links)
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
