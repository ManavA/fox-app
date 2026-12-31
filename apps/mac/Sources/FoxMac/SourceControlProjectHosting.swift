import AppKit
import FoxKit

extension Workspace {
  func showSourceProjectAdd(_ remote: RemoteServer, on window: NSWindow) {
    guard window.attachedSheet == nil else { return }
    Task { [weak self, weak window] in
      let hosts = try? await remote.offeredSourceHosts()
      guard let self, let window, window.attachedSheet == nil, here.connected,
        (hereServer as? RemoteServer) === remote else { return }
      let environment = owner?.machine ?? "Connected environment"
      let sheet = ProjectSettingsSheet("Add project", environment, style: s)
      sheet.action("Local folder") { [weak self, weak sheet] in
        sheet?.dismiss()
        self?.addProjectFolder()
      }
      sheet.action("Git URL") { [weak self, weak sheet] in
        sheet?.dismiss()
        guard let self else { return }
        chooseSourceProjectClone(remote, on: window, environment: environment, permissions: here.permissions)
      }
      for (kind, label) in hosts ?? [] {
        sheet.action(label + " repository") { [weak self, weak sheet] in
          sheet?.dismiss()
          guard let self else { return }
          chooseSourceProjectClone(remote, on: window, environment: environment, permissions: permissions,
            provider: kind, label: label)
        }
      }
      if hosts == nil { sheet.note("Could not load the environment’s source control providers.") }
      sheet.present(on: window, submit: "Close", showsCancel: false) { nil }
    }
  }

  func chooseSourceProjectClone(_ remote: RemoteServer, on window: NSWindow, environment: String,
    permissions: Set<String>, provider: String? = nil, label: String = "Git URL"
  ) {
    let sheet = ProjectSettingsSheet(provider == nil ? label : label + " repository",
      provider == nil ? "Clone from a remote URL" : "Clone a repository from " + label, style: s)
    let input = sheet.field(provider == nil ? "Git URL" : "Repository")
    input.placeholderString = provider == nil ? "https://example.com/owner/trail-map.git" : "owner/trail-map"
    sheet.present(on: window, submit: "Continue") { [weak self, weak window] in
      guard let self, let window else { return nil }
      let query = input.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !query.isEmpty else { return provider == nil ? "Enter a Git URL." : "Enter a repository name." }
      guard permissions.contains("source-control:write"), permissions.contains("orchestration:operate") else {
        return "This connection needs permission to write source control and add projects."
      }
      Task { [weak self, weak window] in
        guard let self, let window else { return }
        do {
          let repository = if let provider {
            try await remote.projectSettingsRequest("sourceControl.lookupRepository", [
              "provider": .string(provider), "repository": .string(query),
            ]).fields
          } else { [String: JSONValue]() }
          guard let url = provider == nil ? query : repository["url"]?.string else { throw FoxClientError.invalidFrame }
          let ssh = repository["sshUrl"]?.string
          let preferences = try? await remote.hostPreferences()
          guard window.isVisible, window.attachedSheet == nil else { return }
          let destination = Self.suggestedClonePath(url, base: preferences?.addProjectBaseDirectory,
            grouped: preferences?.ghqCloneLayout == true)
          let confirm = ProjectSettingsSheet("Clone repository", "Choose a destination folder on " + environment, style: s)
          let transport = ssh == nil ? nil : confirm.choice("Protocol", ["HTTPS", "SSH"], "HTTPS")
          let folder = confirm.field("Destination folder", destination)
          confirm.present(on: window, submit: "Clone") { [weak self] in
            let path = folder.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !path.isEmpty else { return "Choose a destination folder." }
            let remoteURL = transport?.titleOfSelectedItem == "SSH" ? ssh ?? url : url
            Task { [weak self] in
              do { _ = try await remote.clonePaletteProject(remoteURL: remoteURL, to: path) }
              catch { self?.report("Failed to clone repository.") }
            }
            return nil
          }
        } catch {
          report("Repository lookup failed.")
        }
      }
      return nil
    }
  }
}
