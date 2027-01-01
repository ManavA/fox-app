import Foundation

package enum SourceControlSettingsValues {
  package static func offeredHosts(in settings: [String: JSONValue]) -> [(kind: String, label: String)] {
    let offered = settings["offeredSourceControlProviders"]?.fields ?? [:]
    return [
      ("azure-devops", "Azure DevOps"), ("bitbucket", "Bitbucket"),
      ("bitbucket-data-center", "Bitbucket Data Center"), ("cursor-origin", "Cursor Origin"),
      ("forgejo", "Forgejo / Gitea"), ("gitcafe", "GitCafe"), ("github", "GitHub"),
      ("gitlab", "GitLab"), ("tanstack-source", "TanStack Source"),
    ].filter { kind, _ in offered[kind] == .bool(true) || (offered[kind] == nil && kind == "github") }
  }

  private static let writingDefaults: [String: JSONValue] = [
    "mode": .string("repo_conventions"), "customInstructions": .string(""),
    "followChangeRequestTemplates": .bool(true),
  ]

  package static func value(_ key: String, project: String?, in settings: [String: JSONValue]) -> JSONValue? {
    guard key == "sourceControlWritingStyle" else {
      return ProjectSettingsValues.effective(key, project: project, in: settings)
    }
    let defaults = writingDefaults.merging(settings[key]?.fields ?? [:]) { _, right in right }
    let override = project.flatMap { ProjectSettingsValues.overrides($0, in: settings)[key] }
    return .object(defaults.merging(override?.fields ?? [:]) { _, right in right })
  }

  package static func patch(
    _ key: String, value: JSONValue?, projects: [String], in settings: [String: JSONValue],
    inheritFields: [String] = [], with extra: [String: JSONValue] = [:]
  ) -> [String: JSONValue] {
    guard !projects.isEmpty else { return [key: value ?? .null].merging(extra) { first, _ in first } }
    let entries = Set(projects).map { project in
      var entry = ProjectSettingsValues.overrides(project, in: settings)
      if key == "sourceControlWritingStyle", value != nil || !inheritFields.isEmpty {
        var next = self.value(key, project: project, in: settings)?.fields ?? [:]
        if let value {
          next.merge(value.fields) { _, right in right }
          entry[key] = .object(next)
        } else {
          let inherited = self.value(key, project: nil, in: settings)?.fields ?? [:]
          for field in inheritFields { next[field] = inherited[field] }
          entry[key] = next == inherited ? nil : .object(next)
        }
      } else {
        entry[key] = value
      }
      for (key, value) in extra { entry[key] = value == .null ? nil : value }
      return (project, entry.isEmpty ? JSONValue.null : .object(entry))
    }
    return ["projectSettingsOverrides": .object(Dictionary(uniqueKeysWithValues: entries))]
  }

  package static func binding(
    project: String, tracker: String, account: String?, existing: [String], selected: [String]
  ) -> [String: JSONValue] {
    var input: [String: JSONValue] = ["projectId": .string(project), "binding": .null]
    var seen = Set<String>()
    let scopes = (existing.filter { selected.contains($0) } + selected).filter { seen.insert($0).inserted }
    guard let first = scopes.first else {
      input["accountId"] = account.map(JSONValue.string)
      return input
    }
    var binding: [String: JSONValue] = ["tracker": .string(tracker), "scope": .string(first)]
    binding["accountId"] = account.map(JSONValue.string)
    if scopes.count > 1 { binding["additionalScopes"] = .array(scopes.dropFirst().map(JSONValue.string)) }
    input["binding"] = .object(binding)
    return input
  }
}

extension SourceControlSettingsValues {
  package static let mergeMethods = [
    ("merge", "Merge"), ("squash", "Squash and merge"), ("rebase", "Rebase and merge"),
    ("fast-forward", "Fast-forward merge"),
  ]

  package static func mergeMethod(configured: String?, last: String?, allowed: [String]) -> String? {
    [configured, last].compactMap { $0 }.first(where: allowed.contains) ?? allowed.first
  }

  package static func pullRequestRef(project: String, repositoryKey: String?, number: Int?,
    url: String? = nil
  ) -> [String: JSONValue]? {
    let repositoryKey = url.flatMap { pullRequestRepository($0, number: number) } ?? repositoryKey
    guard let number, number > 0,
      let parts = repositoryKey?.split(separator: "/", maxSplits: 1), parts.count == 2,
      parts[1].contains("/") else { return nil }
    return ["projectId": .string(project), "host": .string(String(parts[0])),
      "repository": .string(String(parts[1])), "number": .number(Double(number))]
  }

  private static func pullRequestRepository(_ raw: String, number: Int?) -> String? {
    guard let number, let url = pullRequestURL(raw), var host = url.host?.lowercased() else { return nil }
    let path = url.path.split(separator: "/").map(String.init)
    let routes = ["pull", "pulls", "pull-requests", "pullrequest", "merge_requests"]
    guard let marker = path.indices.last(where: {
      $0 + 1 < path.count && routes.contains(path[$0]) && Int(path[$0 + 1]) == number
    }) else { return nil }
    var repository = Array(path.prefix(marker))
    switch path[marker] {
    case "merge_requests":
      guard repository.popLast() == "-" else { return nil }
    case "pull-requests":
      if let repos = repository.lastIndex(of: "repos"), repos >= 2, repos == repository.count - 2 {
        let section = repository[repos - 2].lowercased()
        guard section == "projects" || section == "users" else { return nil }
        repository = [(section == "users" ? "~" : "") + repository[repos - 1], repository[repos + 1]]
      }
    case "pull":
      if ["cursor.com", "www.cursor.com"].contains(host), repository.first == "codebase" {
        host = "origin.cursor.com"
        repository.removeFirst()
      } else if host == "source.tanstack.com", let owner = repository.first, owner.hasPrefix("@") {
        repository[0] = String(owner.dropFirst())
      }
    default: break
    }
    guard repository.count >= 2 else { return nil }
    return host + "/" + repository.joined(separator: "/").lowercased()
  }

  package static func matchesPullRequest(_ expected: String, _ received: String?) -> Bool {
    guard let expected = pullRequestURL(expected), let received = received.flatMap(pullRequestURL) else { return false }
    return expected.host?.lowercased() == received.host?.lowercased() && expected.port == received.port
      && expected.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        == received.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
  }

  private static func pullRequestURL(_ raw: String) -> URL? {
    guard let url = URL(string: raw), ["https", "http"].contains(url.scheme?.lowercased() ?? ""),
      url.host != nil, url.user == nil, url.password == nil else { return nil }
    return url
  }
}

extension RemoteServer {
  package func performPullRequestAction(_ input: [String: JSONValue]) async throws {
    try await link.call("pullRequests.runAction", input)
  }
}

extension ProjectSettingsHost {
  package func offeredSourceHosts() async throws -> [(kind: String, label: String)] {
    SourceControlSettingsValues.offeredHosts(in: try await projectSettingsRequest("server.getSettings", [:]).fields)
  }

  package func bindSourceIssueProject(_ input: [String: JSONValue]) async throws {
    if let remote = self as? RemoteServer {
      try await remote.link.call("issueTrackers.bindProject", input)
    } else {
      _ = try await projectSettingsRequest("issueTrackers.bindProject", input)
    }
  }

  package func cancelSourceSignIn(_ input: [String: JSONValue]) async throws {
    if let remote = self as? RemoteServer {
      try await remote.link.call("sourceControl.signInCancel", input)
    } else {
      _ = try await projectSettingsRequest("sourceControl.signInCancel", input)
    }
  }

  package func waitForSourceSignIn(_ input: [String: JSONValue], expiresAt: Date) async throws {
    if let remote = self as? RemoteServer {
      let timeout = Duration.seconds(max(30, expiresAt.timeIntervalSinceNow + 5))
      _ = try await remote.link.response("sourceControl.signInWait", input, timeout: timeout)
    } else {
      _ = try await projectSettingsRequest("sourceControl.signInWait", input)
    }
  }
}
