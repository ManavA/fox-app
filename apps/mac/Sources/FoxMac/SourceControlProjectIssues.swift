import AppKit
import FoxKit

extension Workspace {
  func openSourceProjectIssues() {
    guard here.connected, let project = contextChat?.projectID ?? focused?.draft.newChat?.projectID,
      let host = hereServer as? any ProjectSettingsHost, let window else {
      report("Connect and open a project first.")
      return
    }
    let title = shell.projects.first { $0.id == project }?.name ?? "Project issues"
    showSourceProjectIssues(host, on: window, title: title,
      input: ["projectId": .string(project), "state": .string("open"), "limit": .number(50)], collected: [])
  }

  private func showSourceProjectIssues(
    _ host: any ProjectSettingsHost, on window: NSWindow, title: String,
    input: [String: JSONValue], collected: [JSONValue]
  ) {
    guard window.attachedSheet == nil else { return }
    Task { [weak self, weak window] in
      guard let self, let window else { return }
      do {
        let result = try await host.projectSettingsRequest("issues.list", input)
        guard window.attachedSheet == nil, here.connected else { return }
        let entries = collected + (result.fields["entries"]?.elements ?? [])
        let rows = entries.compactMap { value -> (String, URL)? in
          let issue = value.fields
          guard let summary = issue["title"]?.string, let raw = issue["url"]?.string,
            let url = webAddress(raw), url.user == nil, url.password == nil else { return nil }
          return ([issue["displayKey"]?.string, summary].compactMap { $0 }.joined(separator: " · "), url)
        }
        let sheet = ProjectSettingsSheet("Issues", title, style: s)
        let state = input["state"]?.string ?? "open"
        for (value, label) in [("open", "Open"), ("closed", "Closed"), ("all", "All")] where value != state {
          sheet.action("Show \(label.lowercased()) issues") { [weak self, weak sheet] in
            sheet?.dismiss()
            var next = input
            next["state"] = .string(value)
            next["cursors"] = nil
            self?.showSourceProjectIssues(host, on: window, title: title, input: next, collected: [])
          }
        }
        if rows.isEmpty { sheet.note("No \(state == "all" ? "" : state + " ")issues.") }
        let failures = result.fields["errors"]?.elements.count ?? 0
        if failures > 0 { sheet.note("Some issue trackers could not be loaded.") }
        for (label, url) in rows {
          sheet.action(label) { NSWorkspace.shared.open(url) }
        }
        if let cursors = result.fields["nextCursors"], !cursors.fields.isEmpty {
          sheet.action("Load more") { [weak self, weak sheet] in
            sheet?.dismiss()
            var next = input
            next["cursors"] = cursors
            self?.showSourceProjectIssues(host, on: window, title: title, input: next, collected: entries)
          }
        }
        sheet.present(on: window, submit: "Close") { nil }
      } catch {
        report("Could not load project issues.")
      }
    }
  }
}
