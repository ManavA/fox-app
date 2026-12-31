import AppKit
import FoxKit

extension Settings {
  func showProjectMemory(_ member: ProjectSettingsState.Member, view: String = "memory",
    query: String = "", kind: String = "", cursor: JSONValue? = nil, reference: String? = nil
  ) {
    guard let window, let host = member.environment.host else { return }
    projectOperation("Could not load memory and handoffs") { [weak self] in
      var input: [String: JSONValue] = ["projectId": .string(member.project.id), "view": .string(view)]
      input["query"] = query.isEmpty ? nil : .string(String(query.prefix(200)))
      input["kind"] = kind.isEmpty ? nil : .string(kind)
      input["cursor"] = cursor
      input["reference"] = reference.map(JSONValue.string)
      let data = try await host.projectSettingsRequest("fox.read", input).fields
      guard let self else { return }
      let sheet = ProjectSettingsSheet("Memory and handoffs", member.project.path, style: workspace.s)
      @MainActor func open(_ nextView: String, _ nextCursor: JSONValue? = nil, _ handle: String? = nil) {
        sheet.dismiss()
        showProjectMemory(member, view: nextView, query: query, kind: kind, cursor: nextCursor, reference: handle)
      }
      let entries = data["entries"]?.elements ?? []
      if reference != nil {
        sheet.action("Back to feed") { open(view) }
        if let entry = entries.first?.fields {
          sheet.note(entry["title"]?.string ?? "")
          sheet.note(entry["body"]?.string ?? "")
          if let parent = entry["parent"]?.string { sheet.action("Parent " + parent) { open("board", nil, parent) } }
        }
      } else {
        sheet.action(view == "memory" ? "Handoff board" : "Memory") {
          open(view == "memory" ? "board" : "memory")
        }
        let search = view == "memory" ? sheet.field("Search memories", query) : nil
        let kinds = ["All kinds", "Packets", "Handoffs", "Requests", "Reports", "Claims", "Decisions", "Questions"]
        let keys = ["", "packet", "handoff", "request", "report", "claim", "decision", "question"]
        let filter = view == "board" ? sheet.choice("Filter handoffs by kind", kinds, kinds[keys.firstIndex(of: kind) ?? 0]) : nil
        if entries.isEmpty {
          sheet.note(view == "board" ? kind.isEmpty ? "No handoffs." : "No handoffs found." :
            query.isEmpty ? "No memories." : "No memories found.")
        }
        for entry in entries {
          guard let handle = entry.fields["handle"]?.string, let title = entry.fields["title"]?.string else { continue }
          sheet.action(title) { open(view, nil, handle) }
        }
        if let next = data["nextCursor"], next != .null { sheet.action("Next page…") { open(view, next) } }
        sheet.present(on: window, submit: view == "memory" ? "Search" : "Filter") {
          self.showProjectMemory(member, view: view, query: search?.stringValue ?? "",
            kind: keys[max(0, filter?.indexOfSelectedItem ?? 0)])
          return nil
        }
        return
      }
      sheet.present(on: window, submit: "Close") { nil }
    }
  }

  func projectFoxAgentRows(_ rows: SettingsRows, target: ProjectSettingsState.Target) {
    let result = projectSettings.foxAgents[target.id]
    rows.item("", controls: [projectButton(result == nil ? "Checking…" : "Check", enabled: result != nil) {
      [weak self] in self?.loadProjectSettings()
    }])
    if result?.string != nil { rows.item("Could not check agents.") }
    let agents = result?.elements ?? result?.fields["agents"]?.elements ?? []
    let foxLabels = [
      "fox": "FoxDB on", "hints": "FoxDB context only", "settings": "FoxDB from Fox settings",
      "own": "Own FoxDB", "off": "FoxDB off", "missing": "FoxDB missing", "broken": "FoxDB unavailable",
      "away": "FoxDB folder missing", "external": "Own OpenCode server",
    ]
    let skillLabels = [
      "fox": "Fox skills on", "own": "Own Fox skills", "off": "Fox skills off",
      "other-pack": "Fox skills off", "unsupported": "Fox skills unavailable", "external": "Own OpenCode server",
    ]
    let settings = projectSettings.settings[target.id] ?? [:]
    let policy = projectSettings.policy[target.id]
    let writable = target.permissions.contains("settings:write") && settings["claudeFoxDevEnabled"] == .bool(true)
      && policy?.locks("foxSkillsByAgent") != true && !projectSettings.saving
    for agent in agents {
      let value = agent.fields
      guard let id = value["instanceId"]?.string else { continue }
      let provider = projectSettings.providers[target.id]?.first { $0.instanceId == id }
      let title = provider?.title ?? id
      let fox = foxLabels[value["foxdb"]?.string ?? ""] ?? "FoxDB unavailable"
      let skills = skillLabels[value["skills"]?.string ?? ""] ?? "Fox skills unavailable"
      var controls: [NSView] = []
      let preference = settings["foxSkillsByAgent"]?.fields[id]
      let set: (JSONValue) -> Void = { [weak self] next in
        guard let self, let host = target.host, writable else { return }
        projectOperation("Could not save Fox skills") {
          let latest = try await host.projectSettingsRequest("server.getSettings", [:]).fields
          var preferences = latest["foxSkillsByAgent"]?.fields ?? [:]
          preferences[id] = next
          _ = try await host.projectSettingsRequest("server.updateSettings", [
            "patch": .object(["foxSkillsByAgent": .object(preferences)]),
          ])
        }
      }
      if let pack = value["skillPack"]?.string {
        let names = ["Fox first", "Only " + pack, "Both, no order"]
        let keys = ["fox-first", "only-pack", "both"]
        let picker = Choice("Fox skills for " + title, names, names[keys.firstIndex(of: preference?.string ?? "") ?? 0]) {
          if let index = names.firstIndex(of: $0) { set(.string(keys[index])) }
        }
        picker.isEnabled = writable
        controls.append(picker)
      } else if ["fox", "own", "off"].contains(value["skills"]?.string ?? "") {
        controls.append(SettingsSwitch("Fox skills for " + title,
          on: preference != .bool(false) && value["skills"] != .string("off"), enabled: writable) { set(.bool($0)) })
      }
      rows.item(title, NativeStrings.parts(fox + " · " + skills), controls: controls,
        status: policy?.locks("foxSkillsByAgent") == true ? policy.map { "Managed by \($0.organization)." } : nil)
    }
  }
}
