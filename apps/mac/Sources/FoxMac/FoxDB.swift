import AppKit
import FoxKit

extension Workspace {
  func inspectDatabase() {
    guard
      let project = shell.chats.first(where: { $0.id == (selected?.chatID ?? current?.id) })?
        .projectID, let panel = inspector("FoxDB")
    else { return }
    let search = NSSearchField()
    search.placeholderString = "Find decisions"
    search.sendsSearchStringImmediately = false
    search.sendsWholeSearchString = true
    search.target = panel
    search.action = #selector(Inspector.searchMemory)
    let pick = Choice("FoxDB", ["Ready", "Map", "Memory"], "Ready") { [weak panel] _ in
      panel?.reload()
    }
    panel.reloadAction = { [weak panel] in
      guard let panel else { return }
      panel.reset()
      panel.controls.addArrangedSubview(pick)
      let page = pick.titleOfSelectedItem
      if page == "Memory" { panel.controls.addArrangedSubview(search) }
      pick.isEnabled = false
      panel.run {
        defer { pick.isEnabled = true }
        do {
          switch page {
          case "Map": panel.map(try await panel.remote.modules(project, panel.chat))
          case "Memory": try await panel.memory(project, search.stringValue, nil)
          default: panel.ready(try await panel.remote.readiness(project, panel.chat))
          }
        } catch {
          let lost = (error as? FoxClientError) == .disconnected
          panel.status.stringValue = lost ? "Not connected" : "FoxDB unavailable"
          panel.show(
            lost
              ? error.localizedDescription
              : error.localizedDescription
                + "\n\nCheck the connection and server permissions. Ready and Map need the Fox CLI and an indexed checkout."
          )
        }
      }
    }
    panel.reload()
  }
}

extension Inspector {
  @objc func searchMemory() { reload() }
  func line(_ title: String, _ action: @escaping () -> Void) {
    let b = s.button(title, nil, action)
    b.alignment = .left
    b.lineBreakMode = .byTruncatingTail
    doc.addSubview(b)
    needsLayout = true
  }
  func ready(_ result: Readiness) {
    status.stringValue = [result.state.capitalized, result.branch].compactMap { $0 }.joined(
      separator: "  ·  ")
    let steps = result.next.map { [$0.why, $0.command].compactMap { $0 }.joined(separator: "\n") }
      .joined(separator: "\n\n")
    for (title, check) in [
      ("Callers", result.callers), ("Other checkouts", result.radar), ("Tests", result.tests),
      ("Notes", result.notes),
    ] {
      line(title + "    " + check.status) { [weak self] in
        self?.show(title + " · " + check.status + "\n\n" + steps)
      }
    }
    show(steps.isEmpty ? "No next steps reported." : steps)
  }
  func map(_ map: ModuleMap) {
    status.stringValue = "\(map.modules.count) of \(map.modulesTotal) modules"
    for module in map.modules {
      line("\(module.id)    \(module.files) files · \(module.symbols) symbols") { [weak self] in
        let links = map.edges.filter { $0.from == module.id || $0.to == module.id }.map {
          "\($0.from) → \($0.to)   \($0.calls) calls (\($0.certain) certain)"
        }
        self?.show(links.isEmpty ? "No relations reported." : links.joined(separator: "\n"))
      }
    }
    (doc.subviews.first as? ActionButton)?.run?()
  }
  func memory(_ project: String, _ query: String, _ cursor: Int?) async throws {
    let result = try await remote.decisions(project, query: query, cursor: cursor, reference: nil)
    status.stringValue = result.entries.isEmpty ? "No decisions found" : "Saved decisions"
    for entry in result.entries {
      line(entry.title) { [weak self] in
        guard let self, !busy else { return }
        run { [self] in
          let record = try await remote.decisions(
            project, query: "", cursor: nil, reference: entry.handle
          ).entries.first
          show(
            [entry.title, entry.author, entry.at, record?.body].compactMap { $0 }.joined(
              separator: "\n\n"))
        }
      }
    }
    if let next = result.nextCursor {
      line("Next page…") { [weak self] in
        guard let self, !busy else { return }
        doc.subviews = []
        show("")
        run { [self] in try await memory(project, query, next) }
      }
    }
  }
}
