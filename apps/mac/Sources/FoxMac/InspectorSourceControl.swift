import AppKit
import FoxKit

extension Inspector {
  func addSourcePublish() {
    let button = s.button("Publish repository…") { [weak self] in
      guard let self, let server = remote as? RemoteServer, let window, window.attachedSheet == nil else { return }
      let root = cwd
      run { [weak self, weak window] in
        let hosts = try await server.offeredSourceHosts()
        guard let self, let window, cwd == root, workspace?.facts(for: chat).connected == true, window.attachedSheet == nil else { return }
        let sheet = ProjectSettingsSheet("Publish repository", "Choose a source control provider.", style: s)
        if hosts.isEmpty { sheet.note("Turn on a provider in Source control & issues to publish.") }
        for (kind, label) in hosts {
          sheet.action(label) { [weak self, weak sheet, weak window] in
            sheet?.dismiss()
            guard let window else { return }
            self?.prepareSourcePublication(server, on: window, cwd: root, provider: kind, label: label)
          }
        }
        sheet.present(on: window, submit: "Close", showsCancel: false) { nil }
      }
    }
    button.useSourceActionStyle(s)
    controls.addArrangedSubview(button)
  }

  private func prepareSourcePublication(_ server: RemoteServer, on window: NSWindow, cwd root: String,
    provider: String, label: String
  ) {
    run { [weak self, weak window] in
      let scan = try await server.projectSettingsRequest("server.discoverSourceControl", [:])
      let source = scan.fields["sourceControlProviders"]?.elements.first { $0.fields["kind"] == .string(provider) }?.fields ?? [:]
      let auth = source["auth"]?.fields ?? [:]
      let fixedHosts = ["azure-devops": "dev.azure.com", "bitbucket": "bitbucket.org",
        "cursor-origin": "origin.cursor.com", "gitcafe": "git.cafe", "github": "github.com",
        "tanstack-source": "source.tanstack.com"]
      let expectedHost: String?
      if provider == "gitlab" {
        expectedHost = try await server.projectSettingsRequest("sourceControl.publishHost",
          ["cwd": .string(root), "provider": .string(provider)]).fields["host"]?.string
      } else {
        expectedHost = nil
      }
      guard let self, let window, cwd == root, workspace?.facts(for: chat).connected == true, window.attachedSheet == nil else { return }
      guard source["status"] == .string("available"), auth["status"] == .string("authenticated") else {
        status.stringValue = "\(label) is not available for publishing from this folder."
        return
      }
      let host = fixedHosts[provider] ?? expectedHost ?? auth["host"]?.fields["value"]?.string ?? label
      let account = auth["account"]?.fields["value"]?.string
      let sheet = ProjectSettingsSheet("Publish repository", "Create a repository on " + host + " and push this branch.", style: s)
      let prefill = ["azure-devops", "bitbucket"].contains(provider) ? "" : account.map { $0 + "/" } ?? ""
      let repository = sheet.field("Repository", prefill)
      repository.placeholderString = "owner/trail-map"
      let visibility = sheet.choice("Visibility", ["Private", "Public"], "Private")
      let remoteName = sheet.field("Remote name", "origin")
      let transport = sheet.choice("Protocol", ["Automatic", "HTTPS", "SSH"], "SSH")
      sheet.present(on: window, submit: "Publish") { [weak self] in
        guard let self, cwd == root, workspace?.facts(for: chat).connected == true else { return "Reconnect to the folder first." }
        let name = repository.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        let parts = name.split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count > 1, parts.allSatisfy({ !$0.trimmingCharacters(in: .whitespaces).isEmpty }) else {
          return "Enter the owner and repository name."
        }
        let remote = remoteName.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        let method = transport.titleOfSelectedItem?.lowercased()
        var input: [String: JSONValue] = ["cwd": .string(root), "provider": .string(provider),
          "repository": .string(name), "visibility": .string(visibility.titleOfSelectedItem == "Public" ? "public" : "private"),
          "remoteName": .string(remote.isEmpty ? "origin" : remote),
          "protocol": .string(method == "ssh" ? "ssh" : method == "https" ? "https" : "auto")]
        input["expectedHost"] = expectedHost.map(JSONValue.string)
        run { [weak self] in
          guard try await server.offeredSourceHosts().contains(where: { $0.kind == provider }) else {
            throw FoxClientError.rejected("This provider is no longer offered on the computer.")
          }
          let result = try await server.projectSettingsRequest("sourceControl.publishRepository", input).fields
          guard let self else { return }
          let checkout = try await server.checkout(root)
          reset()
          render(checkout)
          status.stringValue = result["status"] == .string("remote_added") ? "Remote added." : "Repository published."
        }
        return nil
      }
    }
  }

  func addSourcePullRequestActions(_ pull: Checkout.PR, beside anchor: NSButton) {
    guard let workspace, let server = remote as? RemoteServer,
      let projectID = workspace.shell.chats.first(where: { $0.id == chat })?.projectID,
      let project = workspace.shell.projects.first(where: { $0.id == projectID }),
      let ref = SourceControlSettingsValues.pullRequestRef(
        project: projectID, repositoryKey: project.repositoryKey, number: pull.number, url: pull.url)
    else { return }
    Task { [weak self, weak workspace, weak anchor] in
      guard let config = try? await server.projectSettingsRequest("server.getSettings", [:]),
        let self, let workspace, let anchor, controls.arrangedSubviews.contains(anchor),
        workspace.facts(for: chat).connected else { return }
      let settings = config.fields
      if workspace.facts(for: chat).permissions.contains("source-control:write") {
        let merge = s.button("Merge…") { [weak self] in
          self?.prepareSourceMerge(server, ref: ref, url: pull.url, configured: SourceControlSettingsValues.value(
            "pullRequestMergeMethod", project: projectID, in: settings)?.string)
        }
        merge.useSourceActionStyle(s)
        controls.addArrangedSubview(merge)
      }
      if SourceControlSettingsValues.value("reviewGuidesEnabled", project: projectID, in: settings) == .bool(true) {
        let guide = s.button("Guide") { [weak self] in self?.showSourceGuide(server, ref: ref, url: pull.url) }
        guide.useSourceActionStyle(s)
        controls.addArrangedSubview(guide)
      }
      needsLayout = true
    }
  }

  private func prepareSourceMerge(_ server: RemoteServer, ref: [String: JSONValue], url: String, configured: String?) {
    run { [weak self] in
      guard let self, let window, let workspace else { return }
      let detail = try await server.projectSettingsRequest("pullRequests.detail", ref).fields
      guard SourceControlSettingsValues.matchesPullRequest(url, detail["url"]?.string) else {
        status.stringValue = "The server returned a different pull request."
        return
      }
      let capabilities = detail["mergeCapabilities"]?.fields ?? [:]
      let actions = detail["viewerPermissions"]?.fields["actions"]?.elements.compactMap(\.string) ?? []
      let immediate = actions.contains("merge") && detail["unresolvedThreadsBlockMerge"] != .bool(true)
      let automatic = actions.contains("enable-auto-merge") && detail["autoMergeEnabled"] != .bool(true)
      let methods = SourceControlSettingsValues.mergeMethods.filter { capabilities[$0.0] == .bool(true) }
      let root = workspace.owner?.root.workspace ?? workspace
      guard detail["state"] == .string("open"), detail["isDraft"] != .bool(true),
        let head = detail["headSha"]?.string,
        let selected = SourceControlSettingsValues.mergeMethod(
          configured: configured, last: root.p.lastPullRequestMergeMethod, allowed: methods.map(\.0)),
        let selectedLabel = methods.first(where: { $0.0 == selected })?.1,
        immediate || automatic
      else {
        status.stringValue = "Merging is unavailable for this pull request."
        return
      }
      let form = SettingsForm(s, title: detail["title"]?.string ?? "Merge pull request",
        verb: immediate ? "Merge" : "Enable auto-merge")
      let mode = Choice("Merge method", methods.map(\.1), selectedLabel) { _ in }
      mode.useSettingsStyle(s, general: true)
      form.add("Merge method", mode, height: 28)
      let auto = SettingsSwitch("Auto-merge", on: !immediate, enabled: automatic && immediate) { _ in }
      auto.useTheme(s)
      if automatic { form.add("Auto-merge", auto, height: 22) }
      form.present(on: window) { [weak self] in
        guard let self, let method = methods.first(where: { $0.1 == mode.titleOfSelectedItem })?.0 else { return nil }
        var input = ref
        input["action"] = .string(auto.state == .on ? "enable-auto-merge" : "merge")
        input["expectedHeadSha"] = .string(head)
        input["mergeMethod"] = .string(method)
        var preferences = root.p
        preferences.lastPullRequestMergeMethod = method
        root.apply(preferences, refreshSettings: false)
        root.owner?.root.saveDevicePreferences()
        run { [weak self] in
          try await server.performPullRequestAction(input)
          guard let self else { return }
          let value = try await server.checkout(cwd)
          reset()
          render(value)
        }
        return nil
      }
    }
  }

  private func showSourceGuide(_ server: RemoteServer, ref: [String: JSONValue], url: String, generate: Bool = false) {
    run { [weak self] in
      guard let self, let window, let workspace else { return }
      let detail = try await server.projectSettingsRequest("pullRequests.detail", ref).fields
      guard SourceControlSettingsValues.matchesPullRequest(url, detail["url"]?.string) else {
        status.stringValue = "The server returned a different pull request."
        return
      }
      let method = generate ? "pullRequests.generateReviewGuide" : "pullRequests.reviewGuide"
      let result = try await server.projectSettingsRequest(method, ref).fields
      let guide = result["guide"]?.fields ?? [:]
      let run = result["run"]?.fields ?? [:]
      let running = run["_tag"] == .string("Running")
      let form = SettingsForm(workspace.s, title: "Guide", verb: "Done")
      if let text = run["detail"]?.string { form.note(text) }
      if running { form.note("Generating the review guide…") }
      if !guide.isEmpty, guide["headSha"] != result["currentHeadSha"] {
        form.note("This guide is for an earlier revision.")
      }
      let stops = guide["stops"]?.elements ?? []
      if stops.isEmpty && !running { form.note("No review guide yet.") }
      if !stops.isEmpty {
        let lines = stops.map { value -> String in
          let stop = value.fields
          let attention = stop["attention"]?.fields["note"]?.string
          let excerpts = stop["excerpts"]?.elements.compactMap { value -> String? in
            guard let path = value.fields["path"]?.string, let caption = value.fields["caption"]?.string else { return nil }
            return path + " · " + caption
          } ?? []
          let notes = stop["notes"]?.elements.compactMap { value in value.fields["body"]?.string } ?? []
          let questions = stop["questions"]?.elements.compactMap(\.string) ?? []
          return ([stop["title"]?.string, stop["summary"]?.string, attention].compactMap { $0 } + excerpts + notes + questions)
            .joined(separator: "\n")
        }
        let content = NSTextView.scrollableTextView()
        if let text = content.documentView as? NSTextView {
          text.string = lines.joined(separator: "\n\n")
          text.font = s.font(0)
          text.isEditable = false
        }
        form.block(content, height: 320)
      }
      if running || workspace.facts(for: chat).permissions.contains("orchestration:operate") {
        let title = running ? "Refresh" : stops.isEmpty ? "Generate guide" : "Rewrite guide"
        let button = s.button(title) { [weak self] in
          if let sheet = window.attachedSheet { window.endSheet(sheet, returnCode: .cancel) }
          self?.showSourceGuide(server, ref: ref, url: url, generate: !running)
        }
        button.useSourceActionStyle(s)
        form.block(button, height: 28)
      }
      form.present(on: window) { nil }
    }
  }
}

private extension ActionButton {
  func useSourceActionStyle(_ style: Style) {
    isBordered = false
    paint(style.panel, style.corner(8), style.line)
  }
}
