import AppKit
import FoxKit

extension Inspector {
  func publishRepository() {
    guard let server = remote as? RemoteServer, let window, window.attachedSheet == nil else { return }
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
}
